//! Idempotent session folding, KV-cache-safe injection replay, and hidden Windows breakaway worker.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::env_facts::families::{
    apply_observation_to_facts, forget_facts, load_facts, load_forgotten, render_facts_block,
    select_and_render_facts, unforget_facts, upsert_fact, EnvFactRecord, FactFamily, FactParams,
    MAX_FACTS, MAX_TOKENS,
};
use crate::env_facts::lifecycle::FactState;
use crate::env_facts::proposer::{
    accept_proposed_candidates, build_proposer_view, CompiledDetector, DetectorSpec,
    ProposerBackend, PROPOSE_CADENCE,
};
use crate::env_facts::observe::{observe_trace, TaskObservation};
use crate::error::Result;
use crate::project_memory::ProjectMemoryStore;
use crate::store::{now_unix_secs, ContextStore};
use crate::trace::{discover_host_sessions, AgentHost, HostFilter, SessionTrace};

/// Default stale threshold (seconds) for catching up unfolded sessions on `SessionStart`.
pub const DEFAULT_STALE_SESSION_SECS: u64 = 600;

/// Result of rendering environment facts for a `SessionStart` hook or envelope.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionFactsRender {
    pub injected_ids: Vec<String>,
    pub rendered_block: String,
    pub replayed: bool,
}

/// Summary returned after folding a session trace into `repo_env_facts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoldSummary {
    pub session_id: String,
    pub host: String,
    pub repo_key: String,
    pub facts_updated: usize,
    pub proposed_added: usize,
    pub imported: bool,
}

/// Summary of zero-LLM passive learning capture, 3-layer env-fact deduplication, and
/// contradiction `needs_review` flagging executed when syncing fold signals into project memory.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoldMemorySyncStats {
    pub learnings_extracted: usize,
    pub learnings_saved: usize,
    pub learnings_deduped_against_env_facts: usize,
    pub observations_flagged_needs_review: usize,
    pub session_touched: bool,
}

/// Candidate unfolded session discovered for catch-up folding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingStaleSession {
    pub session_id: String,
    pub host: String,
    pub transcript_path: Option<PathBuf>,
    pub from_pending_queue: bool,
}

/// High-level SQLite-backed store for environment facts, session injections, and folding.
#[derive(Clone)]
pub struct EnvFactsStore {
    store: ContextStore,
}

impl EnvFactsStore {
    pub fn new(store: ContextStore) -> Self {
        Self { store }
    }

    pub fn store(&self) -> &ContextStore {
        &self.store
    }

    /// Render environment facts for `session_id`, replaying the exact persisted block from
    /// `session_injections` when present so resumed sessions preserve the provider KV cache.
    pub fn render_for_session(
        &self,
        session_id: &str,
        host: &str,
        repo_key: &str,
        is_fresh: bool,
    ) -> Result<Option<SessionFactsRender>> {
        let existing: Option<(String, String)> = self.store.with_conn(|conn| {
            conn.query_row(
                "SELECT injected_ids_json, rendered_block
                 FROM session_injections
                 WHERE session_id = ?1 AND host = ?2",
                params![session_id, host],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(Into::into)
        })?;

        if let Some((ids_json, rendered_block)) = existing {
            let injected_ids: Vec<String> = serde_json::from_str(&ids_json).unwrap_or_default();
            return Ok(Some(SessionFactsRender {
                injected_ids,
                rendered_block,
                replayed: true,
            }));
        }

        if !is_fresh {
            return Ok(None);
        }

        let facts = load_facts(&self.store, repo_key, host)?;
        let selected = select_and_render_facts(&facts, MAX_FACTS, MAX_TOKENS);
        if selected.is_empty() {
            return Ok(None);
        }

        let injected_ids: Vec<String> = selected.iter().map(|s| s.fact_id.clone()).collect();
        let rendered_block = render_facts_block(&selected);
        let ids_json = serde_json::to_string(&injected_ids)?;
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO session_injections (
                    session_id, host, repo_key, injected_ids_json, rendered_block, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(session_id, host) DO NOTHING",
                params![
                    session_id,
                    host,
                    repo_key,
                    ids_json,
                    rendered_block,
                    now
                ],
            )?;
            Ok(())
        })?;

