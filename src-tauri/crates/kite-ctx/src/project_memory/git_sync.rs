use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{CtxError, Result};
use crate::store::now_unix_secs;
use crate::tokens::sha256_hex;

use super::sanitize::{
    build_summary, compute_content_hash, default_decay_secs, next_relation_sync_id,
    normalize_external_relation, normalize_judgment_status, normalize_obs_type,
    normalize_observation_status, redact_sensitive_memory_text,
};
use super::types::{GitSyncExportReport, GitSyncImportReport, GitSyncManifest};
use super::{get_node_id, next_change_seq, ProjectMemoryStore};

const GIT_SYNC_FORMAT_VERSION: u32 = 1;
const OBS_CHUNK_SIZE: usize = 200;
const REL_CHUNK_SIZE: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitChunkObservation {
    sync_id: String,
    scope: String,
    obs_type: String,
    topic_key: Option<String>,
    title: String,
    content: String,
    source_kind: String,
    source_ref: String,
    source_agent: Option<String>,
    pinned: bool,
    status: String,
    review_after: Option<i64>,
    revision_count: i64,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitChunkRelation {
    sync_id: String,
    source_sync_id: String,
    target_sync_id: String,
    relation: String,
    reason: String,
    evidence: String,
    confidence: f64,
    judgment_status: String,
    marked_by_actor: String,
    model_provenance: Option<String>,
    created_at: i64,
    updated_at: i64,
}

fn memory_sync_dir(repo_dir: &Path) -> PathBuf {
    repo_dir.join(".kite").join("memory")
}

fn ensure_safe_chunk_filename(name: &str) -> Result<()> {
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || !name.ends_with(".jsonl")
    {
        return Err(CtxError::InvalidInput(format!(
            "unsafe git sync chunk filename '{name}'"
        )));
    }
    Ok(())
}

fn reject_symlink(path: &Path) -> Result<()> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(CtxError::InvalidInput(format!(
                "refusing to read or write symlink path '{}'",
                path.display()
            )));
        }
    }
    Ok(())
}

