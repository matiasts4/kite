use rusqlite::{params, OptionalExtension, TransactionBehavior};

use crate::error::{CtxError, Result};
use crate::store::{now_unix_secs, CURRENT_SCHEMA_VERSION};
use crate::tokens::sha256_hex;

use super::sanitize::{
    build_summary, compute_content_hash, default_decay_secs, next_relation_sync_id,
    normalize_external_relation, normalize_judgment_status, normalize_obs_type, normalize_scope,
    redact_sensitive_memory_text,
};
use super::types::{
    DeltaApplyReport, DeltaSyncBatch, MemoryDoctorCheck, MemoryDoctorReport, ObservationDelta,
    PromptDelta, RelationDelta, SessionDelta, SyncCursor,
};
use super::{get_node_id, next_change_seq, ProjectMemoryStore};

enum SequencedDelta {
    Observation(ObservationDelta),
    Relation(RelationDelta),
    Session(SessionDelta),
    Prompt(PromptDelta),
}

impl SequencedDelta {
    fn seq(&self) -> i64 {
        match self {
            Self::Observation(d) => d.updated_seq,
            Self::Relation(d) => d.updated_seq,
            Self::Session(d) => d.updated_seq,
            Self::Prompt(d) => d.updated_seq,
        }
    }

    fn estimated_bytes(&self) -> usize {
        match self {
            Self::Observation(d) => serde_json::to_vec(d).map(|v| v.len()).unwrap_or(256),
            Self::Relation(d) => serde_json::to_vec(d).map(|v| v.len()).unwrap_or(192),
            Self::Session(d) => serde_json::to_vec(d).map(|v| v.len()).unwrap_or(192),
            Self::Prompt(d) => serde_json::to_vec(d).map(|v| v.len()).unwrap_or(192),
        }
    }
}

