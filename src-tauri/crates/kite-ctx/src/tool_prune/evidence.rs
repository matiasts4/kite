//! Evidence accumulation, protection rules, and KV-cache quiet window for tool pruning.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::economy_config::{last_repo_activity, EconomyConfig, ToolPruneMode};
use crate::error::Result;
use crate::store::ContextStore;

/// Maximum time (24 hours) a pending prune proposal may wait for a quiet window before settling.
pub const PENDING_MAX_SECS: i64 = 86_400;

/// Multiplier applied to evidence thresholds for high-risk tools.
pub const HIGH_RISK_FACTOR: usize = 3;

/// Immutable work-surface and core Kite tools that must never be pruned.
pub const PROTECTED_TOOLS: &[&str] = &[
    "bash",
    "Bash",
    "PowerShell",
    "shell",
    "view",
    "read_file",
    "Read",
    "edit",
    "Edit",
    "MultiEdit",
    "str_replace",
    "apply_patch",
    "write",
    "Write",
    "create",
    "grep",
    "Grep",
    "glob",
    "Glob",
    "run_command",
    "edit_file",
    "write_file",
    "grep_search",
    "find_by_name",
    "list_dir",
    "kite_batch_search",
    "kite_outline",
    "kite_read_slices",
    "kite_run_checks",
    "kite_swarm",
    "deferred_wait",
];

/// High-risk tools requiring `HIGH_RISK_FACTOR` (3x) more unused evidence before proposal.
pub const HIGH_RISK_TOOLS: &[&str] = &["NotebookEdit", "image_media"];

/// Returns `true` if `tool_name` is in the immutable [`PROTECTED_TOOLS`] list.
pub fn is_protected_tool(tool_name: &str) -> bool {
    let trimmed = tool_name.trim();
    PROTECTED_TOOLS.iter().any(|&t| t == trimmed)
}

/// Returns `true` if `tool_name` is in [`HIGH_RISK_TOOLS`].
pub fn is_high_risk_tool(tool_name: &str) -> bool {
    let trimmed = tool_name.trim();
    HIGH_RISK_TOOLS.iter().any(|&t| t == trimmed)
}

/// Evaluates whether unused session/prompt counts meet the configured pruning threshold.
pub fn enough_evidence(
    sessions: usize,
    prompts: usize,
    cfg: &EconomyConfig,
    high_risk: bool,
) -> bool {
    let k = if high_risk { HIGH_RISK_FACTOR } else { 1 };
    let min_sessions = cfg.tool_prune_min_sessions.saturating_mul(k);
    let min_prompts = cfg.tool_prune_evidence.saturating_mul(k);
    let max_sessions = cfg.tool_prune_sessions.saturating_mul(k);
    (sessions >= min_sessions && prompts >= min_prompts) || sessions >= max_sessions
}

/// Persisted row in `tool_prune_evidence`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolEvidenceRow {
    pub repo_key: String,
    pub scope_target: String,
    pub role: String,
    pub tool_name: String,
    pub tool_desc: String,
    pub ever_used: bool,
    pub used_count: usize,
    pub unused_sessions: usize,
    pub unused_prompts: usize,
    pub live_unused_sessions: usize,
    pub live_unused_prompts: usize,
    pub high_risk: bool,
    pub last_seen_at: i64,
}

/// Candidate tool proposed for pruning.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PruneProposalItem {
    pub tool_name: String,
    pub unused_sessions: usize,
    pub unused_prompts: usize,
    pub live_unused_sessions: usize,
    pub live_unused_prompts: usize,
    pub high_risk: bool,
    pub auto_eligible: bool,
}

/// Result of folding one session's tool usage into `tool_prune_evidence`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PruneFoldResult {
    pub proposals: Vec<PruneProposalItem>,
    pub auto_pending: Vec<PruneProposalItem>,
    pub auto_unpruned: Vec<String>,
}

