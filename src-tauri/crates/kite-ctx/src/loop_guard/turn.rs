//! Per-turn loop-guard state machine (`TurnGuard`) and SQLite persistence (`LoopGuardStore`).

use std::collections::BTreeSet;
use std::sync::OnceLock;

use regex::Regex;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::economy_config::{EconomyConfig, LoopGuardMode};
use crate::error::Result;
use crate::loop_guard::envelope::{adapt_thresholds, load_envelope, record_turn};
use crate::loop_guard::judge::JudgeVerdict;
use crate::loop_guard::rules::{assess_abort, nudge_text, scaled_thresholds, LoopDecision};
use crate::loop_guard::shell_edits::{shell_edit_targets, shell_revert_targets};
use crate::loop_guard::state::{normalize_basename, SpiralState};
use crate::loop_guard::verify_parse::{exit_status_covers, is_verify_command, runner_verdict};
use crate::project_memory::{ObservationSummary, ProjectMemoryStore, SearchObservationsFilter};
use crate::store::{now_unix_secs, ContextStore};
use crate::trace::{CanonicalToolKind, NormalizedToolCall};

const MAX_SPIRAL_QUERY_KEYWORDS: usize = 6;
const MAX_PRECEDENT_HINT_CHARS: usize = 180;
const MAX_ENRICHED_NUDGE_CHARS: usize = 1_200;

fn spiral_hex_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b0x[0-9a-f]+\b|\berr#[0-9a-f]+\b").expect("valid spiral_hex_re")
    })
}

fn spiral_win_path_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"[A-Za-z]:\\[^\s:'"()\[\],;]+"#).expect("valid spiral_win_path_re")
    })
}

fn spiral_posix_path_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?:/[A-Za-z0-9_.\-@]+)+/?"#).expect("valid spiral_posix_path_re")
    })
}

fn is_pure_hex_or_digits(token: &str) -> bool {
    if token.chars().all(|c| c.is_ascii_digit()) {
        return true;
    }
    token.len() >= 8 && token.chars().all(|c| c.is_ascii_hexdigit())
}

fn is_noise_keyword(lower: &str) -> bool {
    matches!(
        lower,
        "cmd"
            | "err"
            | "error"
            | "files"
            | "args"
            | "run"
            | "run_command"
            | "edit_file"
            | "write_file"
            | "read_file"
            | "bash"
            | "shell"
            | "powershell"
            | "pwsh"
            | "the"
            | "and"
            | "for"
            | "with"
            | "from"
            | "this"
            | "that"
            | "into"
            | "true"
            | "false"
            | "none"
            | "null"
            | "src"
            | "lib"
            | "mod"
            | "main"
            | "index"
    )
}

fn collect_clean_keywords(raw: &str, out: &mut Vec<String>, seen: &mut BTreeSet<String>) {
    if out.len() >= MAX_SPIRAL_QUERY_KEYWORDS {
        return;
    }
    let sanitized = crate::memory_guard::scan_and_sanitize_memory_text(raw);
    if sanitized.blocked {
        return;
    }
    let s1 = spiral_hex_re().replace_all(&sanitized.sanitized_text, " ");
    let s2 = spiral_win_path_re().replace_all(&s1, " ");
    let s3 = spiral_posix_path_re().replace_all(&s2, " ");

    for part in s3.split(|c: char| !c.is_ascii_alphanumeric()) {
        if out.len() >= MAX_SPIRAL_QUERY_KEYWORDS {
            break;
        }
        let lower = part.to_ascii_lowercase();
        if lower.len() < 3 || lower.len() > 32 {
            continue;
        }
        if is_pure_hex_or_digits(&lower) || is_noise_keyword(&lower) || lower.contains("redacted") {
            continue;
        }
        if seen.insert(lower.clone()) {
            out.push(lower);
        }
    }
}

fn extract_spiral_keywords(st: &SpiralState) -> Vec<String> {
    let mut keywords = Vec::new();
    let mut seen = BTreeSet::new();

    // 1. Prioritize failing recent entries (cmd=`...` / files=[...]) most-recent-first.
    for entry in st.recent.iter().rev() {
        if keywords.len() >= MAX_SPIRAL_QUERY_KEYWORDS {
            break;
        }
        if entry.contains(" err#") || entry.ends_with(" err") {
            if let Some(start) = entry.find("cmd=`") {
                let after = &entry[start + 5..];
                if let Some(end) = after.find('`') {
                    collect_clean_keywords(&after[..end], &mut keywords, &mut seen);
                }
            }
            collect_clean_keywords(entry, &mut keywords, &mut seen);
        }
    }

    // 2. Non-hex fail_sigs keys (e.g. semantic failure labels).
    for sig in st.fail_sigs.keys() {
        if keywords.len() >= MAX_SPIRAL_QUERY_KEYWORDS {
            break;
        }
        collect_clean_keywords(sig, &mut keywords, &mut seen);
    }

    // 3. Recently edited file basenames (stripped of extension).
    for base in st.edit_order.iter().rev() {
        if keywords.len() >= MAX_SPIRAL_QUERY_KEYWORDS {
            break;
        }
        let stem = base.rsplit_once('.').map(|(s, _)| s).unwrap_or(base);
        collect_clean_keywords(stem, &mut keywords, &mut seen);
    }

    // 4. Fallback to any recent entries if still empty.
    if keywords.is_empty() {
        for entry in st.recent.iter().rev() {
            if keywords.len() >= MAX_SPIRAL_QUERY_KEYWORDS {
                break;
            }
            collect_clean_keywords(entry, &mut keywords, &mut seen);
        }
    }

    keywords
}