        Ok(Some(SessionFactsRender {
            injected_ids,
            rendered_block,
            replayed: false,
        }))
    }

    /// Idempotently fold a [`SessionTrace`] into `repo_env_facts` and record it in
    /// `folded_sessions`. A session with `status = 'folded'` never folds twice.
    pub fn fold_trace(
        &self,
        trace: &SessionTrace,
        repo_key: &str,
        imported: bool,
        proposer_backend: Option<&dyn ProposerBackend>,
    ) -> Result<Option<FoldSummary>> {
        let host = trace.host.as_str();
        let existing_status: Option<String> = self.store.with_conn(|conn| {
            conn.query_row(
                "SELECT status FROM folded_sessions WHERE session_id = ?1 AND host = ?2",
                params![trace.session_id, host],
                |r| r.get(0),
            )
            .optional()
            .map_err(Into::into)
        })?;

        if matches!(existing_status.as_deref(), Some("folded")) {
            return Ok(None);
        }

        let injected_ids: BTreeSet<String> = self
            .store
            .with_conn(|conn| {
                let raw: Option<String> = conn
                    .query_row(
                        "SELECT injected_ids_json FROM session_injections
                         WHERE session_id = ?1 AND host = ?2",
                        params![trace.session_id, host],
                        |r| r.get(0),
                    )
                    .optional()?;
                Ok(raw)
            })?
            .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
            .map(|v| v.into_iter().collect())
            .unwrap_or_default();

        let obs = observe_trace(trace);
        let now = now_unix_secs();
        let mut facts_map: BTreeMap<String, EnvFactRecord> = load_facts(&self.store, repo_key, host)?
            .into_iter()
            .map(|f| (f.fact_id.clone(), f))
            .collect();
        let prior_states: BTreeMap<String, (FactState, usize)> = facts_map
            .iter()
            .map(|(id, rec)| (id.clone(), (rec.lifecycle.state, rec.lifecycle.contradicts.len())))
            .collect();
        let forgotten = load_forgotten(&self.store, repo_key, host)?;

        let mut facts_updated = apply_observation_to_facts(
            &obs,
            repo_key,
            host,
            &mut facts_map,
            &forgotten,
            &injected_ids,
            now,
        );

        // Evaluate host-executable detectors on any existing Proposed facts
        facts_updated += evaluate_proposed_detectors(&obs, &mut facts_map, now);

        for rec in facts_map.values() {
            upsert_fact(&self.store, rec)?;
        }

        // Optional Stage-2 proposer
        let mut proposed_added = 0usize;
        if let Some(backend) = proposer_backend {
            if !imported {
                let folded_count: usize = self.store.with_conn(|conn| {
                    let cnt: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM folded_sessions
                         WHERE repo_key = ?1 AND host = ?2 AND status = 'folded'",
                        params![repo_key, host],
                        |r| r.get(0),
                    )?;
                    Ok(cnt.max(0) as usize)
                })?;

                if (folded_count + 1) % PROPOSE_CADENCE == 0 {
                    let all_facts: Vec<EnvFactRecord> = facts_map.values().cloned().collect();
                    let view = build_proposer_view(repo_key, host, &[obs], &all_facts);
                    if let Ok(resp) = backend.propose(&view) {
                        let accepted = accept_proposed_candidates(
                            repo_key,
                            host,
                            resp.candidates,
                            &all_facts,
                            &forgotten,
                            now,
                        );
                        proposed_added = accepted.len();
                        for rec in accepted {
                            upsert_fact(&self.store, &rec)?;
                        }
                    }
                }
            }
        }

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO folded_sessions (
                    session_id, host, repo_key, transcript_path, status, imported,
                    prompts, effective_tokens, priced_by, optimizer_tokens, folded_at
                 ) VALUES (?1, ?2, ?3, NULL, 'folded', ?4, ?5, NULL, NULL, 0, ?6)
                 ON CONFLICT(session_id, host) DO UPDATE SET
                    repo_key = excluded.repo_key,
                    status = 'folded',
                    imported = excluded.imported,
                    prompts = excluded.prompts,
                    folded_at = excluded.folded_at",
                params![
                    trace.session_id,
                    host,
                    repo_key,
                    i64::from(imported),
                    trace.prompts as i64,
                    now
                ],
            )?;
            Ok(())
        })?;

        // Non-blocking / fail-open synergy: zero-LLM passive learning capture, 3-layer env-fact
        // deduplication, contradiction `needs_review` flagging, and session activity touch.
        let _ = self.sync_fold_signals_to_project_memory_inner(
            repo_key,
            &trace.session_id,
            trace,
            Some(&prior_states),
        );

        Ok(Some(FoldSummary {
            session_id: trace.session_id.clone(),
            host: host.to_string(),
            repo_key: repo_key.to_string(),
            facts_updated,
            proposed_added,
            imported,
        }))
    }

    /// Synchronize session-fold signals into [`ProjectMemoryStore`]:
    /// 1. Zero-LLM passive capture of `## Key Learnings:` / `## Aprendizajes Clave:` blocks.
    /// 2. 3-layer deduplication against already `ACTIVE` `repo_env_facts` for `(repo_key, host)`.
    /// 3. Non-destructive `needs_review` flagging (`review_after = now - 1`) on active
    ///    `config`/`bugfix`/`lesson` observations contradicted by newly promoted or contradicted facts.
    /// 4. Compact session activity touch via [`ProjectMemoryStore::session_end`] if tracked.
    pub fn sync_fold_signals_to_project_memory(
        &self,
        repo_key: &str,
        session_id: &str,
        trace: &SessionTrace,
    ) -> Result<FoldMemorySyncStats> {
        self.sync_fold_signals_to_project_memory_inner(repo_key, session_id, trace, None)
    }

    fn sync_fold_signals_to_project_memory_inner(
        &self,
        repo_key: &str,
        session_id: &str,
        trace: &SessionTrace,
        prior_states: Option<&BTreeMap<String, (FactState, usize)>>,
    ) -> Result<FoldMemorySyncStats> {
        let mut stats = FoldMemorySyncStats::default();
        let pk = repo_key.trim();
        let sid = session_id.trim();
        if pk.is_empty() {
            return Ok(stats);
        }

        let host = trace.host.as_str();
        let facts = load_facts(&self.store, pk, host)?;
        let active_facts: Vec<&EnvFactRecord> = facts
            .iter()
            .filter(|rec| rec.lifecycle.state == FactState::Active)
            .collect();

        // 1 & 2. Zero-LLM Passive Capture + 3-Layer Deduplication against ACTIVE env_facts.
        let mut raw_items: Vec<String> = Vec::new();
        for call in &trace.tool_calls {
            if let Some(ref out) = call.output_text {
                let lower = out.to_ascii_lowercase();
                if lower.contains("key learnings") || lower.contains("aprendizajes clave") {
                    raw_items.extend(
                        crate::project_memory::prompts::extract_key_learning_items(out),
                    );
                }
            }
        }
        stats.learnings_extracted = raw_items.len();

        let mut kept_items: Vec<String> = Vec::new();
        for item in raw_items {
            if duplicates_active_env_fact(&item, &active_facts) {
                stats.learnings_deduped_against_env_facts += 1;
            } else {
                kept_items.push(item);
            }
        }

        let pm = ProjectMemoryStore::new(self.store.clone());
        if !kept_items.is_empty() {
            let mut block = String::from("## Key Learnings:\n");
            for item in &kept_items {
                block.push_str("- ");
                block.push_str(item);
                block.push('\n');
            }
            let sid_opt = (!sid.is_empty()).then_some(sid);
            if let Ok(cap) = pm.capture_passive(pk, &block, &format!("fold:{host}"), sid_opt) {
                stats.learnings_saved = cap.saved;
            }
        }

        // 3. Contradiction flagging (`needs_review` via `review_after = now - 1`).
        let mut contradiction_targets: Vec<(String, Option<String>)> = Vec::new();
        for rec in &facts {
            let (newly_promoted, fresh_contradiction) = match prior_states {
                Some(prior) => {
                    let (prev_state, prev_contradicts) = prior
                        .get(&rec.fact_id)
                        .copied()
                        .unwrap_or((FactState::Candidate, 0));
                    let promoted = prev_state != FactState::Active
                        && rec.lifecycle.state == FactState::Active
                        && (rec.lifecycle.high_stakes
                            || matches!(
                                rec.family,
                                FactFamily::AbsentTool | FactFamily::FormRepair
                            ));
                    let contradicted = rec.lifecycle.contradicts.len() > prev_contradicts;
                    (promoted, contradicted)
                }
                None => {
                    let promoted = rec.lifecycle.state == FactState::Active
                        && (rec.lifecycle.high_stakes
                            || matches!(
                                rec.family,
                                FactFamily::AbsentTool | FactFamily::FormRepair
                            ))
                        && !sid.is_empty()
                        && rec
                            .lifecycle
                            .confirms
                            .last()
                            .is_some_and(|e| e.session_id == sid);
                    let contradicted = !sid.is_empty()
                        && rec
                            .lifecycle
                            .contradicts
                            .iter()
                            .any(|e| e.session_id == sid);
                    (promoted, contradicted)
                }
            };

            if !newly_promoted && !fresh_contradiction {
                continue;
            }

            collect_contradiction_targets(rec, fresh_contradiction, &mut contradiction_targets);
        }

        if !contradiction_targets.is_empty() {
            stats.observations_flagged_needs_review =
                flag_contradicted_observations(&self.store, pk, &contradiction_targets)?;
        }

        // 4. Touch tracked session in `pm_sessions` without overriding `finalized` status.
        if !sid.is_empty() {
            let should_touch: bool = self
                .store
                .with_conn(|conn| {
                    let status: Option<String> = conn
                        .query_row(
                            "SELECT status FROM pm_sessions WHERE session_id = ?1",
                            params![sid],
                            |r| r.get(0),
                        )
                        .optional()?;
                    Ok(matches!(status.as_deref(), Some(s) if s != "finalized"))
                })
                .unwrap_or(false);
            if should_touch {
                if let Ok(Some(_)) = pm.session_end(sid, None) {
                    stats.session_touched = true;
                }
            }
        }

        Ok(stats)
    }

    pub fn list_facts(&self, repo_key: &str, host: &str) -> Result<Vec<EnvFactRecord>> {
        load_facts(&self.store, repo_key, host)
    }

    pub fn forget_facts(&self, repo_key: &str, host: &str, ids: &[String]) -> Result<usize> {
        forget_facts(&self.store, repo_key, host, ids)
    }

    pub fn unforget_facts(&self, repo_key: &str, host: &str, ids: &[String]) -> Result<usize> {
        unforget_facts(&self.store, repo_key, host, ids)
    }
}

