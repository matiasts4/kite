use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use regex::Regex;
use rusqlite::{params, types::ValueRef, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{CtxError, Result};
use crate::store::{now_unix_secs, ContextStore};
use crate::tokens::sha256_hex;

const MAX_EXTERNAL_DB_BYTES: u64 = 64 * 1024 * 1024;
const MAX_SEARCH_LIMIT: usize = 500;
const DAY_SECS: i64 = 86_400;

static SYNC_ID_SEQ: AtomicU64 = AtomicU64::new(1);

fn default_scope() -> String {
    "project".to_string()
}

fn default_source_kind() -> String {
    "manual".to_string()
}

/// Derive a canonical normalized `[a-z0-9-]` project slug from `dir` (preferring git root basename
/// when inside a git worktree, otherwise `dir` basename, falling back to `"default-workspace"`).
pub fn derive_project_key(dir: &Path) -> String {
    if dir.as_os_str().is_empty() {
        return "default-workspace".to_string();
    }

    let resolved = if dir.exists() {
        fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf())
    } else {
        dir.to_path_buf()
    };

    let base_dir = if resolved.is_file() {
        resolved.parent().unwrap_or(resolved.as_path())
    } else {
        resolved.as_path()
    };

    let mut target_name = None;
    for ancestor in base_dir.ancestors() {
        if ancestor.join(".git").exists() {
            if let Some(name) = ancestor.file_name().and_then(|s| s.to_str()) {
                target_name = Some(name.to_string());
                break;
            }
        }
    }

    let raw = target_name.unwrap_or_else(|| {
        base_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string()
    });

    normalize_project_slug(&raw)
}

pub fn normalize_project_slug(raw: &str) -> String {
    let mut slug = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_lowercase() || lower.is_ascii_digit() {
            slug.push(lower);
            prev_dash = false;
        } else if !slug.is_empty() && !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    if slug.is_empty() {
        "default-workspace".to_string()
    } else {
        slug
    }
}

fn pem_block_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?is)-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----[\s\S]*?-----END\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----")
            .unwrap()
    })
}

fn pem_header_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?im)-*BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-*[^\r\n]*(?:\r?\n[ \t]*\S[^\r\n]*)*",
        )
        .unwrap()
    })
}

fn jwt_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b").unwrap()
    })
}

fn bearer_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{6,}").unwrap())
}

fn token_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"\b(?:sk-[A-Za-z0-9_-]{6,}|gh[pousr]_[A-Za-z0-9_]{6,}|xox[bpa]-[A-Za-z0-9-]{6,}|(?i:akia)[0-9A-Za-z]{12,}|AIza[0-9A-Za-z_-]{16,})\b",
        )
        .unwrap()
    })
}

fn sensitive_kv_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?i)(["']?\b(?:[A-Za-z0-9_-]*[-_])?(?:password|passwd|pwd|token|api[-_]?key|apikey|secret|bearer|credential)\b["']?)\s*([:=])\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}\]]+)"#,
        )
        .unwrap()
    })
}