/// Persisted row in `tool_prune_applied`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppliedPruneRow {
    pub repo_key: String,
    pub scope_target: String,
    pub role: String,
    pub target_path: String,
    pub item_name: String,
    pub status: String,
    pub updated_at: i64,
}

/// Persisted row in `tool_prune_pending`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingPruneRow {
    pub repo_key: String,
    pub scope_target: String,
    pub role: String,
    pub items: Vec<PruneProposalItem>,
    pub target_root: String,
    pub proposed_at: i64,
    pub refused_reason: Option<String>,
    pub updated_at: i64,
}

/// Reason a pending prune proposal became ready to apply.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuietReadyReason {
    QuietWindowElapsed,
    MaxHoldReached,
}

/// Outcome of evaluating the KV-cache quiet window for pending prunes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum QuietWindowOutcome {
    Empty,
    Disabled,
    Waiting {
        remaining_secs: i64,
        items: Vec<PruneProposalItem>,
    },
    Ready {
        items: Vec<PruneProposalItem>,
        reason: QuietReadyReason,
    },
}

/// Compact summary of tool-pruning state for `(repo_key, scope_target, role)`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolPruneStatusSummary {
    pub tracked_tools: usize,
    pub applied_count: usize,
    pub kept_count: usize,
    pub pending_count: usize,
}

/// SQLite-backed store for tool-pruning evidence, pending quiet-window proposals, and applied state.
#[derive(Clone)]
pub struct ToolPruneStore {
    store: ContextStore,
}

impl ToolPruneStore {
    pub fn new(store: ContextStore) -> Self {
        Self { store }
    }

    pub fn store(&self) -> &ContextStore {
        &self.store
    }

    /// Upsert tool catalog entries into `tool_prune_evidence`.
    pub fn observe_catalog(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        catalog: &BTreeMap<String, String>,
    ) -> Result<()> {
        let now_secs = crate::store::now_unix_secs();
        self.observe_catalog_at(repo_key, scope_target, role, catalog, now_secs)
    }

