use std::collections::HashSet;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use crate::error::{CtxError, Result};
use crate::store::now_unix_secs;

use super::relations::{map_relation_row, query_pending_judgments_for_obs};
use super::resolver::normalize_project_slug;
use super::sanitize::{
    build_fts_match_query, build_fts_match_query_with_mode, build_summary,
    clip_chars_with_ellipsis, compute_content_hash, default_decay_secs, escape_like,
    is_observation_due, next_relation_sync_id, next_sync_id, normalize_expected_project,
    normalize_obs_type, normalize_observation_status, normalize_scope, tokenize_fts_query,
    MAX_SEARCH_LIMIT,
};
use super::types::{
    default_scope, default_source_kind, ObservationSummary, ObservationVersion, ProjectContextDigest,
    ProjectInfo, ProjectMemoryStats, ProjectObservation, ProjectObservationDetail,
    SaveObservationExtInput, SaveObservationInput, SaveObservationOutcome,
    SaveObservationWithJudgmentsOutcome, SearchObservationsFilter, SyncFingerprint,
    UpdateObservationInput,
};
use super::{get_node_id, next_change_seq, ProjectMemoryStore};

const MAX_PROPOSED_JUDGMENTS_PER_SAVE: usize = 5;

impl ProjectMemoryStore {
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
                normalize_scope(&s)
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
        let content_scan =
            crate::memory_guard::scan_and_sanitize_memory_text(if raw_content.is_empty() {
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
        let content_hash = compute_content_hash(&title, &content);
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
            let origin_node = get_node_id(&tx)?;
            let seq = next_change_seq(&tx)?;

            let existing = if let Some(ref tk) = topic_key {
                query_observation_by_topic(&tx, &project_key, tk)?
            } else {
                None
            };

            let (obs_id, created) = if let Some(prev) = existing {
                tx.execute(
                    "INSERT INTO pm_observation_versions (observation_id, revision, title, content, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        prev.id,
                        prev.revision_count,
                        prev.title,
                        prev.content,
                        prev.updated_at
                    ],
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
                         review_after = ?12, revision_count = ?13, origin_node = ?14,
                         updated_seq = ?15, content_hash = ?16, deleted_at = NULL, updated_at = ?17
                     WHERE id = ?18",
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
                        origin_node,
                        seq,
                        content_hash,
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
                        review_after, revision_count, origin_node, updated_seq, content_hash,
                        deleted_at, created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 1, ?16, ?17, ?18, NULL, ?19, ?20)",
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
                        origin_node,
                        seq,
                        content_hash,
                        now,
                        now
                    ],
                )?;
                (tx.last_insert_rowid(), true)
            };

            let observation = query_observation_by_id(&tx, obs_id)?.ok_or_else(|| {
                CtxError::NotFound(format!("observation {obs_id} missing after save"))
            })?;
            let candidate_related_ids = find_candidate_related_ids(
                &tx,
                &project_key,
                obs_id,
                &title,
                &content,
                MAX_PROPOSED_JUDGMENTS_PER_SAVE,
            );
            persist_proposed_judgments(&tx, obs_id, &candidate_related_ids, now)?;
            tx.commit()?;

            Ok(SaveObservationOutcome {
                observation,
                created,
                candidate_related_ids,
            })
        })
    }

    /// Save an observation and return all proposed pending judgments created/present for it.
    pub fn save_observation_with_judgments(
        &self,
        input: SaveObservationInput,
    ) -> Result<SaveObservationWithJudgmentsOutcome> {
        let base_out = self.save_observation(input)?;
        let pending_judgments = self.list_pending_judgments_for_obs(base_out.observation.id)?;
        Ok(SaveObservationWithJudgmentsOutcome {
            observation: base_out.observation,
            created: base_out.created,
            candidate_related_ids: base_out.candidate_related_ids,
            judgment_required: !pending_judgments.is_empty(),
            pending_judgments,
        })
    }

    /// Extended save supporting verified `cwd` auto-creation, ambiguous recovery tokens,
    /// optional `capture_prompt`, and full pending judgment reporting.
    pub fn save_observation_ext(
        &self,
        mut input: SaveObservationExtInput,
    ) -> Result<SaveObservationWithJudgmentsOutcome> {
        let has_resolution_hint = input.cwd.as_deref().is_some_and(|s| !s.trim().is_empty())
            || input
                .recovery_token
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty());
        if has_resolution_hint || input.base.project_key.trim().is_empty() {
            let explicit = {
                let trimmed = input.base.project_key.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed)
                }
            };
            let cwd_path = input.cwd.as_deref().map(Path::new);
            let resolved_pk = self.resolve_write_project(
                cwd_path,
                explicit,
                input.project_choice_reason.as_deref(),
                input.recovery_token.as_deref(),
            )?;
            input.base.project_key = resolved_pk;
        }

        let pk = input.base.project_key.clone();
        let sess_id = input.base.session_id.clone();
        let capture_prompt = input.capture_prompt.take();

        let outcome = self.save_observation_with_judgments(input.base)?;

        if let Some(prompt_text) = capture_prompt.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let _ = self.save_prompt(&pk, sess_id.as_deref(), "user", prompt_text);
        }

        Ok(outcome)
    }

    /// Update an existing observation in place while archiving its previous revision into
    /// `pm_observation_versions`.
    pub fn update_observation(
        &self,
        input: UpdateObservationInput,
    ) -> Result<Option<ProjectObservation>> {
        let expected = normalize_expected_project(input.expected_project_key.as_deref())?;
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let Some(prev) = query_observation_by_id(&tx, input.id)? else {
                return Ok(None);
            };
            if let Some(ref exp) = expected {
                if prev.project_key != *exp {
                    return Err(CtxError::InvalidInput(format!(
                        "observation {} belongs to project '{}', not '{exp}'",
                        input.id, prev.project_key
                    )));
                }
            }

            let next_title = match input.title.as_deref().map(str::trim) {
                Some(raw) if !raw.is_empty() => {
                    let scan = crate::memory_guard::scan_and_sanitize_memory_text(raw);
                    if scan.blocked {
                        return Err(CtxError::InvalidInput(
                            "updated title rejected by security scan".to_string(),
                        ));
                    }
                    scan.sanitized_text
                }
                _ => prev.title.clone(),
            };
            let next_content = match input.content.as_deref().map(str::trim) {
                Some(raw) if !raw.is_empty() => {
                    let scan = crate::memory_guard::scan_and_sanitize_memory_text(raw);
                    if scan.blocked {
                        return Err(CtxError::InvalidInput(
                            "updated content rejected by security scan".to_string(),
                        ));
                    }
                    scan.sanitized_text
                }
                _ => prev.content.clone(),
            };
            let next_obs_type = input
                .obs_type
                .as_deref()
                .map(normalize_obs_type)
                .unwrap_or_else(|| prev.obs_type.clone());
            let next_scope = input
                .scope
                .as_deref()
                .map(normalize_scope)
                .unwrap_or_else(|| prev.scope.clone());
            let next_topic = match input.topic_key {
                Some(ref raw) => {
                    let t = raw.trim();
                    if t.is_empty() {
                        None
                    } else {
                        Some(t.to_string())
                    }
                }
                None => prev.topic_key.clone(),
            };
            let next_pinned = input.pinned.unwrap_or(prev.pinned);
            let has_confirmed_supersedes: bool = tx.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM pm_relations r
                    WHERE r.target_id = ?1 AND r.relation = 'supersedes' AND r.judgment_status = 'confirmed'
                )",
                params![prev.id],
                |r| r.get::<_, i64>(0),
            )? != 0;
            let next_status = if has_confirmed_supersedes {
                "superseded".to_string()
            } else if let Some(ref st) = input.status {
                normalize_observation_status(Some(st)).to_string()
            } else {
                prev.status.clone()
            };

            tx.execute(
                "INSERT INTO pm_observation_versions (observation_id, revision, title, content, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    prev.id,
                    prev.revision_count,
                    prev.title,
                    prev.content,
                    prev.updated_at
                ],
            )?;

            let summary = build_summary(&next_content);
            let content_hash = compute_content_hash(&next_title, &next_content);
            let origin_node = get_node_id(&tx)?;
            let seq = next_change_seq(&tx)?;
            let next_rev = prev.revision_count + 1;
            let review_after = Some(now + default_decay_secs(&next_obs_type));

            tx.execute(
                "UPDATE pm_observations
                 SET scope = ?1, obs_type = ?2, topic_key = ?3, title = ?4, content = ?5,
                     summary = ?6, pinned = ?7, status = ?8, review_after = ?9,
                     revision_count = ?10, origin_node = ?11, updated_seq = ?12,
                     content_hash = ?13, updated_at = ?14
                 WHERE id = ?15",
                params![
                    next_scope,
                    next_obs_type,
                    next_topic,
                    next_title,
                    next_content,
                    summary,
                    i64::from(next_pinned),
                    next_status,
                    review_after,
                    next_rev,
                    origin_node,
                    seq,
                    content_hash,
                    now,
                    prev.id
                ],
            )?;

            let updated = query_observation_by_id(&tx, prev.id)?;
            tx.commit()?;
            Ok(updated)
        })
    }

    /// Soft-delete an observation (`deleted_at = now`) and bump `updated_seq` for delta sync.
    pub fn soft_delete_observation(
        &self,
        id: i64,
        expected_project_key: Option<&str>,
    ) -> Result<bool> {
        let expected = normalize_expected_project(expected_project_key)?;
        let now = now_unix_secs();
        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let owner: Option<String> = tx
                .query_row(
                    "SELECT project_key FROM pm_observations WHERE id = ?1 AND deleted_at IS NULL",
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
            let seq = next_change_seq(&tx)?;
            let origin_node = get_node_id(&tx)?;
            let changed = tx.execute(
                "UPDATE pm_observations
                 SET deleted_at = ?1, updated_at = ?1, updated_seq = ?2, origin_node = ?3
                 WHERE id = ?4",
                params![now, seq, origin_node, id],
            )?;
            tx.commit()?;
            Ok(changed > 0)
        })
    }

    /// Suggest a stable `topic_key` for an observation, reusing an existing active topic key in
    /// `project_key` when there is a close title match, otherwise synthesizing `<prefix>/<slug>`.
    pub fn suggest_topic_key(
        &self,
        project_key: &str,
        obs_type: &str,
        title: &str,
    ) -> Result<String> {
        let pk = project_key.trim();
        let norm_type = normalize_obs_type(obs_type);
        let prefix = match norm_type.as_str() {
            "architecture" => "architecture",
            "decision" => "decision",
            "bugfix" => "bugfix",
            "lesson" => "lesson",
            "pattern" => "pattern",
            "config" => "config",
            "preference" => "preference",
            "odd_state" => "odd",
            other => other,
        };

        if !pk.is_empty() {
            if let Some(match_expr) = build_fts_match_query(title) {
                let existing: Option<String> = self.store.with_conn(|conn| {
                    let found = conn
                        .query_row(
                            "SELECT o.topic_key
                             FROM pm_observations_fts
                             JOIN pm_observations o ON o.id = pm_observations_fts.rowid
                             WHERE o.project_key = ?1
                               AND o.deleted_at IS NULL
                               AND o.status NOT IN ('superseded', 'parked')
                               AND o.topic_key IS NOT NULL
                               AND o.topic_key != ''
                               AND pm_observations_fts MATCH ?2
                             ORDER BY bm25(pm_observations_fts) ASC, o.updated_at DESC
                             LIMIT 1",
                            params![pk, match_expr],
                            |r| r.get(0),
                        )
                        .optional()?;
                    Ok(found)
                })?;
                if let Some(tk) = existing {
                    return Ok(tk);
                }
            }
        }

        let raw_slug = normalize_project_slug(title);
        let slug = if raw_slug == "default-workspace" {
            "general".to_string()
        } else {
            let clipped: String = raw_slug.chars().take(48).collect();
            clipped.trim_end_matches('-').to_string()
        };
        Ok(format!("{prefix}/{slug}"))
    }

    /// List all distinct projects across observations, sessions, and prompts with aggregate counts.
    pub fn list_projects(&self) -> Result<Vec<ProjectInfo>> {
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "WITH all_keys AS (
                    SELECT project_key FROM pm_observations WHERE deleted_at IS NULL
                    UNION
                    SELECT project_key FROM pm_sessions
                    UNION
                    SELECT project_key FROM pm_prompts
                )
                SELECT
                    k.project_key,
                    (SELECT COUNT(*) FROM pm_observations o WHERE o.project_key = k.project_key AND o.deleted_at IS NULL),
                    (SELECT COUNT(*) FROM pm_observations o WHERE o.project_key = k.project_key AND o.deleted_at IS NULL AND o.status NOT IN ('superseded', 'parked')),
                    (SELECT COUNT(*) FROM pm_observations o WHERE o.project_key = k.project_key AND o.deleted_at IS NULL AND o.pinned = 1 AND o.status NOT IN ('superseded', 'parked')),
                    (SELECT COUNT(*) FROM pm_sessions s WHERE s.project_key = k.project_key),
                    (SELECT COUNT(*) FROM pm_prompts p WHERE p.project_key = k.project_key),
                    MAX(
                        COALESCE((SELECT MAX(o.updated_at) FROM pm_observations o WHERE o.project_key = k.project_key AND o.deleted_at IS NULL), 0),
                        COALESCE((SELECT MAX(s.ended_at) FROM pm_sessions s WHERE s.project_key = k.project_key), 0),
                        COALESCE((SELECT MAX(p.created_at) FROM pm_prompts p WHERE p.project_key = k.project_key), 0)
                    ) AS last_updated_at
                FROM all_keys k
                ORDER BY last_updated_at DESC, k.project_key ASC",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(ProjectInfo {
                        project_key: r.get(0)?,
                        observation_count: r.get::<_, i64>(1)?.max(0) as usize,
                        active_count: r.get::<_, i64>(2)?.max(0) as usize,
                        pinned_count: r.get::<_, i64>(3)?.max(0) as usize,
                        session_count: r.get::<_, i64>(4)?.max(0) as usize,
                        prompt_count: r.get::<_, i64>(5)?.max(0) as usize,
                        last_updated_at: r.get(6)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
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
        self.search_observations_filtered(SearchObservationsFilter {
            project_key: Some(project_key.to_string()),
            all_projects: false,
            query: query.map(str::to_string),
            scope: None,
            obs_type: obs_type.map(str::to_string),
            status: status.map(str::to_string),
            match_mode: "all".to_string(),
            include_superseded,
            limit,
        })
    }

    /// Flexible search supporting `all_projects`, `scope` (`project|personal|global`),
    /// `match_mode` (`all|any`), `obs_type`, `status`, `include_superseded`, and `limit`.
    /// Always excludes soft-deleted observations (`deleted_at IS NOT NULL`).
    pub fn search_observations_filtered(
        &self,
        filter: SearchObservationsFilter,
    ) -> Result<Vec<ObservationSummary>> {
        if filter.limit == 0 {
            return Ok(Vec::new());
        }
        let capped_limit = filter.limit.clamp(1, MAX_SEARCH_LIMIT) as i64;
        let norm_project = filter
            .project_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let norm_scope = filter
            .scope
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(normalize_scope);
        let norm_type = filter
            .obs_type
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase);
        let norm_status = filter
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase);
        let match_mode = if filter.match_mode.trim().eq_ignore_ascii_case("any") {
            "any"
        } else {
            "all"
        };
        let trimmed_query = filter
            .query
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            if let Some(q) = trimmed_query {
                if let Some(match_expr) = build_fts_match_query_with_mode(q, match_mode) {
                    if let Ok(rows) = run_fts_search_filtered(
                        conn,
                        norm_project.as_deref(),
                        filter.all_projects,
                        norm_scope.as_deref(),
                        &match_expr,
                        norm_type.as_deref(),
                        norm_status.as_deref(),
                        filter.include_superseded,
                        capped_limit,
                        now,
                    ) {
                        if !rows.is_empty() {
                            return Ok(rows);
                        }
                    }
                }
                return run_like_search_filtered(
                    conn,
                    norm_project.as_deref(),
                    filter.all_projects,
                    norm_scope.as_deref(),
                    Some(q),
                    match_mode,
                    norm_type.as_deref(),
                    norm_status.as_deref(),
                    filter.include_superseded,
                    capped_limit,
                    now,
                );
            }

            run_like_search_filtered(
                conn,
                norm_project.as_deref(),
                filter.all_projects,
                norm_scope.as_deref(),
                None,
                match_mode,
                norm_type.as_deref(),
                norm_status.as_deref(),
                filter.include_superseded,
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
        self.get_unified_context_digest(project_key, false, max_chars)
    }

    /// Bounded context digest for `project_key`, optionally merging `scope = 'personal'`
    /// preferences/rules into the digest while strictly honoring `max_chars`.
    pub fn get_unified_context_digest(
        &self,
        project_key: &str,
        include_personal: bool,
        max_chars: usize,
    ) -> Result<ProjectContextDigest> {
        let pk = project_key.trim().to_string();
        if max_chars == 0 || (pk.is_empty() && !include_personal) {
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
            let mut items: Vec<ProjectObservation> = Vec::new();
            if include_personal {
                let mut stmt = conn.prepare(
                    "SELECT id, sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                            source_kind, source_ref, source_agent, session_id, pinned, status,
                            review_after, revision_count, created_at, updated_at
                     FROM pm_observations
                     WHERE deleted_at IS NULL
                       AND status NOT IN ('superseded', 'parked')
                       AND (project_key = ?1 OR scope = 'personal')
                     ORDER BY
                        pinned DESC,
                        CASE WHEN scope = 'personal' THEN 0 ELSE 1 END ASC,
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
                let mapped = stmt
                    .query_map(params![pk], map_observation_row)?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                items.extend(mapped);
            } else {
                let mut stmt = conn.prepare(
                    "SELECT id, sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                            source_kind, source_ref, source_agent, session_id, pinned, status,
                            review_after, revision_count, created_at, updated_at
                     FROM pm_observations
                     WHERE project_key = ?1
                       AND deleted_at IS NULL
                       AND status NOT IN ('superseded', 'parked')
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
                let mapped = stmt
                    .query_map(params![pk], map_observation_row)?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                items.extend(mapped);
            }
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
            if include_personal && obs.scope == "personal" {
                tags.push("[personal]");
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
                     WHERE project_key = ?1
                       AND deleted_at IS NULL
                       AND status NOT IN ('superseded', 'parked')",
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
                   AND deleted_at IS NULL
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
            let sep_chars = 1usize;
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
                   AND o.deleted_at IS NULL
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
            let tx = conn.transaction()?;
            let row: Option<(String, String)> = tx
                .query_row(
                    "SELECT project_key, obs_type FROM pm_observations WHERE id = ?1 AND deleted_at IS NULL",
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
            let seq = next_change_seq(&tx)?;
            let changed = tx.execute(
                "UPDATE pm_observations
                 SET status = CASE WHEN status = 'needs_review' THEN 'active' ELSE status END,
                     review_after = ?1,
                     updated_seq = ?2,
                     updated_at = ?3
                 WHERE id = ?4",
                params![next_review, seq, now_secs, id],
            )?;
            tx.commit()?;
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
            let tx = conn.transaction()?;
            let owner: Option<String> = tx
                .query_row(
                    "SELECT project_key FROM pm_observations WHERE id = ?1 AND deleted_at IS NULL",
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
            let seq = next_change_seq(&tx)?;
            let changed = tx.execute(
                "UPDATE pm_observations SET pinned = ?1, updated_seq = ?2, updated_at = ?3 WHERE id = ?4",
                params![i64::from(pinned), seq, now, id],
            )?;
            tx.commit()?;
            Ok(changed > 0)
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
                    COALESCE(SUM(CASE WHEN deleted_at IS NULL AND status NOT IN ('superseded', 'parked') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN status = 'superseded' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN deleted_at IS NULL AND pinned = 1 AND status NOT IN ('superseded', 'parked') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN deleted_at IS NULL AND obs_type = 'lesson' AND status NOT IN ('superseded', 'parked') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN deleted_at IS NULL AND obs_type = 'decision' AND status NOT IN ('superseded', 'parked') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN deleted_at IS NULL AND obs_type = 'odd_state' AND status NOT IN ('superseded', 'parked') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN deleted_at IS NULL AND (status = 'needs_review' OR (status = 'active' AND review_after IS NOT NULL AND review_after <= ?2)) THEN 1 ELSE 0 END), 0)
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
            let mut stmt =
                conn.prepare("SELECT source_key FROM pm_sync_state WHERE project_key = ?1")?;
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

    pub fn list_pending_judgments_for_obs(
        &self,
        obs_id: i64,
    ) -> Result<Vec<super::types::PendingJudgment>> {
        self.store
            .with_conn(|conn| query_pending_judgments_for_obs(conn, obs_id))
    }
}

pub(crate) fn ensure_observation_exists(conn: &Connection, id: i64) -> Result<String> {
    let project_key: Option<String> = conn
        .query_row(
            "SELECT project_key FROM pm_observations WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |r| r.get(0),
        )
        .optional()?;
    project_key.ok_or_else(|| CtxError::NotFound(format!("observation {id} does not exist")))
}

pub(crate) fn query_observation_by_id(
    conn: &Connection,
    id: i64,
) -> Result<Option<ProjectObservation>> {
    let row = conn
        .query_row(
            "SELECT id, sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                    source_kind, source_ref, source_agent, session_id, pinned, status,
                    review_after, revision_count, created_at, updated_at
             FROM pm_observations
             WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            map_observation_row,
        )
        .optional()?;
    Ok(row)
}

pub(crate) fn query_observation_by_topic(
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
             WHERE project_key = ?1 AND topic_key = ?2 AND deleted_at IS NULL
             ORDER BY id DESC
             LIMIT 1",
            params![project_key, topic_key],
            map_observation_row,
        )
        .optional()?;
    Ok(row)
}

pub(crate) fn map_observation_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectObservation> {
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

pub(crate) fn map_summary_row(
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

fn find_candidate_related_ids(
    conn: &Connection,
    project_key: &str,
    exclude_id: i64,
    title: &str,
    content: &str,
    limit: usize,
) -> Vec<i64> {
    if limit == 0 {
        return Vec::new();
    }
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
           AND o.deleted_at IS NULL
           AND o.status NOT IN ('superseded', 'parked')
           AND pm_observations_fts MATCH ?3
           AND NOT EXISTS (
               SELECT 1 FROM pm_relations r
               WHERE ((r.source_id = ?2 AND r.target_id = o.id)
                   OR (r.source_id = o.id AND r.target_id = ?2))
                 AND r.judgment_status = 'confirmed'
           )
         ORDER BY bm25(pm_observations_fts) ASC, o.updated_at DESC
         LIMIT ?4",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map(
        params![project_key, exclude_id, match_expr, limit as i64],
        |r| r.get(0),
    ) else {
        return Vec::new();
    };
    rows.flatten().collect()
}

fn persist_proposed_judgments(
    conn: &Connection,
    source_id: i64,
    candidate_ids: &[i64],
    now: i64,
) -> Result<()> {
    for &target_id in candidate_ids.iter().take(MAX_PROPOSED_JUDGMENTS_PER_SAVE) {
        if target_id == source_id {
            continue;
        }
        let already_related: i64 = conn.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM pm_relations
                WHERE (source_id = ?1 AND target_id = ?2)
                   OR (source_id = ?2 AND target_id = ?1)
            )",
            params![source_id, target_id],
            |r| r.get(0),
        )?;
        if already_related != 0 {
            continue;
        }
        let sync_id = next_relation_sync_id(source_id, target_id, "related", now);
        let seq = next_change_seq(conn)?;
        conn.execute(
            "INSERT OR IGNORE INTO pm_relations (
                source_id, target_id, relation, reason, evidence, confidence,
                judgment_status, sync_id, marked_by_actor, model_provenance,
                updated_seq, created_at, updated_at
             ) VALUES (?1, ?2, 'related', 'Auto-detected candidate overlap on save', 'fts5_bm25', 0.6,
                       'proposed', ?3, 'system', NULL, ?4, ?5, ?5)",
            params![source_id, target_id, sync_id, seq, now],
        )?;
    }
    Ok(())
}

pub(crate) fn append_status_filter(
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

fn append_project_and_scope_filters(
    sql: &mut String,
    dyn_params: &mut Vec<rusqlite::types::Value>,
    project_key: Option<&str>,
    all_projects: bool,
    scope: Option<&str>,
) {
    if let Some(sc) = scope {
        dyn_params.push(rusqlite::types::Value::Text(sc.to_string()));
        sql.push_str(&format!(" AND o.scope = ?{}", dyn_params.len()));
        if !all_projects {
            if let Some(pk) = project_key {
                if sc == "personal" {
                    dyn_params.push(rusqlite::types::Value::Text(pk.to_string()));
                    let idx = dyn_params.len();
                    sql.push_str(&format!(
                        " AND (o.project_key = ?{idx} OR o.project_key = 'personal')"
                    ));
                } else {
                    dyn_params.push(rusqlite::types::Value::Text(pk.to_string()));
                    sql.push_str(&format!(" AND o.project_key = ?{}", dyn_params.len()));
                }
            }
        }
    } else if !all_projects {
        if let Some(pk) = project_key {
            dyn_params.push(rusqlite::types::Value::Text(pk.to_string()));
            sql.push_str(&format!(" AND o.project_key = ?{}", dyn_params.len()));
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_fts_search_filtered(
    conn: &Connection,
    project_key: Option<&str>,
    all_projects: bool,
    scope: Option<&str>,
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
         WHERE o.deleted_at IS NULL AND pm_observations_fts MATCH ?1",
    );
    let mut dyn_params: Vec<rusqlite::types::Value> =
        vec![rusqlite::types::Value::Text(match_expr.to_string())];

    append_project_and_scope_filters(&mut sql, &mut dyn_params, project_key, all_projects, scope);
    if let Some(t) = obs_type {
        dyn_params.push(rusqlite::types::Value::Text(t.to_string()));
        sql.push_str(&format!(" AND o.obs_type = ?{}", dyn_params.len()));
    }
    append_status_filter(
        &mut sql,
        &mut dyn_params,
        status,
        include_superseded,
        now_secs,
    );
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
fn run_like_search_filtered(
    conn: &Connection,
    project_key: Option<&str>,
    all_projects: bool,
    scope: Option<&str>,
    query: Option<&str>,
    match_mode: &str,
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
         WHERE o.deleted_at IS NULL",
    );
    let mut dyn_params: Vec<rusqlite::types::Value> = Vec::new();

    append_project_and_scope_filters(&mut sql, &mut dyn_params, project_key, all_projects, scope);

    if let Some(q) = query {
        if match_mode == "any" {
            let tokens = tokenize_fts_query(q);
            if tokens.len() > 1 {
                let mut clauses = Vec::new();
                for tok in tokens {
                    let needle = format!("%{}%", escape_like(&tok));
                    dyn_params.push(rusqlite::types::Value::Text(needle));
                    let idx = dyn_params.len();
                    clauses.push(format!(
                        "(o.title LIKE ?{idx} ESCAPE '\\' OR o.content LIKE ?{idx} ESCAPE '\\' OR COALESCE(o.topic_key, '') LIKE ?{idx} ESCAPE '\\')"
                    ));
                }
                sql.push_str(&format!(" AND ({})", clauses.join(" OR ")));
            } else {
                let needle = format!("%{}%", escape_like(q));
                dyn_params.push(rusqlite::types::Value::Text(needle));
                let idx = dyn_params.len();
                sql.push_str(&format!(
                    " AND (o.title LIKE ?{idx} ESCAPE '\\' OR o.content LIKE ?{idx} ESCAPE '\\' OR COALESCE(o.topic_key, '') LIKE ?{idx} ESCAPE '\\')"
                ));
            }
        } else {
            let needle = format!("%{}%", escape_like(q));
            dyn_params.push(rusqlite::types::Value::Text(needle));
            let idx = dyn_params.len();
            sql.push_str(&format!(
                " AND (o.title LIKE ?{idx} ESCAPE '\\' OR o.content LIKE ?{idx} ESCAPE '\\' OR COALESCE(o.topic_key, '') LIKE ?{idx} ESCAPE '\\')"
            ));
        }
    }
    if let Some(t) = obs_type {
        dyn_params.push(rusqlite::types::Value::Text(t.to_string()));
        sql.push_str(&format!(" AND o.obs_type = ?{}", dyn_params.len()));
    }
    append_status_filter(
        &mut sql,
        &mut dyn_params,
        status,
        include_superseded,
        now_secs,
    );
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