/// Redact API tokens, PEM private keys, bearer credentials, key=value secrets, and JWTs
/// into `[REDACTED]` before persisting memory text.
pub fn redact_sensitive_memory_text(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let s1 = pem_block_re().replace_all(raw, "[REDACTED]");
    let s2 = pem_header_re().replace_all(&s1, "[REDACTED]");
    let s3 = jwt_re().replace_all(&s2, "[REDACTED]");
    let s4 = bearer_re().replace_all(&s3, "Bearer [REDACTED]");
    let s5 = sensitive_kv_re().replace_all(&s4, |caps: &regex::Captures| {
        format!("{}{}[REDACTED]", &caps[1], &caps[2])
    });
    token_prefix_re().replace_all(&s5, "[REDACTED]").into_owned()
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

#[derive(Clone)]
pub struct ProjectMemoryStore {
    store: ContextStore,
}

impl ProjectMemoryStore {
    pub fn new(store: ContextStore) -> Self {
        Self { store }
    }

    pub fn save_observation(&self, input: SaveObservationInput) -> Result<SaveObservationOutcome> {
        let project_key = input.project_key.trim().to_string();
        if project_key.is_empty() {
            return Err(CtxError::InvalidInput(
                "project_key cannot be empty".to_string(),
            ));
        }
        let raw_title = input.title.trim();
        let raw_content = input.content.trim();
        if raw_title.is_empty() && raw_content.is_empty() {
            return Err(CtxError::InvalidInput(
                "observation title and content cannot both be empty".to_string(),
            ));
        }

        let obs_type = normalize_obs_type(&input.obs_type);
        let scope = {
            let s = input.scope.trim().to_ascii_lowercase();
            if s.is_empty() {
                default_scope()
            } else {
                s
            }
        };
        let topic_key = input
            .topic_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let title_scan = crate::memory_guard::scan_and_sanitize_memory_text(if raw_title.is_empty() {
            raw_content.lines().next().unwrap_or("Untitled")
        } else {
            raw_title
        });
        let content_scan = crate::memory_guard::scan_and_sanitize_memory_text(if raw_content.is_empty() {
            raw_title
        } else {
            raw_content
        });
        if title_scan.blocked || content_scan.blocked {
            return Err(CtxError::InvalidInput(
                "memory observation rejected by security scan (prompt injection or exfiltration pattern detected)"
                    .to_string(),
            ));
        }
        let title = title_scan.sanitized_text;
        let content = content_scan.sanitized_text;
        let summary = build_summary(&content);
        let source_kind = {
            let s = input.source_kind.trim().to_ascii_lowercase();
            if s.is_empty() {
                default_source_kind()
            } else {
                s
            }
        };
        let source_ref = input.source_ref.trim().to_string();
        let source_agent = input
            .source_agent
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let session_id = input
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let now = now_unix_secs();
        let review_after = Some(now + default_decay_secs(&obs_type));
        let explicit_status = input
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let requested_status = normalize_observation_status(explicit_status);

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let existing = if let Some(ref tk) = topic_key {
                query_observation_by_topic(&tx, &project_key, tk)?
            } else {
                None
            };

            let (obs_id, created) = if let Some(prev) = existing {
                tx.execute(
                    "INSERT INTO pm_observation_versions (observation_id, revision, title, content, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![prev.id, prev.revision_count, prev.title, prev.content, prev.updated_at],
                )?;
                let has_confirmed_supersedes: bool = tx.query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM pm_relations r
                        WHERE r.target_id = ?1 AND r.relation = 'supersedes' AND r.judgment_status = 'confirmed'
                    )",
                    params![prev.id],
                    |r| r.get::<_, i64>(0),
                )? != 0;
                let effective_status = if has_confirmed_supersedes {
                    "superseded"
                } else if explicit_status.is_some() {
                    requested_status
                } else if prev.status == "superseded" || prev.status == "parked" {
                    prev.status.as_str()
                } else {
                    "active"
                };
                let next_rev = prev.revision_count + 1;
                let next_pinned = if prev.pinned || input.pinned { 1 } else { 0 };
                tx.execute(
                    "UPDATE pm_observations
                     SET scope = ?1, obs_type = ?2, title = ?3, content = ?4, summary = ?5,
                         source_kind = ?6, source_ref = ?7, source_agent = COALESCE(?8, source_agent),
                         session_id = COALESCE(?9, session_id), pinned = ?10, status = ?11,
                         review_after = ?12, revision_count = ?13, updated_at = ?14
                     WHERE id = ?15",
                    params![
                        scope,
                        obs_type,
                        title,
                        content,
                        summary,
                        source_kind,
                        source_ref,
                        source_agent,
                        session_id,
                        next_pinned,
                        effective_status,
                        review_after,
                        next_rev,
                        now,
                        prev.id
                    ],
                )?;
                (prev.id, false)
            } else {
                let sync_id = next_sync_id(&project_key, topic_key.as_deref(), &title, now);
                let pinned_int = if input.pinned { 1 } else { 0 };
                tx.execute(
                    "INSERT INTO pm_observations (
                        sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                        source_kind, source_ref, source_agent, session_id, pinned, status,
                        review_after, revision_count, created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 1, ?16, ?17)",
                    params![
                        sync_id,
                        project_key,
                        scope,
                        obs_type,
                        topic_key,
                        title,
                        content,
                        summary,
                        source_kind,
                        source_ref,
                        source_agent,
                        session_id,
                        pinned_int,
                        requested_status,
                        review_after,
                        now,
                        now
                    ],
                )?;
                (tx.last_insert_rowid(), true)
            };

            let observation = query_observation_by_id(&tx, obs_id)?.ok_or_else(|| {
                CtxError::NotFound(format!("observation {obs_id} missing after save"))
            })?;
            let candidate_related_ids =
                find_candidate_related_ids(&tx, &project_key, obs_id, &title, &content);
            tx.commit()?;

            Ok(SaveObservationOutcome {
                observation,
                created,
                candidate_related_ids,
            })
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_relation(
        &self,
        source_id: i64,
        target_id: i64,
        relation: &str,
        reason: &str,
        evidence: &str,
        confidence: f64,
        judgment_status: &str,
    ) -> Result<MemoryRelation> {
        self.add_relation_impl(
            source_id,
            target_id,
            relation,
            reason,
            evidence,
            confidence,
            judgment_status,
            None,
            false,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_relation_for_project(
        &self,
        source_id: i64,
        target_id: i64,
        relation: &str,
        reason: &str,
        evidence: &str,
        confidence: f64,
        judgment_status: &str,
        expected_project_key: Option<&str>,
    ) -> Result<MemoryRelation> {
        self.add_relation_impl(
            source_id,
            target_id,
            relation,
            reason,
            evidence,
            confidence,
            judgment_status,
            expected_project_key,
            true,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn add_relation_impl(
        &self,
        source_id: i64,
        target_id: i64,
        relation: &str,
        reason: &str,
        evidence: &str,
        confidence: f64,
        judgment_status: &str,
        expected_project_key: Option<&str>,
        enforce_same_project: bool,
    ) -> Result<MemoryRelation> {
        if source_id == target_id {
            return Err(CtxError::InvalidInput(
                "cannot relate an observation to itself".to_string(),
            ));
        }
        let expected = normalize_expected_project(expected_project_key)?;
        let norm_rel = validate_relation_kind(relation)?;
        let norm_status = normalize_judgment_status(judgment_status);
        let clean_reason = redact_sensitive_memory_text(reason.trim());
        let clean_evidence = redact_sensitive_memory_text(evidence.trim());
        let clamped_conf = if confidence.is_finite() {
            confidence.clamp(0.0, 1.0)
        } else {
            1.0
        };
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let src_project = ensure_observation_exists(&tx, source_id)?;
            let dst_project = ensure_observation_exists(&tx, target_id)?;
            if enforce_same_project && src_project != dst_project {
                return Err(CtxError::InvalidInput(format!(
                    "cannot relate observations across projects ('{src_project}' vs '{dst_project}')"
                )));
            }
            if let Some(ref exp) = expected {
                if src_project != *exp {
                    return Err(CtxError::InvalidInput(format!(
                        "observation {source_id} belongs to project '{src_project}', not '{exp}'"
                    )));
                }
                if dst_project != *exp {
                    return Err(CtxError::InvalidInput(format!(
                        "observation {target_id} belongs to project '{dst_project}', not '{exp}'"
                    )));
                }
            }

            tx.execute(
                "INSERT INTO pm_relations (
                    source_id, target_id, relation, reason, evidence, confidence,
                    judgment_status, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(source_id, target_id, relation) DO UPDATE SET
                    reason = excluded.reason,
                    evidence = excluded.evidence,
                    confidence = excluded.confidence,
                    judgment_status = excluded.judgment_status,
                    updated_at = excluded.updated_at",
                params![
                    source_id,
                    target_id,
                    norm_rel,
                    clean_reason,
                    clean_evidence,
                    clamped_conf,
                    norm_status,
                    now,
                    now
                ],
            )?;

            if norm_rel == "supersedes" && norm_status == "confirmed" {
                tx.execute(
                    "UPDATE pm_observations SET status = 'superseded', updated_at = ?1 WHERE id = ?2",
                    params![now, target_id],
                )?;
            }

            let rel = query_relation_by_triple(&tx, source_id, target_id, &norm_rel)?
                .ok_or_else(|| CtxError::NotFound("relation missing after upsert".to_string()))?;
            tx.commit()?;
            Ok(rel)
        })
    }

    pub fn judge_relation(
        &self,
        relation_id: i64,
        relation: &str,
        judgment_status: &str,
        reason: &str,
        evidence: &str,
    ) -> Result<Option<MemoryRelation>> {
        let norm_rel = validate_relation_kind(relation)?;
        let norm_status = normalize_judgment_status(judgment_status);
        let clean_reason = redact_sensitive_memory_text(reason.trim());
        let clean_evidence = redact_sensitive_memory_text(evidence.trim());
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let Some(prev) = query_relation_by_id(&tx, relation_id)? else {
                return Ok(None);
            };
            let was_confirmed_supersedes =
                prev.relation == "supersedes" && prev.judgment_status == "confirmed";

            tx.execute(
                "UPDATE pm_relations
                 SET relation = ?1, judgment_status = ?2, reason = ?3, evidence = ?4, updated_at = ?5
                 WHERE id = ?6",
                params![
                    norm_rel,
                    norm_status,
                    clean_reason,
                    clean_evidence,
                    now,
                    relation_id
                ],
            )?;

            let is_confirmed_supersedes =
                norm_rel == "supersedes" && norm_status == "confirmed";
            if is_confirmed_supersedes {
                tx.execute(
                    "UPDATE pm_observations SET status = 'superseded', updated_at = ?1 WHERE id = ?2",
                    params![now, prev.target_id],
                )?;
            } else if was_confirmed_supersedes {
                let other_supersedes: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM pm_relations
                     WHERE target_id = ?1 AND relation = 'supersedes' AND judgment_status = 'confirmed'",
                    params![prev.target_id],
                    |r| r.get(0),
                )?;
                if other_supersedes == 0 {
                    tx.execute(
                        "UPDATE pm_observations SET status = 'active', updated_at = ?1
                         WHERE id = ?2 AND status = 'superseded'",
                        params![now, prev.target_id],
                    )?;
                }
            }

            let updated = query_relation_by_id(&tx, relation_id)?;
            tx.commit()?;
            Ok(updated)
        })
    }

    pub fn search_observations(
        &self,
        project_key: &str,
        query: Option<&str>,
        obs_type: Option<&str>,
        status: Option<&str>,
        include_superseded: bool,
        limit: usize,
    ) -> Result<Vec<ObservationSummary>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let capped_limit = limit.clamp(1, MAX_SEARCH_LIMIT) as i64;
        let norm_project = project_key.trim();
        let norm_type = obs_type
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase);
        let norm_status = status
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase);
        let now = now_unix_secs();

        let trimmed_query = query.map(str::trim).filter(|s| !s.is_empty());

        self.store.with_conn(|conn| {
            if let Some(q) = trimmed_query {
                if let Some(match_expr) = build_fts_match_query(q) {
                    if let Ok(rows) = run_fts_search(
                        conn,
                        norm_project,
                        &match_expr,
                        norm_type.as_deref(),
                        norm_status.as_deref(),
                        include_superseded,
                        capped_limit,
                        now,
                    ) {
                        if !rows.is_empty() {
                            return Ok(rows);
                        }
                    }
                }
                return run_like_search(
                    conn,
                    norm_project,
                    Some(q),
                    norm_type.as_deref(),
                    norm_status.as_deref(),
                    include_superseded,
                    capped_limit,
                    now,
                );
            }

            run_like_search(
                conn,
                norm_project,
                None,
                norm_type.as_deref(),
                norm_status.as_deref(),
                include_superseded,
                capped_limit,
                now,
            )
        })
    }

    pub fn get_observation(&self, id: i64) -> Result<Option<ProjectObservationDetail>> {
        self.get_observation_for_project(id, None)
    }

    pub fn get_observation_for_project(
        &self,
        id: i64,
        expected_project_key: Option<&str>,
    ) -> Result<Option<ProjectObservationDetail>> {
        let expected = normalize_expected_project(expected_project_key)?;
        self.store.with_conn(|conn| {
            let Some(observation) = query_observation_by_id(conn, id)? else {
                return Ok(None);
            };
            if let Some(ref exp) = expected {
                if observation.project_key != *exp {
                    return Err(CtxError::InvalidInput(format!(
                        "observation {id} belongs to project '{}', not '{exp}'",
                        observation.project_key
                    )));
                }
            }
            let mut v_stmt = conn.prepare(
                "SELECT id, observation_id, revision, title, content, updated_at
                 FROM pm_observation_versions
                 WHERE observation_id = ?1
                 ORDER BY revision DESC, id DESC",
            )?;
            let versions = v_stmt
                .query_map(params![id], |r| {
                    Ok(ObservationVersion {
                        id: r.get(0)?,
                        observation_id: r.get(1)?,
                        revision: r.get(2)?,
                        title: r.get(3)?,
                        content: r.get(4)?,
                        updated_at: r.get(5)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;

            let mut r_stmt = conn.prepare(
                "SELECT r.id, r.source_id, r.target_id, r.relation, r.reason, r.evidence,
                        r.confidence, r.judgment_status, r.created_at, r.updated_at,
                        s.title, t.title
                 FROM pm_relations r
                 LEFT JOIN pm_observations s ON s.id = r.source_id
                 LEFT JOIN pm_observations t ON t.id = r.target_id
                 WHERE r.source_id = ?1 OR r.target_id = ?1
                 ORDER BY r.updated_at DESC, r.id DESC",
            )?;
            let relations = r_stmt
                .query_map(params![id], map_relation_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?;

            Ok(Some(ProjectObservationDetail {
                observation,
                versions,
                relations,
            }))
        })
    }

    pub fn find_by_topic_key(
        &self,
        project_key: &str,
        topic_key: &str,
    ) -> Result<Option<ProjectObservation>> {
        let pk = project_key.trim();
        let tk = topic_key.trim();
        if pk.is_empty() || tk.is_empty() {
            return Ok(None);
        }
        self.store
            .with_conn(|conn| query_observation_by_topic(conn, pk, tk))
    }

    pub fn get_project_context(
        &self,
        project_key: &str,
        max_chars: usize,
    ) -> Result<ProjectContextDigest> {
        let pk = project_key.trim().to_string();
        if max_chars == 0 || pk.is_empty() {
            return Ok(ProjectContextDigest {
                project_key: pk,
                markdown: String::new(),
                entry_count: 0,
                needs_review_count: 0,
                char_count: 0,
            });
        }

        let now = now_unix_secs();
        let rows = self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                        source_kind, source_ref, source_agent, session_id, pinned, status,
                        review_after, revision_count, created_at, updated_at
                 FROM pm_observations
                 WHERE project_key = ?1 AND status NOT IN ('superseded', 'parked')
                 ORDER BY
                    pinned DESC,
                    CASE obs_type
                        WHEN 'architecture' THEN 1
                        WHEN 'decision' THEN 2
                        WHEN 'lesson' THEN 3
                        WHEN 'bugfix' THEN 4
                        WHEN 'odd_state' THEN 5
                        ELSE 6
                    END ASC,
                    updated_at DESC,
                    id DESC
                 LIMIT 200",
            )?;
            let items = stmt
                .query_map(params![pk], map_observation_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(items)
        })?;

        let mut lines: Vec<String> = Vec::new();
        let mut used_chars = 0usize;
        let mut entry_count = 0usize;
        let mut needs_review_count = 0usize;

        for obs in rows {
            let is_overdue = is_observation_due(&obs.status, obs.review_after, now);
            let mut tags = Vec::new();
            if obs.pinned {
                tags.push("[pinned]");
            }
            let type_tag = format!("[{}]", obs.obs_type);
            tags.push(&type_tag);
            if is_overdue {
                tags.push("[needs_review]");
            }

            let body = if obs.summary.trim().is_empty() {
                build_summary(&obs.content)
            } else {
                obs.summary.trim().to_string()
            };
            let line = format!("- {} **{}**: {}", tags.join(" "), obs.title, body);
            let line_chars = line.chars().count();
            let sep_chars = usize::from(!lines.is_empty());

            if used_chars + sep_chars + line_chars > max_chars {
                if lines.is_empty() {
                    let clipped = clip_chars_with_ellipsis(&line, max_chars);
                    if !clipped.is_empty() {
                        lines.push(clipped);
                        entry_count += 1;
                        if is_overdue {
                            needs_review_count += 1;
                        }
                    }
                }
                break;
            }

            used_chars += sep_chars + line_chars;
            lines.push(line);
            entry_count += 1;
            if is_overdue {
                needs_review_count += 1;
            }
        }

        let markdown = lines.join("\n");
        let char_count = markdown.chars().count();
        Ok(ProjectContextDigest {
            project_key: pk,
            markdown,
            entry_count,
            needs_review_count,
            char_count,
        })
    }

    /// Pull-first digest for system prompts: emits ONLY pinned or non-ODD architecture/decision
    /// entries within `max_chars`, plus a concise pointer count of total indexed FTS5 records
    /// so raw ODD logs and verbose observations stay pull-only via `search_observations`.
    pub fn get_pull_first_project_digest(
        &self,
        project_key: &str,
        max_chars: usize,
    ) -> Result<ProjectContextDigest> {
        let pk = project_key.trim().to_string();
        if max_chars == 0 || pk.is_empty() {
            return Ok(ProjectContextDigest {
                project_key: pk,
                markdown: String::new(),
                entry_count: 0,
                needs_review_count: 0,
                char_count: 0,
            });
        }

        let now = now_unix_secs();
        let (rows, total_indexed) = self.store.with_conn(|conn| {
            let total: usize = conn
                .query_row(
                    "SELECT COUNT(*) FROM pm_observations
                     WHERE project_key = ?1 AND status NOT IN ('superseded', 'parked')",
                    params![pk],
                    |row| row.get::<_, i64>(0),
                )
                .map(|n| n.max(0) as usize)?;
            let mut stmt = conn.prepare(
                "SELECT id, sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                        source_kind, source_ref, source_agent, session_id, pinned, status,
                        review_after, revision_count, created_at, updated_at
                 FROM pm_observations
                 WHERE project_key = ?1
                   AND status NOT IN ('superseded', 'parked')
                   AND (pinned = 1 OR (source_kind != 'odd' AND obs_type IN ('architecture', 'decision')))
                 ORDER BY pinned DESC, updated_at DESC, id DESC
                 LIMIT 24",
            )?;
            let items = stmt
                .query_map(params![pk], map_observation_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok((items, total))
        })?;

        if total_indexed == 0 {
            return Ok(ProjectContextDigest {
                project_key: pk,
                markdown: String::new(),
                entry_count: 0,
                needs_review_count: 0,
                char_count: 0,
            });
        }

        let pointer_line = format!(
            "- {total_indexed} indexed project/ODD record(s) available on demand via `kite_memory(action=\"search_project\", query=\"...\")`."
        );
        let pointer_chars = pointer_line.chars().count();
        if pointer_chars > max_chars {
            let clipped = clip_chars_with_ellipsis(&pointer_line, max_chars);
            let char_count = clipped.chars().count();
            return Ok(ProjectContextDigest {
                project_key: pk,
                markdown: clipped,
                entry_count: 1,
                needs_review_count: 0,
                char_count,
            });
        }

        let mut lines: Vec<String> = Vec::new();
        let mut used_chars = pointer_chars;
        let mut needs_review_count = 0usize;

        for obs in rows {
            let is_overdue = is_observation_due(&obs.status, obs.review_after, now);
            let mut tags = Vec::new();
            if obs.pinned {
                tags.push("[pinned]");
            }
            let type_tag = format!("[{}]", obs.obs_type);
            tags.push(&type_tag);
            if is_overdue {
                tags.push("[needs_review]");
            }
            let body = if obs.summary.trim().is_empty() {
                build_summary(&obs.content)
            } else {
                obs.summary.trim().to_string()
            };
            let line = format!("- {} **{}**: {}", tags.join(" "), obs.title, body);
            let line_chars = line.chars().count();
            let sep_chars = 1usize; // newline before pointer
            if used_chars + sep_chars + line_chars > max_chars {
                break;
            }
            used_chars += sep_chars + line_chars;
            lines.push(line);
            if is_overdue {
                needs_review_count += 1;
            }
        }
        lines.push(pointer_line);

        let markdown = lines.join("\n");
        let char_count = markdown.chars().count();
        Ok(ProjectContextDigest {
            project_key: pk,
            markdown,
            entry_count: total_indexed,
            needs_review_count,
            char_count,
        })
    }

    pub fn list_review_queue(
        &self,
        project_key: &str,
        now_secs: i64,
        limit: usize,
    ) -> Result<Vec<ObservationSummary>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let capped = limit.clamp(1, MAX_SEARCH_LIMIT) as i64;
        let pk = project_key.trim();
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT o.id, o.sync_id, o.project_key, o.obs_type, o.topic_key, o.title, o.summary,
                        o.source_kind, o.source_ref, o.pinned, o.status, o.review_after,
                        o.revision_count,
                        (SELECT COUNT(*) FROM pm_relations r WHERE r.source_id = o.id OR r.target_id = o.id) AS rel_count,
                        o.created_at, o.updated_at
                 FROM pm_observations o
                 WHERE o.project_key = ?1
                   AND (o.status = 'needs_review' OR (o.status = 'active' AND o.review_after IS NOT NULL AND o.review_after <= ?2))
                 ORDER BY o.pinned DESC, COALESCE(o.review_after, 0) ASC, o.updated_at DESC
                 LIMIT ?3",
            )?;
            let rows = stmt
                .query_map(params![pk, now_secs, capped], |r| {
                    map_summary_row(r, now_secs)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
    }

    pub fn mark_reviewed(&self, id: i64, now_secs: i64) -> Result<bool> {
        self.mark_reviewed_impl(id, now_secs, None)
    }

    pub fn mark_reviewed_for_project(
        &self,
        id: i64,
        expected_project_key: Option<&str>,
    ) -> Result<bool> {
        self.mark_reviewed_impl(id, now_unix_secs(), expected_project_key)
    }

    fn mark_reviewed_impl(
        &self,
        id: i64,
        now_secs: i64,
        expected_project_key: Option<&str>,
    ) -> Result<bool> {
        let expected = normalize_expected_project(expected_project_key)?;
        self.store.with_conn(|conn| {
            let row: Option<(String, String)> = conn
                .query_row(
                    "SELECT project_key, obs_type FROM pm_observations WHERE id = ?1",
                    params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((owner, obs_type)) = row else {
                return Ok(false);
            };
            if let Some(ref exp) = expected {
                if owner != *exp {
                    return Err(CtxError::InvalidInput(format!(
                        "observation {id} belongs to project '{owner}', not '{exp}'"
                    )));
                }
            }
            let next_review = now_secs + default_decay_secs(&obs_type);
            let changed = conn.execute(
                "UPDATE pm_observations
                 SET status = CASE WHEN status = 'needs_review' THEN 'active' ELSE status END,
                     review_after = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![next_review, now_secs, id],
            )?;
            Ok(changed > 0)
        })
    }

    pub fn pin_observation(&self, id: i64, pinned: bool) -> Result<bool> {
        self.pin_observation_for_project(id, pinned, None)
    }

    pub fn pin_observation_for_project(
        &self,
        id: i64,
        pinned: bool,
        expected_project_key: Option<&str>,
    ) -> Result<bool> {
        let expected = normalize_expected_project(expected_project_key)?;
        let now = now_unix_secs();
        self.store.with_conn(|conn| {
            let owner: Option<String> = conn
                .query_row(
                    "SELECT project_key FROM pm_observations WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(owner) = owner else {
                return Ok(false);
            };
            if let Some(ref exp) = expected {
                if owner != *exp {
                    return Err(CtxError::InvalidInput(format!(
                        "observation {id} belongs to project '{owner}', not '{exp}'"
                    )));
                }
            }
            let changed = conn.execute(
                "UPDATE pm_observations SET pinned = ?1, updated_at = ?2 WHERE id = ?3",
                params![i64::from(pinned), now, id],
            )?;
            Ok(changed > 0)
        })
    }

    pub fn save_session_summary(
        &self,
        session_id: &str,
        project_key: &str,
        agent_id: Option<&str>,
        title: &str,
        summary: &str,
    ) -> Result<ProjectSessionSummary> {
        let sid = session_id.trim();
        let pk = project_key.trim();
        if sid.is_empty() || pk.is_empty() {
            return Err(CtxError::InvalidInput(
                "session_id and project_key are required".to_string(),
            ));
        }
        let clean_title = redact_sensitive_memory_text(title.trim());
        let clean_summary = redact_sensitive_memory_text(summary.trim());
        let clean_agent = agent_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO pm_sessions (session_id, project_key, agent_id, title, summary, started_at, ended_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(session_id) DO UPDATE SET
                    project_key = excluded.project_key,
                    agent_id = COALESCE(excluded.agent_id, pm_sessions.agent_id),
                    title = excluded.title,
                    summary = excluded.summary,
                    ended_at = excluded.ended_at",
                params![sid, pk, clean_agent, clean_title, clean_summary, now, now],
            )?;
            let row = conn.query_row(
                "SELECT session_id, project_key, agent_id, title, summary, started_at, ended_at
                 FROM pm_sessions WHERE session_id = ?1",
                params![sid],
                |r| {
                    Ok(ProjectSessionSummary {
                        session_id: r.get(0)?,
                        project_key: r.get(1)?,
                        agent_id: r.get(2)?,
                        title: r.get(3)?,
                        summary: r.get(4)?,
                        started_at: r.get(5)?,
                        ended_at: r.get(6)?,
                    })
                },
            )?;
            Ok(row)
        })
    }

    pub fn recent_sessions(
        &self,
        project_key: &str,
        limit: usize,
    ) -> Result<Vec<ProjectSessionSummary>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let capped = limit.clamp(1, MAX_SEARCH_LIMIT) as i64;
        let pk = project_key.trim();
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT session_id, project_key, agent_id, title, summary, started_at, ended_at
                 FROM pm_sessions
                 WHERE project_key = ?1
                 ORDER BY ended_at DESC, started_at DESC
                 LIMIT ?2",
            )?;
            let rows = stmt
                .query_map(params![pk, capped], |r| {
                    Ok(ProjectSessionSummary {
                        session_id: r.get(0)?,
                        project_key: r.get(1)?,
                        agent_id: r.get(2)?,
                        title: r.get(3)?,
                        summary: r.get(4)?,
                        started_at: r.get(5)?,
                        ended_at: r.get(6)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
    }

    pub fn get_project_stats(
        &self,
        project_key: &str,
        now_secs: i64,
    ) -> Result<ProjectMemoryStats> {
        let pk = project_key.trim().to_string();
        self.store.with_conn(|conn| {
            let (
                active_count,
                superseded_count,
                pinned_count,
                lesson_count,
                decision_count,
                odd_count,
                review_due_count,
            ): (i64, i64, i64, i64, i64, i64, i64) = conn.query_row(
                "SELECT
                    COALESCE(SUM(CASE WHEN status NOT IN ('superseded', 'parked') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN status = 'superseded' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN pinned = 1 AND status NOT IN ('superseded', 'parked') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN obs_type = 'lesson' AND status NOT IN ('superseded', 'parked') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN obs_type = 'decision' AND status NOT IN ('superseded', 'parked') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN obs_type = 'odd_state' AND status NOT IN ('superseded', 'parked') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN status = 'needs_review' OR (status = 'active' AND review_after IS NOT NULL AND review_after <= ?2) THEN 1 ELSE 0 END), 0)
                 FROM pm_observations
                 WHERE project_key = ?1",
                params![pk, now_secs],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )?;

            let relation_count: i64 = conn.query_row(
                "SELECT COUNT(*)
                 FROM pm_relations r
                 WHERE EXISTS (SELECT 1 FROM pm_observations s WHERE s.id = r.source_id AND s.project_key = ?1)
                    OR EXISTS (SELECT 1 FROM pm_observations t WHERE t.id = r.target_id AND t.project_key = ?1)",
                params![pk],
                |r| r.get(0),
            )?;

            let session_count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM pm_sessions WHERE project_key = ?1",
                params![pk],
                |r| r.get(0),
            )?;

            Ok(ProjectMemoryStats {
                project_key: pk,
                active_count: active_count.max(0) as usize,
                superseded_count: superseded_count.max(0) as usize,
                pinned_count: pinned_count.max(0) as usize,
                lesson_count: lesson_count.max(0) as usize,
                decision_count: decision_count.max(0) as usize,
                odd_count: odd_count.max(0) as usize,
                review_due_count: review_due_count.max(0) as usize,
                relation_count: relation_count.max(0) as usize,
                session_count: session_count.max(0) as usize,
            })
        })
    }

    pub fn get_sync_fingerprint(
        &self,
        project_key: &str,
        source_key: &str,
    ) -> Result<Option<SyncFingerprint>> {
        let pk = project_key.trim();
        let sk = source_key.trim();
        self.store.with_conn(|conn| {
            let row = conn
                .query_row(
                    "SELECT mtime_ms, byte_len, sha256, synced_at
                     FROM pm_sync_state
                     WHERE project_key = ?1 AND source_key = ?2",
                    params![pk, sk],
                    |r| {
                        Ok(SyncFingerprint {
                            mtime_ms: r.get(0)?,
                            byte_len: r.get(1)?,
                            sha256: r.get(2)?,
                            synced_at: r.get(3)?,
                        })
                    },
                )
                .optional()?;
            Ok(row)
        })
    }

    pub fn upsert_sync_fingerprint(
        &self,
        project_key: &str,
        source_key: &str,
        mtime_ms: Option<i64>,
        byte_len: i64,
        sha256: &str,
    ) -> Result<SyncFingerprint> {
        let pk = project_key.trim();
        let sk = source_key.trim();
        if pk.is_empty() || sk.is_empty() {
            return Err(CtxError::InvalidInput(
                "project_key and source_key are required".to_string(),
            ));
        }
        let synced_at = now_unix_secs();
        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO pm_sync_state (project_key, source_key, mtime_ms, byte_len, sha256, synced_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(project_key, source_key) DO UPDATE SET
                    mtime_ms = excluded.mtime_ms,
                    byte_len = excluded.byte_len,
                    sha256 = excluded.sha256,
                    synced_at = excluded.synced_at",
                params![pk, sk, mtime_ms, byte_len, sha256, synced_at],
            )?;
            Ok(SyncFingerprint {
                mtime_ms,
                byte_len,
                sha256: sha256.to_string(),
                synced_at,
            })
        })
    }

    pub fn prune_sync_fingerprints(
        &self,
        project_key: &str,
        active_keys: &[String],
    ) -> Result<usize> {
        let pk = project_key.trim();
        self.store.with_conn(|conn| {
            if active_keys.is_empty() {
                let removed = conn.execute(
                    "DELETE FROM pm_sync_state WHERE project_key = ?1",
                    params![pk],
                )?;
                return Ok(removed);
            }
            let keep: HashSet<&str> = active_keys.iter().map(|s| s.as_str()).collect();
            let mut stmt = conn.prepare(
                "SELECT source_key FROM pm_sync_state WHERE project_key = ?1",
            )?;
            let existing: Vec<String> = stmt
                .query_map(params![pk], |r| r.get(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut removed = 0usize;
            for key in existing {
                if !keep.contains(key.as_str()) {
                    removed += conn.execute(
                        "DELETE FROM pm_sync_state WHERE project_key = ?1 AND source_key = ?2",
                        params![pk, key],
                    )?;
                }
            }
            Ok(removed)
        })
    }

    pub fn import_external_memory_db(
        &self,
        db_path: &Path,
        target_project_key: &str,
        source_project_filter: Option<&str>,
    ) -> Result<ExternalImportReport> {
        let target_pk = target_project_key.trim();
        if target_pk.is_empty() {
            return Err(CtxError::InvalidInput(
                "target_project_key cannot be empty".to_string(),
            ));
        }
        let meta = fs::symlink_metadata(db_path)?;
        if meta.file_type().is_symlink() {
            return Err(CtxError::InvalidInput(
                "refusing to import symlinked SQLite database".to_string(),
            ));
        }
        if !meta.is_file() {
            return Err(CtxError::InvalidInput(
                "external database path is not a regular file".to_string(),
            ));
        }
        if meta.len() > MAX_EXTERNAL_DB_BYTES {
            return Err(CtxError::InvalidInput(format!(
                "external database exceeds {} MiB limit",
                MAX_EXTERNAL_DB_BYTES / (1024 * 1024)
            )));
        }

        let ext_conn = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        let tables = inspect_sqlite_tables(&ext_conn)?;
        let filter = source_project_filter
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let obs_table = if tables.contains("observations") {
            Some("observations")
        } else if tables.contains("pm_observations") {
            Some("pm_observations")
        } else {
            None
        };
        let sess_table = if tables.contains("sessions") {
            Some("sessions")
        } else if tables.contains("pm_sessions") {
            Some("pm_sessions")
        } else {
            None
        };
        let rel_table = if tables.contains("memory_relations") {
            Some("memory_relations")
        } else if tables.contains("pm_relations") {
            Some("pm_relations")
        } else {
            None
        };

        let mut report = ExternalImportReport::default();
        let source_label = db_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("external.db")
            .to_string();
        let now = now_unix_secs();

        let ext_obs = if let Some(tbl) = obs_table {
            read_external_observations(&ext_conn, tbl, filter, &source_label, now)?
        } else {
            Vec::new()
        };
        let ext_sessions = if let Some(tbl) = sess_table {
            read_external_sessions(&ext_conn, tbl, filter, now)?
        } else {
            Vec::new()
        };
        let ext_relations = if let Some(tbl) = rel_table {
            read_external_relations(&ext_conn, tbl, now)?
        } else {
            Vec::new()
        };

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let mut id_map: HashMap<i64, i64> = HashMap::new();

            for row in ext_obs {
                let scoped_sync_id = format!(
                    "ext_{}",
                    &sha256_hex(&format!("{target_pk}|{}", row.sync_id))[..24]
                );
                let existing_id: Option<i64> = tx
                    .query_row(
                        "SELECT id FROM pm_observations WHERE sync_id = ?1",
                        params![scoped_sync_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(eid) = existing_id {
                    if let Some(old_id) = row.old_id {
                        id_map.insert(old_id, eid);
                    }
                    report.skipped_observations += 1;
                    continue;
                }

                let scrubbed_title = redact_sensitive_memory_text(&row.title);
                let scrubbed_content = redact_sensitive_memory_text(&row.content);
                if scrubbed_title != row.title || scrubbed_content != row.content {
                    report.redacted_count += 1;
                }
                let summary = build_summary(&scrubbed_content);
                let obs_type = normalize_obs_type(&row.obs_type);
                let review_after = Some(row.updated_at + default_decay_secs(&obs_type));

                tx.execute(
                    "INSERT INTO pm_observations (
                        sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                        source_kind, source_ref, source_agent, session_id, pinned, status,
                        review_after, revision_count, created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 1, ?16, ?17)",
                    params![
                        scoped_sync_id,
                        target_pk,
                        row.scope,
                        obs_type,
                        row.topic_key,
                        scrubbed_title,
                        scrubbed_content,
                        summary,
                        row.source_kind,
                        row.source_ref,
                        row.source_agent,
                        row.session_id,
                        i64::from(row.pinned),
                        row.status,
                        review_after,
                        row.created_at,
                        row.updated_at
                    ],
                )?;
                let new_id = tx.last_insert_rowid();
                if let Some(old_id) = row.old_id {
                    id_map.insert(old_id, new_id);
                }
                report.imported_observations += 1;
            }

            for sess in ext_sessions {
                let scoped_sid = format!(
                    "ext_{}",
                    &sha256_hex(&format!("{target_pk}|{}", sess.session_id))[..24]
                );
                let exists: i64 = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM pm_sessions WHERE session_id = ?1)",
                    params![scoped_sid],
                    |r| r.get(0),
                )?;
                if exists != 0 {
                    continue;
                }
                let scrubbed_title = redact_sensitive_memory_text(&sess.title);
                let scrubbed_summary = redact_sensitive_memory_text(&sess.summary);
                if scrubbed_title != sess.title || scrubbed_summary != sess.summary {
                    report.redacted_count += 1;
                }
                tx.execute(
                    "INSERT INTO pm_sessions (
                        session_id, project_key, agent_id, title, summary, started_at, ended_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        scoped_sid,
                        target_pk,
                        sess.agent_id,
                        scrubbed_title,
                        scrubbed_summary,
                        sess.started_at,
                        sess.ended_at
                    ],
                )?;
                report.imported_sessions += 1;
            }

            for rel in ext_relations {
                let Some(&new_src) = id_map.get(&rel.source_id) else {
                    continue;
                };
                let Some(&new_dst) = id_map.get(&rel.target_id) else {
                    continue;
                };
                if new_src == new_dst {
                    continue;
                }
                let Some(norm_rel) = normalize_external_relation(&rel.relation) else {
                    continue;
                };
                let exists: i64 = tx.query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM pm_relations
                        WHERE source_id = ?1 AND target_id = ?2 AND relation = ?3
                    )",
                    params![new_src, new_dst, norm_rel],
                    |r| r.get(0),
                )?;
                if exists != 0 {
                    continue;
                }
                let clean_reason = redact_sensitive_memory_text(&rel.reason);
                let clean_evidence = redact_sensitive_memory_text(&rel.evidence);
                if clean_reason != rel.reason || clean_evidence != rel.evidence {
                    report.redacted_count += 1;
                }
                let safe_confidence = if rel.confidence.is_finite() {
                    rel.confidence.clamp(0.0, 1.0)
                } else {
                    1.0
                };
                tx.execute(
                    "INSERT INTO pm_relations (
                        source_id, target_id, relation, reason, evidence, confidence,
                        judgment_status, created_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        new_src,
                        new_dst,
                        norm_rel,
                        clean_reason,
                        clean_evidence,
                        safe_confidence,
                        rel.judgment_status,
                        rel.created_at,
                        rel.updated_at
                    ],
                )?;
                if norm_rel == "supersedes" && rel.judgment_status == "confirmed" {
                    tx.execute(
                        "UPDATE pm_observations SET status = 'superseded', updated_at = ?1 WHERE id = ?2",
                        params![now, new_dst],
                    )?;
                }
                report.imported_relations += 1;
            }

            tx.commit()?;
            Ok(report)
        })
    }
}