impl ProjectMemoryStore {
    /// Extract all memory mutations with `updated_seq > since_seq` (optionally excluding
    /// records originating from `exclude_origin`) within `max_bytes`.
    pub fn extract_deltas_since(
        &self,
        since_seq: i64,
        exclude_origin: Option<&str>,
        max_bytes: usize,
    ) -> Result<DeltaSyncBatch> {
        let exclude = exclude_origin.map(str::trim).filter(|s| !s.is_empty());
        let budget = if max_bytes == 0 {
            usize::MAX
        } else {
            max_bytes
        };

        self.store.with_conn(|conn| {
            let origin_node = get_node_id(conn)?;
            let mut items: Vec<SequencedDelta> = Vec::new();

            // 1. Observations
            {
                let mut stmt = conn.prepare(
                    "SELECT sync_id, project_key, scope, obs_type, topic_key, title, content,
                            source_kind, source_ref, source_agent, session_id, pinned, status,
                            review_after, revision_count, origin_node, updated_seq, content_hash,
                            deleted_at, created_at, updated_at
                     FROM pm_observations
                     WHERE updated_seq > ?1
                     ORDER BY updated_seq ASC, id ASC",
                )?;
                let mut rows = stmt.query(params![since_seq])?;
                while let Some(r) = rows.next()? {
                    let row_origin: String = r.get(15)?;
                    if exclude.is_some_and(|ex| ex == row_origin) {
                        continue;
                    }
                    let raw_title: String = r.get(5)?;
                    let raw_content: String = r.get(6)?;
                    let title = redact_sensitive_memory_text(&raw_title);
                    let content = redact_sensitive_memory_text(&raw_content);
                    let stored_hash: String = r.get(17)?;
                    let content_hash = if stored_hash.is_empty() {
                        compute_content_hash(&title, &content)
                    } else {
                        stored_hash
                    };
                    items.push(SequencedDelta::Observation(ObservationDelta {
                        sync_id: r.get(0)?,
                        project_key: r.get(1)?,
                        scope: r.get(2)?,
                        obs_type: r.get(3)?,
                        topic_key: r.get(4)?,
                        title,
                        content,
                        source_kind: r.get(7)?,
                        source_ref: r.get(8)?,
                        source_agent: r.get(9)?,
                        session_id: r.get(10)?,
                        pinned: r.get::<_, i64>(11)? != 0,
                        status: r.get(12)?,
                        review_after: r.get(13)?,
                        revision_count: r.get(14)?,
                        origin_node: row_origin,
                        updated_seq: r.get(16)?,
                        content_hash,
                        deleted_at: r.get(18)?,
                        created_at: r.get(19)?,
                        updated_at: r.get(20)?,
                    }));
                }
            }

            // 2. Relations
            {
                let mut stmt = conn.prepare(
                    "SELECT COALESCE(r.sync_id, ''), s.sync_id, t.sync_id, r.relation,
                            r.reason, r.evidence, r.confidence, r.judgment_status,
                            r.marked_by_actor, r.model_provenance, r.updated_seq,
                            r.created_at, r.updated_at, s.origin_node
                     FROM pm_relations r
                     JOIN pm_observations s ON s.id = r.source_id
                     JOIN pm_observations t ON t.id = r.target_id
                     WHERE r.updated_seq > ?1
                     ORDER BY r.updated_seq ASC, r.id ASC",
                )?;
                let mut rows = stmt.query(params![since_seq])?;
                while let Some(r) = rows.next()? {
                    let src_origin: String = r.get(13)?;
                    let actor: String = r.get(8)?;
                    if exclude.is_some_and(|ex| {
                        actor.strip_prefix("sync:") == Some(ex)
                            || (actor == "sync" && ex == src_origin)
                    }) {
                        continue;
                    }
                    let raw_sid: String = r.get(0)?;
                    let src_sync: String = r.get(1)?;
                    let dst_sync: String = r.get(2)?;
                    let rel_kind: String = r.get(3)?;
                    let sync_id = if raw_sid.is_empty() {
                        format!(
                            "rel-{}",
                            &sha256_hex(&format!("{src_sync}|{dst_sync}|{rel_kind}"))[..16]
                        )
                    } else {
                        raw_sid
                    };
                    let raw_reason: String = r.get(4)?;
                    let raw_evidence: String = r.get(5)?;
                    items.push(SequencedDelta::Relation(RelationDelta {
                        sync_id,
                        source_sync_id: src_sync,
                        target_sync_id: dst_sync,
                        relation: rel_kind,
                        reason: redact_sensitive_memory_text(&raw_reason),
                        evidence: redact_sensitive_memory_text(&raw_evidence),
                        confidence: r.get(6)?,
                        judgment_status: r.get(7)?,
                        marked_by_actor: actor,
                        model_provenance: r.get(9)?,
                        updated_seq: r.get(10)?,
                        created_at: r.get(11)?,
                        updated_at: r.get(12)?,
                    }));
                }
            }

            // 3. Sessions
            {
                let mut stmt = conn.prepare(
                    "SELECT session_id, project_key, agent_id, title, summary, status,
                            origin_node, updated_seq, started_at, ended_at
                     FROM pm_sessions
                     WHERE updated_seq > ?1
                     ORDER BY updated_seq ASC",
                )?;
                let mut rows = stmt.query(params![since_seq])?;
                while let Some(r) = rows.next()? {
                    let row_origin: String = r.get(6)?;
                    if exclude.is_some_and(|ex| ex == row_origin) {
                        continue;
                    }
                    let raw_title: String = r.get(3)?;
                    let raw_summary: String = r.get(4)?;
                    items.push(SequencedDelta::Session(SessionDelta {
                        session_id: r.get(0)?,
                        project_key: r.get(1)?,
                        agent_id: r.get(2)?,
                        title: redact_sensitive_memory_text(&raw_title),
                        summary: redact_sensitive_memory_text(&raw_summary),
                        status: r.get(5)?,
                        origin_node: row_origin,
                        updated_seq: r.get(7)?,
                        started_at: r.get(8)?,
                        ended_at: r.get(9)?,
                    }));
                }
            }

            // 4. Prompts
            {
                let mut stmt = conn.prepare(
                    "SELECT sync_id, project_key, session_id, role, content, content_hash,
                            origin_node, updated_seq, created_at
                     FROM pm_prompts
                     WHERE updated_seq > ?1
                     ORDER BY updated_seq ASC, id ASC",
                )?;
                let mut rows = stmt.query(params![since_seq])?;
                while let Some(r) = rows.next()? {
                    let row_origin: String = r.get(6)?;
                    if exclude.is_some_and(|ex| ex == row_origin) {
                        continue;
                    }
                    let raw_content: String = r.get(4)?;
                    items.push(SequencedDelta::Prompt(PromptDelta {
                        sync_id: r.get(0)?,
                        project_key: r.get(1)?,
                        session_id: r.get(2)?,
                        role: r.get(3)?,
                        content: redact_sensitive_memory_text(&raw_content),
                        content_hash: r.get(5)?,
                        origin_node: row_origin,
                        updated_seq: r.get(7)?,
                        created_at: r.get(8)?,
                    }));
                }
            }

            items.sort_by_key(SequencedDelta::seq);

            let mut batch = DeltaSyncBatch {
                origin_node,
                since_seq,
                max_seq: since_seq,
                has_more: false,
                ..Default::default()
            };

            let mut used_bytes = 128usize; // envelope overhead
            let mut included_count = 0usize;
            for item in items {
                let item_bytes = item.estimated_bytes();
                if included_count > 0 && used_bytes.saturating_add(item_bytes) > budget {
                    batch.has_more = true;
                    break;
                }
                used_bytes = used_bytes.saturating_add(item_bytes);
                let seq = item.seq();
                if seq > batch.max_seq {
                    batch.max_seq = seq;
                }
                match item {
                    SequencedDelta::Observation(d) => batch.observations.push(d),
                    SequencedDelta::Relation(d) => batch.relations.push(d),
                    SequencedDelta::Session(d) => batch.sessions.push(d),
                    SequencedDelta::Prompt(d) => batch.prompts.push(d),
                }
                included_count += 1;
            }

            Ok(batch)
        })
    }

