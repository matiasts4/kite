use rusqlite::{params, Connection, OptionalExtension};

use crate::error::{CtxError, Result};
use crate::store::now_unix_secs;

use super::observations::ensure_observation_exists;
use super::sanitize::{
    next_relation_sync_id, normalize_expected_project, normalize_judgment_status,
    redact_sensitive_memory_text, validate_relation_kind, MAX_SEARCH_LIMIT,
};
use super::types::{
    CompareObservationsInput, CompareResult, JudgeRelationInput, JudgmentResult, MemoryRelation,
    PendingJudgment,
};
use super::{next_change_seq, ProjectMemoryStore};

impl ProjectMemoryStore {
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

            if norm_status == "confirmed" {
                tx.execute(
                    "DELETE FROM pm_relations
                     WHERE judgment_status = 'proposed'
                       AND ((source_id = ?1 AND target_id = ?2) OR (source_id = ?2 AND target_id = ?1))
                       AND relation != ?3",
                    params![source_id, target_id, norm_rel],
                )?;
            }

            let sync_id = next_relation_sync_id(source_id, target_id, &norm_rel, now);
            let seq = next_change_seq(&tx)?;
            tx.execute(
                "INSERT INTO pm_relations (
                    source_id, target_id, relation, reason, evidence, confidence,
                    judgment_status, sync_id, marked_by_actor, updated_seq, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'agent', ?9, ?10, ?11)
                 ON CONFLICT(source_id, target_id, relation) DO UPDATE SET
                    reason = excluded.reason,
                    evidence = excluded.evidence,
                    confidence = excluded.confidence,
                    judgment_status = excluded.judgment_status,
                    marked_by_actor = excluded.marked_by_actor,
                    sync_id = COALESCE(pm_relations.sync_id, excluded.sync_id),
                    updated_seq = excluded.updated_seq,
                    updated_at = excluded.updated_at",
                params![
                    source_id,
                    target_id,
                    norm_rel,
                    clean_reason,
                    clean_evidence,
                    clamped_conf,
                    norm_status,
                    sync_id,
                    seq,
                    now,
                    now
                ],
            )?;

            if norm_rel == "supersedes" && norm_status == "confirmed" {
                let target_seq = next_change_seq(&tx)?;
                tx.execute(
                    "UPDATE pm_observations SET status = 'superseded', updated_seq = ?1, updated_at = ?2 WHERE id = ?3",
                    params![target_seq, now, target_id],
                )?;
            }

            let rel = query_relation_by_triple(&tx, source_id, target_id, &norm_rel)?
                .ok_or_else(|| CtxError::NotFound("relation missing after upsert".to_string()))?;
            tx.commit()?;
            Ok(rel)
        })
    }

    /// Backwards-compatible relation judgment by numeric `relation_id`.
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
            if prev.source_id == prev.target_id && norm_rel == "supersedes" {
                return Err(CtxError::InvalidInput(
                    "cannot mark a self-conflict relation as supersedes; judge as compatible, conflicts_with, or not_conflict"
                        .to_string(),
                ));
            }
            let was_confirmed_supersedes =
                prev.relation == "supersedes" && prev.judgment_status == "confirmed";

            let seq = next_change_seq(&tx)?;
            let effective_id = update_relation_handling_unique(
                &tx,
                relation_id,
                prev.source_id,
                prev.target_id,
                &norm_rel,
                &norm_status,
                &clean_reason,
                &clean_evidence,
                None,
                Some("agent"),
                None,
                seq,
                now,
            )?;

            if prev.source_id != prev.target_id {
                apply_supersedes_propagation(
                    &tx,
                    prev.target_id,
                    was_confirmed_supersedes,
                    norm_rel == "supersedes" && norm_status == "confirmed",
                    now,
                )?;
            }

            if norm_status == "confirmed" {
                tx.execute(
                    "DELETE FROM pm_relations
                     WHERE judgment_status = 'proposed'
                       AND id != ?1
                       AND ((source_id = ?2 AND target_id = ?3) OR (source_id = ?3 AND target_id = ?2))",
                    params![effective_id, prev.source_id, prev.target_id],
                )?;
            }

            let updated = query_relation_by_id(&tx, effective_id)?;
            tx.commit()?;
            Ok(updated)
        })
    }

    /// Judge a pending relation by either numeric ID or `rel-<16-hex>` `sync_id`.
    /// Supports `related | compatible | scoped | conflicts_with | supersedes | not_conflict | fixes`.
    pub fn judge_pending_relation(&self, input: JudgeRelationInput) -> Result<JudgmentResult> {
        let jid = input.judgment_id.trim();
        if jid.is_empty() {
            return Err(CtxError::InvalidInput(
                "judgment_id cannot be empty".to_string(),
            ));
        }
        let norm_rel = validate_relation_kind(&input.relation)?;
        let clean_reason = redact_sensitive_memory_text(input.reason.trim());
        let clean_evidence = redact_sensitive_memory_text(input.evidence.trim());
        let clamped_conf = input
            .confidence
            .map(|c| if c.is_finite() { c.clamp(0.0, 1.0) } else { 1.0 });
        let actor = input
            .actor
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("agent")
            .to_string();
        let model_prov = input
            .model_provenance
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let expected = normalize_expected_project(input.expected_project_key.as_deref())?;
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let found = lookup_relation_id_and_sync_id(&tx, jid)?;
            let Some((rel_id, existing_sync_id)) = found else {
                return Ok(JudgmentResult {
                    judgment_id: jid.to_string(),
                    relation: None,
                    sync_id: None,
                    applied: false,
                    target_superseded: false,
                    message: format!("judgment '{jid}' not found"),
                });
            };
            let Some(prev) = query_relation_by_id(&tx, rel_id)? else {
                return Ok(JudgmentResult {
                    judgment_id: jid.to_string(),
                    relation: None,
                    sync_id: None,
                    applied: false,
                    target_superseded: false,
                    message: format!("judgment '{jid}' not found"),
                });
            };
            if let Some(ref exp) = expected {
                let src_proj: String = tx.query_row(
                    "SELECT project_key FROM pm_observations WHERE id = ?1",
                    params![prev.source_id],
                    |r| r.get(0),
                )?;
                if src_proj != *exp {
                    return Err(CtxError::InvalidInput(format!(
                        "judgment '{jid}' belongs to project '{src_proj}', not '{exp}'"
                    )));
                }
            }

            if prev.source_id == prev.target_id && norm_rel == "supersedes" {
                return Err(CtxError::InvalidInput(
                    "cannot mark a self-conflict relation as supersedes; judge as compatible, conflicts_with, or not_conflict"
                        .to_string(),
                ));
            }

            let was_confirmed_supersedes =
                prev.relation == "supersedes" && prev.judgment_status == "confirmed";
            let is_confirmed_supersedes = norm_rel == "supersedes";
            let seq = next_change_seq(&tx)?;

            let effective_id = update_relation_handling_unique(
                &tx,
                rel_id,
                prev.source_id,
                prev.target_id,
                &norm_rel,
                "confirmed",
                &clean_reason,
                &clean_evidence,
                clamped_conf,
                Some(&actor),
                model_prov.as_deref(),
                seq,
                now,
            )?;

            if prev.source_id != prev.target_id {
                apply_supersedes_propagation(
                    &tx,
                    prev.target_id,
                    was_confirmed_supersedes,
                    is_confirmed_supersedes,
                    now,
                )?;
            }

            tx.execute(
                "DELETE FROM pm_relations
                 WHERE judgment_status = 'proposed'
                   AND id != ?1
                   AND ((source_id = ?2 AND target_id = ?3) OR (source_id = ?3 AND target_id = ?2))",
                params![effective_id, prev.source_id, prev.target_id],
            )?;

            let final_sync_id: Option<String> = tx
                .query_row(
                    "SELECT sync_id FROM pm_relations WHERE id = ?1",
                    params![effective_id],
                    |r| r.get(0),
                )
                .optional()?
                .flatten()
                .or(existing_sync_id);
            let updated = query_relation_by_id(&tx, effective_id)?;
            tx.commit()?;

            Ok(JudgmentResult {
                judgment_id: jid.to_string(),
                relation: updated,
                sync_id: final_sync_id,
                applied: true,
                target_superseded: is_confirmed_supersedes && prev.source_id != prev.target_id,
                message: format!("judged as '{norm_rel}'"),
            })
        })
    }

    /// Positional convenience wrapper for judging a relation by ID or `rel-<16-hex>` `sync_id`.
    #[allow(clippy::too_many_arguments)]
    pub fn judge_relation_ext(
        &self,
        judgment_id: &str,
        relation: &str,
        reason: &str,
        evidence: &str,
        confidence: Option<f64>,
        actor: Option<&str>,
    ) -> Result<JudgmentResult> {
        self.judge_pending_relation(JudgeRelationInput {
            judgment_id: judgment_id.to_string(),
            relation: relation.to_string(),
            reason: reason.to_string(),
            evidence: evidence.to_string(),
            confidence,
            actor: actor.map(str::to_string),
            model_provenance: None,
            expected_project_key: None,
        })
    }

    /// Batch-judge multiple pending relations in order.
    pub fn judge_many(&self, inputs: Vec<JudgeRelationInput>) -> Result<Vec<JudgmentResult>> {
        let mut results = Vec::with_capacity(inputs.len());
        for item in inputs {
            results.push(self.judge_pending_relation(item)?);
        }
        Ok(results)
    }

    /// Compare two observations in the same project, persisting the judged relation with
    /// model provenance, caching `not_conflict` verdicts, and propagating `supersedes`.
    pub fn compare_observations(
        &self,
        input: CompareObservationsInput,
    ) -> Result<CompareResult> {
        if input.id_a == input.id_b {
            return Err(CtxError::InvalidInput(
                "cannot compare an observation with itself".to_string(),
            ));
        }
        let norm_rel = validate_relation_kind(&input.relation)?;
        let expected = normalize_expected_project(input.expected_project_key.as_deref())?;
        let clean_reasoning = redact_sensitive_memory_text(input.reasoning.trim());
        let clamped_conf = if input.confidence.is_finite() {
            input.confidence.clamp(0.0, 1.0)
        } else {
            1.0
        };
        let actor = input
            .actor
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("agent")
            .to_string();
        let model_prov = input
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let proj_a = ensure_observation_exists(&tx, input.id_a)?;
            let proj_b = ensure_observation_exists(&tx, input.id_b)?;
            if proj_a != proj_b {
                return Err(CtxError::InvalidInput(format!(
                    "cannot compare observations across projects ('{proj_a}' vs '{proj_b}')"
                )));
            }
            if let Some(ref exp) = expected {
                if proj_a != *exp {
                    return Err(CtxError::InvalidInput(format!(
                        "observations belong to project '{proj_a}', not '{exp}'"
                    )));
                }
            }

            // Clear any stale proposed rows between this pair once a confirmed comparison arrives.
            tx.execute(
                "DELETE FROM pm_relations
                 WHERE judgment_status = 'proposed'
                   AND ((source_id = ?1 AND target_id = ?2) OR (source_id = ?2 AND target_id = ?1))
                   AND relation != ?3",
                params![input.id_a, input.id_b, norm_rel],
            )?;

            let sync_id = next_relation_sync_id(input.id_a, input.id_b, &norm_rel, now);
            let seq = next_change_seq(&tx)?;
            tx.execute(
                "INSERT INTO pm_relations (
                    source_id, target_id, relation, reason, evidence, confidence,
                    judgment_status, sync_id, marked_by_actor, model_provenance,
                    updated_seq, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, 'compare_observations', ?5, 'confirmed', ?6, ?7, ?8, ?9, ?10, ?10)
                 ON CONFLICT(source_id, target_id, relation) DO UPDATE SET
                    reason = excluded.reason,
                    evidence = excluded.evidence,
                    confidence = excluded.confidence,
                    judgment_status = 'confirmed',
                    sync_id = COALESCE(pm_relations.sync_id, excluded.sync_id),
                    marked_by_actor = excluded.marked_by_actor,
                    model_provenance = COALESCE(excluded.model_provenance, pm_relations.model_provenance),
                    updated_seq = excluded.updated_seq,
                    updated_at = excluded.updated_at",
                params![
                    input.id_a,
                    input.id_b,
                    norm_rel,
                    clean_reasoning,
                    clamped_conf,
                    sync_id,
                    actor,
                    model_prov,
                    seq,
                    now
                ],
            )?;

            let target_superseded = norm_rel == "supersedes";
            if target_superseded {
                let target_seq = next_change_seq(&tx)?;
                tx.execute(
                    "UPDATE pm_observations
                     SET status = 'superseded', updated_seq = ?1, updated_at = ?2
                     WHERE id = ?3",
                    params![target_seq, now, input.id_b],
                )?;
            }

            let rel = query_relation_by_triple(&tx, input.id_a, input.id_b, &norm_rel)?
                .ok_or_else(|| CtxError::NotFound("relation missing after compare".to_string()))?;
            let stored_sync_id: String = tx
                .query_row(
                    "SELECT COALESCE(sync_id, '') FROM pm_relations WHERE id = ?1",
                    params![rel.id],
                    |r| r.get(0),
                )?;
            tx.commit()?;

            Ok(CompareResult {
                relation: rel,
                sync_id: stored_sync_id,
                cached_not_conflict: norm_rel == "not_conflict",
                target_superseded,
            })
        })
    }

    /// List proposed pending judgments, optionally scoped to `project_key`.
    pub fn list_pending_judgments(
        &self,
        project_key: Option<&str>,
        limit: usize,
    ) -> Result<Vec<PendingJudgment>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let capped = limit.clamp(1, MAX_SEARCH_LIMIT) as i64;
        let pk = project_key.map(str::trim).filter(|s| !s.is_empty());

        self.store.with_conn(|conn| {
            if let Some(proj) = pk {
                let mut stmt = conn.prepare(
                    "SELECT r.id, COALESCE(r.sync_id, ''), r.source_id, r.target_id, r.relation,
                            r.reason, r.evidence, r.confidence, r.judgment_status,
                            s.title, t.title, t.summary, r.created_at, r.updated_at
                     FROM pm_relations r
                     JOIN pm_observations s ON s.id = r.source_id AND s.deleted_at IS NULL
                     JOIN pm_observations t ON t.id = r.target_id AND t.deleted_at IS NULL
                     WHERE r.judgment_status = 'proposed'
                       AND s.project_key = ?1
                     ORDER BY r.updated_at DESC, r.id DESC
                     LIMIT ?2",
                )?;
                let rows = stmt
                    .query_map(params![proj, capped], map_pending_judgment_row)?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(rows)
            } else {
                let mut stmt = conn.prepare(
                    "SELECT r.id, COALESCE(r.sync_id, ''), r.source_id, r.target_id, r.relation,
                            r.reason, r.evidence, r.confidence, r.judgment_status,
                            s.title, t.title, t.summary, r.created_at, r.updated_at
                     FROM pm_relations r
                     JOIN pm_observations s ON s.id = r.source_id AND s.deleted_at IS NULL
                     JOIN pm_observations t ON t.id = r.target_id AND t.deleted_at IS NULL
                     WHERE r.judgment_status = 'proposed'
                     ORDER BY r.updated_at DESC, r.id DESC
                     LIMIT ?1",
                )?;
                let rows = stmt
                    .query_map(params![capped], map_pending_judgment_row)?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(rows)
            }
        })
    }
}