fn evaluate_proposed_detectors(
    obs: &TaskObservation,
    facts_map: &mut BTreeMap<String, EnvFactRecord>,
    now_ts: i64,
) -> usize {
    let mut updated = 0usize;
    for rec in facts_map.values_mut() {
        if rec.family != FactFamily::Proposed {
            continue;
        }
        let Some(ref det_json) = rec.detector_json else {
            continue;
        };
        let Ok(spec) = serde_json::from_str::<DetectorSpec>(det_json) else {
            continue;
        };
        let Ok(compiled) = CompiledDetector::compile(spec) else {
            continue;
        };
        if !compiled.matches_scope(obs) {
            continue;
        }
        if compiled.matches_contradict(obs) {
            rec.lifecycle.update(false, &obs.session_id, "proposed", now_ts, false);
            rec.lifecycle.record_firing(false);
            rec.updated_at = now_ts;
            updated += 1;
        } else if compiled.matches_confirm(obs) {
            rec.lifecycle.update(true, &obs.session_id, "proposed", now_ts, false);
            rec.lifecycle.record_firing(compiled.matches_fired(obs));
            rec.updated_at = now_ts;
            updated += 1;
        } else if compiled.matches_fired(obs) {
            rec.lifecycle.record_firing(true);
            rec.updated_at = now_ts;
            updated += 1;
        }
    }
    updated
}