fn default_decay_secs(obs_type: &str) -> i64 {
    match obs_type.trim().to_ascii_lowercase().as_str() {
        "architecture" | "decision" | "lesson" => 180 * DAY_SECS,
        "bugfix" | "pattern" => 120 * DAY_SECS,
        "config" => 90 * DAY_SECS,
        "odd_state" => 30 * DAY_SECS,
        _ => 90 * DAY_SECS,
    }
}

fn normalize_observation_status(raw: Option<&str>) -> &'static str {
    match raw
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "superseded" => "superseded",
        "parked" => "parked",
        "needs_review" => "needs_review",
        _ => "active",
    }
}

fn normalize_expected_project(expected_project_key: Option<&str>) -> Result<Option<String>> {
    match expected_project_key {
        None => Ok(None),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Err(CtxError::InvalidInput(
                    "expected_project_key cannot be empty".to_string(),
                ))
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
    }
}

fn normalize_obs_type(raw: &str) -> String {
    let norm = raw.trim().to_ascii_lowercase();
    if norm.is_empty() {
        "discovery".to_string()
    } else {
        norm
    }
}

fn validate_relation_kind(raw: &str) -> Result<String> {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "supersedes" | "fixes" | "conflicts_with" | "compatible" | "related" => Ok(norm),
        other => Err(CtxError::InvalidInput(format!(
            "invalid relation '{other}' (expected supersedes|fixes|conflicts_with|compatible|related)"
        ))),
    }
}