    /// Apply a remote `DeltaSyncBatch` losslessly inside an `IMMEDIATE` transaction:
    /// - Deterministic winner on conflict: `(updated_at DESC, origin_node ASC)`.
    /// - Losing body is always archived into `pm_observation_versions`.
    /// - Concurrent divergence across distinct `origin_node`s emits a proposed `conflicts_with`
    ///   relation for agent/user review.
    /// - All incoming text is security-scanned (`memory_guard`) and secret-scrubbed.
    pub fn apply_deltas(&self, batch: DeltaSyncBatch) -> Result<DeltaApplyReport> {
        let now = now_unix_secs();
        let mut report = DeltaApplyReport {
            max_applied_seq: batch.max_seq,
            ..Default::default()
        };

        self.store.with_conn(|conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

            // 1. Observations
            for obs in batch.observations {
                let title_scan = crate::memory_guard::scan_and_sanitize_memory_text(&obs.title);
                let content_scan = crate::memory_guard::scan_and_sanitize_memory_text(&obs.content);
                if title_scan.blocked || content_scan.blocked {
                    report.blocked_observations += 1;
                    continue;
                }
                let clean_title = title_scan.sanitized_text;
                let clean_content = content_scan.sanitized_text;
                let content_hash = compute_content_hash(&clean_title, &clean_content);
                let summary = build_summary(&clean_content);
                let obs_type = normalize_obs_type(&obs.obs_type);
                let scope = normalize_scope(&obs.scope);
                let incoming_origin = if obs.origin_node.trim().is_empty() {
                    batch.origin_node.clone()
                } else {
                    obs.origin_node.clone()
                };
                let review_after = obs
                    .review_after
                    .or_else(|| Some(obs.updated_at + default_decay_secs(&obs_type)));

                let existing: Option<(
                    i64,
                    String,
                    String,
                    String,
                    String,
                    bool,
                    i64,
                    i64,
                    String,
                    Option<i64>,
                )> = tx
                    .query_row(
                        "SELECT id, title, content, content_hash, status, pinned, updated_at,
                                revision_count, origin_node, deleted_at
                         FROM pm_observations WHERE sync_id = ?1",
                        params![obs.sync_id],
                        |r| {
                            Ok((
                                r.get(0)?,
                                r.get(1)?,
                                r.get(2)?,
                                r.get(3)?,
                                r.get(4)?,
                                r.get::<_, i64>(5)? != 0,
                                r.get(6)?,
                                r.get(7)?,
                                r.get(8)?,
                                r.get(9)?,
                            ))
                        },
                    )
                    .optional()?;

                if let Some((
                    local_id,
                    local_title,
                    local_content,
                    local_hash,
                    local_status,
                    local_pinned,
                    local_updated_at,
                    local_rev,
                    local_origin,
                    local_deleted_at,
                )) = existing
                {
                    if local_hash == content_hash
                        && local_status == obs.status
                        && local_pinned == obs.pinned
                        && local_deleted_at == obs.deleted_at
                    {
                        report.skipped_observations += 1;
                        continue;
                    }

                    // Deterministic winner: (updated_at DESC, origin_node ASC)
                    let incoming_wins = obs.updated_at > local_updated_at
                        || (obs.updated_at == local_updated_at && incoming_origin < local_origin);
                    let concurrent_diverge = local_origin != incoming_origin
                        && local_hash != content_hash
                        && local_deleted_at.is_none()
                        && obs.deleted_at.is_none();

                    if incoming_wins {
                        tx.execute(
                            "INSERT INTO pm_observation_versions (observation_id, revision, title, content, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5)",
                            params![
                                local_id,
                                local_rev,
                                local_title,
                                local_content,
                                local_updated_at
                            ],
                        )?;
                        let next_rev = local_rev.max(obs.revision_count) + 1;
                        let seq = next_change_seq(&tx)?;
                        tx.execute(
                            "UPDATE pm_observations
                             SET project_key = ?1, scope = ?2, obs_type = ?3, topic_key = ?4,
                                 title = ?5, content = ?6, summary = ?7, source_kind = ?8,
                                 source_ref = ?9, source_agent = COALESCE(?10, source_agent),
                                 session_id = COALESCE(?11, session_id), pinned = ?12,
                                 status = ?13, review_after = ?14, revision_count = ?15,
                                 origin_node = ?16, updated_seq = ?17, content_hash = ?18,
                                 deleted_at = ?19, updated_at = ?20
                             WHERE id = ?21",
                            params![
                                obs.project_key,
                                scope,
                                obs_type,
                                obs.topic_key,
                                clean_title,
                                clean_content,
                                summary,
                                obs.source_kind,
                                obs.source_ref,
                                obs.source_agent,
                                obs.session_id,
                                i64::from(obs.pinned),
                                obs.status,
                                review_after,
                                next_rev,
                                incoming_origin,
                                seq,
                                content_hash,
                                obs.deleted_at,
                                obs.updated_at,
                                local_id
                            ],
                        )?;
                        report.updated_observations += 1;
                    } else {
                        // Local wins, but archive the losing remote body losslessly in pm_observation_versions!
                        let archive_rev = local_rev + 1;
                        tx.execute(
                            "INSERT INTO pm_observation_versions (observation_id, revision, title, content, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5)",
                            params![
                                local_id,
                                archive_rev,
                                clean_title,
                                clean_content,
                                obs.updated_at
                            ],
                        )?;
                        report.skipped_observations += 1;
                    }

                    if concurrent_diverge {
                        report.conflict_observations += 1;
                        let rel_sync_id = next_relation_sync_id(local_id, local_id, "conflicts_with", now);
                        let rel_seq = next_change_seq(&tx)?;
                        let reason = format!(
                            "Concurrent divergence between '{local_origin}' and '{incoming_origin}'; losing body archived in version history"
                        );
                        tx.execute(
                            "INSERT INTO pm_relations (
                                source_id, target_id, relation, reason, evidence, confidence,
                                judgment_status, sync_id, marked_by_actor, updated_seq, created_at, updated_at
                             ) VALUES (?1, ?1, 'conflicts_with', ?2, 'delta_sync', 0.9, 'proposed', ?3, 'sync', ?4, ?5, ?5)
                             ON CONFLICT(source_id, target_id, relation) DO UPDATE SET
                                reason = excluded.reason,
                                judgment_status = 'proposed',
                                updated_seq = excluded.updated_seq,
                                updated_at = excluded.updated_at",
                            params![local_id, reason, rel_sync_id, rel_seq, now],
                        )?;
                    }
                    continue;
                }

                // Brand-new observation from remote peer
                let seq = next_change_seq(&tx)?;
                tx.execute(
                    "INSERT INTO pm_observations (
                        sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                        source_kind, source_ref, source_agent, session_id, pinned, status,
                        review_after, revision_count, origin_node, updated_seq, content_hash,
                        deleted_at, created_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                               ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)",
                    params![
                        obs.sync_id,
                        obs.project_key,
                        scope,
                        obs_type,
                        obs.topic_key,
                        clean_title,
                        clean_content,
                        summary,
                        obs.source_kind,
                        obs.source_ref,
                        obs.source_agent,
                        obs.session_id,
                        i64::from(obs.pinned),
                        obs.status,
                        review_after,
                        obs.revision_count.max(1),
                        incoming_origin,
                        seq,
                        content_hash,
                        obs.deleted_at,
                        obs.created_at,
                        obs.updated_at
                    ],
                )?;
                let new_id = tx.last_insert_rowid();
                report.applied_observations += 1;

                // Check for concurrent topic_key collision with another active observation from a different node
                if let Some(ref tk) = obs.topic_key {
                    let sibling: Option<(i64, String)> = tx
                        .query_row(
                            "SELECT id, origin_node FROM pm_observations
                             WHERE project_key = ?1 AND topic_key = ?2
                               AND id != ?3 AND deleted_at IS NULL
                               AND status NOT IN ('superseded', 'parked')
                               AND content_hash != ?4
                             ORDER BY id DESC LIMIT 1",
                            params![obs.project_key, tk, new_id, content_hash],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .optional()?;
                    if let Some((sib_id, sib_origin)) = sibling {
                        if sib_origin != incoming_origin && obs.deleted_at.is_none() {
                            report.conflict_observations += 1;
                            let rel_sync_id =
                                next_relation_sync_id(new_id, sib_id, "conflicts_with", now);
                            let rel_seq = next_change_seq(&tx)?;
                            tx.execute(
                                "INSERT OR IGNORE INTO pm_relations (
                                    source_id, target_id, relation, reason, evidence, confidence,
                                    judgment_status, sync_id, marked_by_actor, updated_seq, created_at, updated_at
                                 ) VALUES (?1, ?2, 'conflicts_with', 'Concurrent topic_key divergence across nodes', 'delta_sync', 0.9, 'proposed', ?3, 'sync', ?4, ?5, ?5)",
                                params![new_id, sib_id, rel_sync_id, rel_seq, now],
                            )?;
                        }
                    }
                }
            }