fn clip_chars_ellipsis(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    if max_chars <= 3 {
        return text.chars().take(max_chars).collect();
    }
    let prefix: String = text.chars().take(max_chars - 3).collect();
    format!("{prefix}...")
}

fn collapse_single_line(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Query [`ProjectMemoryStore`] for concise historical precedents (`bugfix`, `lesson`, or
/// `decision`) relevant to the current failing [`SpiralState`].
pub fn lookup_memory_precedents_for_spiral(
    store: &ContextStore,
    project_key: &str,
    st: &SpiralState,
    max_items: usize,
) -> Vec<String> {
    let pk = project_key.trim();
    let capped_max = max_items.min(2);
    if pk.is_empty() || capped_max == 0 {
        return Vec::new();
    }

    let keywords = extract_spiral_keywords(st);
    if keywords.is_empty() {
        return Vec::new();
    }
    let query = keywords.join(" ");

    let pm = ProjectMemoryStore::new(crate::store_split::resolve_memory_store_for_ctx(store));
    let mut hits: Vec<ObservationSummary> = Vec::new();
    let mut seen_ids = BTreeSet::new();

    for obs_type in ["bugfix", "lesson", "decision"] {
        if hits.len() >= capped_max {
            break;
        }
        let remaining = capped_max - hits.len();
        let filter = SearchObservationsFilter {
            project_key: Some(pk.to_string()),
            all_projects: false,
            query: Some(query.clone()),
            scope: None,
            obs_type: Some(obs_type.to_string()),
            status: None,
            match_mode: "any".to_string(),
            include_superseded: false,
            limit: remaining,
        };
        if let Ok(found) = pm.search_observations_filtered(filter) {
            for item in found {
                if seen_ids.insert(item.id) {
                    hits.push(item);
                    if hits.len() >= capped_max {
                        break;
                    }
                }
            }
        }
    }

    let mut formatted = Vec::with_capacity(hits.len());
    for obs in hits {
        let title_scan = crate::memory_guard::scan_and_sanitize_memory_text(&obs.title);
        let summary_scan = crate::memory_guard::scan_and_sanitize_memory_text(&obs.summary);
        if title_scan.blocked || summary_scan.blocked {
            continue;
        }
        let clean_title = collapse_single_line(&title_scan.sanitized_text);
        let clean_summary = collapse_single_line(&summary_scan.sanitized_text);
        if clean_title.is_empty() {
            continue;
        }
        let line = if clean_summary.is_empty() {
            format!("Prior memory (#{} [{}] {})", obs.id, obs.obs_type, clean_title)
        } else {
            format!(
                "Prior memory (#{} [{}] {}): {}",
                obs.id, obs.obs_type, clean_title, clean_summary
            )
        };
        formatted.push(clip_chars_ellipsis(&line, MAX_PRECEDENT_HINT_CHARS));
    }
    formatted
}

/// Persistent per-session turn-guard state stored in `turn_guard_state`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TurnGuard {
    pub session_id: String,
    pub host: String,
    pub repo_key: String,
    pub turn_key: String,
    pub segment: usize,
    pub cum_turns: usize,
    pub nudges_done: usize,
    pub aborted: bool,
    pub abort_delivered: bool,
    pub st: SpiralState,
    pub whole: SpiralState,
    pub events: Vec<String>,
    pub judge_last: usize,
    pub judge_gap: usize,
    pub judge_calls: usize,
    pub judge_tokens: f64,
    pub writer_tokens: f64,
    pub last_edit: usize,
    pub last_verify: usize,
    pub last_verify_failed: bool,
    pub edits: usize,
    pub verifications: usize,
    pub judge_pending_json: Option<String>,
    pub nudge_ready: Option<String>,
    pub held_json: Option<String>,
    pub cursor_offset: u64,
    pub cursor_step_index: i64,
    pub turn_seq: usize,
    pub updated_at: i64,
}

impl TurnGuard {
    pub fn new(
        session_id: impl Into<String>,
        host: impl Into<String>,
        repo_key: impl Into<String>,
    ) -> Self {
        Self {
            session_id: session_id.into(),
            host: host.into(),
            repo_key: repo_key.into(),
            turn_key: String::new(),
            segment: 0,
            cum_turns: 0,
            nudges_done: 0,
            aborted: false,
            abort_delivered: false,
            st: SpiralState::default(),
            whole: SpiralState::default(),
            events: Vec::new(),
            judge_last: 0,
            judge_gap: 0,
            judge_calls: 0,
            judge_tokens: 0.0,
            writer_tokens: 0.0,
            last_edit: 0,
            last_verify: 0,
            last_verify_failed: false,
            edits: 0,
            verifications: 0,
            judge_pending_json: None,
            nudge_ready: None,
            held_json: None,
            cursor_offset: 0,
            cursor_step_index: -1,
            turn_seq: 0,
            updated_at: now_unix_secs(),
        }
    }

    /// Reset segment-level [`SpiralState`] after a redirect nudge while preserving `whole` and `cum_turns`.
    pub fn after_nudge(&mut self) {
        self.st = SpiralState::default();
        self.segment += 1;
        self.nudge_ready = None;
        self.updated_at = now_unix_secs();
    }

    /// Start a fresh user turn (e.g. when `invocationNum == 0`), resetting per-turn counters
    /// while preserving incremental transcript cursor offsets.
    pub fn reset_for_new_turn(&mut self, turn_key: impl Into<String>) {
        let cursor_offset = self.cursor_offset;
        let cursor_step_index = self.cursor_step_index;
        let next_seq = self.turn_seq + 1;
        let session_id = self.session_id.clone();
        let host = self.host.clone();
        let repo_key = self.repo_key.clone();

        *self = Self::new(session_id, host, repo_key);
        self.turn_key = turn_key.into();
        self.cursor_offset = cursor_offset;
        self.cursor_step_index = cursor_step_index;
        self.turn_seq = next_seq;
    }

    /// Causal resolved-green proxy: true iff the turn stopped normally, was not aborted,
    /// executed at least one tool call, and did not end with a failing verification after its last edit.
    pub fn resolved_proxy(&self, stopped_normally: bool) -> bool {
        stopped_normally
            && !self.aborted
            && self.cum_turns > 0
            && !(self.last_verify_failed && self.last_verify > self.last_edit)
    }

    /// Fold a single normalized tool call into both segment (`st`) and whole-turn (`whole`) state,
    /// returning a [`LoopDecision`] when the spiral/backstop gate triggers.
    pub fn fold_call(
        &mut self,
        call: &NormalizedToolCall,
        failed_override: Option<bool>,
        cfg: &EconomyConfig,
        envelope: Option<f64>,
        judge_verdict: Option<&JudgeVerdict>,
    ) -> Option<LoopDecision> {
        self.cum_turns += 1;
        self.updated_at = now_unix_secs();

        let edited_basenames = self.collect_edited_basenames(call);
        if !edited_basenames.is_empty() {
            self.edits += edited_basenames.len();
            self.last_edit = self.cum_turns;
        }

        let (is_test_run, test_failed) = self.inspect_verification(call);
        if is_test_run {
            self.verifications += 1;
            self.last_verify = self.cum_turns;
            self.last_verify_failed = test_failed == Some(true);
        }

        self.st
            .fold_tool_call(call, failed_override, &edited_basenames, is_test_run, test_failed);
        self.whole
            .fold_tool_call(call, failed_override, &edited_basenames, is_test_run, test_failed);

        if !cfg.enabled || cfg.loop_guard == LoopGuardMode::Off || self.aborted {
            return None;
        }

        let base_thr = scaled_thresholds(cfg.loop_guard_level);
        let thr = adapt_thresholds(base_thr, envelope);

        let reason = assess_abort(&self.st, self.cum_turns, envelope, judge_verdict, &thr)?;

        if self.nudges_done < cfg.loop_guard_nudges {
            self.nudges_done += 1;
            let text = judge_verdict
                .and_then(|v| v.nudge_override.clone())
                .unwrap_or_else(|| nudge_text(&self.st));
            self.events.push(format!("nudge:{reason}@{}", self.cum_turns));
            self.after_nudge();
            Some(LoopDecision::Nudge { reason, text })
        } else {
            self.aborted = true;
            self.abort_delivered = true;
            self.events.push(format!("abort:{reason}@{}", self.cum_turns));
            let notice = format!(
                "Loop-guard alert ({reason}): {} tool calls across {} segment(s) with {} repeated failure signature(s).",
                self.cum_turns,
                self.segment + 1,
                self.whole.repeated_fail_sigs
            );
            Some(LoopDecision::Abort { reason, notice })
        }
    }

    fn collect_edited_basenames(&self, call: &NormalizedToolCall) -> Vec<String> {
        let mut out = Vec::new();
        match call.canonical_kind {
            CanonicalToolKind::Edit | CanonicalToolKind::Write => {
                for p in &call.file_paths {
                    if let Some(base) = normalize_basename(p) {
                        if !out.contains(&base) {
                            out.push(base);
                        }
                    }
                }
            }
            CanonicalToolKind::Shell => {
                if let Some(cmd) = call.command.as_deref() {
                    for base in shell_edit_targets(cmd) {
                        if !out.contains(&base) {
                            out.push(base);
                        }
                    }
                    // Count git checkout -- / git restore ONLY if that basename was already edited earlier in this turn.
                    for rev in shell_revert_targets(cmd) {
                        if (self.whole.edit_counts.contains_key(&rev)
                            || self.st.edit_counts.contains_key(&rev))
                            && !out.contains(&rev)
                        {
                            out.push(rev);
                        }
                    }
                }
            }
            _ => {}
        }
        out
    }

    fn inspect_verification(&self, call: &NormalizedToolCall) -> (bool, Option<bool>) {
        if call.canonical_kind != CanonicalToolKind::Shell {
            return (false, None);
        }
        let Some(cmd) = call.command.as_deref() else {
            return (false, None);
        };
        if !is_verify_command(cmd) {
            return (false, None);
        }

        // First check runner output verdict (catches piped `cargo test | tail -n 5` with exit 0).
        if let Some(verdict) = call.output_text.as_deref().and_then(runner_verdict) {
            return (true, Some(verdict));
        }

        // Otherwise rely on exit code only if exit_status_covers(cmd) is true.
        if exit_status_covers(cmd) {
            if let Some(code) = call.exit_code {
                return (true, Some(code != 0));
            }
            if call.is_error {
                return (true, Some(true));
            }
        }

        (true, None)
    }
}

/// Persisted event row from `loop_guard_events`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoopGuardEventRow {
    pub id: i64,
    pub session_id: String,
    pub host: String,
    pub repo_key: String,
    pub kind: String,
    pub reason: String,
    pub tool_calls: usize,
    pub envelope: Option<f64>,
    pub shadow: bool,
    pub created_at: i64,
}