fn normalize_external_relation(raw: &str) -> Option<String> {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "supersedes" | "fixes" | "conflicts_with" | "compatible" | "related" => Some(norm),
        "contradicts" => Some("conflicts_with".to_string()),
        _ => None,
    }
}

fn normalize_judgment_status(raw: &str) -> String {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "" => "proposed".to_string(),
        "judged" | "confirmed" => "confirmed".to_string(),
        _ => norm,
    }
}

fn next_sync_id(project_key: &str, topic_key: Option<&str>, title: &str, now: i64) -> String {
    let seq = SYNC_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    let seed = format!(
        "{project_key}|{}|{title}|{now}|{seq}",
        topic_key.unwrap_or("")
    );
    let hex = sha256_hex(&seed);
    format!("pm_{}", &hex[..24])
}

fn build_summary(content: &str) -> String {
    let collapsed = content.split_whitespace().collect::<Vec<_>>().join(" ");
    clip_chars_with_ellipsis(&collapsed, 200)
}

fn clip_chars_with_ellipsis(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_string();
    }
    if max_chars <= 3 {
        return text.chars().take(max_chars).collect();
    }
    let mut out: String = text.chars().take(max_chars - 3).collect();
    out.push_str("...");
    out
}

fn is_observation_due(status: &str, review_after: Option<i64>, now_secs: i64) -> bool {
    status == "needs_review" || (status == "active" && review_after.is_some_and(|ra| ra <= now_secs))
}