impl ProjectMemoryStore {
    /// Export deterministic, secret-scrubbed `.kite/memory/*.jsonl` chunks + `manifest.json`
    /// for `project_key`. Strictly exports `scope = 'project'` ONLY (NEVER `personal` or `global`).
    pub fn export_project_git_chunks(
        &self,
        project_key: &str,
        repo_dir: &Path,
    ) -> Result<GitSyncExportReport> {
        let pk = project_key.trim();
        if pk.is_empty() {
            return Err(CtxError::InvalidInput(
                "project_key cannot be empty".to_string(),
            ));
        }

        let out_dir = memory_sync_dir(repo_dir);
        reject_symlink(&repo_dir.join(".kite"))?;
        reject_symlink(&out_dir)?;
        fs::create_dir_all(&out_dir)?;

        let (obs_records, rel_records, skipped_non_project_scope) =
            self.store.with_conn(|conn| {
                let skipped: usize = conn
                    .query_row(
                        "SELECT COUNT(*) FROM pm_observations
                         WHERE project_key = ?1 AND deleted_at IS NULL AND scope != 'project'",
                        params![pk],
                        |r| r.get::<_, i64>(0),
                    )?
                    .max(0) as usize;

                let mut obs_stmt = conn.prepare(
                    "SELECT id, sync_id, scope, obs_type, topic_key, title, content,
                            source_kind, source_ref, source_agent, pinned, status,
                            review_after, revision_count, created_at, updated_at
                     FROM pm_observations
                     WHERE project_key = ?1
                       AND scope = 'project'
                       AND deleted_at IS NULL
                     ORDER BY sync_id ASC, id ASC",
                )?;
                let mut exported_ids = HashSet::new();
                let mut obs_list = Vec::new();
                let mut rows = obs_stmt.query(params![pk])?;
                while let Some(r) = rows.next()? {
                    let id: i64 = r.get(0)?;
                    exported_ids.insert(id);
                    let raw_title: String = r.get(5)?;
                    let raw_content: String = r.get(6)?;
                    obs_list.push(GitChunkObservation {
                        sync_id: r.get(1)?,
                        scope: "project".to_string(),
                        obs_type: r.get(3)?,
                        topic_key: r.get(4)?,
                        title: redact_sensitive_memory_text(&raw_title),
                        content: redact_sensitive_memory_text(&raw_content),
                        source_kind: r.get(7)?,
                        source_ref: r.get(8)?,
                        source_agent: r.get(9)?,
                        pinned: r.get::<_, i64>(10)? != 0,
                        status: r.get(11)?,
                        review_after: r.get(12)?,
                        revision_count: r.get(13)?,
                        created_at: r.get(14)?,
                        updated_at: r.get(15)?,
                    });
                }

                let mut rel_stmt = conn.prepare(
                    "SELECT COALESCE(r.sync_id, ''), s.sync_id, t.sync_id, r.source_id, r.target_id,
                            r.relation, r.reason, r.evidence, r.confidence, r.judgment_status,
                            r.marked_by_actor, r.model_provenance, r.created_at, r.updated_at
                     FROM pm_relations r
                     JOIN pm_observations s ON s.id = r.source_id
                     JOIN pm_observations t ON t.id = r.target_id
                     WHERE s.project_key = ?1 AND t.project_key = ?1
                       AND s.scope = 'project' AND t.scope = 'project'
                       AND s.deleted_at IS NULL AND t.deleted_at IS NULL
                     ORDER BY COALESCE(r.sync_id, '') ASC, s.sync_id ASC, t.sync_id ASC, r.relation ASC",
                )?;
                let mut rel_list = Vec::new();
                let mut rel_rows = rel_stmt.query(params![pk])?;
                while let Some(r) = rel_rows.next()? {
                    let src_id: i64 = r.get(3)?;
                    let dst_id: i64 = r.get(4)?;
                    if !exported_ids.contains(&src_id) || !exported_ids.contains(&dst_id) {
                        continue;
                    }
                    let raw_sync_id: String = r.get(0)?;
                    let src_sync: String = r.get(1)?;
                    let dst_sync: String = r.get(2)?;
                    let rel_kind: String = r.get(5)?;
                    let sync_id = if raw_sync_id.is_empty() {
                        format!(
                            "rel-{}",
                            &sha256_hex(&format!("{src_sync}|{dst_sync}|{rel_kind}"))[..16]
                        )
                    } else {
                        raw_sync_id
                    };
                    let raw_reason: String = r.get(6)?;
                    let raw_evidence: String = r.get(7)?;
                    rel_list.push(GitChunkRelation {
                        sync_id,
                        source_sync_id: src_sync,
                        target_sync_id: dst_sync,
                        relation: rel_kind,
                        reason: redact_sensitive_memory_text(&raw_reason),
                        evidence: redact_sensitive_memory_text(&raw_evidence),
                        confidence: r.get(8)?,
                        judgment_status: r.get(9)?,
                        marked_by_actor: r.get(10)?,
                        model_provenance: r.get(11)?,
                        created_at: r.get(12)?,
                        updated_at: r.get(13)?,
                    });
                }
                Ok((obs_list, rel_list, skipped))
            })?;

        let mut chunk_files: Vec<String> = Vec::new();
        let mut digest_input = String::new();

        for (idx, chunk) in obs_records.chunks(OBS_CHUNK_SIZE).enumerate() {
            let fname = format!("observations-{:04}.jsonl", idx + 1);
            let mut body = String::new();
            for item in chunk {
                body.push_str(&serde_json::to_string(item)?);
                body.push('\n');
            }
            let path = out_dir.join(&fname);
            reject_symlink(&path)?;
            fs::write(&path, body.as_bytes())?;
            digest_input.push_str(&fname);
            digest_input.push('\n');
            digest_input.push_str(&body);
            chunk_files.push(fname);
        }

        for (idx, chunk) in rel_records.chunks(REL_CHUNK_SIZE).enumerate() {
            let fname = format!("relations-{:04}.jsonl", idx + 1);
            let mut body = String::new();
            for item in chunk {
                body.push_str(&serde_json::to_string(item)?);
                body.push('\n');
            }
            let path = out_dir.join(&fname);
            reject_symlink(&path)?;
            fs::write(&path, body.as_bytes())?;
            digest_input.push_str(&fname);
            digest_input.push('\n');
            digest_input.push_str(&body);
            chunk_files.push(fname);
        }

        // Remove stale jsonl chunk files no longer produced.
        let keep: HashSet<&str> = chunk_files.iter().map(String::as_str).collect();
        if let Ok(entries) = fs::read_dir(&out_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if (name.starts_with("observations-") || name.starts_with("relations-"))
                    && name.ends_with(".jsonl")
                    && !keep.contains(name.as_str())
                {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }

        let manifest_sha256 = sha256_hex(&digest_input);
        let manifest = GitSyncManifest {
            format_version: GIT_SYNC_FORMAT_VERSION,
            project_key: pk.to_string(),
            exported_at: now_unix_secs(),
            observation_count: obs_records.len(),
            relation_count: rel_records.len(),
            chunk_files: chunk_files.clone(),
            sha256: manifest_sha256.clone(),
        };
        let manifest_path = out_dir.join("manifest.json");
        reject_symlink(&manifest_path)?;
        fs::write(&manifest_path, serde_json::to_string_pretty(&manifest)?)?;

        Ok(GitSyncExportReport {
            project_key: pk.to_string(),
            memory_dir: out_dir.to_string_lossy().into_owned(),
            exported_observations: obs_records.len(),
            exported_relations: rel_records.len(),
            skipped_non_project_scope,
            chunk_files,
            manifest_sha256,
        })
    }

    /// Idempotently import `.kite/memory/*.jsonl` chunks described by `manifest.json` into
    /// `project_key`. Strictly enforces `scope = 'project'`, secret-scrubbing, and `memory_guard`.
    pub fn import_project_git_chunks(
        &self,
        project_key: &str,
        repo_dir: &Path,
    ) -> Result<GitSyncImportReport> {
        let pk = project_key.trim();
        if pk.is_empty() {
            return Err(CtxError::InvalidInput(
                "project_key cannot be empty".to_string(),
            ));
        }

        reject_symlink(&repo_dir.join(".kite"))?;
        let in_dir = memory_sync_dir(repo_dir);
        let manifest_path = in_dir.join("manifest.json");
        reject_symlink(&in_dir)?;
        reject_symlink(&manifest_path)?;
        if !manifest_path.is_file() {
            return Err(CtxError::NotFound(format!(
                "git sync manifest not found at '{}'",
                manifest_path.display()
            )));
        }

        let manifest_raw = fs::read_to_string(&manifest_path)?;
        let manifest: GitSyncManifest = serde_json::from_str(&manifest_raw)?;

        let mut obs_chunks: Vec<GitChunkObservation> = Vec::new();
        let mut rel_chunks: Vec<GitChunkRelation> = Vec::new();

        for fname in &manifest.chunk_files {
            ensure_safe_chunk_filename(fname)?;
            let path = in_dir.join(fname);
            reject_symlink(&path)?;
            let raw = fs::read_to_string(&path)?;
            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if fname.starts_with("observations-") {
                    let rec: GitChunkObservation = serde_json::from_str(trimmed)?;
                    obs_chunks.push(rec);
                } else if fname.starts_with("relations-") {
                    let rec: GitChunkRelation = serde_json::from_str(trimmed)?;
                    rel_chunks.push(rec);
                }
            }
        }

        let mut report = GitSyncImportReport {
            project_key: pk.to_string(),
            ..Default::default()
        };
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let origin_node = get_node_id(&tx)?;
            let mut sync_to_id: HashMap<String, i64> = HashMap::new();

            for rec in obs_chunks {
                if !rec.scope.trim().eq_ignore_ascii_case("project") {
                    report.skipped_observations += 1;
                    continue;
                }
                let title_scan = crate::memory_guard::scan_and_sanitize_memory_text(&rec.title);
                let content_scan = crate::memory_guard::scan_and_sanitize_memory_text(&rec.content);
                if title_scan.blocked || content_scan.blocked {
                    report.blocked_count += 1;
                    continue;
                }
                if title_scan.redacted || content_scan.redacted {
                    report.redacted_count += 1;
                }
                let clean_title = title_scan.sanitized_text;
                let clean_content = content_scan.sanitized_text;
                let content_hash = compute_content_hash(&clean_title, &clean_content);
                let summary = build_summary(&clean_content);
                let obs_type = normalize_obs_type(&rec.obs_type);
                let norm_status = normalize_observation_status(Some(&rec.status));
                let review_after = rec
                    .review_after
                    .or_else(|| Some(rec.updated_at + default_decay_secs(&obs_type)));

                let existing: Option<(i64, String, String, String, String, bool, i64, i64, String, String)> = tx
                    .query_row(
                        "SELECT id, project_key, scope, content_hash, status, pinned, updated_at, revision_count, title, content
                         FROM pm_observations WHERE sync_id = ?1",
                        params![rec.sync_id],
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
                    eid,
                    local_project_key,
                    local_scope,
                    local_hash,
                    local_status,
                    local_pinned,
                    local_updated,
                    local_rev,
                    local_title,
                    local_content,
                )) = existing
                {
                    if local_project_key != pk || !local_scope.eq_ignore_ascii_case("project") {
                        report.skipped_observations += 1;
                        continue;
                    }
                    sync_to_id.insert(rec.sync_id.clone(), eid);
                    if local_hash == content_hash
                        && local_status == norm_status
                        && local_pinned == rec.pinned
                    {
                        report.skipped_observations += 1;
                        continue;
                    }
                    if rec.updated_at > local_updated {
                        tx.execute(
                            "INSERT INTO pm_observation_versions (observation_id, revision, title, content, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5)",
                            params![eid, local_rev, local_title, local_content, local_updated],
                        )?;
                        let seq = next_change_seq(&tx)?;
                        tx.execute(
                            "UPDATE pm_observations
                             SET obs_type = ?1, topic_key = ?2, title = ?3, content = ?4,
                                 summary = ?5, pinned = ?6, status = ?7, review_after = ?8,
                                 revision_count = ?9, origin_node = ?10, updated_seq = ?11,
                                 content_hash = ?12, deleted_at = NULL, updated_at = ?13
                             WHERE id = ?14",
                            params![
                                obs_type,
                                rec.topic_key,
                                clean_title,
                                clean_content,
                                summary,
                                i64::from(rec.pinned),
                                norm_status,
                                review_after,
                                local_rev + 1,
                                origin_node,
                                seq,
                                content_hash,
                                rec.updated_at,
                                eid
                            ],
                        )?;
                        report.updated_observations += 1;
                    } else {
                        report.skipped_observations += 1;
                    }
                    continue;
                }

                let seq = next_change_seq(&tx)?;
                tx.execute(
                    "INSERT INTO pm_observations (
                        sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                        source_kind, source_ref, source_agent, session_id, pinned, status,
                        review_after, revision_count, origin_node, updated_seq, content_hash,
                        deleted_at, created_at, updated_at
                     ) VALUES (?1, ?2, 'project', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, ?11, ?12,
                               ?13, ?14, ?15, ?16, ?17, NULL, ?18, ?19)",
                    params![
                        rec.sync_id,
                        pk,
                        obs_type,
                        rec.topic_key,
                        clean_title,
                        clean_content,
                        summary,
                        rec.source_kind,
                        rec.source_ref,
                        rec.source_agent,
                        i64::from(rec.pinned),
                        norm_status,
                        review_after,
                        rec.revision_count.max(1),
                        origin_node,
                        seq,
                        content_hash,
                        rec.created_at,
                        rec.updated_at
                    ],
                )?;
                sync_to_id.insert(rec.sync_id, tx.last_insert_rowid());
                report.imported_observations += 1;
            }

            for rel in rel_chunks {
                let src_id = match sync_to_id.get(&rel.source_sync_id).copied() {
                    Some(id) => Some(id),
                    None => tx
                        .query_row(
                            "SELECT id FROM pm_observations WHERE sync_id = ?1 AND project_key = ?2 AND scope = 'project'",
                            params![rel.source_sync_id, pk],
                            |r| r.get(0),
                        )
                        .optional()?,
                };
                let dst_id = match sync_to_id.get(&rel.target_sync_id).copied() {
                    Some(id) => Some(id),
                    None => tx
                        .query_row(
                            "SELECT id FROM pm_observations WHERE sync_id = ?1 AND project_key = ?2 AND scope = 'project'",
                            params![rel.target_sync_id, pk],
                            |r| r.get(0),
                        )
                        .optional()?,
                };
                let (Some(src_id), Some(dst_id)) = (src_id, dst_id) else {
                    continue;
                };
                if src_id == dst_id {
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
                    params![src_id, dst_id, norm_rel],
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
                let conf = if rel.confidence.is_finite() {
                    rel.confidence.clamp(0.0, 1.0)
                } else {
                    1.0
                };
                let norm_status = normalize_judgment_status(&rel.judgment_status);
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
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                    params![
                        src_id,
                        dst_id,
                        norm_rel,
                        clean_reason,
                        clean_evidence,
                        conf,
                        norm_status,
                        rel_sync_id,
                        rel.marked_by_actor,
                        rel.model_provenance,
                        seq,
                        rel.created_at,
                        rel.updated_at
                    ],
                )?;
                if norm_rel == "supersedes" && norm_status == "confirmed" {
                    let dst_seq = next_change_seq(&tx)?;
                    tx.execute(
                        "UPDATE pm_observations SET status = 'superseded', updated_seq = ?1, updated_at = ?2 WHERE id = ?3",
                        params![dst_seq, now, dst_id],
                    )?;
                }
                report.imported_relations += 1;
            }

            tx.commit()?;
            Ok(report)
        })
    }
}