/// Spawn a detached background fold process (`kite ctx fold run ...`) using [`crate::hidden_command`]
/// with `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB` on Windows.
///
/// If spawning fails (for example, when a restricted parent Windows Job Object denies breakaway),
/// queues a `status = 'pending'` row in `folded_sessions` and returns `Ok(false)`.
pub fn spawn_detached_fold(
    store: &ContextStore,
    session_id: &str,
    host: &str,
    repo_root: &Path,
    transcript_path: &Path,
) -> Result<bool> {
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("kite"));
    let mut cmd = crate::hidden_command(exe);
    cmd.args(["ctx", "fold", "run", "--session", session_id, "--host", host])
        .arg("--cwd")
        .arg(repo_root)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        cmd.creation_flags(
            CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB,
        );
    }

    match cmd.spawn() {
        Ok(_child) => Ok(true),
        Err(_) => {
            let repo_key = crate::economy_config::derive_canonical_repo_key(repo_root);
            let now = now_unix_secs();
            let tpath = transcript_path.to_string_lossy().to_string();
            store.with_conn(|conn| {
                conn.execute(
                    "INSERT INTO folded_sessions (
                        session_id, host, repo_key, transcript_path, status, imported,
                        prompts, effective_tokens, priced_by, optimizer_tokens, folded_at
                     ) VALUES (?1, ?2, ?3, ?4, 'pending', 0, NULL, NULL, NULL, 0, ?5)
                     ON CONFLICT(session_id, host) DO NOTHING",
                    params![session_id, host, repo_key, tpath, now],
                )?;
                Ok(())
            })?;
            Ok(false)
        }
    }
}