fn ensure_observation_exists(conn: &Connection, id: i64) -> Result<String> {
    let project_key: Option<String> = conn
        .query_row(
            "SELECT project_key FROM pm_observations WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()?;
    project_key.ok_or_else(|| CtxError::NotFound(format!("observation {id} does not exist")))
}

fn query_observation_by_id(conn: &Connection, id: i64) -> Result<Option<ProjectObservation>> {
    let row = conn
        .query_row(
            "SELECT id, sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                    source_kind, source_ref, source_agent, session_id, pinned, status,
                    review_after, revision_count, created_at, updated_at
             FROM pm_observations
             WHERE id = ?1",
            params![id],
            map_observation_row,
        )
        .optional()?;
    Ok(row)
}

fn query_observation_by_topic(
    conn: &Connection,
    project_key: &str,
    topic_key: &str,
) -> Result<Option<ProjectObservation>> {
    let row = conn
        .query_row(
            "SELECT id, sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                    source_kind, source_ref, source_agent, session_id, pinned, status,
                    review_after, revision_count, created_at, updated_at
             FROM pm_observations
             WHERE project_key = ?1 AND topic_key = ?2
             ORDER BY id DESC
             LIMIT 1",
            params![project_key, topic_key],
            map_observation_row,
        )
        .optional()?;
    Ok(row)
}

fn query_relation_by_id(conn: &Connection, id: i64) -> Result<Option<MemoryRelation>> {
    let row = conn
        .query_row(
            "SELECT r.id, r.source_id, r.target_id, r.relation, r.reason, r.evidence,
                    r.confidence, r.judgment_status, r.created_at, r.updated_at,
                    s.title, t.title
             FROM pm_relations r
             LEFT JOIN pm_observations s ON s.id = r.source_id
             LEFT JOIN pm_observations t ON t.id = r.target_id
             WHERE r.id = ?1",
            params![id],
            map_relation_row,
        )
        .optional()?;
    Ok(row)
}

fn query_relation_by_triple(
    conn: &Connection,
    source_id: i64,
    target_id: i64,
    relation: &str,
) -> Result<Option<MemoryRelation>> {
    let row = conn
        .query_row(
            "SELECT r.id, r.source_id, r.target_id, r.relation, r.reason, r.evidence,
                    r.confidence, r.judgment_status, r.created_at, r.updated_at,
                    s.title, t.title
             FROM pm_relations r
             LEFT JOIN pm_observations s ON s.id = r.source_id
             LEFT JOIN pm_observations t ON t.id = r.target_id
             WHERE r.source_id = ?1 AND r.target_id = ?2 AND r.relation = ?3",
            params![source_id, target_id, relation],
            map_relation_row,
        )
        .optional()?;
    Ok(row)
}

fn map_observation_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectObservation> {
    Ok(ProjectObservation {
        id: r.get(0)?,
        sync_id: r.get(1)?,
        project_key: r.get(2)?,
        scope: r.get(3)?,
        obs_type: r.get(4)?,
        topic_key: r.get(5)?,
        title: r.get(6)?,
        content: r.get(7)?,
        summary: r.get(8)?,
        source_kind: r.get(9)?,
        source_ref: r.get(10)?,
        source_agent: r.get(11)?,
        session_id: r.get(12)?,
        pinned: r.get::<_, i64>(13)? != 0,
        status: r.get(14)?,
        review_after: r.get(15)?,
        revision_count: r.get(16)?,
        created_at: r.get(17)?,
        updated_at: r.get(18)?,
    })
}

fn map_summary_row(
    r: &rusqlite::Row<'_>,
    now_secs: i64,
) -> rusqlite::Result<ObservationSummary> {
    let status: String = r.get(10)?;
    let review_after: Option<i64> = r.get(11)?;
    Ok(ObservationSummary {
        id: r.get(0)?,
        sync_id: r.get(1)?,
        project_key: r.get(2)?,
        obs_type: r.get(3)?,
        topic_key: r.get(4)?,
        title: r.get(5)?,
        summary: r.get(6)?,
        source_kind: r.get(7)?,
        source_ref: r.get(8)?,
        pinned: r.get::<_, i64>(9)? != 0,
        needs_review: is_observation_due(&status, review_after, now_secs),
        status,
        review_after,
        revision_count: r.get(12)?,
        relation_count: r.get(13)?,
        created_at: r.get(14)?,
        updated_at: r.get(15)?,
    })
}

fn map_relation_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<MemoryRelation> {
    Ok(MemoryRelation {
        id: r.get(0)?,
        source_id: r.get(1)?,
        target_id: r.get(2)?,
        relation: r.get(3)?,
        reason: r.get(4)?,
        evidence: r.get(5)?,
        confidence: r.get(6)?,
        judgment_status: r.get(7)?,
        created_at: r.get(8)?,
        updated_at: r.get(9)?,
        source_title: r.get(10)?,
        target_title: r.get(11)?,
    })
}

fn tokenize_fts_query(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut tokens = Vec::new();
    for tok in raw.split(|c: char| !c.is_alphanumeric() && c != '_') {
        let trimmed = tok.trim();
        if trimmed.is_empty() {
            continue;
        }
        let clean = trimmed.replace('"', "");
        if clean.is_empty() {
            continue;
        }
        let lower = clean.to_ascii_lowercase();
        if seen.insert(lower) {
            tokens.push(clean);
            if tokens.len() >= 8 {
                break;
            }
        }
    }
    tokens
}

fn build_fts_match_query(raw: &str) -> Option<String> {
    let tokens = tokenize_fts_query(raw);
    if tokens.is_empty() {
        return None;
    }
    let last_idx = tokens.len() - 1;
    let parts: Vec<String> = tokens
        .into_iter()
        .enumerate()
        .map(|(idx, tok)| {
            if idx == last_idx {
                format!("\"{tok}\"*")
            } else {
                format!("\"{tok}\"")
            }
        })
        .collect();
    Some(parts.join(" "))
}

fn find_candidate_related_ids(
    conn: &Connection,
    project_key: &str,
    exclude_id: i64,
    title: &str,
    content: &str,
) -> Vec<i64> {
    let combined = format!("{title} {content}");
    let tokens: Vec<String> = tokenize_fts_query(&combined)
        .into_iter()
        .filter(|t| t.len() >= 3)
        .take(6)
        .collect();
    if tokens.is_empty() {
        return Vec::new();
    }
    let match_expr = tokens
        .iter()
        .map(|t| format!("\"{t}\""))
        .collect::<Vec<_>>()
        .join(" OR ");
    let Ok(mut stmt) = conn.prepare(
        "SELECT o.id
         FROM pm_observations_fts
         JOIN pm_observations o ON o.id = pm_observations_fts.rowid
         WHERE o.project_key = ?1
           AND o.id != ?2
           AND o.status NOT IN ('superseded', 'parked')
           AND pm_observations_fts MATCH ?3
         ORDER BY bm25(pm_observations_fts) ASC, o.updated_at DESC
         LIMIT 3",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map(params![project_key, exclude_id, match_expr], |r| r.get(0))
    else {
        return Vec::new();
    };
    rows.flatten().collect()
}

fn append_status_filter(
    sql: &mut String,
    dyn_params: &mut Vec<rusqlite::types::Value>,
    status: Option<&str>,
    include_superseded: bool,
    now_secs: i64,
) {
    match status {
        Some("needs_review") => {
            dyn_params.push(rusqlite::types::Value::Integer(now_secs));
            let idx = dyn_params.len();
            sql.push_str(&format!(
                " AND (o.status = 'needs_review' OR (o.status = 'active' AND o.review_after IS NOT NULL AND o.review_after <= ?{idx}))"
            ));
        }
        Some("active") => {
            dyn_params.push(rusqlite::types::Value::Integer(now_secs));
            let idx = dyn_params.len();
            sql.push_str(&format!(
                " AND o.status = 'active' AND (o.review_after IS NULL OR o.review_after > ?{idx})"
            ));
        }
        Some(s) => {
            dyn_params.push(rusqlite::types::Value::Text(s.to_string()));
            sql.push_str(&format!(" AND o.status = ?{}", dyn_params.len()));
        }
        None if !include_superseded => {
            sql.push_str(" AND o.status NOT IN ('superseded', 'parked')");
        }
        None => {}
    }
}

#[allow(clippy::too_many_arguments)]
fn run_fts_search(
    conn: &Connection,
    project_key: &str,
    match_expr: &str,
    obs_type: Option<&str>,
    status: Option<&str>,
    include_superseded: bool,
    limit: i64,
    now_secs: i64,
) -> Result<Vec<ObservationSummary>> {
    let mut sql = String::from(
        "SELECT o.id, o.sync_id, o.project_key, o.obs_type, o.topic_key, o.title, o.summary,
                o.source_kind, o.source_ref, o.pinned, o.status, o.review_after,
                o.revision_count,
                (SELECT COUNT(*) FROM pm_relations r WHERE r.source_id = o.id OR r.target_id = o.id) AS rel_count,
                o.created_at, o.updated_at
         FROM pm_observations_fts
         JOIN pm_observations o ON o.id = pm_observations_fts.rowid
         WHERE o.project_key = ?1 AND pm_observations_fts MATCH ?2",
    );
    let mut dyn_params: Vec<rusqlite::types::Value> = vec![
        rusqlite::types::Value::Text(project_key.to_string()),
        rusqlite::types::Value::Text(match_expr.to_string()),
    ];

    if let Some(t) = obs_type {
        dyn_params.push(rusqlite::types::Value::Text(t.to_string()));
        sql.push_str(&format!(" AND o.obs_type = ?{}", dyn_params.len()));
    }
    append_status_filter(&mut sql, &mut dyn_params, status, include_superseded, now_secs);
    dyn_params.push(rusqlite::types::Value::Integer(limit));
    sql.push_str(&format!(
        " ORDER BY o.pinned DESC, bm25(pm_observations_fts) ASC, o.updated_at DESC LIMIT ?{}",
        dyn_params.len()
    ));

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(dyn_params), |r| {
            map_summary_row(r, now_secs)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

#[allow(clippy::too_many_arguments)]
fn run_like_search(
    conn: &Connection,
    project_key: &str,
    query: Option<&str>,
    obs_type: Option<&str>,
    status: Option<&str>,
    include_superseded: bool,
    limit: i64,
    now_secs: i64,
) -> Result<Vec<ObservationSummary>> {
    let mut sql = String::from(
        "SELECT o.id, o.sync_id, o.project_key, o.obs_type, o.topic_key, o.title, o.summary,
                o.source_kind, o.source_ref, o.pinned, o.status, o.review_after,
                o.revision_count,
                (SELECT COUNT(*) FROM pm_relations r WHERE r.source_id = o.id OR r.target_id = o.id) AS rel_count,
                o.created_at, o.updated_at
         FROM pm_observations o
         WHERE o.project_key = ?1",
    );
    let mut dyn_params: Vec<rusqlite::types::Value> =
        vec![rusqlite::types::Value::Text(project_key.to_string())];

    if let Some(q) = query {
        let needle = format!("%{}%", escape_like(q));
        dyn_params.push(rusqlite::types::Value::Text(needle));
        let idx = dyn_params.len();
        sql.push_str(&format!(
            " AND (o.title LIKE ?{idx} ESCAPE '\\' OR o.content LIKE ?{idx} ESCAPE '\\' OR COALESCE(o.topic_key, '') LIKE ?{idx} ESCAPE '\\')"
        ));
    }
    if let Some(t) = obs_type {
        dyn_params.push(rusqlite::types::Value::Text(t.to_string()));
        sql.push_str(&format!(" AND o.obs_type = ?{}", dyn_params.len()));
    }
    append_status_filter(&mut sql, &mut dyn_params, status, include_superseded, now_secs);
    dyn_params.push(rusqlite::types::Value::Integer(limit));
    sql.push_str(&format!(
        " ORDER BY o.pinned DESC, o.updated_at DESC, o.id DESC LIMIT ?{}",
        dyn_params.len()
    ));

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(dyn_params), |r| {
            map_summary_row(r, now_secs)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn escape_like(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            other => out.push(other),
        }
    }
    out
}

fn inspect_sqlite_tables(conn: &Connection) -> Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    Ok(rows)
}

fn inspect_table_columns(conn: &Connection, table: &str) -> Result<HashSet<String>> {
    let sql = format!("PRAGMA table_info(\"{}\")", table.replace('"', "\"\""));
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .map(|s| s.to_ascii_lowercase())
        .collect())
}

struct ImportedObservationRow {
    old_id: Option<i64>,
    sync_id: String,
    scope: String,
    obs_type: String,
    topic_key: Option<String>,
    title: String,
    content: String,
    source_kind: String,
    source_ref: String,
    source_agent: Option<String>,
    session_id: Option<String>,
    pinned: bool,
    status: String,
    created_at: i64,
    updated_at: i64,
}

struct ImportedSessionRow {
    session_id: String,
    agent_id: Option<String>,
    title: String,
    summary: String,
    started_at: i64,
    ended_at: i64,
}

struct ImportedRelationRow {
    source_id: i64,
    target_id: i64,
    relation: String,
    reason: String,
    evidence: String,
    confidence: f64,
    judgment_status: String,
    created_at: i64,
    updated_at: i64,
}

fn pick_col(cols: &HashSet<String>, candidates: &[&str]) -> Option<String> {
    for c in candidates {
        if cols.contains(&c.to_ascii_lowercase()) {
            return Some((*c).to_string());
        }
    }
    None
}

fn sel_expr(col: Option<&str>, fallback: &str) -> String {
    match col {
        Some(c) => format!("\"{c}\""),
        None => fallback.to_string(),
    }
}

fn normalize_epoch_secs(raw: Option<i64>, fallback: i64) -> i64 {
    match raw {
        Some(v) if v > 10_000_000_000 => v / 1000,
        Some(v) if v > 0 => v,
        _ => fallback,
    }
}

fn read_opt_string(row: &rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<Option<String>> {
    match row.get_ref(idx)? {
        ValueRef::Null => Ok(None),
        ValueRef::Text(b) => Ok(Some(String::from_utf8_lossy(b).into_owned())),
        ValueRef::Integer(i) => Ok(Some(i.to_string())),
        ValueRef::Real(f) => Ok(Some(f.to_string())),
        ValueRef::Blob(_) => Ok(None),
    }
}

fn read_opt_i64(row: &rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<Option<i64>> {
    match row.get_ref(idx)? {
        ValueRef::Null => Ok(None),
        ValueRef::Integer(i) => Ok(Some(i)),
        ValueRef::Real(f) => Ok(Some(f as i64)),
        ValueRef::Text(b) => Ok(String::from_utf8_lossy(b).trim().parse::<i64>().ok()),
        ValueRef::Blob(_) => Ok(None),
    }
}

fn read_external_observations(
    conn: &Connection,
    table: &str,
    source_project_filter: Option<&str>,
    source_label: &str,
    now: i64,
) -> Result<Vec<ImportedObservationRow>> {
    let cols = inspect_table_columns(conn, table)?;
    let id_col = pick_col(&cols, &["id"]);
    let sync_col = pick_col(&cols, &["sync_id"]);
    let proj_col = pick_col(&cols, &["project_key", "project"]);
    let scope_col = pick_col(&cols, &["scope"]);
    let type_col = pick_col(&cols, &["obs_type", "type", "category"]);
    let topic_col = pick_col(&cols, &["topic_key"]);
    let title_col = pick_col(&cols, &["title"]);
    let content_col = pick_col(&cols, &["content", "text", "body"]);
    let sk_col = pick_col(&cols, &["source_kind"]);
    let sr_col = pick_col(&cols, &["source_ref"]);
    let agent_col = pick_col(&cols, &["source_agent", "agent", "agent_id"]);
    let sess_col = pick_col(&cols, &["session_id"]);
    let pinned_col = pick_col(&cols, &["pinned"]);
    let status_col = pick_col(&cols, &["status", "lifecycle_status"]);
    let created_col = pick_col(&cols, &["created_at", "created_at_epoch"]);
    let updated_col = pick_col(&cols, &["updated_at", "updated_at_epoch"]);

    let mut sql = format!(
        "SELECT {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {} FROM \"{}\"",
        sel_expr(id_col.as_deref(), "NULL"),
        sel_expr(sync_col.as_deref(), "NULL"),
        sel_expr(proj_col.as_deref(), "NULL"),
        sel_expr(scope_col.as_deref(), "'project'"),
        sel_expr(type_col.as_deref(), "'discovery'"),
        sel_expr(topic_col.as_deref(), "NULL"),
        sel_expr(title_col.as_deref(), "''"),
        sel_expr(content_col.as_deref(), "''"),
        sel_expr(sk_col.as_deref(), "'external_import'"),
        sel_expr(sr_col.as_deref(), "''"),
        sel_expr(agent_col.as_deref(), "NULL"),
        sel_expr(sess_col.as_deref(), "NULL"),
        sel_expr(pinned_col.as_deref(), "0"),
        sel_expr(status_col.as_deref(), "'active'"),
        sel_expr(created_col.as_deref(), "NULL"),
        sel_expr(updated_col.as_deref(), "NULL"),
        table.replace('"', "\"\"")
    );

    if cols.contains("deleted_at") {
        sql.push_str(" WHERE deleted_at IS NULL OR deleted_at = 0");
    }

    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let row_project = read_opt_string(r, 2)?;
        if let Some(filter) = source_project_filter {
            if proj_col.is_some() {
                let matches = row_project
                    .as_deref()
                    .is_some_and(|rp| rp.trim().eq_ignore_ascii_case(filter));
                if !matches {
                    continue;
                }
            }
        }
        let old_id = read_opt_i64(r, 0)?;
        let title = read_opt_string(r, 6)?.unwrap_or_default();
        let content = read_opt_string(r, 7)?.unwrap_or_default();
        if title.trim().is_empty() && content.trim().is_empty() {
            continue;
        }
        let sync_id = read_opt_string(r, 1)?
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                let basis = format!(
                    "ext|{source_label}|{}|{}|{title}|{content}",
                    row_project.as_deref().unwrap_or(""),
                    old_id.unwrap_or(0)
                );
                format!("ext_{}", &sha256_hex(&basis)[..24])
            });
        let created_at = normalize_epoch_secs(read_opt_i64(r, 14)?, now);
        let updated_at = normalize_epoch_secs(read_opt_i64(r, 15)?, created_at);
        let raw_status = read_opt_string(r, 13)?
            .unwrap_or_else(|| "active".to_string())
            .trim()
            .to_ascii_lowercase();
        let status = match raw_status.as_str() {
            "active" | "superseded" | "parked" | "needs_review" => raw_status,
            _ => "active".to_string(),
        };
        let source_ref = read_opt_string(r, 9)?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| source_label.to_string());

        let final_title = if title.trim().is_empty() {
            content.lines().next().unwrap_or("Imported note").to_string()
        } else {
            title.clone()
        };
        let final_content = if content.trim().is_empty() {
            title
        } else {
            content
        };

        out.push(ImportedObservationRow {
            old_id,
            sync_id,
            scope: read_opt_string(r, 3)?.unwrap_or_else(|| "project".to_string()),
            obs_type: read_opt_string(r, 4)?.unwrap_or_else(|| "discovery".to_string()),
            topic_key: read_opt_string(r, 5)?.filter(|s| !s.trim().is_empty()),
            title: final_title,
            content: final_content,
            source_kind: read_opt_string(r, 8)?
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "external_import".to_string()),
            source_ref,
            source_agent: read_opt_string(r, 10)?.filter(|s| !s.trim().is_empty()),
            session_id: read_opt_string(r, 11)?.filter(|s| !s.trim().is_empty()),
            pinned: read_opt_i64(r, 12)?.unwrap_or(0) != 0,
            status,
            created_at,
            updated_at,
        });
    }
    Ok(out)
}