/// Aggregated loop-guard statistics for a repository.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct LoopGuardRepoStats {
    pub nudges: usize,
    pub aborts: usize,
    pub shadow_events: usize,
    pub resolved_samples: usize,
    pub envelope: Option<f64>,
}

/// SQLite persistence wrapper for `turn_guard_state`, `loop_guard_events`, and `repo_envelopes`.
#[derive(Clone)]
pub struct LoopGuardStore {
    store: ContextStore,
}

impl LoopGuardStore {
    pub fn new(store: ContextStore) -> Self {
        Self { store }
    }

    pub fn store(&self) -> &ContextStore {
        &self.store
    }

    /// Load [`TurnGuard`] for `session_id` from `turn_guard_state`.
    pub fn load_turn(&self, session_id: &str) -> Result<Option<TurnGuard>> {
        self.store.with_conn(|conn| {
            let row = conn
                .query_row(
                    "SELECT session_id, host, repo_key, turn_key, segment, cum_turns, nudges_done,
                            aborted, abort_delivered, st_json, whole_json, events_json,
                            judge_last, judge_gap, judge_calls, judge_tokens, writer_tokens,
                            last_edit, last_verify, last_verify_failed, edits, verifications,
                            judge_pending_json, nudge_ready, held_json, cursor_offset,
                            cursor_step_index, turn_seq, updated_at
                     FROM turn_guard_state
                     WHERE session_id = ?1",
                    params![session_id],
                    |r| {
                        let st_json: String = r.get(9)?;
                        let whole_json: String = r.get(10)?;
                        let events_json: String = r.get(11)?;
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, i64>(4)?,
                            r.get::<_, i64>(5)?,
                            r.get::<_, i64>(6)?,
                            r.get::<_, i64>(7)? != 0,
                            r.get::<_, i64>(8)? != 0,
                            st_json,
                            whole_json,
                            events_json,
                            r.get::<_, i64>(12)?,
                            r.get::<_, i64>(13)?,
                            r.get::<_, i64>(14)?,
                            r.get::<_, f64>(15)?,
                            r.get::<_, f64>(16)?,
                            r.get::<_, i64>(17)?,
                            r.get::<_, i64>(18)?,
                            r.get::<_, i64>(19)? != 0,
                            r.get::<_, i64>(20)?,
                            r.get::<_, i64>(21)?,
                            r.get::<_, Option<String>>(22)?,
                            r.get::<_, Option<String>>(23)?,
                            r.get::<_, Option<String>>(24)?,
                            r.get::<_, i64>(25)?,
                            r.get::<_, i64>(26)?,
                            r.get::<_, i64>(27)?,
                            r.get::<_, i64>(28)?,
                        ))
                    },
                )
                .optional()?;

            let Some(r) = row else {
                return Ok(None);
            };

            let st: SpiralState = serde_json::from_str(&r.9)?;
            let whole: SpiralState = serde_json::from_str(&r.10)?;
            let events: Vec<String> = serde_json::from_str(&r.11)?;

            Ok(Some(TurnGuard {
                session_id: r.0,
                host: r.1,
                repo_key: r.2,
                turn_key: r.3,
                segment: r.4.max(0) as usize,
                cum_turns: r.5.max(0) as usize,
                nudges_done: r.6.max(0) as usize,
                aborted: r.7,
                abort_delivered: r.8,
                st,
                whole,
                events,
                judge_last: r.12.max(0) as usize,
                judge_gap: r.13.max(0) as usize,
                judge_calls: r.14.max(0) as usize,
                judge_tokens: r.15,
                writer_tokens: r.16,
                last_edit: r.17.max(0) as usize,
                last_verify: r.18.max(0) as usize,
                last_verify_failed: r.19,
                edits: r.20.max(0) as usize,
                verifications: r.21.max(0) as usize,
                judge_pending_json: r.22,
                nudge_ready: r.23,
                held_json: r.24,
                cursor_offset: r.25.max(0) as u64,
                cursor_step_index: r.26,
                turn_seq: r.27.max(0) as usize,
                updated_at: r.28,
            }))
        })
    }

    /// Persist [`TurnGuard`] into `turn_guard_state`.
    pub fn save_turn(&self, guard: &TurnGuard) -> Result<()> {
        let st_json = serde_json::to_string(&guard.st)?;
        let whole_json = serde_json::to_string(&guard.whole)?;
        let events_json = serde_json::to_string(&guard.events)?;
        let updated_at = if guard.updated_at > 0 {
            guard.updated_at
        } else {
            now_unix_secs()
        };

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO turn_guard_state (
                    session_id, host, repo_key, turn_key, segment, cum_turns, nudges_done,
                    aborted, abort_delivered, st_json, whole_json, events_json,
                    judge_last, judge_gap, judge_calls, judge_tokens, writer_tokens,
                    last_edit, last_verify, last_verify_failed, edits, verifications,
                    judge_pending_json, nudge_ready, held_json, cursor_offset,
                    cursor_step_index, turn_seq, updated_at
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                    ?8, ?9, ?10, ?11, ?12,
                    ?13, ?14, ?15, ?16, ?17,
                    ?18, ?19, ?20, ?21, ?22,
                    ?23, ?24, ?25, ?26,
                    ?27, ?28, ?29
                 )
                 ON CONFLICT(session_id) DO UPDATE SET
                    host = excluded.host,
                    repo_key = excluded.repo_key,
                    turn_key = excluded.turn_key,
                    segment = excluded.segment,
                    cum_turns = excluded.cum_turns,
                    nudges_done = excluded.nudges_done,
                    aborted = excluded.aborted,
                    abort_delivered = excluded.abort_delivered,
                    st_json = excluded.st_json,
                    whole_json = excluded.whole_json,
                    events_json = excluded.events_json,
                    judge_last = excluded.judge_last,
                    judge_gap = excluded.judge_gap,
                    judge_calls = excluded.judge_calls,
                    judge_tokens = excluded.judge_tokens,
                    writer_tokens = excluded.writer_tokens,
                    last_edit = excluded.last_edit,
                    last_verify = excluded.last_verify,
                    last_verify_failed = excluded.last_verify_failed,
                    edits = excluded.edits,
                    verifications = excluded.verifications,
                    judge_pending_json = excluded.judge_pending_json,
                    nudge_ready = excluded.nudge_ready,
                    held_json = excluded.held_json,
                    cursor_offset = excluded.cursor_offset,
                    cursor_step_index = excluded.cursor_step_index,
                    turn_seq = excluded.turn_seq,
                    updated_at = excluded.updated_at",
                params![
                    guard.session_id,
                    guard.host,
                    guard.repo_key,
                    guard.turn_key,
                    guard.segment as i64,
                    guard.cum_turns as i64,
                    guard.nudges_done as i64,
                    i64::from(guard.aborted),
                    i64::from(guard.abort_delivered),
                    st_json,
                    whole_json,
                    events_json,
                    guard.judge_last as i64,
                    guard.judge_gap as i64,
                    guard.judge_calls as i64,
                    guard.judge_tokens,
                    guard.writer_tokens,
                    guard.last_edit as i64,
                    guard.last_verify as i64,
                    i64::from(guard.last_verify_failed),
                    guard.edits as i64,
                    guard.verifications as i64,
                    guard.judge_pending_json,
                    guard.nudge_ready,
                    guard.held_json,
                    guard.cursor_offset as i64,
                    guard.cursor_step_index,
                    guard.turn_seq as i64,
                    updated_at,
                ],
            )?;
            Ok(())
        })
    }

    /// Delete persisted state for `session_id` from `turn_guard_state`.
    pub fn clear_turn(&self, session_id: &str) -> Result<bool> {
        self.store.with_conn(|conn| {
            let deleted = conn.execute(
                "DELETE FROM turn_guard_state WHERE session_id = ?1",
                params![session_id],
            )?;
            Ok(deleted > 0)
        })
    }

    /// Record a nudge, abort, or shadow event into `loop_guard_events`.
    #[allow(clippy::too_many_arguments)]
    pub fn record_event(
        &self,
        session_id: &str,
        host: &str,
        repo_key: &str,
        kind: &str,
        reason: &str,
        tool_calls: usize,
        envelope: Option<f64>,
        shadow: bool,
    ) -> Result<()> {
        let now = now_unix_secs();
        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO loop_guard_events
                    (session_id, host, repo_key, kind, reason, tool_calls, envelope, shadow, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    session_id,
                    host,
                    repo_key,
                    kind,
                    reason,
                    tool_calls as i64,
                    envelope,
                    i64::from(shadow),
                    now,
                ],
            )?;
            Ok(())
        })
    }

    /// Fetch recent events for `repo_key` ordered newest-first.
    pub fn recent_events(&self, repo_key: &str, limit: usize) -> Result<Vec<LoopGuardEventRow>> {
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, session_id, host, repo_key, kind, reason, tool_calls, envelope, shadow, created_at
                 FROM loop_guard_events
                 WHERE repo_key = ?1
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?2",
            )?;
            let mut rows = stmt.query(params![repo_key, limit as i64])?;
            let mut out = Vec::new();
            while let Some(r) = rows.next()? {
                out.push(LoopGuardEventRow {
                    id: r.get(0)?,
                    session_id: r.get(1)?,
                    host: r.get(2)?,
                    repo_key: r.get(3)?,
                    kind: r.get(4)?,
                    reason: r.get(5)?,
                    tool_calls: r.get::<_, i64>(6)?.max(0) as usize,
                    envelope: r.get(7)?,
                    shadow: r.get::<_, i64>(8)? != 0,
                    created_at: r.get(9)?,
                });
            }
            Ok(out)
        })
    }

    /// Aggregate nudge/abort/shadow counts and current adaptive envelope for `repo_key`.
    pub fn repo_stats(
        &self,
        repo_key: &str,
        host: Option<&str>,
    ) -> Result<LoopGuardRepoStats> {
        let mut stats = self.store.with_conn(|conn| {
            let (nudges, aborts, shadow_events): (i64, i64, i64) = conn.query_row(
                "SELECT
                    COALESCE(SUM(CASE WHEN kind = 'nudge' AND shadow = 0 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN kind = 'abort' AND shadow = 0 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN shadow = 1 THEN 1 ELSE 0 END), 0)
                 FROM loop_guard_events
                 WHERE repo_key = ?1",
                params![repo_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            Ok(LoopGuardRepoStats {
                nudges: nudges.max(0) as usize,
                aborts: aborts.max(0) as usize,
                shadow_events: shadow_events.max(0) as usize,
                resolved_samples: 0,
                envelope: None,
            })
        })?;

        if let Some(h) = host {
            if let Some(tracker) = load_envelope(&self.store, repo_key, h)? {
                stats.resolved_samples = tracker.resolved_turns.len();
                stats.envelope = tracker.current_envelope();
            }
        }

        Ok(stats)
    }

    /// Fold a tool call against persisted [`TurnGuard`], record any event in `loop_guard_events`,
    /// save the updated guard, and return the effective decision (`None` when `cfg.shadow == true`).
    pub fn fold_and_persist(
        &self,
        guard: &mut TurnGuard,
        call: &NormalizedToolCall,
        failed_override: Option<bool>,
        cfg: &EconomyConfig,
        judge_verdict: Option<&JudgeVerdict>,
    ) -> Result<Option<LoopDecision>> {
        let envelope = load_envelope(&self.store, &guard.repo_key, &guard.host)?
            .and_then(|t| t.current_envelope());
        let mut decision = guard.fold_call(call, failed_override, cfg, envelope, judge_verdict);

        if let Some(ref mut dec) = decision {
            if !cfg.shadow {
                if let LoopDecision::Nudge { ref mut text, .. } = dec {
                    // `TurnGuard::fold_call` invokes `after_nudge()` which resets `guard.st`,
                    // so read `guard.whole` when the segment state has already been cleared.
                    let spiral_ref =
                        if guard.st.recent.is_empty() && guard.st.fail_sigs.is_empty() {
                            &guard.whole
                        } else {
                            &guard.st
                        };
                    let hints = lookup_memory_precedents_for_spiral(
                        &self.store,
                        &guard.repo_key,
                        spiral_ref,
                        2,
                    );
                    if !hints.is_empty() {
                        let section = format!(
                            "\nRelevant past fixes:\n{}",
                            hints
                                .iter()
                                .map(|h| format!("- {h}"))
                                .collect::<Vec<_>>()
                                .join("\n")
                        );
                        text.push_str(&section);
                        if text.chars().count() > MAX_ENRICHED_NUDGE_CHARS {
                            *text = clip_chars_ellipsis(text, MAX_ENRICHED_NUDGE_CHARS);
                        }
                    }
                }
            }

            let (kind, reason) = match dec {
                LoopDecision::Nudge { reason, .. } => ("nudge", reason.as_str()),
                LoopDecision::Abort { reason, .. } => ("abort", reason.as_str()),
            };
            self.record_event(
                &guard.session_id,
                &guard.host,
                &guard.repo_key,
                kind,
                reason,
                guard.cum_turns,
                envelope,
                cfg.shadow,
            )?;
        }

        self.save_turn(guard)?;

        if cfg.shadow {
            Ok(None)
        } else {
            Ok(decision)
        }
    }

    /// Finalize a turn: feeds `repo_envelopes` ONLY when `!is_subagent` and `guard.resolved_proxy(stopped_normally)`.
    pub fn finish_turn(
        &self,
        guard: &TurnGuard,
        cfg: &EconomyConfig,
        stopped_normally: bool,
        is_subagent: bool,
    ) -> Result<Option<f64>> {
        if is_subagent {
            return Ok(load_envelope(&self.store, &guard.repo_key, &guard.host)?
                .and_then(|t| t.current_envelope()));
        }
        let resolved = guard.resolved_proxy(stopped_normally);
        let snap = guard.whole.snapshot();
        record_turn(
            &self.store,
            &guard.repo_key,
            &guard.host,
            cfg.loop_guard_level,
            guard.cum_turns,
            &snap,
            resolved,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::economy_config::LoopGuardLevel;

    fn edit_call(path: &str) -> NormalizedToolCall {
        NormalizedToolCall {
            name: "edit_file".to_string(),
            canonical_kind: CanonicalToolKind::Edit,
            file_paths: vec![path.to_string()],
            ..Default::default()
        }
    }

    fn failing_test_call() -> NormalizedToolCall {
        NormalizedToolCall {
            name: "run_command".to_string(),
            canonical_kind: CanonicalToolKind::Shell,
            command: Some("cargo test".to_string()),
            output_text: Some("test result: FAILED. 0 passed; 1 failed".to_string()),
            exit_code: Some(1),
            is_error: true,
            ..Default::default()
        }
    }

    #[test]
    fn redirect_first_then_segment_reset_then_abort_ladder() {
        let mut guard = TurnGuard::new("sess-1", "antigravity", "repo-1");
        let cfg = EconomyConfig {
            loop_guard_level: LoopGuardLevel::Aggressive,
            loop_guard_nudges: 1,
            ..Default::default()
        };

        // Drive segment 0 into spiral (Aggressive: min_turns=6, edit_churn=5, error_outputs=3, stagnation=0.4)
        let mut first_decision = None;
        for i in 0..12 {
            let call = if i % 2 == 0 {
                edit_call("src/lib.rs")
            } else {
                failing_test_call()
            };
            if let Some(dec) = guard.fold_call(&call, None, &cfg, None, None) {
                first_decision = Some(dec);
                break;
            }
        }

        assert!(matches!(first_decision, Some(LoopDecision::Nudge { .. })));
        assert_eq!(guard.nudges_done, 1);
        assert_eq!(guard.segment, 1);
        assert_eq!(guard.st.turns, 0); // segment state reset
        assert!(guard.cum_turns >= 6); // whole-turn count preserved
        assert!(!guard.aborted);

        // Drive segment 1 into spiral -> must escalate to Abort
        let mut second_decision = None;
        for i in 0..12 {
            let call = if i % 2 == 0 {
                edit_call("src/lib.rs")
            } else {
                failing_test_call()
            };
            if let Some(dec) = guard.fold_call(&call, None, &cfg, None, None) {
                second_decision = Some(dec);
                break;
            }
        }

        assert!(matches!(second_decision, Some(LoopDecision::Abort { .. })));
        assert!(guard.aborted);
        assert!(guard.abort_delivered);
    }

    #[test]
    fn git_restore_counts_only_if_previously_edited_in_turn() {
        let mut guard = TurnGuard::new("sess-rev", "claude", "repo-rev");
        let cfg = EconomyConfig::default();

        // Reverting an unedited file (e.g., dev-server artifact) does NOT count as edit churn.
        let restore_artifact = NormalizedToolCall {
            name: "Bash".to_string(),
            canonical_kind: CanonicalToolKind::Shell,
            command: Some("git restore dev-server.log".to_string()),
            ..Default::default()
        };
        guard.fold_call(&restore_artifact, None, &cfg, None, None);
        assert_eq!(guard.edits, 0);

        // Edit app.rs, then revert app.rs -> revert DOES count as edit.
        guard.fold_call(&edit_call("src/app.rs"), None, &cfg, None, None);
        assert_eq!(guard.edits, 1);
        let restore_app = NormalizedToolCall {
            name: "Bash".to_string(),
            canonical_kind: CanonicalToolKind::Shell,
            command: Some("git checkout -- src/app.rs".to_string()),
            ..Default::default()
        };
        guard.fold_call(&restore_app, None, &cfg, None, None);
        assert_eq!(guard.edits, 2);
    }

    #[test]
    fn sqlite_persistence_round_trip_shadow_and_subagent_isolation() {
        let store = ContextStore::open_in_memory().expect("in-memory");
        let lg_store = LoopGuardStore::new(store.clone());

        let mut guard = TurnGuard::new("sess-sql", "antigravity", "repo-sql");
        guard.cursor_offset = 1024;
        guard.cursor_step_index = 7;
        guard.turn_seq = 2;

        let cfg_shadow = EconomyConfig {
            shadow: true,
            loop_guard_level: LoopGuardLevel::Aggressive,
            ..Default::default()
        };

        let mut suppressed = false;
        for i in 0..12 {
            let call = if i % 2 == 0 {
                edit_call("src/main.rs")
            } else {
                failing_test_call()
            };
            let dec = lg_store
                .fold_and_persist(&mut guard, &call, None, &cfg_shadow, None)
                .expect("fold");
            assert!(dec.is_none(), "shadow mode must return None");
            if guard.nudges_done > 0 {
                suppressed = true;
                break;
            }
        }
        assert!(suppressed);

        let loaded = lg_store
            .load_turn("sess-sql")
            .expect("load")
            .expect("exists");
        assert_eq!(loaded.cursor_offset, 1024);
        assert_eq!(loaded.cursor_step_index, 7);
        assert_eq!(loaded.turn_seq, 2);
        assert_eq!(loaded.nudges_done, 1);

        let stats = lg_store
            .repo_stats("repo-sql", Some("antigravity"))
            .expect("stats");
        assert_eq!(stats.shadow_events, 1);
        assert_eq!(stats.nudges, 0);

        // Subagent finish_turn MUST NOT mutate repo_envelopes.
        let mut sub_guard = TurnGuard::new("sub-1", "antigravity", "repo-sql");
        sub_guard.cum_turns = 12;
        lg_store
            .finish_turn(&sub_guard, &cfg_shadow, true, true)
            .expect("subagent finish");
        assert!(load_envelope(&store, "repo-sql", "antigravity")
            .expect("load env")
            .is_none());

        assert!(lg_store.clear_turn("sess-sql").expect("clear"));
        assert!(lg_store.load_turn("sess-sql").expect("load after clear").is_none());
    }

    #[test]
    fn nudge_enriches_with_matching_project_memory_bugfix_precedent() {
        let store = ContextStore::open_in_memory().expect("in-memory");
        let pm = ProjectMemoryStore::new(crate::store_split::resolve_memory_store_for_ctx(&store));
        let seeded = pm
            .save_observation(crate::project_memory::SaveObservationInput {
                project_key: "repo-mem".to_string(),
                scope: "project".to_string(),
                obs_type: "bugfix".to_string(),
                topic_key: Some("bugfix/cargo-linker".to_string()),
                title: "Fix cargo test linker mismatch on Windows".to_string(),
                content: "Use rust-lld from .cargo/config.toml instead of wrapping cargo with vcvars64."
                    .to_string(),
                source_kind: "manual".to_string(),
                source_ref: String::new(),
                source_agent: None,
                session_id: None,
                pinned: false,
                status: None,
            })
            .expect("seed bugfix");

        let lg_store = LoopGuardStore::new(store.clone());
        let mut guard = TurnGuard::new("sess-mem", "claude", "repo-mem");
        let cfg = EconomyConfig {
            loop_guard_level: LoopGuardLevel::Aggressive,
            loop_guard_nudges: 1,
            shadow: false,
            ..Default::default()
        };

        let mut nudge_decision = None;
        for i in 0..12 {
            let call = if i % 2 == 0 {
                edit_call("src/linker.rs")
            } else {
                failing_test_call()
            };
            if let Some(dec) = lg_store
                .fold_and_persist(&mut guard, &call, None, &cfg, None)
                .expect("fold")
            {
                nudge_decision = Some(dec);
                break;
            }
        }

        let Some(LoopDecision::Nudge { text, .. }) = nudge_decision else {
            panic!("expected LoopDecision::Nudge");
        };
        assert!(text.contains("Relevant past fixes:"), "missing section: {text}");
        assert!(
            text.contains(&format!("#{}", seeded.observation.id)),
            "expected precedent observation id in nudge: {text}"
        );
        assert!(
            text.contains("[bugfix]"),
            "expected obs_type tag in nudge: {text}"
        );
        assert!(
            text.chars().count() <= MAX_ENRICHED_NUDGE_CHARS,
            "nudge exceeded cap: {}",
            text.chars().count()
        );

        // Direct lookup respects caps and strips paths/hex/digits.
        let mut st = SpiralState::default();
        st.push_recent(
            r#"run_command cmd=`cargo test C:\Users\alice\repo\src\a.rs 0xdeadbeef 42` test err#abcdef1234"#,
        );
        let hints = lookup_memory_precedents_for_spiral(&store, "repo-mem", &st, 5);
        assert!(!hints.is_empty());
        assert!(hints.len() <= 2);
        assert!(hints[0].contains(&format!("#{}", seeded.observation.id)));
        assert!(hints[0].chars().count() <= MAX_PRECEDENT_HINT_CHARS);
    }
}
