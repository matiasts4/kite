use std::collections::BTreeSet;

use rusqlite::{params, TransactionBehavior};

use crate::error::{CtxError, Result};
use crate::store::now_unix_secs;
use crate::tokens::sha256_hex;

use super::observations::query_observation_by_id;
use super::sanitize::{
    build_summary, compute_content_hash, default_decay_secs, next_relation_sync_id, next_sync_id,
    normalize_obs_type, normalize_scope,
};
use super::types::{
    ConsolidateObservationsInput, ConsolidateObservationsOutcome, MergeProjectsReport,
    ProjectObservation,
};
use super::{get_node_id, next_change_seq, ProjectMemoryStore};

impl ProjectMemoryStore {
    /// Preview or atomically execute observation consolidation.
    ///
    /// - When `confirm == false` (default): performs ZERO writes and returns a deterministic
    ///   SHA-256 `fingerprint` over the sorted source observations.
    /// - When `confirm == true`: verifies `fingerprint` inside an `IMMEDIATE` transaction. If
    ///   any source changed since preview (drift), performs ZERO writes and returns a fresh
    ///   preview with `drift_detected = true`. Otherwise creates the survivor observation with
    ///   provenance footer, links confirmed `supersedes` edges, and marks sources
    ///   `status = 'superseded'` + `deleted_at = now`.
    pub fn consolidate_observations(
        &self,
        input: ConsolidateObservationsInput,
    ) -> Result<ConsolidateObservationsOutcome> {
        let pk = input.project_key.trim().to_string();
        if pk.is_empty() {
            return Err(CtxError::InvalidInput(
                "project_key cannot be empty".to_string(),
            ));
        }
        let sorted_ids: Vec<i64> = input
            .source_ids
            .iter()
            .copied()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        if sorted_ids.len() < 2 {
            return Err(CtxError::InvalidInput(
                "consolidate_observations requires at least 2 distinct source_ids".to_string(),
            ));
        }

        let title_scan = crate::memory_guard::scan_and_sanitize_memory_text(input.title.trim());
        let content_scan = crate::memory_guard::scan_and_sanitize_memory_text(input.content.trim());
        if title_scan.blocked || content_scan.blocked {
            return Err(CtxError::InvalidInput(
                "consolidated observation rejected by security scan".to_string(),
            ));
        }
        let clean_title = title_scan.sanitized_text;
        let clean_content = content_scan.sanitized_text;
        if clean_title.is_empty() || clean_content.is_empty() {
            return Err(CtxError::InvalidInput(
                "consolidated title and content must be non-empty".to_string(),
            ));
        }

        let obs_type = input
            .obs_type
            .as_deref()
            .map(normalize_obs_type)
            .unwrap_or_else(|| "decision".to_string());
        let scope = input
            .scope
            .as_deref()
            .map(normalize_scope)
            .unwrap_or_else(|| "project".to_string());
        let topic_key = input
            .topic_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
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

        self.store.with_conn(|conn| {
            let tx = if input.confirm {
                conn.transaction_with_behavior(TransactionBehavior::Immediate)?
            } else {
                conn.transaction()?
            };

            let mut sources: Vec<(ProjectObservation, String)> =
                Vec::with_capacity(sorted_ids.len());
            for &id in &sorted_ids {
                let Some(obs) = query_observation_by_id(&tx, id)? else {
                    return Err(CtxError::NotFound(format!(
                        "source observation {id} not found or already deleted"
                    )));
                };
                if obs.project_key != pk {
                    return Err(CtxError::InvalidInput(format!(
                        "source observation {id} belongs to project '{}', not '{pk}'",
                        obs.project_key
                    )));
                }
                if obs.status == "superseded" {
                    return Err(CtxError::InvalidInput(format!(
                        "source observation {id} is already superseded"
                    )));
                }
                let stored_hash: String = tx
                    .query_row(
                        "SELECT content_hash FROM pm_observations WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )
                    .unwrap_or_default();
                let ch = if stored_hash.is_empty() {
                    compute_content_hash(&obs.title, &obs.content)
                } else {
                    stored_hash
                };
                sources.push((obs, ch));
            }

            // Deterministic SHA-256 fingerprint over sorted source observations
            let mut fp_basis = format!("consolidate|{pk}");
            for (obs, ch) in &sources {
                fp_basis.push_str(&format!(
                    "|{}:{}:{}:{}",
                    obs.id, obs.revision_count, obs.updated_at, ch
                ));
            }
            let fingerprint = sha256_hex(&fp_basis);

            let source_titles: Vec<String> = sources.iter().map(|(o, _)| o.title.clone()).collect();
            let provenance_refs: Vec<String> = sources
                .iter()
                .map(|(o, _)| format!("#{} ({})", o.id, o.sync_id))
                .collect();
            let preview_content = format!(
                "{clean_content}\n\n---\nConsolidated from observations: {}",
                provenance_refs.join(", ")
            );

            if !input.confirm {
                // Zero writes in preview mode.
                return Ok(ConsolidateObservationsOutcome {
                    applied: false,
                    drift_detected: false,
                    fingerprint,
                    source_ids: sorted_ids,
                    source_titles,
                    survivor_id: None,
                    survivor: None,
                    preview_content,
                    message: "Preview generated; pass confirm=true with this fingerprint to execute consolidation.".to_string(),
                });
            }

            let provided_fp = input
                .fingerprint
                .as_deref()
                .map(str::trim)
                .unwrap_or("");
            if provided_fp != fingerprint {
                // Drift detected -> zero writes, return fresh preview.
                return Ok(ConsolidateObservationsOutcome {
                    applied: false,
                    drift_detected: true,
                    fingerprint,
                    source_ids: sorted_ids,
                    source_titles,
                    survivor_id: None,
                    survivor: None,
                    preview_content,
                    message: "Fingerprint mismatch (source observations drifted since preview); zero writes performed. Review fresh preview and retry.".to_string(),
                });
            }

            let any_pinned = input.pinned || sources.iter().any(|(o, _)| o.pinned);
            let origin_node = get_node_id(&tx)?;
            let survivor_seq = next_change_seq(&tx)?;
            let survivor_sync_id = next_sync_id(&pk, topic_key.as_deref(), &clean_title, now);
            let survivor_summary = build_summary(&preview_content);
            let survivor_hash = compute_content_hash(&clean_title, &preview_content);
            let review_after = Some(now + default_decay_secs(&obs_type));

            tx.execute(
                "INSERT INTO pm_observations (
                    sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                    source_kind, source_ref, source_agent, session_id, pinned, status,
                    review_after, revision_count, origin_node, updated_seq, content_hash,
                    deleted_at, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'consolidation', ?9, ?10, ?11, ?12, 'active',
                           ?13, 1, ?14, ?15, ?16, NULL, ?17, ?17)",
                params![
                    survivor_sync_id,
                    pk,
                    scope,
                    obs_type,
                    topic_key,
                    clean_title,
                    preview_content,
                    survivor_summary,
                    fingerprint,
                    source_agent,
                    session_id,
                    i64::from(any_pinned),
                    review_after,
                    origin_node,
                    survivor_seq,
                    survivor_hash,
                    now
                ],
            )?;
            let survivor_id = tx.last_insert_rowid();

            for (src, _) in &sources {
                let rel_sync_id = next_relation_sync_id(survivor_id, src.id, "supersedes", now);
                let rel_seq = next_change_seq(&tx)?;
                tx.execute(
                    "INSERT INTO pm_relations (
                        source_id, target_id, relation, reason, evidence, confidence,
                        judgment_status, sync_id, marked_by_actor, updated_seq, created_at, updated_at
                     ) VALUES (?1, ?2, 'supersedes', 'Consolidated into survivor observation', ?3, 1.0,
                               'confirmed', ?4, 'agent', ?5, ?6, ?6)",
                    params![survivor_id, src.id, fingerprint, rel_sync_id, rel_seq, now],
                )?;

                let src_seq = next_change_seq(&tx)?;
                tx.execute(
                    "UPDATE pm_observations
                     SET status = 'superseded', deleted_at = ?1, updated_at = ?1,
                         updated_seq = ?2, origin_node = ?3
                     WHERE id = ?4",
                    params![now, src_seq, origin_node, src.id],
                )?;
            }

            let survivor = query_observation_by_id(&tx, survivor_id)?.ok_or_else(|| {
                CtxError::NotFound(format!("survivor observation {survivor_id} missing"))
            })?;
            tx.commit()?;

            Ok(ConsolidateObservationsOutcome {
                applied: true,
                drift_detected: false,
                fingerprint,
                source_ids: sorted_ids,
                source_titles,
                survivor_id: Some(survivor_id),
                survivor: Some(survivor),
                preview_content,
                message: format!(
                    "Consolidated {} observations into survivor #{survivor_id}.",
                    sources.len()
                ),
            })
        })
    }

    /// Atomically merge one or more duplicate `from_keys` into `to_key` across observations,
    /// sessions, prompts, and sync_state.
    pub fn merge_projects(
        &self,
        from_keys: &[String],
        to_key: &str,
    ) -> Result<MergeProjectsReport> {
        let target = to_key.trim().to_string();
        if target.is_empty() {
            return Err(CtxError::InvalidInput(
                "to_key cannot be empty".to_string(),
            ));
        }
        let sources: Vec<String> = from_keys
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != &target)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        if sources.is_empty() {
            return Err(CtxError::InvalidInput(
                "merge_projects requires at least one source project key different from to_key"
                    .to_string(),
            ));
        }

        self.store.with_conn(|conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let origin_node = get_node_id(&tx)?;
            let mut report = MergeProjectsReport {
                target_project: target.clone(),
                merged_from: sources.clone(),
                ..Default::default()
            };

            for src_key in &sources {
                // Observations
                let obs_ids: Vec<i64> = {
                    let mut stmt = tx.prepare(
                        "SELECT id FROM pm_observations WHERE project_key = ?1 ORDER BY id ASC",
                    )?;
                    let rows = stmt
                        .query_map(params![src_key], |r| r.get(0))?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    rows
                };
                for id in obs_ids {
                    let seq = next_change_seq(&tx)?;
                    report.moved_observations += tx.execute(
                        "UPDATE pm_observations SET project_key = ?1, updated_seq = ?2, origin_node = ?3 WHERE id = ?4",
                        params![target, seq, origin_node, id],
                    )?;
                }

                // Sessions
                let sess_ids: Vec<String> = {
                    let mut stmt = tx.prepare(
                        "SELECT session_id FROM pm_sessions WHERE project_key = ?1",
                    )?;
                    let rows = stmt
                        .query_map(params![src_key], |r| r.get(0))?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    rows
                };
                for sid in sess_ids {
                    let seq = next_change_seq(&tx)?;
                    report.moved_sessions += tx.execute(
                        "UPDATE pm_sessions SET project_key = ?1, updated_seq = ?2, origin_node = ?3 WHERE session_id = ?4",
                        params![target, seq, origin_node, sid],
                    )?;
                }

                // Prompts
                let prompt_ids: Vec<i64> = {
                    let mut stmt = tx.prepare(
                        "SELECT id FROM pm_prompts WHERE project_key = ?1 ORDER BY id ASC",
                    )?;
                    let rows = stmt
                        .query_map(params![src_key], |r| r.get(0))?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    rows
                };
                for pid in prompt_ids {
                    let seq = next_change_seq(&tx)?;
                    report.moved_prompts += tx.execute(
                        "UPDATE pm_prompts SET project_key = ?1, updated_seq = ?2, origin_node = ?3 WHERE id = ?4",
                        params![target, seq, origin_node, pid],
                    )?;
                }

                // Sync state (avoid PRIMARY KEY collision on (project_key, source_key))
                let moved_sync = tx.execute(
                    "INSERT OR IGNORE INTO pm_sync_state (project_key, source_key, mtime_ms, byte_len, sha256, synced_at)
                     SELECT ?1, source_key, mtime_ms, byte_len, sha256, synced_at
                     FROM pm_sync_state WHERE project_key = ?2",
                    params![target, src_key],
                )?;
                tx.execute(
                    "DELETE FROM pm_sync_state WHERE project_key = ?1",
                    params![src_key],
                )?;
                report.moved_sync_state += moved_sync;
            }

            tx.commit()?;
            Ok(report)
        })
    }
}