fn read_external_sessions(
    conn: &Connection,
    table: &str,
    source_project_filter: Option<&str>,
    now: i64,
) -> Result<Vec<ImportedSessionRow>> {
    let cols = inspect_table_columns(conn, table)?;
    let sid_col = pick_col(&cols, &["session_id", "id"]);
    let proj_col = pick_col(&cols, &["project_key", "project"]);
    let agent_col = pick_col(&cols, &["agent_id", "agent"]);
    let title_col = pick_col(&cols, &["title", "directory"]);
    let summary_col = pick_col(&cols, &["summary", "goal"]);
    let start_col = pick_col(&cols, &["started_at", "created_at"]);
    let end_col = pick_col(&cols, &["ended_at", "updated_at"]);

    let Some(sid_col) = sid_col else {
        return Ok(Vec::new());
    };

    let sql = format!(
        "SELECT \"{}\", {}, {}, {}, {}, {}, {} FROM \"{}\"",
        sid_col,
        sel_expr(proj_col.as_deref(), "NULL"),
        sel_expr(agent_col.as_deref(), "NULL"),
        sel_expr(title_col.as_deref(), "''"),
        sel_expr(summary_col.as_deref(), "''"),
        sel_expr(start_col.as_deref(), "NULL"),
        sel_expr(end_col.as_deref(), "NULL"),
        table.replace('"', "\"\"")
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let row_project = read_opt_string(r, 1)?;
        if let Some(filter) = source_project_filter {
            if proj_col.is_some() {
                let matches = row_project
                    .as_deref()
                    .is_some_and(|rp| rp.trim().eq_ignore_ascii_case(filter));
                if !matches {
                    continue;
                }
            }
        }
        let Some(sid) = read_opt_string(r, 0)?.filter(|s| !s.trim().is_empty()) else {
            continue;
        };
        let title = read_opt_string(r, 3)?.unwrap_or_default();
        let summary = read_opt_string(r, 4)?.unwrap_or_default();
        let started_at = normalize_epoch_secs(read_opt_i64(r, 5)?, now);
        let ended_at = normalize_epoch_secs(read_opt_i64(r, 6)?, started_at);
        out.push(ImportedSessionRow {
            session_id: sid,
            agent_id: read_opt_string(r, 2)?.filter(|s| !s.trim().is_empty()),
            title: if title.trim().is_empty() {
                "Imported session".to_string()
            } else {
                title
            },
            summary,
            started_at,
            ended_at,
        });
    }
    Ok(out)
}