/// Find pending queued sessions and stale unfolded sessions on disk (older than `stale_secs`,
/// default `600`) for catch-up folding on `SessionStart`.
pub fn pending_stale_sessions(
    store: &ContextStore,
    home: &Path,
    host: &str,
    repo_key: &str,
    exclude_session_id: Option<&str>,
    stale_secs: u64,
) -> Result<Vec<PendingStaleSession>> {
    let mut out = Vec::new();
    let mut seen_ids = BTreeSet::new();

    // 1. Pending rows from `folded_sessions`
    store.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT session_id, transcript_path
             FROM folded_sessions
             WHERE host = ?1 AND repo_key = ?2 AND status = 'pending'",
        )?;
        let mut rows = stmt.query(params![host, repo_key])?;
        while let Some(r) = rows.next()? {
            let sid: String = r.get(0)?;
            if exclude_session_id == Some(sid.as_str()) {
                continue;
            }
            let tpath: Option<String> = r.get(1)?;
            seen_ids.insert(sid.clone());
            out.push(PendingStaleSession {
                session_id: sid,
                host: host.to_string(),
                transcript_path: tpath.map(PathBuf::from),
                from_pending_queue: true,
            });
        }
        Ok(())
    })?;

    // 2. Unfolded stale sessions on disk
    let filter = AgentHost::parse(host)
        .map(HostFilter::Single)
        .unwrap_or(HostFilter::All);
    let now = now_unix_secs().max(0) as u64;
    let discovered = discover_host_sessions(home, filter, Some(32));

    let already_folded: BTreeSet<String> = store.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT session_id FROM folded_sessions WHERE host = ?1 AND status != 'pending'",
        )?;
        let mut rows = stmt.query(params![host])?;
        let mut set = BTreeSet::new();
        while let Some(r) = rows.next()? {
            set.insert(r.get::<_, String>(0)?);
        }
        Ok(set)
    })?;

    for item in discovered {
        if exclude_session_id == Some(item.session_id.as_str()) {
            continue;
        }
        if seen_ids.contains(&item.session_id) || already_folded.contains(&item.session_id) {
            continue;
        }
        if now.saturating_sub(item.modified_unix_secs) >= stale_secs {
            seen_ids.insert(item.session_id.clone());
            out.push(PendingStaleSession {
                session_id: item.session_id,
                host: item.host.as_str().to_string(),
                transcript_path: Some(item.path),
                from_pending_queue: false,
            });
        }
    }

    Ok(out)
}

