use rusqlite::{params, OptionalExtension};

use crate::error::{CtxError, Result};
use crate::store::now_unix_secs;
use crate::tokens::sha256_hex;

use super::sanitize::{
    build_fts_match_query, clip_chars_with_ellipsis, compute_content_hash, escape_like,
    next_prompt_sync_id, MAX_SEARCH_LIMIT,
};
use super::types::{MemoryPrompt, PassiveCaptureReport, SaveObservationInput};
use super::{get_node_id, next_change_seq, ProjectMemoryStore};

impl ProjectMemoryStore {
    /// Persist a secret-scrubbed, security-scanned prompt entry for `project_key`.
    /// Deduplicates exact duplicate content within the same `(project_key, session_id)`.
    pub fn save_prompt(
        &self,
        project_key: &str,
        session_id: Option<&str>,
        role: &str,
        content: &str,
    ) -> Result<MemoryPrompt> {
        let pk = project_key.trim();
        if pk.is_empty() {
            return Err(CtxError::InvalidInput(
                "project_key cannot be empty".to_string(),
            ));
        }
        let raw_content = content.trim();
        if raw_content.is_empty() {
            return Err(CtxError::InvalidInput(
                "prompt content cannot be empty".to_string(),
            ));
        }

        let scan = crate::memory_guard::scan_and_sanitize_memory_text(raw_content);
        if scan.blocked {
            return Err(CtxError::InvalidInput(
                "prompt rejected by security scan (prompt injection or exfiltration pattern detected)"
                    .to_string(),
            ));
        }
        let clean_content = scan.sanitized_text;
        let content_hash = sha256_hex(&clean_content);
        let clean_role = {
            let r = role.trim().to_ascii_lowercase();
            if r.is_empty() {
                "user".to_string()
            } else {
                r
            }
        };
        let clean_session = session_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            // Deduplicate identical prompt within the same project + session.
            let existing: Option<MemoryPrompt> = tx
                .query_row(
                    "SELECT id, sync_id, project_key, session_id, role, content, content_hash, origin_node, created_at
                     FROM pm_prompts
                     WHERE project_key = ?1
                       AND content_hash = ?2
                       AND COALESCE(session_id, '') = COALESCE(?3, '')
                     ORDER BY id DESC
                     LIMIT 1",
                    params![pk, content_hash, clean_session],
                    map_prompt_row,
                )
                .optional()?;
            if let Some(found) = existing {
                return Ok(found);
            }

            let origin_node = get_node_id(&tx)?;
            let seq = next_change_seq(&tx)?;
            let sync_id = next_prompt_sync_id(pk, &content_hash, now);
            tx.execute(
                "INSERT INTO pm_prompts (
                    sync_id, project_key, session_id, role, content, content_hash,
                    origin_node, updated_seq, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    sync_id,
                    pk,
                    clean_session,
                    clean_role,
                    clean_content,
                    content_hash,
                    origin_node,
                    seq,
                    now
                ],
            )?;
            let id = tx.last_insert_rowid();
            let inserted = tx.query_row(
                "SELECT id, sync_id, project_key, session_id, role, content, content_hash, origin_node, created_at
                 FROM pm_prompts WHERE id = ?1",
                params![id],
                map_prompt_row,
            )?;
            tx.commit()?;
            Ok(inserted)
        })
    }

    /// Search persisted prompts using FTS5 (`pm_prompts_fts`) with a LIKE fallback.
    pub fn search_prompts(
        &self,
        project_key: Option<&str>,
        query: Option<&str>,
        session_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<MemoryPrompt>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let capped = limit.clamp(1, MAX_SEARCH_LIMIT) as i64;
        let pk = project_key.map(str::trim).filter(|s| !s.is_empty());
        let sid = session_id.map(str::trim).filter(|s| !s.is_empty());
        let q = query.map(str::trim).filter(|s| !s.is_empty());

        self.store.with_conn(|conn| {
            if let Some(q_str) = q {
                if let Some(match_expr) = build_fts_match_query(q_str) {
                    let mut sql = String::from(
                        "SELECT p.id, p.sync_id, p.project_key, p.session_id, p.role,
                                p.content, p.content_hash, p.origin_node, p.created_at
                         FROM pm_prompts_fts
                         JOIN pm_prompts p ON p.id = pm_prompts_fts.rowid
                         WHERE pm_prompts_fts MATCH ?1",
                    );
                    let mut dyn_params: Vec<rusqlite::types::Value> =
                        vec![rusqlite::types::Value::Text(match_expr)];
                    if let Some(proj) = pk {
                        dyn_params.push(rusqlite::types::Value::Text(proj.to_string()));
                        sql.push_str(&format!(" AND p.project_key = ?{}", dyn_params.len()));
                    }
                    if let Some(s) = sid {
                        dyn_params.push(rusqlite::types::Value::Text(s.to_string()));
                        sql.push_str(&format!(" AND p.session_id = ?{}", dyn_params.len()));
                    }
                    dyn_params.push(rusqlite::types::Value::Integer(capped));
                    sql.push_str(&format!(
                        " ORDER BY bm25(pm_prompts_fts) ASC, p.created_at DESC LIMIT ?{}",
                        dyn_params.len()
                    ));
                    if let Ok(mut stmt) = conn.prepare(&sql) {
                        if let Ok(mapped) = stmt.query_map(
                            rusqlite::params_from_iter(dyn_params),
                            map_prompt_row,
                        ) {
                            let rows: Vec<MemoryPrompt> = mapped.flatten().collect();
                            if !rows.is_empty() {
                                return Ok(rows);
                            }
                        }
                    }
                }
            }

            // LIKE fallback or unfiltered recent listing
            let mut sql = String::from(
                "SELECT p.id, p.sync_id, p.project_key, p.session_id, p.role,
                        p.content, p.content_hash, p.origin_node, p.created_at
                 FROM pm_prompts p
                 WHERE 1=1",
            );
            let mut dyn_params: Vec<rusqlite::types::Value> = Vec::new();
            if let Some(proj) = pk {
                dyn_params.push(rusqlite::types::Value::Text(proj.to_string()));
                sql.push_str(&format!(" AND p.project_key = ?{}", dyn_params.len()));
            }
            if let Some(s) = sid {
                dyn_params.push(rusqlite::types::Value::Text(s.to_string()));
                sql.push_str(&format!(" AND p.session_id = ?{}", dyn_params.len()));
            }
            if let Some(q_str) = q {
                let needle = format!("%{}%", escape_like(q_str));
                dyn_params.push(rusqlite::types::Value::Text(needle));
                sql.push_str(&format!(
                    " AND p.content LIKE ?{} ESCAPE '\\'",
                    dyn_params.len()
                ));
            }
            dyn_params.push(rusqlite::types::Value::Integer(capped));
            sql.push_str(&format!(
                " ORDER BY p.created_at DESC, p.id DESC LIMIT ?{}",
                dyn_params.len()
            ));

            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(rusqlite::params_from_iter(dyn_params), map_prompt_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
    }

    /// Passively extract bulleted or numbered items under `## Key Learnings:` /
    /// `## Aprendizajes Clave:` headings and persist them as deduplicated `lesson` observations.
    pub fn capture_passive(
        &self,
        project_key: &str,
        content: &str,
        source: &str,
        session_id: Option<&str>,
    ) -> Result<PassiveCaptureReport> {
        let pk = project_key.trim();
        if pk.is_empty() {
            return Err(CtxError::InvalidInput(
                "project_key cannot be empty".to_string(),
            ));
        }

        let items = extract_key_learning_items(content);
        let mut report = PassiveCaptureReport {
            extracted: items.len(),
            ..Default::default()
        };

        let clean_source = {
            let s = source.trim();
            if s.is_empty() {
                "passive_capture"
            } else {
                s
            }
        };

        for raw_item in items {
            let scan = crate::memory_guard::scan_and_sanitize_memory_text(&raw_item);
            if scan.blocked {
                report.skipped_blocked += 1;
                continue;
            }
            let sanitized = scan.sanitized_text.trim().to_string();
            if sanitized.is_empty() {
                continue;
            }

            let title = derive_learning_title(&sanitized);
            let content_hash = compute_content_hash(&title, &sanitized);

            let exists: bool = self.store.with_conn(|conn| {
                let found: i64 = conn.query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM pm_observations
                        WHERE project_key = ?1
                          AND content_hash = ?2
                          AND deleted_at IS NULL
                    )",
                    params![pk, content_hash],
                    |r| r.get(0),
                )?;
                Ok(found != 0)
            })?;

            if exists {
                report.deduplicated += 1;
                continue;
            }

            let saved = self.save_observation(SaveObservationInput {
                project_key: pk.to_string(),
                scope: "project".to_string(),
                obs_type: "lesson".to_string(),
                topic_key: None,
                title,
                content: sanitized,
                source_kind: "passive_capture".to_string(),
                source_ref: clean_source.to_string(),
                source_agent: None,
                session_id: session_id.map(str::to_string),
                pinned: false,
                status: None,
            })?;
            report.saved += 1;
            report.saved_ids.push(saved.observation.id);
        }

        Ok(report)
    }
}