            // 2. Relations
            let rel_sync_actor = {
                let origin = batch.origin_node.trim();
                if origin.is_empty() {
                    "sync".to_string()
                } else {
                    format!("sync:{origin}")
                }
            };
            for rel in batch.relations {
                let src_id: Option<i64> = tx
                    .query_row(
                        "SELECT id FROM pm_observations WHERE sync_id = ?1",
                        params![rel.source_sync_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let dst_id: Option<i64> = tx
                    .query_row(
                        "SELECT id FROM pm_observations WHERE sync_id = ?1",
                        params![rel.target_sync_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let (Some(src_id), Some(dst_id)) = (src_id, dst_id) else {
                    continue;
                };
                let Some(norm_rel) = normalize_external_relation(&rel.relation) else {
                    continue;
                };
                let clean_reason = redact_sensitive_memory_text(&rel.reason);
                let clean_evidence = redact_sensitive_memory_text(&rel.evidence);
                let conf = if rel.confidence.is_finite() {
                    rel.confidence.clamp(0.0, 1.0)
                } else {
                    1.0
                };
                let norm_status = normalize_judgment_status(&rel.judgment_status);
                let existing_rel: Option<(String, String, String, f64, i64)> = tx
                    .query_row(
                        "SELECT judgment_status, reason, evidence, confidence, updated_at
                         FROM pm_relations
                         WHERE source_id = ?1 AND target_id = ?2 AND relation = ?3",
                        params![src_id, dst_id, norm_rel],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                    )
                    .optional()?;
                if let Some((
                    local_status,
                    local_reason,
                    local_evidence,
                    local_conf,
                    local_updated_at,
                )) = existing_rel
                {
                    let is_identical = local_status == norm_status
                        && local_reason == clean_reason
                        && local_evidence == clean_evidence
                        && (local_conf - conf).abs() < f64::EPSILON;
                    if local_updated_at >= rel.updated_at || is_identical {
                        continue;
                    }
                }
                let rel_sync_id = if rel.sync_id.trim().is_empty() {
                    next_relation_sync_id(src_id, dst_id, &norm_rel, now)
                } else {
                    rel.sync_id
                };
                let seq = next_change_seq(&tx)?;
                tx.execute(
                    "INSERT INTO pm_relations (
                        source_id, target_id, relation, reason, evidence, confidence,
                        judgment_status, sync_id, marked_by_actor, model_provenance,
                        updated_seq, created_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                     ON CONFLICT(source_id, target_id, relation) DO UPDATE SET
                        reason = CASE WHEN excluded.updated_at >= pm_relations.updated_at THEN excluded.reason ELSE pm_relations.reason END,
                        evidence = CASE WHEN excluded.updated_at >= pm_relations.updated_at THEN excluded.evidence ELSE pm_relations.evidence END,
                        confidence = CASE WHEN excluded.updated_at >= pm_relations.updated_at THEN excluded.confidence ELSE pm_relations.confidence END,
                        judgment_status = CASE WHEN excluded.updated_at >= pm_relations.updated_at THEN excluded.judgment_status ELSE pm_relations.judgment_status END,
                        marked_by_actor = CASE WHEN excluded.updated_at >= pm_relations.updated_at THEN excluded.marked_by_actor ELSE pm_relations.marked_by_actor END,
                        sync_id = COALESCE(pm_relations.sync_id, excluded.sync_id),
                        updated_seq = excluded.updated_seq,
                        updated_at = MAX(pm_relations.updated_at, excluded.updated_at)",
                    params![
                        src_id,
                        dst_id,
                        norm_rel,
                        clean_reason,
                        clean_evidence,
                        conf,
                        norm_status,
                        rel_sync_id,
                        rel_sync_actor,
                        rel.model_provenance,
                        seq,
                        rel.created_at,
                        rel.updated_at
                    ],
                )?;
                if norm_rel == "supersedes" && norm_status == "confirmed" && src_id != dst_id {
                    let dst_status: Option<String> = tx
                        .query_row(
                            "SELECT status FROM pm_observations WHERE id = ?1",
                            params![dst_id],
                            |r| r.get(0),
                        )
                        .optional()?;
                    if dst_status.as_deref() != Some("superseded") {
                        let dst_seq = next_change_seq(&tx)?;
                        tx.execute(
                            "UPDATE pm_observations
                             SET status = 'superseded', updated_seq = ?1, updated_at = ?2
                             WHERE id = ?3 AND status != 'superseded'",
                            params![dst_seq, now, dst_id],
                        )?;
                    }
                }
                report.applied_relations += 1;
            }

            // 3. Sessions
            for sess in batch.sessions {
                let clean_title = redact_sensitive_memory_text(&sess.title);
                let clean_summary = redact_sensitive_memory_text(&sess.summary);
                let existing_sess: Option<(i64, String, String)> = tx
                    .query_row(
                        "SELECT ended_at, status, summary FROM pm_sessions WHERE session_id = ?1",
                        params![sess.session_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                if let Some((local_ended_at, local_status, local_summary)) = existing_sess {
                    if local_ended_at > sess.ended_at
                        || (local_ended_at >= sess.ended_at
                            && local_status == sess.status
                            && local_summary == clean_summary)
                    {
                        continue;
                    }
                }
                let origin = if sess.origin_node.trim().is_empty() {
                    batch.origin_node.clone()
                } else {
                    sess.origin_node
                };
                let seq = next_change_seq(&tx)?;
                tx.execute(
                    "INSERT INTO pm_sessions (
                        session_id, project_key, agent_id, title, summary, status,
                        origin_node, updated_seq, started_at, ended_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                     ON CONFLICT(session_id) DO UPDATE SET
                        title = CASE WHEN excluded.ended_at >= pm_sessions.ended_at THEN excluded.title ELSE pm_sessions.title END,
                        summary = CASE WHEN excluded.ended_at >= pm_sessions.ended_at THEN excluded.summary ELSE pm_sessions.summary END,
                        status = CASE WHEN excluded.ended_at >= pm_sessions.ended_at THEN excluded.status ELSE pm_sessions.status END,
                        origin_node = CASE WHEN excluded.ended_at >= pm_sessions.ended_at THEN excluded.origin_node ELSE pm_sessions.origin_node END,
                        updated_seq = excluded.updated_seq,
                        ended_at = MAX(pm_sessions.ended_at, excluded.ended_at)",
                    params![
                        sess.session_id,
                        sess.project_key,
                        sess.agent_id,
                        clean_title,
                        clean_summary,
                        sess.status,
                        origin,
                        seq,
                        sess.started_at,
                        sess.ended_at
                    ],
                )?;
                report.applied_sessions += 1;
            }

            // 4. Prompts
            for prm in batch.prompts {
                let scan = crate::memory_guard::scan_and_sanitize_memory_text(&prm.content);
                if scan.blocked {
                    continue;
                }
                let exists: i64 = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM pm_prompts WHERE sync_id = ?1)",
                    params![prm.sync_id],
                    |r| r.get(0),
                )?;
                if exists != 0 {
                    continue;
                }
                let clean_content = scan.sanitized_text;
                let content_hash = sha256_hex(&clean_content);
                let origin = if prm.origin_node.trim().is_empty() {
                    batch.origin_node.clone()
                } else {
                    prm.origin_node
                };
                let seq = next_change_seq(&tx)?;
                let inserted = tx.execute(
                    "INSERT OR IGNORE INTO pm_prompts (
                        sync_id, project_key, session_id, role, content, content_hash,
                        origin_node, updated_seq, created_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        prm.sync_id,
                        prm.project_key,
                        prm.session_id,
                        prm.role,
                        clean_content,
                        content_hash,
                        origin,
                        seq,
                        prm.created_at
                    ],
                )?;
                if inserted > 0 {
                    report.applied_prompts += 1;
                }
            }

            tx.commit()?;
            Ok(report)
        })
    }