fn normalize_claim_for_dedup(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = true;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

fn claim_tokens(norm: &str) -> BTreeSet<&str> {
    norm.split_whitespace().filter(|t| t.len() >= 2).collect()
}

fn duplicates_active_env_fact(item: &str, active_facts: &[&EnvFactRecord]) -> bool {
    let norm_item = normalize_claim_for_dedup(item);
    if norm_item.is_empty() {
        return false;
    }
    let item_toks = claim_tokens(&norm_item);

    for rec in active_facts {
        if let Some(claim) = rec.claim() {
            let norm_claim = normalize_claim_for_dedup(&claim);
            if !norm_claim.is_empty() {
                if norm_item == norm_claim {
                    return true;
                }
                if norm_item.len() >= 12
                    && norm_claim.len() >= 12
                    && (norm_item.contains(&norm_claim) || norm_claim.contains(&norm_item))
                {
                    return true;
                }
                let claim_toks = claim_tokens(&norm_claim);
                let min_len = item_toks.len().min(claim_toks.len());
                if min_len >= 3 {
                    let overlap = item_toks.intersection(&claim_toks).count();
                    if overlap * 4 >= min_len * 3 {
                        return true;
                    }
                }
            }
        }

        match &rec.params {
            FactParams::FormRepair { bare_tool, .. } => {
                if let Some(working) = rec.params.working_form() {
                    let norm_bare = normalize_claim_for_dedup(bare_tool);
                    let norm_work = normalize_claim_for_dedup(&working);
                    if !norm_bare.is_empty()
                        && !norm_work.is_empty()
                        && norm_item.contains(&norm_work)
                        && contains_token_ci(&norm_item, &norm_bare)
                    {
                        return true;
                    }
                }
            }
            FactParams::AbsentTool { tool, .. } => {
                let norm_tool = normalize_claim_for_dedup(tool);
                if !norm_tool.is_empty()
                    && contains_token_ci(&norm_item, &norm_tool)
                    && (norm_item.contains("absent")
                        || norm_item.contains("not installed")
                        || norm_item.contains("missing")
                        || norm_item.contains("command not found")
                        || norm_item.contains("unavailable"))
                {
                    return true;
                }
            }
            _ => {}
        }
    }

    false
}

fn contains_token_ci(haystack: &str, needle: &str) -> bool {
    let n = needle.trim().to_ascii_lowercase();
    if n.is_empty() {
        return false;
    }
    let h = haystack.to_ascii_lowercase();
    let h_bytes = h.as_bytes();
    let n_len = n.len();
    let mut start = 0usize;
    while let Some(rel) = h[start..].find(&n) {
        let idx = start + rel;
        let end = idx + n_len;
        let left_ok = idx == 0 || !h_bytes[idx - 1].is_ascii_alphanumeric();
        let right_ok = end == h_bytes.len() || !h_bytes[end].is_ascii_alphanumeric();
        if left_ok && right_ok {
            return true;
        }
        start = idx + h[idx..].chars().next().map_or(1, char::len_utf8);
        if start >= h_bytes.len() {
            break;
        }
    }
    false
}

fn collect_contradiction_targets(
    rec: &EnvFactRecord,
    fresh_contradiction: bool,
    out: &mut Vec<(String, Option<String>)>,
) {
    match &rec.params {
        FactParams::AbsentTool { tool, .. } => {
            if !tool.trim().is_empty() {
                out.push((tool.trim().to_string(), None));
            }
        }
        FactParams::FormRepair { bare_tool, .. } => {
            let working = rec.params.working_form();
            if !bare_tool.trim().is_empty() {
                if fresh_contradiction {
                    out.push((bare_tool.trim().to_string(), None));
                    if let Some(w) = working {
                        out.push((w, None));
                    }
                } else {
                    out.push((bare_tool.trim().to_string(), working));
                }
            }
        }
        FactParams::ArgRepair { tool, .. } => {
            if !tool.trim().is_empty() {
                out.push((tool.trim().to_string(), None));
            }
        }
        FactParams::EnvValue { tool, var_name } => {
            if !tool.trim().is_empty() {
                let exempt = if fresh_contradiction {
                    None
                } else {
                    Some(var_name.clone())
                };
                out.push((tool.trim().to_string(), exempt));
            }
        }
        FactParams::Boundary { host_name } => {
            if !host_name.trim().is_empty() {
                out.push((host_name.trim().to_string(), None));
            }
        }
        FactParams::EmptyProbe { probe_form } => {
            if !probe_form.trim().is_empty() {
                out.push((probe_form.trim().to_string(), None));
            }
        }
        FactParams::Proposed { .. } => {}
    }
}

fn flag_contradicted_observations(
    store: &ContextStore,
    project_key: &str,
    targets: &[(String, Option<String>)],
) -> Result<usize> {
    let now = now_unix_secs();
    let stale_review_after = now.saturating_sub(1);
    store.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, title, content
             FROM pm_observations
             WHERE project_key = ?1
               AND deleted_at IS NULL
               AND status = 'active'
               AND obs_type IN ('config', 'bugfix', 'lesson')
               AND (review_after IS NULL OR review_after > ?2)",
        )?;
        let rows: Vec<(i64, String, String)> = stmt
            .query_map(params![project_key, now], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut to_flag = BTreeSet::new();
        for (id, title, content) in rows {
            let title_lower = title.to_ascii_lowercase();
            let content_lower = content.to_ascii_lowercase();
            for (broken, exemption) in targets {
                if !contains_token_ci(&title, broken) && !contains_token_ci(&content, broken) {
                    continue;
                }
                if let Some(ref working) = exemption {
                    let w_lower = working.to_ascii_lowercase();
                    if !w_lower.is_empty()
                        && (title_lower.contains(&w_lower) || content_lower.contains(&w_lower))
                    {
                        continue;
                    }
                }
                to_flag.insert(id);
                break;
            }
        }

        let mut flagged = 0usize;
        for obs_id in to_flag {
            let seq = crate::project_memory::next_change_seq(conn)?;
            flagged += conn.execute(
                "UPDATE pm_observations SET review_after = ?1, updated_seq = ?2 WHERE id = ?3",
                params![stale_review_after, seq, obs_id],
            )?;
        }
        Ok(flagged)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project_memory::SaveObservationInput;
    use crate::trace::{CanonicalToolKind, NormalizedToolCall};

    fn make_shell_call(cmd: &str, out: &str, exit_code: i32) -> NormalizedToolCall {
        NormalizedToolCall {
            name: "run_command".to_string(),
            canonical_kind: CanonicalToolKind::Shell,
            args_summary: cmd.to_string(),
            command: Some(cmd.to_string()),
            file_paths: Vec::new(),
            output_text: Some(out.to_string()),
            exit_code: Some(exit_code),
            is_error: exit_code != 0,
            cwd: Some("/repo".to_string()),
        }
    }

    fn make_trace(session_id: &str, calls: Vec<NormalizedToolCall>) -> SessionTrace {
        SessionTrace {
            session_id: session_id.to_string(),
            host: AgentHost::Claude,
            repo_root: Some(PathBuf::from("/repo")),
            model: Some("claude-sonnet".to_string()),
            prompts: 2,
            tool_calls: calls,
            cwds: vec!["/repo".to_string()],
            tool_catalog: BTreeMap::new(),
            usage: None,
        }
    }

    #[test]
    fn fold_syncs_passive_learnings_and_dedups_against_active_env_facts() {
        let store = ContextStore::open_in_memory().expect("in-memory");
        let ef = EnvFactsStore::new(store.clone());
        let pm = ProjectMemoryStore::new(store.clone());
        let repo_key = "kite-fold-sync";

        // Seed 3 sessions so FormRepair (`uv run pytest` instead of bare `pytest`) promotes to ACTIVE.
        for i in 1..=3 {
            let tr = make_trace(
                &format!("seed-{i}"),
                vec![
                    make_shell_call("pytest", "pytest: command not found", 127),
                    make_shell_call("uv run pytest", "2 passed", 0),
                ],
            );
            ef.fold_trace(&tr, repo_key, false, None).expect("fold seed");
        }

        // Track a session in pm_sessions so fold touches it.
        pm.session_start("sess-learn", repo_key, Some("claude"), Some("Learning session"))
            .expect("session_start");

        // Fold a session whose tool output contains both a duplicate env_fact learning
        // and a genuinely new architecture/lesson learning (in English + Spanish headings).
        let trace = make_trace(
            "sess-learn",
            vec![make_shell_call(
                "echo summary",
                "## Key Learnings:\n\
                 - Use `uv run pytest` instead of bare `pytest` (run_tests)\n\
                 - Always acquire the SQLite write lock before rotating delta sync cursors.\n\
                 \n\
                 ## Aprendizajes Clave:\n\
                 - Validar los symlinks antes de restaurar un backup del harness.\n",
                0,
            )],
        );
        let stats = ef
            .sync_fold_signals_to_project_memory(repo_key, "sess-learn", &trace)
            .expect("sync fold signals");

        assert_eq!(stats.learnings_extracted, 3);
        assert_eq!(stats.learnings_deduped_against_env_facts, 1);
        assert_eq!(stats.learnings_saved, 2);
        assert!(stats.session_touched);

        let lessons = pm
            .search_observations(repo_key, None, Some("lesson"), None, false, 10)
            .expect("search lessons");
        assert_eq!(lessons.len(), 2);
        assert!(lessons.iter().any(|l| l.title.contains("SQLite write lock")));
        assert!(lessons.iter().any(|l| l.title.contains("symlinks")));
        assert!(
            !lessons.iter().any(|l| l.title.contains("uv run pytest")),
            "active env_fact claim must not be duplicated into project memory"
        );
    }

    #[test]
    fn fold_flags_contradicted_observations_needs_review_without_mutating_content() {
        let store = ContextStore::open_in_memory().expect("in-memory");
        let ef = EnvFactsStore::new(store.clone());
        let pm = ProjectMemoryStore::new(store.clone());
        let repo_key = "kite-fold-contradict";

        let stale_obs = pm
            .save_observation(SaveObservationInput {
                project_key: repo_key.to_string(),
                scope: "project".to_string(),
                obs_type: "config".to_string(),
                topic_key: Some("config/test-runner".to_string()),
                title: "Run bare pytest in repo root".to_string(),
                content: "Execute bare pytest directly to run the Python test suite.".to_string(),
                source_kind: "manual".to_string(),
                source_ref: String::new(),
                source_agent: None,
                session_id: None,
                pinned: false,
                status: None,
            })
            .expect("seed stale obs");

        let accurate_obs = pm
            .save_observation(SaveObservationInput {
                project_key: repo_key.to_string(),
                scope: "project".to_string(),
                obs_type: "config".to_string(),
                topic_key: Some("config/test-runner-uv".to_string()),
                title: "Use uv run pytest for Python tests".to_string(),
                content: "Always invoke uv run pytest instead of bare pytest.".to_string(),
                source_kind: "manual".to_string(),
                source_ref: String::new(),
                source_agent: None,
                session_id: None,
                pinned: false,
                status: None,
            })
            .expect("seed accurate obs");

        // Record updated_seq before folding to confirm contradiction flagging bumps it for delta sync.
        let (stale_seq_before, accurate_seq_before): (i64, i64) = store
            .with_conn(|conn| {
                let s1: i64 = conn.query_row(
                    "SELECT updated_seq FROM pm_observations WHERE id = ?1",
                    params![stale_obs.observation.id],
                    |r| r.get(0),
                )?;
                let s2: i64 = conn.query_row(
                    "SELECT updated_seq FROM pm_observations WHERE id = ?1",
                    params![accurate_obs.observation.id],
                    |r| r.get(0),
                )?;
                Ok((s1, s2))
            })
            .expect("query initial updated_seq");

        // Promote FormRepair (bare `pytest` -> `uv run pytest`) across 3 folds.
        for i in 1..=3 {
            let tr = make_trace(
                &format!("promo-{i}"),
                vec![
                    make_shell_call("pytest", "pytest: command not found", 127),
                    make_shell_call("uv run pytest", "3 passed", 0),
                ],
            );
            ef.fold_trace(&tr, repo_key, false, None).expect("fold promo");
        }

        let now = now_unix_secs();
        let queue = pm
            .list_review_queue(repo_key, now, 10)
            .expect("review queue");
        assert!(
            queue.iter().any(|o| o.id == stale_obs.observation.id && o.needs_review),
            "stale observation referencing broken bare tool must be flagged needs_review"
        );
        assert!(
            !queue.iter().any(|o| o.id == accurate_obs.observation.id),
            "observation already recommending working form must not be falsely flagged"
        );

        // Verify content & title were NOT mutated or deleted, and updated_seq bumped for delta sync.
        let detail = pm
            .get_observation(stale_obs.observation.id)
            .expect("get obs")
            .expect("obs still exists");
        assert_eq!(detail.observation.title, stale_obs.observation.title);
        assert_eq!(detail.observation.content, stale_obs.observation.content);
        assert_eq!(detail.observation.status, "active");
        assert!(detail.observation.review_after.is_some_and(|ts| ts < now));

        let (stale_seq_after, accurate_seq_after): (i64, i64) = store
            .with_conn(|conn| {
                let s1: i64 = conn.query_row(
                    "SELECT updated_seq FROM pm_observations WHERE id = ?1",
                    params![stale_obs.observation.id],
                    |r| r.get(0),
                )?;
                let s2: i64 = conn.query_row(
                    "SELECT updated_seq FROM pm_observations WHERE id = ?1",
                    params![accurate_obs.observation.id],
                    |r| r.get(0),
                )?;
                Ok((s1, s2))
            })
            .expect("query updated updated_seq");
        assert!(
            stale_seq_after > stale_seq_before,
            "contradiction flagging must bump updated_seq for delta sync (before={stale_seq_before}, after={stale_seq_after})"
        );
        assert_eq!(
            accurate_seq_after, accurate_seq_before,
            "unflagged observation must not have its updated_seq churned"
        );
    }
}