pub(crate) fn extract_key_learning_items(content: &str) -> Vec<String> {
    let mut items = Vec::new();
    let mut in_section = false;
    let mut section_heading_level: usize = 0;

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some((level, heading_text)) = parse_markdown_heading(trimmed) {
            let normalized = heading_text
                .trim()
                .trim_end_matches(':')
                .trim()
                .to_ascii_lowercase();
            if normalized == "key learnings" || normalized == "aprendizajes clave" {
                in_section = true;
                section_heading_level = level;
                continue;
            }
            if in_section && level <= section_heading_level {
                in_section = false;
                continue;
            }
        }

        // Also detect standalone bold headers like `**Key Learnings:**`
        let lower_plain = trimmed
            .trim_matches('*')
            .trim()
            .trim_end_matches(':')
            .trim()
            .to_ascii_lowercase();
        if (trimmed.starts_with("**") && trimmed.ends_with("**"))
            && (lower_plain == "key learnings" || lower_plain == "aprendizajes clave")
        {
            in_section = true;
            section_heading_level = 6;
            continue;
        }

        if !in_section {
            continue;
        }

        if let Some(item) = strip_list_prefix(trimmed) {
            if !item.is_empty() {
                items.push(item.to_string());
            }
        }
    }

    items
}

fn parse_markdown_heading(line: &str) -> Option<(usize, &str)> {
    let hashes = line.bytes().take_while(|&b| b == b'#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    let rest = &line[hashes..];
    if !rest.starts_with(' ') && !rest.starts_with('\t') {
        return None;
    }
    Some((hashes, rest.trim()))
}

fn strip_list_prefix(line: &str) -> Option<&str> {
    if let Some(rest) = line
        .strip_prefix("- ")
        .or_else(|| line.strip_prefix("* "))
        .or_else(|| line.strip_prefix("• "))
    {
        return Some(rest.trim());
    }
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i > 0 && i + 1 < bytes.len() && (bytes[i] == b'.' || bytes[i] == b')') && bytes[i + 1] == b' ' {
        return Some(line[i + 2..].trim());
    }
    None
}

fn derive_learning_title(item: &str) -> String {
    let first_clause = item
        .split(['\n', '.'])
        .next()
        .unwrap_or(item)
        .replace("**", "")
        .trim()
        .to_string();
    let basis = if first_clause.is_empty() {
        item.to_string()
    } else {
        first_clause
    };
    clip_chars_with_ellipsis(&basis, 96)
}

fn map_prompt_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<MemoryPrompt> {
    Ok(MemoryPrompt {
        id: r.get(0)?,
        sync_id: r.get(1)?,
        project_key: r.get(2)?,
        session_id: r.get(3)?,
        role: r.get(4)?,
        content: r.get(5)?,
        content_hash: r.get(6)?,
        origin_node: r.get(7)?,
        created_at: r.get(8)?,
    })
}