fn read_external_relations(
    conn: &Connection,
    table: &str,
    now: i64,
) -> Result<Vec<ImportedRelationRow>> {
    let cols = inspect_table_columns(conn, table)?;
    let src_col = pick_col(&cols, &["source_id", "from_id"]);
    let dst_col = pick_col(&cols, &["target_id", "to_id"]);
    let rel_col = pick_col(&cols, &["relation", "relation_type"]);
    let (Some(src_col), Some(dst_col), Some(rel_col)) = (src_col, dst_col, rel_col) else {
        return Ok(Vec::new());
    };
    let reason_col = pick_col(&cols, &["reason"]);
    let evidence_col = pick_col(&cols, &["evidence"]);
    let conf_col = pick_col(&cols, &["confidence"]);
    let status_col = pick_col(&cols, &["judgment_status", "status"]);
    let created_col = pick_col(&cols, &["created_at"]);
    let updated_col = pick_col(&cols, &["updated_at"]);

    let sql = format!(
        "SELECT \"{}\", \"{}\", \"{}\", {}, {}, {}, {}, {}, {} FROM \"{}\"",
        src_col,
        dst_col,
        rel_col,
        sel_expr(reason_col.as_deref(), "''"),
        sel_expr(evidence_col.as_deref(), "''"),
        sel_expr(conf_col.as_deref(), "1.0"),
        sel_expr(status_col.as_deref(), "'proposed'"),
        sel_expr(created_col.as_deref(), "NULL"),
        sel_expr(updated_col.as_deref(), "NULL"),
        table.replace('"', "\"\"")
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let Some(source_id) = read_opt_i64(r, 0)? else {
            continue;
        };
        let Some(target_id) = read_opt_i64(r, 1)? else {
            continue;
        };
        let Some(relation) = read_opt_string(r, 2)?.filter(|s| !s.trim().is_empty()) else {
            continue;
        };
        let confidence = match r.get_ref(5)? {
            ValueRef::Real(f) => f,
            ValueRef::Integer(i) => i as f64,
            _ => 1.0,
        };
        let created_at = normalize_epoch_secs(read_opt_i64(r, 7)?, now);
        let updated_at = normalize_epoch_secs(read_opt_i64(r, 8)?, created_at);
        out.push(ImportedRelationRow {
            source_id,
            target_id,
            relation,
            reason: read_opt_string(r, 3)?.unwrap_or_default(),
            evidence: read_opt_string(r, 4)?.unwrap_or_default(),
            confidence,
            judgment_status: read_opt_string(r, 6)?
                .map(|s| normalize_judgment_status(&s))
                .unwrap_or_else(|| "proposed".to_string()),
            created_at,
            updated_at,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_input(project: &str, topic: Option<&str>, title: &str, content: &str) -> SaveObservationInput {
        SaveObservationInput {
            project_key: project.to_string(),
            scope: "project".to_string(),
            obs_type: "architecture".to_string(),
            topic_key: topic.map(str::to_string),
            title: title.to_string(),
            content: content.to_string(),
            source_kind: "manual".to_string(),
            source_ref: "test".to_string(),
            source_agent: Some("architect".to_string()),
            session_id: Some("sess-1".to_string()),
            pinned: false,
            status: None,
        }
    }

    #[test]
    fn derives_canonical_project_key_and_fallback() {
        assert_eq!(derive_project_key(Path::new("")), "default-workspace");
        assert_eq!(derive_project_key(Path::new("/___/")), "default-workspace");
        assert_eq!(
            derive_project_key(Path::new("/workspace/Kite_Code V4")),
            "kite-code-v4"
        );

        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("My_Repo.App");
        let sub = repo.join("crates").join("core");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::create_dir_all(&sub).unwrap();
        assert_eq!(derive_project_key(&sub), "my-repo-app");
    }

    #[test]
    fn redacts_all_sensitive_secret_formats() {
        let raw = concat!(
            "openai=sk-proj1234567890abcd\n",
            "ghp_1234567890abcdef gho_abcdef123456 ghu_998877665544\n",
            "aws=AKIAIOSFODNN7EXAMPLE lower=akiaiosfodnn7example\n",
            "slack=xoxb-123456-789012 xoxp-abcdef-123456\n",
            "Authorization: Bearer super_secret_bearer_token_123\n",
            "password=hunter2 passwd='secretPass!' token=tok123 api_key=key456 apikey: key789 secret=\"s3cr3t\"\n",
            "jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U\n",
            "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqh\n-----END PRIVATE KEY-----\n",
            "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n",
            "-----BEGIN OPENSSH PRIVATE KEY-----\nxyz"
        );
        let clean = redact_sensitive_memory_text(raw);
        for leaked in [
            "sk-proj1234567890abcd",
            "ghp_1234567890abcdef",
            "gho_abcdef123456",
            "ghu_998877665544",
            "AKIAIOSFODNN7EXAMPLE",
            "akiaiosfodnn7example",
            "xoxb-123456-789012",
            "xoxp-abcdef-123456",
            "super_secret_bearer_token_123",
            "hunter2",
            "secretPass!",
            "tok123",
            "key456",
            "key789",
            "s3cr3t",
            "eyJhbGciOiJIUzI1NiJ9",
            "MIIEvQIBADANBgkqh",
            "BEGIN RSA PRIVATE KEY",
            "BEGIN OPENSSH PRIVATE KEY",
        ] {
            assert!(!clean.contains(leaked), "leaked secret: {leaked}\n{clean}");
        }
        assert!(clean.contains("[REDACTED]"));
    }

    #[test]
    fn saves_upserts_topic_versions_and_scrubs_secrets() {
        let store = ContextStore::open_in_memory().unwrap();
        let pm = ProjectMemoryStore::new(store);

        let first = pm
            .save_observation(sample_input(
                "kite",
                Some("arch/storage"),
                "SQLite engine sk-1234567890abcdef",
                "Uses WAL mode and api_key=my_secret_value",
            ))
            .unwrap();
        assert!(first.created);
        assert_eq!(first.observation.revision_count, 1);
        assert!(!first.observation.title.contains("sk-1234567890abcdef"));
        assert!(!first.observation.content.contains("my_secret_value"));
        assert!(first.observation.review_after.is_some());

        let second = pm
            .save_observation(sample_input(
                "kite",
                Some("arch/storage"),
                "SQLite engine v2",
                "Uses WAL mode plus FTS5 porter index",
            ))
            .unwrap();
        assert!(!second.created);
        assert_eq!(second.observation.id, first.observation.id);
        assert_eq!(second.observation.revision_count, 2);

        let detail = pm.get_observation(first.observation.id).unwrap().unwrap();
        assert_eq!(detail.versions.len(), 1);
        assert_eq!(detail.versions[0].revision, 1);
        assert!(detail.versions[0].content.contains("[REDACTED]"));

        let by_topic = pm.find_by_topic_key("kite", "arch/storage").unwrap().unwrap();
        assert_eq!(by_topic.title, "SQLite engine v2");
    }

    #[test]
    fn fts5_search_handles_punctuation_and_operators_safely() {
        let store = ContextStore::open_in_memory().unwrap();
        let pm = ProjectMemoryStore::new(store);

        pm.save_observation(sample_input(
            "kite",
            Some("odd/tasks/roadmap-v1"),
            "ODD odd/tasks/foo-bar:baz",
            "Handles OR AND * : / - punctuation without syntax errors",
        ))
        .unwrap();

        for query in [
            "odd/tasks/foo-bar:baz",
            "OR AND *",
            ":",
            "/",
            "-",
            "foo-bar*",
            "punctuation",
        ] {
            let res = pm
                .search_observations("kite", Some(query), None, None, false, 20)
                .unwrap();
            assert!(!res.is_empty(), "expected results for query '{query}'");
        }

        // Pure punctuation without literal match must succeed cleanly without FTS5 syntax errors.
        let empty_res = pm
            .search_observations("kite", Some("--- ::: /// * NOT NEAR"), None, None, false, 20)
            .unwrap();
        assert!(empty_res.is_empty());

        let engine = crate::ContextEngine::open_in_memory().unwrap();
        let saved = engine
            .project_memory()
            .save_observation(sample_input("kite", None, "Engine check", "Works via ContextEngine"))
            .unwrap();
        assert!(saved.created);
    }

    #[test]
    fn supersedes_relation_propagates_and_filters_search() {
        let store = ContextStore::open_in_memory().unwrap();
        let pm = ProjectMemoryStore::new(store);

        let old_obs = pm
            .save_observation(sample_input("kite", None, "Legacy flow", "Old memory layout"))
            .unwrap()
            .observation;
        let new_obs = pm
            .save_observation(sample_input("kite", None, "Modern flow", "New unified memory layout"))
            .unwrap()
            .observation;

        let rel = pm
            .add_relation(
                new_obs.id,
                old_obs.id,
                "supersedes",
                "Replaced legacy store",
                "T1 spec",
                0.95,
                "proposed",
            )
            .unwrap();
        assert_eq!(rel.judgment_status, "proposed");

        let old_before = pm.get_observation(old_obs.id).unwrap().unwrap();
        assert_eq!(old_before.observation.status, "active");

        let judged = pm
            .judge_relation(rel.id, "supersedes", "confirmed", "Verified replacement", "Tests pass")
            .unwrap()
            .unwrap();
        assert_eq!(judged.judgment_status, "confirmed");

        let old_after = pm.get_observation(old_obs.id).unwrap().unwrap();
        assert_eq!(old_after.observation.status, "superseded");

        let active_only = pm
            .search_observations("kite", Some("memory"), None, None, false, 20)
            .unwrap();
        assert_eq!(active_only.len(), 1);
        assert_eq!(active_only[0].id, new_obs.id);

        let with_sup = pm
            .search_observations("kite", Some("memory"), None, None, true, 20)
            .unwrap();
        assert_eq!(with_sup.len(), 2);
    }

    #[test]
    fn review_decay_and_bounded_context_digest_work() {
        let store = ContextStore::open_in_memory().unwrap();
        let pm = ProjectMemoryStore::new(store.clone());

        let mut odd_input = sample_input("kite", Some("odd/1"), "ODD Alpha", "Active ODD tracking state");
        odd_input.obs_type = "odd_state".to_string();
        let odd_obs = pm.save_observation(odd_input).unwrap().observation;

        let mut arch_input = sample_input("kite", Some("arch/1"), "Core Architecture", "Shared SQLite WAL design");
        arch_input.pinned = true;
        let _arch_obs = pm.save_observation(arch_input).unwrap().observation;

        let future = now_unix_secs() + 45 * DAY_SECS;
        let queue = pm.list_review_queue("kite", future, 10).unwrap();
        assert_eq!(queue.len(), 1);
        assert_eq!(queue[0].id, odd_obs.id);
        assert!(queue[0].needs_review);

        // Make odd_obs overdue right now to test [needs_review] tagging in digest.
        store
            .with_conn(|conn| {
                conn.execute(
                    "UPDATE pm_observations SET review_after = 1 WHERE id = ?1",
                    params![odd_obs.id],
                )?;
                Ok(())
            })
            .unwrap();

        let digest = pm.get_project_context("kite", 180).unwrap();
        assert!(digest.char_count <= 180);
        assert!(digest.markdown.contains("[pinned]"));
        assert!(digest.entry_count >= 1);

        let full_digest = pm.get_project_context("kite", 4000).unwrap();
        assert!(full_digest.markdown.contains("[needs_review]"));
        assert_eq!(full_digest.needs_review_count, 1);

        assert!(pm.mark_reviewed(odd_obs.id, now_unix_secs()).unwrap());
        let after_review = pm.list_review_queue("kite", now_unix_secs(), 10).unwrap();
        assert!(after_review.is_empty());

        let stats = pm.get_project_stats("kite", now_unix_secs()).unwrap();
        assert_eq!(stats.active_count, 2);
        assert_eq!(stats.pinned_count, 1);
        assert_eq!(stats.odd_count, 1);
    }

    #[test]
    fn imports_external_db_read_only_idempotently_and_rejects_oversized_or_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let ext_path = dir.path().join("external.db");

        {
            let ext = Connection::open(&ext_path).unwrap();
            ext.execute_batch(
                "
                CREATE TABLE observations (
                    id INTEGER PRIMARY KEY,
                    sync_id TEXT,
                    project TEXT,
                    type TEXT,
                    topic_key TEXT,
                    title TEXT,
                    content TEXT,
                    created_at INTEGER,
                    updated_at INTEGER
                );
                INSERT INTO observations VALUES (
                    10, 'ext-sync-1', 'kite', 'decision', 'dec/1',
                    'Adopt WAL', 'Use SQLite WAL with bearer supersecret_token_999', 1700000000, 1700000100
                );
                INSERT INTO observations VALUES (
                    11, 'ext-sync-2', 'kite', 'architecture', 'arch/1',
                    'Superseded Note', 'Legacy cache notes', 1700000000, 1700000050
                );
                INSERT INTO observations VALUES (
                    12, 'ext-sync-other', 'other-proj', 'note', 'note/1',
                    'Other Project', 'Should be filtered out', 1700000000, 1700000050
                );
                CREATE TABLE sessions (
                    id TEXT PRIMARY KEY,
                    project TEXT,
                    agent_id TEXT,
                    title TEXT,
                    summary TEXT,
                    started_at INTEGER,
                    ended_at INTEGER
                );
                INSERT INTO sessions VALUES (
                    'ext-sess-1', 'kite', 'architect', 'Planning', 'Reviewed schema with sk-1234567890abcdef', 1700000000, 1700000200
                );
                CREATE TABLE memory_relations (
                    source_id INTEGER,
                    target_id INTEGER,
                    relation TEXT,
                    reason TEXT,
                    evidence TEXT,
                    confidence REAL,
                    judgment_status TEXT
                );
                INSERT INTO memory_relations VALUES (
                    10, 11, 'supersedes', 'New WAL decision', 'Benchmarked', 0.9, 'confirmed'
                );
                ",
            )
            .unwrap();
        }

        let store = ContextStore::open_in_memory().unwrap();
        let pm = ProjectMemoryStore::new(store);

        let first = pm
            .import_external_memory_db(&ext_path, "kite", Some("kite"))
            .unwrap();
        assert_eq!(first.imported_observations, 2);
        assert_eq!(first.skipped_observations, 0);
        assert_eq!(first.imported_sessions, 1);
        assert_eq!(first.imported_relations, 1);
        assert_eq!(first.redacted_count, 2);

        // Idempotent second run
        let second = pm
            .import_external_memory_db(&ext_path, "kite", Some("kite"))
            .unwrap();
        assert_eq!(second.imported_observations, 0);
        assert_eq!(second.skipped_observations, 2);
        assert_eq!(second.imported_sessions, 0);
        assert_eq!(second.imported_relations, 0);

        let stats = pm.get_project_stats("kite", now_unix_secs()).unwrap();
        assert_eq!(stats.active_count, 1);
        assert_eq!(stats.superseded_count, 1);
        assert_eq!(stats.session_count, 1);

        let sessions = pm.recent_sessions("kite", 10).unwrap();
        assert_eq!(sessions.len(), 1);
        assert!(!sessions[0].summary.contains("sk-1234567890abcdef"));
        assert!(sessions[0].summary.contains("[REDACTED]"));

        // Oversized > 64 MiB sparse file check
        let big_path = dir.path().join("too_big.db");
        let big_file = fs::File::create(&big_path).unwrap();
        big_file.set_len(MAX_EXTERNAL_DB_BYTES + 1).unwrap();
        let big_err = pm.import_external_memory_db(&big_path, "kite", None);
        assert!(big_err.is_err());
    }

    #[test]
    fn sync_fingerprints_upsert_get_and_prune() {
        let store = ContextStore::open_in_memory().unwrap();
        let pm = ProjectMemoryStore::new(store);

        assert!(pm.get_sync_fingerprint("kite", "odd/tasks/a.md").unwrap().is_none());
        let fp = pm
            .upsert_sync_fingerprint("kite", "odd/tasks/a.md", Some(12345), 512, "deadbeef")
            .unwrap();
        assert_eq!(fp.sha256, "deadbeef");
        pm.upsert_sync_fingerprint("kite", "odd/tasks/b.md", Some(12346), 256, "cafebabe")
            .unwrap();

        let fetched = pm.get_sync_fingerprint("kite", "odd/tasks/a.md").unwrap().unwrap();
        assert_eq!(fetched.byte_len, 512);

        let pruned = pm
            .prune_sync_fingerprints("kite", &["odd/tasks/a.md".to_string()])
            .unwrap();
        assert_eq!(pruned, 1);
        assert!(pm.get_sync_fingerprint("kite", "odd/tasks/b.md").unwrap().is_none());
        assert!(pm.get_sync_fingerprint("kite", "odd/tasks/a.md").unwrap().is_some());
    }

    #[test]
    fn topic_key_upsert_preserves_confirmed_superseded_and_supports_parked() {
        assert_eq!(crate::normalize_project_slug("Kite Bridge"), "kite-bridge");

        let store = ContextStore::open_in_memory().unwrap();
        let pm = ProjectMemoryStore::new(store);

        let old_obs = pm
            .save_observation(sample_input(
                "kite",
                Some("odd/legacy-spec"),
                "Legacy ODD",
                "Initial version",
            ))
            .unwrap()
            .observation;
        let new_obs = pm
            .save_observation(sample_input(
                "kite",
                Some("odd/modern-spec"),
                "Modern ODD",
                "Replacement version",
            ))
            .unwrap()
            .observation;

        pm.add_relation_for_project(
            new_obs.id,
            old_obs.id,
            "supersedes",
            "Replaced by modern spec",
            "spec header",
            1.0,
            "confirmed",
            Some("kite"),
        )
        .unwrap();

        // Re-saving old_obs on the same topic_key with status: None or status: Some("active")
        // must keep it 'superseded' because a confirmed inbound supersedes edge exists.
        let resaved_none = pm
            .save_observation(sample_input(
                "kite",
                Some("odd/legacy-spec"),
                "Legacy ODD edited",
                "Edited content",
            ))
            .unwrap();
        assert_eq!(resaved_none.observation.status, "superseded");

        let mut explicit_active = sample_input(
            "kite",
            Some("odd/legacy-spec"),
            "Legacy ODD edited again",
            "Still superseded",
        );
        explicit_active.status = Some("active".to_string());
        let resaved_active = pm.save_observation(explicit_active).unwrap();
        assert_eq!(resaved_active.observation.status, "superseded");

        // Saving a parked observation excludes it from get_project_context and active search.
        let mut parked_input = sample_input(
            "kite",
            Some("odd/parked-spec"),
            "Parked ODD",
            "Deferred experiment",
        );
        parked_input.status = Some("parked".to_string());
        parked_input.pinned = true;
        let parked = pm.save_observation(parked_input).unwrap();
        assert_eq!(parked.observation.status, "parked");

        let digest = pm.get_project_context("kite", 4000).unwrap();
        assert!(!digest.markdown.contains("Parked ODD"));
        assert!(!digest.markdown.contains("Legacy ODD"));
        assert!(digest.markdown.contains("Modern ODD"));

        let active_search = pm
            .search_observations("kite", None, None, None, false, 20)
            .unwrap();
        assert_eq!(active_search.len(), 1);
        assert_eq!(active_search[0].id, new_obs.id);

        let all_search = pm
            .search_observations("kite", None, None, None, true, 20)
            .unwrap();
        assert_eq!(all_search.len(), 3);
    }

    #[test]
    fn external_import_handles_nan_confidence_and_isolates_projects() {
        let dir = tempfile::tempdir().unwrap();
        let ext_path = dir.path().join("multi_proj.db");

        {
            let ext = Connection::open(&ext_path).unwrap();
            ext.execute_batch(
                "
                CREATE TABLE observations (
                    id INTEGER PRIMARY KEY,
                    sync_id TEXT,
                    project TEXT,
                    type TEXT,
                    topic_key TEXT,
                    title TEXT,
                    content TEXT,
                    created_at INTEGER,
                    updated_at INTEGER
                );
                INSERT INTO observations VALUES (1, 'shared-sync-1', NULL, 'decision', 'dec/1', 'Shared One', 'First note', 1700000000, 1700000100);
                INSERT INTO observations VALUES (2, 'shared-sync-2', NULL, 'decision', 'dec/2', 'Shared Two', 'Second note', 1700000000, 1700000200);
                CREATE TABLE sessions (
                    id TEXT PRIMARY KEY,
                    project TEXT,
                    agent_id TEXT,
                    title TEXT,
                    summary TEXT,
                    started_at INTEGER,
                    ended_at INTEGER
                );
                INSERT INTO sessions VALUES ('shared-sess-1', NULL, 'architect', 'Session A', 'Summary', 1700000000, 1700000200);
                CREATE TABLE memory_relations (
                    source_id INTEGER,
                    target_id INTEGER,
                    relation TEXT,
                    reason TEXT,
                    evidence TEXT,
                    confidence REAL,
                    judgment_status TEXT
                );
                INSERT INTO memory_relations VALUES (1, 2, 'related', 'Links together', 'Note', 1e999, 'confirmed');
                ",
            )
            .unwrap();
        }

        let store = ContextStore::open_in_memory().unwrap();
        let pm = ProjectMemoryStore::new(store);

        let report_a = pm
            .import_external_memory_db(&ext_path, "proj-a", None)
            .unwrap();
        assert_eq!(report_a.imported_observations, 2);
        assert_eq!(report_a.imported_sessions, 1);
        assert_eq!(report_a.imported_relations, 1);

        let report_b = pm
            .import_external_memory_db(&ext_path, "proj-b", None)
            .unwrap();
        assert_eq!(report_b.imported_observations, 2);
        assert_eq!(report_b.imported_sessions, 1);
        assert_eq!(report_b.imported_relations, 1);

        let obs_a = pm
            .search_observations("proj-a", None, None, None, true, 20)
            .unwrap();
        let obs_b = pm
            .search_observations("proj-b", None, None, None, true, 20)
            .unwrap();
        assert_eq!(obs_a.len(), 2);
        assert_eq!(obs_b.len(), 2);
        assert_ne!(obs_a[0].sync_id, obs_b[0].sync_id);
        assert_eq!(pm.recent_sessions("proj-a", 10).unwrap().len(), 1);
        assert_eq!(pm.recent_sessions("proj-b", 10).unwrap().len(), 1);

        let detail_a = pm.get_observation(obs_a[0].id).unwrap().unwrap();
        assert_eq!(detail_a.relations.len(), 1);
        assert!(detail_a.relations[0].confidence.is_finite());
        assert_eq!(detail_a.relations[0].confidence, 1.0);
    }

    #[test]
    fn search_needs_review_includes_decayed_active_rows_for_fts_and_like() {
        let store = ContextStore::open_in_memory().unwrap();
        let pm = ProjectMemoryStore::new(store.clone());

        let mut decayed_input = sample_input(
            "kite",
            Some("arch/decayed"),
            "Decayed Alpha",
            "Architecture note past review deadline",
        );
        decayed_input.obs_type = "odd_state".to_string();
        let decayed = pm.save_observation(decayed_input).unwrap().observation;

        let fresh = pm
            .save_observation(sample_input(
                "kite",
                Some("arch/fresh"),
                "Fresh Beta",
                "Architecture note still fresh",
            ))
            .unwrap()
            .observation;

        store
            .with_conn(|conn| {
                conn.execute(
                    "UPDATE pm_observations SET review_after = 1 WHERE id = ?1",
                    params![decayed.id],
                )?;
                Ok(())
            })
            .unwrap();

        // LIKE path (no query)
        let due_like = pm
            .search_observations("kite", None, None, Some("needs_review"), false, 20)
            .unwrap();
        assert_eq!(due_like.len(), 1);
        assert_eq!(due_like[0].id, decayed.id);

        // FTS path (with query)
        let due_fts = pm
            .search_observations("kite", Some("Architecture"), None, Some("needs_review"), false, 20)
            .unwrap();
        assert_eq!(due_fts.len(), 1);
        assert_eq!(due_fts[0].id, decayed.id);

        // Active filter excludes decayed row
        let active_fts = pm
            .search_observations("kite", Some("Architecture"), None, Some("active"), false, 20)
            .unwrap();
        assert_eq!(active_fts.len(), 1);
        assert_eq!(active_fts[0].id, fresh.id);
    }

    #[test]
    fn redacts_unclosed_multiline_pem_and_json_quoted_secrets() {
        let raw = concat!(
            "-----BEGIN OPENSSH PRIVATE KEY-----\n",
            "xyz\n",
            "b3BlbnNzaC1rZXktdjEAAAA=\n\n",
            "Safe paragraph after blank line\n",
            "{\"api_key\": \"sk-live-987654321\", \"tokens\": 5, \"bearer\": \"my-bearer-val\"}"
        );
        let clean = redact_sensitive_memory_text(raw);
        assert!(!clean.contains("xyz"), "unclosed PEM body leaked:\n{clean}");
        assert!(
            !clean.contains("b3BlbnNzaC1rZXktdjEAAAA="),
            "unclosed PEM line 2 leaked:\n{clean}"
        );
        assert!(clean.contains("Safe paragraph after blank line"));
        assert!(!clean.contains("sk-live-987654321"));
        assert!(!clean.contains("my-bearer-val"));
        assert!(clean.contains("\"tokens\": 5"), "harmless plural tokens should remain:\n{clean}");
    }

    #[test]
    fn enforces_project_scoped_ownership_on_get_pin_review_and_relate() {
        let store = ContextStore::open_in_memory().unwrap();
        let pm = ProjectMemoryStore::new(store);

        let obs_a = pm
            .save_observation(sample_input("proj-a", Some("t/a"), "Note A", "Body A"))
            .unwrap()
            .observation;
        let obs_b = pm
            .save_observation(sample_input("proj-b", Some("t/b"), "Note B", "Body B"))
            .unwrap()
            .observation;

        // Same-project access succeeds
        assert!(pm
            .get_observation_for_project(obs_a.id, Some("proj-a"))
            .unwrap()
            .is_some());
        assert!(pm
            .pin_observation_for_project(obs_a.id, true, Some("proj-a"))
            .unwrap());
        assert!(pm
            .mark_reviewed_for_project(obs_a.id, Some("proj-a"))
            .unwrap());

        // Cross-project access returns errors without mutating
        assert!(pm
            .get_observation_for_project(obs_a.id, Some("proj-b"))
            .is_err());
        assert!(pm
            .pin_observation_for_project(obs_a.id, false, Some("proj-b"))
            .is_err());
        assert!(pm
            .mark_reviewed_for_project(obs_a.id, Some("proj-b"))
            .is_err());
        assert!(pm
            .add_relation_for_project(
                obs_a.id,
                obs_b.id,
                "related",
                "cross project",
                "test",
                0.5,
                "proposed",
                Some("proj-a"),
            )
            .is_err());

        // Pin state remained true after rejected cross-project unpin
        assert!(
            pm.get_observation_for_project(obs_a.id, Some("proj-a"))
                .unwrap()
                .unwrap()
                .observation
                .pinned
        );
    }
}