    /// Upsert tool catalog entries into `tool_prune_evidence` at an explicit timestamp.
    pub fn observe_catalog_at(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        catalog: &BTreeMap<String, String>,
        now_secs: i64,
    ) -> Result<()> {
        if catalog.is_empty() {
            return Ok(());
        }
        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO tool_prune_evidence (
                        repo_key, scope_target, role, tool_name, tool_desc,
                        ever_used, used_count, unused_sessions, unused_prompts,
                        live_unused_sessions, live_unused_prompts, high_risk, last_seen_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, 0, 0, 0, 0, 0, 0, ?6, ?7)
                    ON CONFLICT(repo_key, scope_target, role, tool_name) DO UPDATE SET
                        tool_desc = CASE
                            WHEN excluded.tool_desc != '' THEN excluded.tool_desc
                            ELSE tool_prune_evidence.tool_desc
                        END,
                        high_risk = MAX(tool_prune_evidence.high_risk, excluded.high_risk),
                        last_seen_at = MAX(tool_prune_evidence.last_seen_at, excluded.last_seen_at)",
                )?;
                for (name, desc) in catalog {
                    let trimmed = name.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let hr = if is_high_risk_tool(trimmed) { 1i64 } else { 0i64 };
                    stmt.execute(params![
                        repo_key,
                        scope_target,
                        role,
                        trimmed,
                        desc,
                        hr,
                        now_secs
                    ])?;
                }
            }
            tx.commit()?;
            Ok(())
        })
    }

    /// Fold one session's tool usage into `tool_prune_evidence` and compute/hold proposals.
    #[allow(clippy::too_many_arguments)]
    pub fn record_session_usage(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        used_tools: &HashSet<String>,
        prompts: usize,
        imported: bool,
        cfg: &EconomyConfig,
        now_secs: i64,
    ) -> Result<PruneFoldResult> {
        let mut result = PruneFoldResult::default();
        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;

            // Ensure any used tools not yet in evidence are recorded as ever_used = 1.
            for tool in used_tools {
                let trimmed = tool.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let hr = if is_high_risk_tool(trimmed) { 1i64 } else { 0i64 };
                tx.execute(
                    "INSERT INTO tool_prune_evidence (
                        repo_key, scope_target, role, tool_name, tool_desc,
                        ever_used, used_count, unused_sessions, unused_prompts,
                        live_unused_sessions, live_unused_prompts, high_risk, last_seen_at
                    ) VALUES (?1, ?2, ?3, ?4, '', 1, 1, 0, 0, 0, 0, ?5, ?6)
                    ON CONFLICT(repo_key, scope_target, role, tool_name) DO NOTHING",
                    params![repo_key, scope_target, role, trimmed, hr, now_secs],
                )?;
            }

            // Read existing tracked tools for this scope.
            let tracked: Vec<(String, i64, i64, i64, i64, i64, i64)> = {
                let mut stmt = tx.prepare(
                    "SELECT tool_name, ever_used, unused_sessions, unused_prompts,
                            live_unused_sessions, live_unused_prompts, high_risk
                     FROM tool_prune_evidence
                     WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3
                     ORDER BY tool_name ASC",
                )?;
                let mut rows = stmt.query(params![repo_key, scope_target, role])?;
                let mut out = Vec::new();
                while let Some(r) = rows.next()? {
                    out.push((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ));
                }
                out
            };

            let prompt_inc = prompts as i64;
            for (tool_name, ever_used, _, _, _, _, _) in &tracked {
                if used_tools.contains(tool_name) {
                    tx.execute(
                        "UPDATE tool_prune_evidence
                         SET ever_used = 1,
                             used_count = used_count + 1,
                             unused_sessions = 0,
                             unused_prompts = 0,
                             live_unused_sessions = 0,
                             live_unused_prompts = 0,
                             last_seen_at = ?5
                         WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3 AND tool_name = ?4",
                        params![repo_key, scope_target, role, tool_name, now_secs],
                    )?;
                    let unpruned = tx.execute(
                        "UPDATE tool_prune_applied
                         SET status = 'kept', updated_at = ?5
                         WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3
                           AND item_name = ?4 AND status = 'applied'",
                        params![repo_key, scope_target, role, tool_name, now_secs],
                    )?;
                    if unpruned > 0 {
                        result.auto_unpruned.push(tool_name.clone());
                    }
                } else if *ever_used == 0 {
                    let live_sess_inc = if imported { 0i64 } else { 1i64 };
                    let live_prompt_inc = if imported { 0i64 } else { prompt_inc };
                    tx.execute(
                        "UPDATE tool_prune_evidence
                         SET unused_sessions = unused_sessions + 1,
                             unused_prompts = unused_prompts + ?5,
                             live_unused_sessions = live_unused_sessions + ?6,
                             live_unused_prompts = live_unused_prompts + ?7,
                             last_seen_at = ?8
                         WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3 AND tool_name = ?4",
                        params![
                            repo_key,
                            scope_target,
                            role,
                            tool_name,
                            prompt_inc,
                            live_sess_inc,
                            live_prompt_inc,
                            now_secs
                        ],
                    )?;
                }
            }

            // Collect kept or already-applied items to exclude from proposals.
            let excluded_items: HashSet<String> = {
                let mut stmt = tx.prepare(
                    "SELECT item_name FROM tool_prune_applied
                     WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3
                       AND status IN ('applied', 'kept')",
                )?;
                let mut rows = stmt.query(params![repo_key, scope_target, role])?;
                let mut set = HashSet::new();
                while let Some(r) = rows.next()? {
                    set.insert(r.get::<_, String>(0)?);
                }
                set
            };

            // Re-read updated evidence to compute proposals.
            let mut stmt = tx.prepare(
                "SELECT tool_name, ever_used, unused_sessions, unused_prompts,
                        live_unused_sessions, live_unused_prompts, high_risk
                 FROM tool_prune_evidence
                 WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3
                 ORDER BY tool_name ASC",
            )?;
            let mut rows = stmt.query(params![repo_key, scope_target, role])?;
            while let Some(r) = rows.next()? {
                let tool_name: String = r.get(0)?;
                let ever_used: i64 = r.get(1)?;
                let unused_sessions: i64 = r.get(2)?;
                let unused_prompts: i64 = r.get(3)?;
                let live_unused_sessions: i64 = r.get(4)?;
                let live_unused_prompts: i64 = r.get(5)?;
                let high_risk_flag: i64 = r.get(6)?;

                if ever_used != 0
                    || is_protected_tool(&tool_name)
                    || excluded_items.contains(&tool_name)
                {
                    continue;
                }

                let high_risk = high_risk_flag != 0 || is_high_risk_tool(&tool_name);
                let u_sess = unused_sessions.max(0) as usize;
                let u_prompts = unused_prompts.max(0) as usize;
                let l_sess = live_unused_sessions.max(0) as usize;
                let l_prompts = live_unused_prompts.max(0) as usize;

                if enough_evidence(u_sess, u_prompts, cfg, high_risk) {
                    let auto_eligible = enough_evidence(l_sess, l_prompts, cfg, high_risk);
                    let item = PruneProposalItem {
                        tool_name,
                        unused_sessions: u_sess,
                        unused_prompts: u_prompts,
                        live_unused_sessions: l_sess,
                        live_unused_prompts: l_prompts,
                        high_risk,
                        auto_eligible,
                    };
                    if auto_eligible {
                        result.auto_pending.push(item.clone());
                    }
                    result.proposals.push(item);
                }
            }
            drop(rows);
            drop(stmt);

            // Hold auto-eligible items under tool_prune_pending when Auto && !shadow.
            if cfg.enabled && cfg.tool_prune == ToolPruneMode::Auto && !cfg.shadow {
                if !result.auto_pending.is_empty() {
                    let items_json = serde_json::to_string(&result.auto_pending)?;
                    tx.execute(
                        "INSERT INTO tool_prune_pending (
                            repo_key, scope_target, role, items_json, target_root,
                            proposed_at, refused_reason, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, '', ?5, NULL, ?5)
                        ON CONFLICT(repo_key, scope_target, role) DO UPDATE SET
                            items_json = excluded.items_json,
                            refused_reason = NULL,
                            updated_at = excluded.updated_at",
                        params![repo_key, scope_target, role, items_json, now_secs],
                    )?;
                } else {
                    tx.execute(
                        "DELETE FROM tool_prune_pending
                         WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3",
                        params![repo_key, scope_target, role],
                    )?;
                }
            }

            tx.commit()?;
            Ok(())
        })?;
        Ok(result)
    }

    /// Record a live tool invocation and auto-unprune if it was previously pruned.
    ///
    /// Returns `true` if an `'applied'` row in `tool_prune_applied` was flipped to `'kept'`.
    pub fn record_tool_used_and_auto_unprune(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        tool_name: &str,
        now_secs: i64,
    ) -> Result<bool> {
        let trimmed = tool_name.trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        let hr = if is_high_risk_tool(trimmed) { 1i64 } else { 0i64 };
        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "INSERT INTO tool_prune_evidence (
                    repo_key, scope_target, role, tool_name, tool_desc,
                    ever_used, used_count, unused_sessions, unused_prompts,
                    live_unused_sessions, live_unused_prompts, high_risk, last_seen_at
                ) VALUES (?1, ?2, ?3, ?4, '', 1, 1, 0, 0, 0, 0, ?5, ?6)
                ON CONFLICT(repo_key, scope_target, role, tool_name) DO UPDATE SET
                    ever_used = 1,
                    used_count = tool_prune_evidence.used_count + 1,
                    unused_sessions = 0,
                    unused_prompts = 0,
                    live_unused_sessions = 0,
                    live_unused_prompts = 0,
                    last_seen_at = MAX(tool_prune_evidence.last_seen_at, excluded.last_seen_at)",
                params![repo_key, scope_target, role, trimmed, hr, now_secs],
            )?;
            let changed = tx.execute(
                "UPDATE tool_prune_applied
                 SET status = 'kept', updated_at = ?5
                 WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3
                   AND item_name = ?4 AND status = 'applied'",
                params![repo_key, scope_target, role, trimmed, now_secs],
            )?;
            tx.commit()?;
            Ok(changed > 0)
        })
    }

    /// Evaluate whether pending proposals have cleared the KV-cache quiet window or 24h cap.
    pub fn settle_pending_quiet_window(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        cfg: &EconomyConfig,
        now_secs: i64,
    ) -> Result<QuietWindowOutcome> {
        if !cfg.enabled || cfg.tool_prune != ToolPruneMode::Auto || cfg.shadow {
            return Ok(QuietWindowOutcome::Disabled);
        }

        let Some(pending) = self.list_pending(repo_key, scope_target, role)? else {
            return Ok(QuietWindowOutcome::Empty);
        };

        // Filter out items that became protected, used, kept, or applied since proposal.
        let evidence_map: BTreeMap<String, ToolEvidenceRow> = self
            .list_evidence(repo_key, scope_target, role)?
            .into_iter()
            .map(|r| (r.tool_name.clone(), r))
            .collect();
        let excluded: HashSet<String> = self
            .store
            .with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT item_name FROM tool_prune_applied
                     WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3
                       AND status IN ('applied', 'kept')",
                )?;
                let mut rows = stmt.query(params![repo_key, scope_target, role])?;
                let mut set = HashSet::new();
                while let Some(r) = rows.next()? {
                    set.insert(r.get::<_, String>(0)?);
                }
                Ok(set)
            })?;

        let items: Vec<PruneProposalItem> = pending
            .items
            .into_iter()
            .filter(|item| {
                !is_protected_tool(&item.tool_name)
                    && !excluded.contains(&item.tool_name)
                    && !evidence_map
                        .get(&item.tool_name)
                        .is_some_and(|ev| ev.ever_used)
            })
            .collect();

        if items.is_empty() {
            self.clear_pending(repo_key, scope_target, role)?;
            return Ok(QuietWindowOutcome::Empty);
        }

        if now_secs.saturating_sub(pending.proposed_at) >= PENDING_MAX_SECS {
            return Ok(QuietWindowOutcome::Ready {
                items,
                reason: QuietReadyReason::MaxHoldReached,
            });
        }

        let quiet_secs = (cfg.tool_prune_quiet_minutes as i64).saturating_mul(60);
        if let Some(last_activity) = last_repo_activity(&self.store, repo_key, scope_target)? {
            let elapsed = now_secs.saturating_sub(last_activity);
            if elapsed < quiet_secs {
                return Ok(QuietWindowOutcome::Waiting {
                    remaining_secs: quiet_secs - elapsed,
                    items,
                });
            }
        }

        Ok(QuietWindowOutcome::Ready {
            items,
            reason: QuietReadyReason::QuietWindowElapsed,
        })
    }

    pub fn clear_pending(&self, repo_key: &str, scope_target: &str, role: &str) -> Result<()> {
        self.store.with_conn(|conn| {
            conn.execute(
                "DELETE FROM tool_prune_pending
                 WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3",
                params![repo_key, scope_target, role],
            )?;
            Ok(())
        })
    }

    pub fn mark_pending_refused(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        reason: &str,
        now_secs: i64,
    ) -> Result<()> {
        self.store.with_conn(|conn| {
            conn.execute(
                "UPDATE tool_prune_pending
                 SET refused_reason = ?4, updated_at = ?5
                 WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3",
                params![repo_key, scope_target, role, reason, now_secs],
            )?;
            Ok(())
        })
    }

    pub fn mark_applied(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        target_path: &str,
        item_name: &str,
        now_secs: i64,
    ) -> Result<()> {
        self.upsert_applied_status(
            repo_key,
            scope_target,
            role,
            target_path,
            item_name,
            "applied",
            now_secs,
        )
    }

    pub fn mark_kept(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        target_path: &str,
        item_name: &str,
        now_secs: i64,
    ) -> Result<()> {
        self.upsert_applied_status(
            repo_key,
            scope_target,
            role,
            target_path,
            item_name,
            "kept",
            now_secs,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn upsert_applied_status(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        target_path: &str,
        item_name: &str,
        status: &str,
        now_secs: i64,
    ) -> Result<()> {
        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO tool_prune_applied (
                    repo_key, scope_target, role, target_path, item_name, status, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                ON CONFLICT(repo_key, scope_target, role, target_path, item_name) DO UPDATE SET
                    status = excluded.status,
                    updated_at = excluded.updated_at",
                params![
                    repo_key,
                    scope_target,
                    role,
                    target_path,
                    item_name,
                    status,
                    now_secs
                ],
            )?;
            Ok(())
        })
    }

    pub fn list_applied(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
    ) -> Result<Vec<AppliedPruneRow>> {
        self.list_by_status(repo_key, scope_target, role, "applied")
    }

    pub fn list_kept(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
    ) -> Result<Vec<AppliedPruneRow>> {
        self.list_by_status(repo_key, scope_target, role, "kept")
    }

    fn list_by_status(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        status: &str,
    ) -> Result<Vec<AppliedPruneRow>> {
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT repo_key, scope_target, role, target_path, item_name, status, updated_at
                 FROM tool_prune_applied
                 WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3 AND status = ?4
                 ORDER BY item_name ASC",
            )?;
            let mut rows = stmt.query(params![repo_key, scope_target, role, status])?;
            let mut out = Vec::new();
            while let Some(r) = rows.next()? {
                out.push(AppliedPruneRow {
                    repo_key: r.get(0)?,
                    scope_target: r.get(1)?,
                    role: r.get(2)?,
                    target_path: r.get(3)?,
                    item_name: r.get(4)?,
                    status: r.get(5)?,
                    updated_at: r.get(6)?,
                });
            }
            Ok(out)
        })
    }

    pub fn list_pending(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
    ) -> Result<Option<PendingPruneRow>> {
        self.store.with_conn(|conn| {
            let row: Option<(String, String, i64, Option<String>, i64)> = conn
                .query_row(
                    "SELECT items_json, target_root, proposed_at, refused_reason, updated_at
                     FROM tool_prune_pending
                     WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3",
                    params![repo_key, scope_target, role],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()?;
            match row {
                Some((items_json, target_root, proposed_at, refused_reason, updated_at)) => {
                    let items: Vec<PruneProposalItem> = serde_json::from_str(&items_json)?;
                    Ok(Some(PendingPruneRow {
                        repo_key: repo_key.to_string(),
                        scope_target: scope_target.to_string(),
                        role: role.to_string(),
                        items,
                        target_root,
                        proposed_at,
                        refused_reason,
                        updated_at,
                    }))
                }
                None => Ok(None),
            }
        })
    }

    pub fn list_evidence(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
    ) -> Result<Vec<ToolEvidenceRow>> {
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT repo_key, scope_target, role, tool_name, tool_desc,
                        ever_used, used_count, unused_sessions, unused_prompts,
                        live_unused_sessions, live_unused_prompts, high_risk, last_seen_at
                 FROM tool_prune_evidence
                 WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3
                 ORDER BY tool_name ASC",
            )?;
            let mut rows = stmt.query(params![repo_key, scope_target, role])?;
            let mut out = Vec::new();
            while let Some(r) = rows.next()? {
                out.push(ToolEvidenceRow {
                    repo_key: r.get(0)?,
                    scope_target: r.get(1)?,
                    role: r.get(2)?,
                    tool_name: r.get(3)?,
                    tool_desc: r.get(4)?,
                    ever_used: r.get::<_, i64>(5)? != 0,
                    used_count: r.get::<_, i64>(6)?.max(0) as usize,
                    unused_sessions: r.get::<_, i64>(7)?.max(0) as usize,
                    unused_prompts: r.get::<_, i64>(8)?.max(0) as usize,
                    live_unused_sessions: r.get::<_, i64>(9)?.max(0) as usize,
                    live_unused_prompts: r.get::<_, i64>(10)?.max(0) as usize,
                    high_risk: r.get::<_, i64>(11)? != 0,
                    last_seen_at: r.get(12)?,
                });
            }
            Ok(out)
        })
    }

    pub fn status_summary(
        &self,
        repo_key: &str,
        scope_target: &str,
        role: &str,
    ) -> Result<ToolPruneStatusSummary> {
        let tracked_tools = self.list_evidence(repo_key, scope_target, role)?.len();
        let applied_count = self.list_applied(repo_key, scope_target, role)?.len();
        let kept_count = self.list_kept(repo_key, scope_target, role)?.len();
        let pending_count = self
            .list_pending(repo_key, scope_target, role)?
            .map(|p| p.items.len())
            .unwrap_or(0);
        Ok(ToolPruneStatusSummary {
            tracked_tools,
            applied_count,
            kept_count,
            pending_count,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::economy_config::record_repo_activity;

    #[test]
    fn evidence_thresholds_and_high_risk_multiplier() {
        let cfg = EconomyConfig::default();
        assert!(!enough_evidence(1, 10, &cfg, false));
        assert!(!enough_evidence(2, 9, &cfg, false));
        assert!(enough_evidence(2, 10, &cfg, false));
        assert!(enough_evidence(5, 0, &cfg, false));

        // High-risk requires 3x multiplier: min_sessions=6 & prompts=30, or sessions=15.
        assert!(!enough_evidence(5, 29, &cfg, true));
        assert!(!enough_evidence(6, 29, &cfg, true));
        assert!(enough_evidence(6, 30, &cfg, true));
        assert!(!enough_evidence(14, 0, &cfg, true));
        assert!(enough_evidence(15, 0, &cfg, true));
    }

    #[test]
    fn protected_and_ever_used_and_kept_immunity() {
        let store = ContextStore::open_in_memory().unwrap();
        let prune = ToolPruneStore::new(store);
        let cfg = EconomyConfig::default();

        let mut catalog = BTreeMap::new();
        catalog.insert("bash".to_string(), "shell".to_string());
        catalog.insert("kite_swarm".to_string(), "swarm".to_string());
        catalog.insert("unused_mcp_tool".to_string(), "unused".to_string());
        catalog.insert("used_once_tool".to_string(), "used".to_string());
        catalog.insert("kept_tool".to_string(), "kept".to_string());
        prune
            .observe_catalog_at("repo1", "kite-dispatch", "default", &catalog, 100)
            .unwrap();

        prune
            .mark_kept(
                "repo1",
                "kite-dispatch",
                "default",
                "mcp",
                "kept_tool",
                100,
            )
            .unwrap();

        let mut used_first = HashSet::new();
        used_first.insert("used_once_tool".to_string());
        prune
            .record_session_usage("repo1", "kite-dispatch", "default", &used_first, 6, false, &cfg, 101)
            .unwrap();

        // 5 more sessions with zero usage of any of them: only `unused_mcp_tool` should propose.
        let empty = HashSet::new();
        let mut last_res = PruneFoldResult::default();
        for i in 0..5 {
            last_res = prune
                .record_session_usage(
                    "repo1",
                    "kite-dispatch",
                    "default",
                    &empty,
                    5,
                    false,
                    &cfg,
                    110 + i,
                )
                .unwrap();
        }
        let proposed_names: Vec<&str> = last_res
            .proposals
            .iter()
            .map(|p| p.tool_name.as_str())
            .collect();
        assert_eq!(proposed_names, vec!["unused_mcp_tool"]);
        assert_eq!(last_res.auto_pending.len(), 1);
    }

    #[test]
    fn imported_history_proposes_without_auto_applying() {
        let store = ContextStore::open_in_memory().unwrap();
        let prune = ToolPruneStore::new(store);
        let cfg = EconomyConfig::default();

        let mut catalog = BTreeMap::new();
        catalog.insert("legacy_tool".to_string(), "old".to_string());
        prune
            .observe_catalog_at("repo1", "kite-dispatch", "default", &catalog, 100)
            .unwrap();

        let empty = HashSet::new();
        let mut res = PruneFoldResult::default();
        for i in 0..5 {
            res = prune
                .record_session_usage(
                    "repo1",
                    "kite-dispatch",
                    "default",
                    &empty,
                    4,
                    true,
                    &cfg,
                    200 + i,
                )
                .unwrap();
        }
        assert_eq!(res.proposals.len(), 1);
        assert!(!res.proposals[0].auto_eligible);
        assert!(res.auto_pending.is_empty());
        assert!(prune
            .list_pending("repo1", "kite-dispatch", "default")
            .unwrap()
            .is_none());
    }

    #[test]
    fn quiet_window_60m_and_24h_cap() {
        let store = ContextStore::open_in_memory().unwrap();
        let prune = ToolPruneStore::new(store.clone());
        let cfg = EconomyConfig::default(); // quiet_minutes = 60 -> 3600s

        let mut catalog = BTreeMap::new();
        catalog.insert("stale_tool".to_string(), "stale".to_string());
        prune
            .observe_catalog_at("repo1", "kite-dispatch", "default", &catalog, 1000)
            .unwrap();

        let empty = HashSet::new();
        for i in 0..2 {
            prune
                .record_session_usage(
                    "repo1",
                    "kite-dispatch",
                    "default",
                    &empty,
                    5,
                    false,
                    &cfg,
                    1000 + i,
                )
                .unwrap();
        }
        // proposed_at = 1001. Record recent activity at 2000.
        record_repo_activity(&store, "repo1", "kite-dispatch", 2000).unwrap();

        // At 3000 (1000s after activity), still waiting (2600s left).
        let w = prune
            .settle_pending_quiet_window("repo1", "kite-dispatch", "default", &cfg, 3000)
            .unwrap();
        assert_eq!(
            w,
            QuietWindowOutcome::Waiting {
                remaining_secs: 2600,
                items: vec![PruneProposalItem {
                    tool_name: "stale_tool".to_string(),
                    unused_sessions: 2,
                    unused_prompts: 10,
                    live_unused_sessions: 2,
                    live_unused_prompts: 10,
                    high_risk: false,
                    auto_eligible: true,
                }],
            }
        );

        // At 5600 (3600s after activity), ready via QuietWindowElapsed.
        let r = prune
            .settle_pending_quiet_window("repo1", "kite-dispatch", "default", &cfg, 5600)
            .unwrap();
        assert!(matches!(
            r,
            QuietWindowOutcome::Ready {
                reason: QuietReadyReason::QuietWindowElapsed,
                ..
            }
        ));

        // Even with continuous activity, 24h cap (86400s from proposed_at=1001 -> 87401) forces Ready.
        record_repo_activity(&store, "repo1", "kite-dispatch", 87350).unwrap();
        let cap = prune
            .settle_pending_quiet_window("repo1", "kite-dispatch", "default", &cfg, 87401)
            .unwrap();
        assert!(matches!(
            cap,
            QuietWindowOutcome::Ready {
                reason: QuietReadyReason::MaxHoldReached,
                ..
            }
        ));
    }
}