    pub fn get_sync_cursor(&self, peer_id: &str, direction: &str) -> Result<Option<SyncCursor>> {
        let peer = peer_id.trim();
        let dir = direction.trim().to_ascii_lowercase();
        self.store.with_conn(|conn| {
            let row = conn
                .query_row(
                    "SELECT peer_id, direction, last_seq, last_synced_at, last_error
                     FROM pm_sync_cursors
                     WHERE peer_id = ?1 AND direction = ?2",
                    params![peer, dir],
                    map_cursor_row,
                )
                .optional()?;
            Ok(row)
        })
    }

    pub fn upsert_sync_cursor(
        &self,
        peer_id: &str,
        direction: &str,
        last_seq: i64,
        last_error: Option<&str>,
    ) -> Result<SyncCursor> {
        let peer = peer_id.trim();
        let dir = direction.trim().to_ascii_lowercase();
        if peer.is_empty() || (dir != "push" && dir != "pull") {
            return Err(CtxError::InvalidInput(
                "sync cursor requires non-empty peer_id and direction 'push' or 'pull'".to_string(),
            ));
        }
        let now = now_unix_secs();
        let clean_err = last_error
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(redact_sensitive_memory_text);

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO pm_sync_cursors (peer_id, direction, last_seq, last_synced_at, last_error)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(peer_id, direction) DO UPDATE SET
                    last_seq = excluded.last_seq,
                    last_synced_at = excluded.last_synced_at,
                    last_error = excluded.last_error",
                params![peer, dir, last_seq.max(0), now, clean_err],
            )?;
            Ok(SyncCursor {
                peer_id: peer.to_string(),
                direction: dir,
                last_seq: last_seq.max(0),
                last_synced_at: now,
                last_error: clean_err,
            })
        })
    }

    pub fn list_sync_cursors(&self) -> Result<Vec<SyncCursor>> {
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT peer_id, direction, last_seq, last_synced_at, last_error
                 FROM pm_sync_cursors
                 ORDER BY peer_id ASC, direction ASC",
            )?;
            let rows = stmt
                .query_map([], map_cursor_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
    }

    /// Read-only memory diagnostics: SQLite integrity, schema version, FTS5 index parity,
    /// pending judgments, overdue reviews, and push sync cursor lag.
    pub fn diagnose_memory(&self, project_key: Option<&str>) -> Result<MemoryDoctorReport> {
        let pk = project_key
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let mut checks: Vec<MemoryDoctorCheck> = Vec::new();

            let integrity: String = conn
                .query_row("PRAGMA quick_check(1)", [], |r| r.get(0))
                .unwrap_or_else(|e| format!("error: {e}"));
            let integrity_ok = integrity.eq_ignore_ascii_case("ok");
            checks.push(MemoryDoctorCheck {
                name: "sqlite_integrity".to_string(),
                status: if integrity_ok { "ok" } else { "error" }.to_string(),
                detail: integrity,
            });

            let schema_version: i64 = conn
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap_or(0);
            let schema_ok = schema_version >= CURRENT_SCHEMA_VERSION;
            checks.push(MemoryDoctorCheck {
                name: "schema_version".to_string(),
                status: if schema_ok { "ok" } else { "error" }.to_string(),
                detail: format!("v{schema_version} (expected >= v{CURRENT_SCHEMA_VERSION})"),
            });

            let node_id = get_node_id(conn)?;
            let change_seq: i64 = conn
                .query_row(
                    "SELECT CAST(value AS INTEGER) FROM pm_meta WHERE key = 'change_seq'",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);

            let obs_total: usize = conn
                .query_row("SELECT COUNT(*) FROM pm_observations", [], |r| {
                    r.get::<_, i64>(0)
                })?
                .max(0) as usize;
            let fts_obs_total: usize = conn
                .query_row(
                    "SELECT COUNT(*) FROM pm_observations_fts_docsize",
                    [],
                    |r| r.get::<_, i64>(0),
                )?
                .max(0) as usize;
            let obs_fts_ok = obs_total == fts_obs_total;
            checks.push(MemoryDoctorCheck {
                name: "fts_observations_parity".to_string(),
                status: if obs_fts_ok { "ok" } else { "error" }.to_string(),
                detail: format!("table={obs_total}, fts5={fts_obs_total}"),
            });

            let prompt_total: usize = conn
                .query_row("SELECT COUNT(*) FROM pm_prompts", [], |r| {
                    r.get::<_, i64>(0)
                })?
                .max(0) as usize;
            let fts_prompt_total: usize = conn
                .query_row("SELECT COUNT(*) FROM pm_prompts_fts_docsize", [], |r| {
                    r.get::<_, i64>(0)
                })?
                .max(0) as usize;
            let prompt_fts_ok = prompt_total == fts_prompt_total;
            checks.push(MemoryDoctorCheck {
                name: "fts_prompts_parity".to_string(),
                status: if prompt_fts_ok { "ok" } else { "error" }.to_string(),
                detail: format!("table={prompt_total}, fts5={fts_prompt_total}"),
            });

            let (pending_judgment_count, overdue_review_count): (usize, usize) =
                if let Some(ref proj) = pk {
                    let pj: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM pm_relations r
                         JOIN pm_observations s ON s.id = r.source_id
                         WHERE r.judgment_status = 'proposed'
                           AND s.project_key = ?1
                           AND s.deleted_at IS NULL",
                        params![proj],
                        |r| r.get(0),
                    )?;
                    let ov: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM pm_observations
                         WHERE project_key = ?1
                           AND deleted_at IS NULL
                           AND (status = 'needs_review' OR (status = 'active' AND review_after IS NOT NULL AND review_after <= ?2))",
                        params![proj, now],
                        |r| r.get(0),
                    )?;
                    (pj.max(0) as usize, ov.max(0) as usize)
                } else {
                    let pj: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM pm_relations r
                         JOIN pm_observations s ON s.id = r.source_id
                         WHERE r.judgment_status = 'proposed'
                           AND s.deleted_at IS NULL",
                        [],
                        |r| r.get(0),
                    )?;
                    let ov: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM pm_observations
                         WHERE deleted_at IS NULL
                           AND (status = 'needs_review' OR (status = 'active' AND review_after IS NOT NULL AND review_after <= ?1))",
                        params![now],
                        |r| r.get(0),
                    )?;
                    (pj.max(0) as usize, ov.max(0) as usize)
                };

            checks.push(MemoryDoctorCheck {
                name: "pending_judgments".to_string(),
                status: if pending_judgment_count == 0 {
                    "ok"
                } else {
                    "warn"
                }
                .to_string(),
                detail: format!("{pending_judgment_count} pending relation judgment(s)"),
            });

            checks.push(MemoryDoctorCheck {
                name: "overdue_reviews".to_string(),
                status: if overdue_review_count == 0 {
                    "ok"
                } else {
                    "warn"
                }
                .to_string(),
                detail: format!("{overdue_review_count} observation(s) due for review"),
            });

            let min_push_seq: Option<i64> = conn
                .query_row(
                    "SELECT MIN(last_seq) FROM pm_sync_cursors WHERE direction = 'push'",
                    [],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            let sync_cursor_lag = match min_push_seq {
                Some(min_seq) => (change_seq - min_seq).max(0),
                None => 0,
            };
            checks.push(MemoryDoctorCheck {
                name: "sync_cursor_lag".to_string(),
                status: if sync_cursor_lag == 0 { "ok" } else { "warn" }.to_string(),
                detail: format!("lag={sync_cursor_lag} seq (head={change_seq})"),
            });

            let healthy = checks.iter().all(|c| c.status != "error");
            Ok(MemoryDoctorReport {
                healthy,
                schema_version,
                node_id,
                change_seq,
                project_key: pk,
                observation_count: obs_total,
                fts_observation_count: fts_obs_total,
                prompt_count: prompt_total,
                fts_prompt_count: fts_prompt_total,
                pending_judgment_count,
                overdue_review_count,
                sync_cursor_lag,
                checks,
            })
        })
    }
}

fn map_cursor_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SyncCursor> {
    Ok(SyncCursor {
        peer_id: r.get(0)?,
        direction: r.get(1)?,
        last_seq: r.get(2)?,
        last_synced_at: r.get(3)?,
        last_error: r.get(4)?,
    })
}