pub(crate) fn query_pending_judgments_for_obs(
    conn: &Connection,
    obs_id: i64,
) -> Result<Vec<PendingJudgment>> {
    let mut stmt = conn.prepare(
        "SELECT r.id, COALESCE(r.sync_id, ''), r.source_id, r.target_id, r.relation,
                r.reason, r.evidence, r.confidence, r.judgment_status,
                s.title, t.title, t.summary, r.created_at, r.updated_at
         FROM pm_relations r
         LEFT JOIN pm_observations s ON s.id = r.source_id
         LEFT JOIN pm_observations t ON t.id = r.target_id
         WHERE r.judgment_status = 'proposed'
           AND (r.source_id = ?1 OR r.target_id = ?1)
         ORDER BY r.updated_at DESC, r.id DESC",
    )?;
    let rows = stmt
        .query_map(params![obs_id], map_pending_judgment_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn map_pending_judgment_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<PendingJudgment> {
    let id: i64 = r.get(0)?;
    let raw_sync: String = r.get(1)?;
    let sync_id = if raw_sync.is_empty() {
        format!("rel-{id:016x}")
    } else {
        raw_sync
    };
    Ok(PendingJudgment {
        id,
        sync_id,
        source_id: r.get(2)?,
        target_id: r.get(3)?,
        relation: r.get(4)?,
        reason: r.get(5)?,
        evidence: r.get(6)?,
        confidence: r.get(7)?,
        judgment_status: r.get(8)?,
        source_title: r.get(9)?,
        target_title: r.get(10)?,
        target_summary: r.get(11)?,
        created_at: r.get(12)?,
        updated_at: r.get(13)?,
    })
}

fn lookup_relation_id_and_sync_id(
    conn: &Connection,
    judgment_id: &str,
) -> Result<Option<(i64, Option<String>)>> {
    let by_sync: Option<(i64, Option<String>)> = conn
        .query_row(
            "SELECT id, sync_id FROM pm_relations WHERE sync_id = ?1",
            params![judgment_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if by_sync.is_some() {
        return Ok(by_sync);
    }
    if let Ok(num_id) = judgment_id.parse::<i64>() {
        let by_id: Option<(i64, Option<String>)> = conn
            .query_row(
                "SELECT id, sync_id FROM pm_relations WHERE id = ?1",
                params![num_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        return Ok(by_id);
    }
    Ok(None)
}

#[allow(clippy::too_many_arguments)]
fn update_relation_handling_unique(
    conn: &Connection,
    relation_id: i64,
    source_id: i64,
    target_id: i64,
    norm_rel: &str,
    norm_status: &str,
    clean_reason: &str,
    clean_evidence: &str,
    confidence: Option<f64>,
    actor: Option<&str>,
    model_provenance: Option<&str>,
    seq: i64,
    now: i64,
) -> Result<i64> {
    let existing_same_triple: Option<i64> = conn
        .query_row(
            "SELECT id FROM pm_relations
             WHERE source_id = ?1 AND target_id = ?2 AND relation = ?3 AND id != ?4",
            params![source_id, target_id, norm_rel, relation_id],
            |r| r.get(0),
        )
        .optional()?;

    if let Some(target_row_id) = existing_same_triple {
        conn.execute(
            "UPDATE pm_relations
             SET judgment_status = ?1,
                 reason = ?2,
                 evidence = ?3,
                 confidence = COALESCE(?4, confidence),
                 marked_by_actor = COALESCE(?5, marked_by_actor),
                 model_provenance = COALESCE(?6, model_provenance),
                 updated_seq = ?7,
                 updated_at = ?8
             WHERE id = ?9",
            params![
                norm_status,
                clean_reason,
                clean_evidence,
                confidence,
                actor,
                model_provenance,
                seq,
                now,
                target_row_id
            ],
        )?;
        conn.execute("DELETE FROM pm_relations WHERE id = ?1", params![relation_id])?;
        Ok(target_row_id)
    } else {
        conn.execute(
            "UPDATE pm_relations
             SET relation = ?1,
                 judgment_status = ?2,
                 reason = ?3,
                 evidence = ?4,
                 confidence = COALESCE(?5, confidence),
                 marked_by_actor = COALESCE(?6, marked_by_actor),
                 model_provenance = COALESCE(?7, model_provenance),
                 updated_seq = ?8,
                 updated_at = ?9
             WHERE id = ?10",
            params![
                norm_rel,
                norm_status,
                clean_reason,
                clean_evidence,
                confidence,
                actor,
                model_provenance,
                seq,
                now,
                relation_id
            ],
        )?;
        Ok(relation_id)
    }
}

fn apply_supersedes_propagation(
    conn: &Connection,
    target_id: i64,
    was_confirmed_supersedes: bool,
    is_confirmed_supersedes: bool,
    now: i64,
) -> Result<()> {
    if is_confirmed_supersedes {
        let target_seq = next_change_seq(conn)?;
        conn.execute(
            "UPDATE pm_observations SET status = 'superseded', updated_seq = ?1, updated_at = ?2 WHERE id = ?3",
            params![target_seq, now, target_id],
        )?;
    } else if was_confirmed_supersedes {
        let other_supersedes: i64 = conn.query_row(
            "SELECT COUNT(*) FROM pm_relations
             WHERE target_id = ?1 AND relation = 'supersedes' AND judgment_status = 'confirmed'",
            params![target_id],
            |r| r.get(0),
        )?;
        if other_supersedes == 0 {
            let target_seq = next_change_seq(conn)?;
            conn.execute(
                "UPDATE pm_observations SET status = 'active', updated_seq = ?1, updated_at = ?2
                 WHERE id = ?3 AND status = 'superseded'",
                params![target_seq, now, target_id],
            )?;
        }
    }
    Ok(())
}

pub(crate) fn query_relation_by_id(conn: &Connection, id: i64) -> Result<Option<MemoryRelation>> {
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

pub(crate) fn query_relation_by_triple(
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

pub(crate) fn map_relation_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<MemoryRelation> {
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
