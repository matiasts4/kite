//! Deterministic idle skill curator for lifecycle aging and friction review triage.
//!
//! Evaluates skill candidates against a configurable [`CuratorPolicy`] while respecting
//! first-run grace periods, cadence intervals, pinned/locked/routine immunity, zero-use
//! creation/patch grace, and dry-run preview mode.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{CtxError, Result};

const MS_PER_HOUR: i64 = 3_600_000;
const MS_PER_DAY: i64 = 86_400_000;
const CURATOR_STATE_FILE: &str = ".curator_state.json";

fn default_contradiction_weight() -> f64 {
    5.0
}

fn default_decay_gamma() -> f64 {
    0.8
}

fn default_min_firing_rate() -> f64 {
    0.40
}

fn default_min_exercised_for_gate() -> u64 {
    4
}

fn default_enable_evidence_decay() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CuratorPolicy {
    pub interval_hours: u64,
    pub stale_after_days: u64,
    pub archive_after_stale_days: u64,
    pub friction_review_threshold: u64,
    #[serde(default = "default_contradiction_weight")]
    pub contradiction_weight: f64,
    #[serde(default = "default_decay_gamma")]
    pub decay_gamma: f64,
    #[serde(default = "default_min_firing_rate")]
    pub min_firing_rate: f64,
    #[serde(default = "default_min_exercised_for_gate")]
    pub min_exercised_for_gate: u64,
    #[serde(default = "default_enable_evidence_decay")]
    pub enable_evidence_decay: bool,
}

impl Default for CuratorPolicy {
    fn default() -> Self {
        Self {
            interval_hours: 24,
            stale_after_days: 30,
            archive_after_stale_days: 30,
            friction_review_threshold: 3,
            contradiction_weight: default_contradiction_weight(),
            decay_gamma: default_decay_gamma(),
            min_firing_rate: default_min_firing_rate(),
            min_exercised_for_gate: default_min_exercised_for_gate(),
            enable_evidence_decay: default_enable_evidence_decay(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CuratorSkillCandidate {
    pub skill_id: String,
    pub state: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub routine_referenced: bool,
    #[serde(default)]
    pub uses: u64,
    #[serde(default)]
    pub last_used_ms: Option<i64>,
    #[serde(default)]
    pub created_at_ms: Option<i64>,
    #[serde(default)]
    pub last_patched_at_ms: Option<i64>,
    #[serde(default)]
    pub friction_count: u64,
    #[serde(default)]
    pub fire_num: u64,
    #[serde(default)]
    pub fire_den: u64,
    #[serde(default)]
    pub confirm_count: u64,
    #[serde(default)]
    pub contradict_count: u64,
    #[serde(default)]
    pub evidence_score: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CuratorTransition {
    pub skill_id: String,
    pub from_state: String,
    pub to_state: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CuratorReport {
    pub dry_run: bool,
    pub grace_skipped: bool,
    pub transitions: Vec<CuratorTransition>,
    pub review_candidates: Vec<String>,
    pub kept_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CuratorState {
    first_seen_ms: i64,
    #[serde(default)]
    last_run_ms: Option<i64>,
    #[serde(default)]
    runs_count: u64,
}

fn state_file_path(skills_dir: &Path) -> PathBuf {
    skills_dir.join(CURATOR_STATE_FILE)
}

fn read_curator_state(path: &Path) -> Result<Option<CuratorState>> {
    if !path.is_file() {
        return Ok(None);
    }
    let raw = fs::read_to_string(path)?;
    let parsed: CuratorState = serde_json::from_str(&raw)?;
    Ok(Some(parsed))
}

fn write_curator_state(skills_dir: &Path, path: &Path, state: &CuratorState) -> Result<()> {
    fs::create_dir_all(skills_dir)?;
    let payload = serde_json::to_string_pretty(state)?;
    let tmp = skills_dir.join(format!("{CURATOR_STATE_FILE}.{}.tmp", std::process::id()));
    fs::write(&tmp, payload.as_bytes())?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(CtxError::Io(err));
    }
    Ok(())
}

fn created_or_patched_ms(candidate: &CuratorSkillCandidate) -> Option<i64> {
    match (candidate.created_at_ms, candidate.last_patched_at_ms) {
        (Some(created), Some(patched)) => Some(created.max(patched)),
        (created, patched) => created.or(patched),
    }
}

fn evaluate_candidate_transition(
    candidate: &CuratorSkillCandidate,
    policy: &CuratorPolicy,
    now_ms: i64,
) -> Option<CuratorTransition> {
    if candidate.pinned || candidate.locked || candidate.routine_referenced {
        return None;
    }

    let state = candidate.state.trim().to_ascii_lowercase();
    if state != "active" && state != "stale" {
        return None;
    }

    if policy.enable_evidence_decay {
        match state.as_str() {
            "active" if candidate.fire_den >= policy.min_exercised_for_gate => {
                let firing_rate = (candidate.fire_num as f64) / (candidate.fire_den as f64);
                let negative_score = candidate.evidence_score.is_some_and(|s| s < 0.0);
                if negative_score || firing_rate < policy.min_firing_rate {
                    let reason = if negative_score {
                        format!(
                            "Negative evidence score ({:.2} < 0.0 after {} exercises)",
                            candidate.evidence_score.unwrap_or_default(),
                            candidate.fire_den
                        )
                    } else {
                        format!(
                            "Low firing rate ({:.2} < {:.2} after {} exercises)",
                            firing_rate, policy.min_firing_rate, candidate.fire_den
                        )
                    };
                    return Some(CuratorTransition {
                        skill_id: candidate.skill_id.clone(),
                        from_state: "active".to_string(),
                        to_state: "stale".to_string(),
                        reason,
                    });
                }
            }
            "stale"
                if candidate.contradict_count > 0
                    && candidate.evidence_score.is_some_and(|s| s < 0.0) =>
            {
                return Some(CuratorTransition {
                    skill_id: candidate.skill_id.clone(),
                    from_state: "stale".to_string(),
                    to_state: "archived".to_string(),
                    reason: format!(
                        "Contradicted stale skill ({} contradictions, score {:.2})",
                        candidate.contradict_count,
                        candidate.evidence_score.unwrap_or_default()
                    ),
                });
            }
            _ => {}
        }
    }

    let birth_or_patch = created_or_patched_ms(candidate);
    let anchor_ms = if candidate.uses == 0 {
        birth_or_patch?
    } else {
        candidate.last_used_ms.or(birth_or_patch)?
    };

    let elapsed_ms = (now_ms as i128) - (anchor_ms as i128);
    if elapsed_ms < 0 {
        return None;
    }
    let elapsed_days = elapsed_ms / (MS_PER_DAY as i128);
    let stale_threshold_ms = (policy.stale_after_days as i128) * (MS_PER_DAY as i128);
    let archive_threshold_ms =
        ((policy.stale_after_days as i128) + (policy.archive_after_stale_days as i128))
            * (MS_PER_DAY as i128);

    match state.as_str() {
        "active" => {
            if elapsed_ms >= stale_threshold_ms {
                let reason = if candidate.uses == 0 {
                    format!(
                        "Unused skill aged {elapsed_days}d (>= {}d threshold)",
                        policy.stale_after_days
                    )
                } else {
                    format!(
                        "Idle for {elapsed_days}d (>= {}d threshold)",
                        policy.stale_after_days
                    )
                };
                Some(CuratorTransition {
                    skill_id: candidate.skill_id.clone(),
                    from_state: "active".to_string(),
                    to_state: "stale".to_string(),
                    reason,
                })
            } else {
                None
            }
        }
        "stale" => {
            if elapsed_ms >= archive_threshold_ms {
                Some(CuratorTransition {
                    skill_id: candidate.skill_id.clone(),
                    from_state: "stale".to_string(),
                    to_state: "archived".to_string(),
                    reason: format!(
                        "Still idle for {elapsed_days}d (>= {}d archive threshold)",
                        policy.stale_after_days.saturating_add(policy.archive_after_stale_days)
                    ),
                })
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Evaluates skill lifecycle transitions (`active -> stale -> archived`) and high-friction
/// review candidates against `policy`, enforcing first-run grace and cadence persistence.
pub fn evaluate_skill_curator(
    skills_dir: &Path,
    candidates: &[CuratorSkillCandidate],
    policy: &CuratorPolicy,
    now_ms: i64,
    dry_run: bool,
    force: bool,
) -> Result<CuratorReport> {
    let state_path = state_file_path(skills_dir);
    let existing_state = read_curator_state(&state_path)?;

    let interval_ms = (policy.interval_hours as i128) * (MS_PER_HOUR as i128);

    match existing_state {
        None => {
            if !force {
                if !dry_run {
                    let initial = CuratorState {
                        first_seen_ms: now_ms,
                        last_run_ms: None,
                        runs_count: 0,
                    };
                    write_curator_state(skills_dir, &state_path, &initial)?;
                }
                return Ok(CuratorReport {
                    dry_run,
                    grace_skipped: true,
                    transitions: Vec::new(),
                    review_candidates: Vec::new(),
                    kept_count: candidates.len(),
                });
            }
        }
        Some(ref state) => {
            if !force {
                let anchor = state.last_run_ms.unwrap_or(state.first_seen_ms);
                let since_ms = (now_ms as i128) - (anchor as i128);
                if since_ms < interval_ms {
                    return Ok(CuratorReport {
                        dry_run,
                        grace_skipped: true,
                        transitions: Vec::new(),
                        review_candidates: Vec::new(),
                        kept_count: candidates.len(),
                    });
                }
            }
        }
    }

    let mut transitions = Vec::new();
    let mut review_candidates = Vec::new();
    let mut kept_count = 0usize;

    for candidate in candidates {
        let norm_state = candidate.state.trim().to_ascii_lowercase();
        if norm_state != "archived" && candidate.friction_count >= policy.friction_review_threshold {
            review_candidates.push(candidate.skill_id.clone());
        }

        if let Some(transition) = evaluate_candidate_transition(candidate, policy, now_ms) {
            transitions.push(transition);
        } else {
            kept_count += 1;
        }
    }

    if !dry_run {
        let updated = match existing_state {
            Some(prev) => CuratorState {
                first_seen_ms: prev.first_seen_ms,
                last_run_ms: Some(now_ms),
                runs_count: prev.runs_count.saturating_add(1),
            },
            None => CuratorState {
                first_seen_ms: now_ms,
                last_run_ms: Some(now_ms),
                runs_count: 1,
            },
        };
        write_curator_state(skills_dir, &state_path, &updated)?;
    }

    Ok(CuratorReport {
        dry_run,
        grace_skipped: false,
        transitions,
        review_candidates,
        kept_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn base_candidate(skill_id: &str) -> CuratorSkillCandidate {
        CuratorSkillCandidate {
            skill_id: skill_id.to_string(),
            state: "active".to_string(),
            pinned: false,
            locked: false,
            routine_referenced: false,
            uses: 5,
            last_used_ms: None,
            created_at_ms: None,
            last_patched_at_ms: None,
            friction_count: 0,
            fire_num: 0,
            fire_den: 0,
            confirm_count: 0,
            contradict_count: 0,
            evidence_score: None,
        }
    }

    #[test]
    fn default_policy_matches_contract() {
        let policy = CuratorPolicy::default();
        assert_eq!(policy.interval_hours, 24);
        assert_eq!(policy.stale_after_days, 30);
        assert_eq!(policy.archive_after_stale_days, 30);
        assert_eq!(policy.friction_review_threshold, 3);
    }

    #[test]
    fn first_run_grace_and_cadence_skip_until_interval_elapsed_or_forced() {
        let tmp = TempDir::new().unwrap();
        let skills_dir = tmp.path();
        let policy = CuratorPolicy::default();
        let t0 = 1_700_000_000_000i64;

        let mut old_skill = base_candidate("legacy-skill");
        old_skill.last_used_ms = Some(t0 - 45 * MS_PER_DAY);
        let candidates = vec![old_skill];

        // First run without force -> grace skipped, persists .curator_state.json
        let r1 = evaluate_skill_curator(skills_dir, &candidates, &policy, t0, false, false).unwrap();
        assert!(r1.grace_skipped);
        assert!(!r1.dry_run);
        assert!(r1.transitions.is_empty());
        assert_eq!(r1.kept_count, 1);
        assert!(state_file_path(skills_dir).is_file());

        // Second run before interval_hours (12h < 24h) -> still skipped
        let r2 = evaluate_skill_curator(
            skills_dir,
            &candidates,
            &policy,
            t0 + 12 * MS_PER_HOUR,
            false,
            false,
        )
        .unwrap();
        assert!(r2.grace_skipped);
        assert!(r2.transitions.is_empty());

        // Forced run before interval -> evaluates immediately
        let r_forced = evaluate_skill_curator(
            skills_dir,
            &candidates,
            &policy,
            t0 + 12 * MS_PER_HOUR,
            false,
            true,
        )
        .unwrap();
        assert!(!r_forced.grace_skipped);
        assert_eq!(r_forced.transitions.len(), 1);
        assert_eq!(r_forced.transitions[0].to_state, "stale");

        // Verify persisted state keys & updated runsCount / lastRunMs
        let raw_state = fs::read_to_string(state_file_path(skills_dir)).unwrap();
        assert!(raw_state.contains("\"firstSeenMs\""));
        assert!(raw_state.contains("\"lastRunMs\""));
        assert!(raw_state.contains("\"runsCount\""));
        let saved = read_curator_state(&state_file_path(skills_dir)).unwrap().unwrap();
        assert_eq!(saved.first_seen_ms, t0);
        assert_eq!(saved.last_run_ms, Some(t0 + 12 * MS_PER_HOUR));
        assert_eq!(saved.runs_count, 1);

        // Dry run after interval does not mutate existing persisted runs_count / last_run_ms
        let r_dry_existing = evaluate_skill_curator(
            skills_dir,
            &candidates,
            &policy,
            t0 + 36 * MS_PER_HOUR,
            true,
            false,
        )
        .unwrap();
        assert!(r_dry_existing.dry_run);
        assert!(!r_dry_existing.grace_skipped);
        assert_eq!(r_dry_existing.transitions.len(), 1);
        let saved_after_dry = read_curator_state(&state_file_path(skills_dir)).unwrap().unwrap();
        assert_eq!(saved_after_dry, saved);

        // Next non-forced run after 24h from last_run_ms -> evaluates cleanly
        let r3 = evaluate_skill_curator(
            skills_dir,
            &candidates,
            &policy,
            t0 + 36 * MS_PER_HOUR,
            false,
            false,
        )
        .unwrap();
        assert!(!r3.grace_skipped);
        assert_eq!(r3.transitions.len(), 1);
        let saved_after_r3 = read_curator_state(&state_file_path(skills_dir)).unwrap().unwrap();
        assert_eq!(saved_after_r3.runs_count, 2);
        assert_eq!(saved_after_r3.last_run_ms, Some(t0 + 36 * MS_PER_HOUR));
    }

    #[test]
    fn dry_run_never_writes_or_mutates_curator_state() {
        let tmp = TempDir::new().unwrap();
        let skills_dir = tmp.path();
        let policy = CuratorPolicy::default();
        let t0 = 1_700_000_000_000i64;

        let mut stale_candidate = base_candidate("old-skill");
        stale_candidate.last_used_ms = Some(t0 - 40 * MS_PER_DAY);
        let candidates = vec![stale_candidate];

        // Dry run on fresh dir without force -> grace_skipped, no file created
        let r_grace_dry =
            evaluate_skill_curator(skills_dir, &candidates, &policy, t0, true, false).unwrap();
        assert!(r_grace_dry.dry_run);
        assert!(r_grace_dry.grace_skipped);
        assert!(!state_file_path(skills_dir).exists());

        // Dry run with force -> previews transitions without creating state file
        let r_force_dry =
            evaluate_skill_curator(skills_dir, &candidates, &policy, t0, true, true).unwrap();
        assert!(r_force_dry.dry_run);
        assert!(!r_force_dry.grace_skipped);
        assert_eq!(r_force_dry.transitions.len(), 1);
        assert_eq!(r_force_dry.transitions[0].to_state, "stale");
        assert!(!state_file_path(skills_dir).exists());
    }

    #[test]
    fn pinned_locked_and_routine_referenced_skills_never_transition() {
        let tmp = TempDir::new().unwrap();
        let now = 1_700_000_000_000i64;
        let very_old = Some(now - 120 * MS_PER_DAY);

        let mut pinned = base_candidate("pinned-skill");
        pinned.pinned = true;
        pinned.last_used_ms = very_old;
        pinned.friction_count = 4;

        let mut locked = base_candidate("locked-skill");
        locked.locked = true;
        locked.state = "stale".to_string();
        locked.last_used_ms = very_old;

        let mut routine = base_candidate("routine-skill");
        routine.routine_referenced = true;
        routine.last_used_ms = very_old;

        let report = evaluate_skill_curator(
            tmp.path(),
            &[pinned, locked, routine],
            &CuratorPolicy::default(),
            now,
            true,
            true,
        )
        .unwrap();

        assert!(report.transitions.is_empty());
        assert_eq!(report.kept_count, 3);
        // Pinned skill with high friction still appears in review_candidates
        assert_eq!(report.review_candidates, vec!["pinned-skill".to_string()]);
    }

    #[test]
    fn zero_use_skills_honor_creation_and_patch_grace_before_stale() {
        let tmp = TempDir::new().unwrap();
        let now = 1_700_000_000_000i64;
        let policy = CuratorPolicy::default();

        // Newly created 10 days ago, 0 uses -> stays active
        let mut fresh_unused = base_candidate("fresh-unused");
        fresh_unused.uses = 0;
        fresh_unused.created_at_ms = Some(now - 10 * MS_PER_DAY);

        // Created 45 days ago, but patched 5 days ago, 0 uses -> stays active
        let mut recently_patched = base_candidate("patched-unused");
        recently_patched.uses = 0;
        recently_patched.created_at_ms = Some(now - 45 * MS_PER_DAY);
        recently_patched.last_patched_at_ms = Some(now - 5 * MS_PER_DAY);

        // Created 31 days ago, never patched, 0 uses -> active -> stale
        let mut expired_unused = base_candidate("expired-unused");
        expired_unused.uses = 0;
        expired_unused.created_at_ms = Some(now - 31 * MS_PER_DAY);

        // Missing timestamps, 0 uses -> fail-safe keep
        let mut no_timestamps = base_candidate("unknown-age");
        no_timestamps.uses = 0;

        let report = evaluate_skill_curator(
            tmp.path(),
            &[fresh_unused, recently_patched, expired_unused, no_timestamps],
            &policy,
            now,
            true,
            true,
        )
        .unwrap();

        assert_eq!(report.kept_count, 3);
        assert_eq!(report.transitions.len(), 1);
        assert_eq!(report.transitions[0].skill_id, "expired-unused");
        assert_eq!(report.transitions[0].from_state, "active");
        assert_eq!(report.transitions[0].to_state, "stale");
    }

    #[test]
    fn transitions_active_to_stale_to_archived_and_collects_review_candidates() {
        let tmp = TempDir::new().unwrap();
        let now = 1_700_000_000_000i64;
        let policy = CuratorPolicy::default();

        // Active, idle 30d -> active -> stale (does NOT jump directly to archived)
        let mut become_stale = base_candidate("step-one");
        become_stale.state = "active".to_string();
        become_stale.last_used_ms = Some(now - 65 * MS_PER_DAY);
        become_stale.friction_count = 3;

        // Stale, idle 59d (< 30 + 30) -> stays stale
        let mut stay_stale = base_candidate("not-yet-archived");
        stay_stale.state = "stale".to_string();
        stay_stale.last_used_ms = Some(now - 59 * MS_PER_DAY);
        stay_stale.friction_count = 2;

        // Stale, idle 60d (>= 30 + 30) -> stale -> archived
        let mut become_archived = base_candidate("step-two");
        become_archived.state = "stale".to_string();
        become_archived.last_used_ms = Some(now - 60 * MS_PER_DAY);
        become_archived.friction_count = 5;

        // Already archived -> untouched, not added to review_candidates
        let mut already_archived = base_candidate("already-archived");
        already_archived.state = "archived".to_string();
        already_archived.last_used_ms = Some(now - 90 * MS_PER_DAY);
        already_archived.friction_count = 9;

        let report = evaluate_skill_curator(
            tmp.path(),
            &[become_stale, stay_stale, become_archived, already_archived],
            &policy,
            now,
            false,
            true,
        )
        .unwrap();

        assert!(!report.dry_run);
        assert!(!report.grace_skipped);
        assert_eq!(report.kept_count, 2);
        assert_eq!(report.transitions.len(), 2);
        assert_eq!(report.transitions[0].skill_id, "step-one");
        assert_eq!(report.transitions[0].from_state, "active");
        assert_eq!(report.transitions[0].to_state, "stale");
        assert_eq!(report.transitions[1].skill_id, "step-two");
        assert_eq!(report.transitions[1].from_state, "stale");
        assert_eq!(report.transitions[1].to_state, "archived");
        assert_eq!(
            report.review_candidates,
            vec!["step-one".to_string(), "step-two".to_string()]
        );

        let policy_json = serde_json::to_string(&policy).unwrap();
        assert!(policy_json.contains("\"intervalHours\""));
        assert!(policy_json.contains("\"staleAfterDays\""));
        assert!(policy_json.contains("\"archiveAfterStaleDays\""));
        assert!(policy_json.contains("\"frictionReviewThreshold\""));

        let report_json = serde_json::to_string(&report).unwrap();
        assert!(report_json.contains("\"dryRun\""));
        assert!(report_json.contains("\"graceSkipped\""));
        assert!(report_json.contains("\"reviewCandidates\""));
        assert!(report_json.contains("\"keptCount\""));
        assert!(report_json.contains("\"fromState\""));
        assert!(report_json.contains("\"toState\""));
    }

    #[test]
    fn evidence_decay_transitions_active_to_stale_and_stale_to_archived() {
        let tmp = TempDir::new().unwrap();
        let now = 1_700_000_000_000i64;
        let policy = CuratorPolicy::default();

        // Active with low firing rate (1/4 = 0.25 < 0.40) -> active -> stale
        let mut low_fire = base_candidate("low-fire");
        low_fire.fire_num = 1;
        low_fire.fire_den = 4;

        // Active with negative evidence score after 4 exercises -> active -> stale
        let mut neg_score = base_candidate("neg-score");
        neg_score.fire_num = 3;
        neg_score.fire_den = 4;
        neg_score.evidence_score = Some(-1.2);

        // Active with < min_exercised_for_gate (3 < 4) -> stays active
        let mut under_gate = base_candidate("under-gate");
        under_gate.fire_num = 0;
        under_gate.fire_den = 3;
        under_gate.last_used_ms = Some(now - 2 * MS_PER_DAY);

        // Stale with contradiction + negative score -> stale -> archived
        let mut stale_contradicted = base_candidate("stale-contradicted");
        stale_contradicted.state = "stale".to_string();
        stale_contradicted.contradict_count = 1;
        stale_contradicted.evidence_score = Some(-0.5);

        // Pinned with bad evidence -> immune
        let mut pinned_bad = base_candidate("pinned-bad");
        pinned_bad.pinned = true;
        pinned_bad.fire_num = 0;
        pinned_bad.fire_den = 10;
        pinned_bad.evidence_score = Some(-10.0);

        let report = evaluate_skill_curator(
            tmp.path(),
            &[low_fire, neg_score, under_gate, stale_contradicted, pinned_bad],
            &policy,
            now,
            true,
            true,
        )
        .unwrap();

        assert_eq!(report.kept_count, 2);
        assert_eq!(report.transitions.len(), 3);
        assert_eq!(report.transitions[0].skill_id, "low-fire");
        assert_eq!(report.transitions[0].to_state, "stale");
        assert_eq!(report.transitions[1].skill_id, "neg-score");
        assert_eq!(report.transitions[1].to_state, "stale");
        assert_eq!(report.transitions[2].skill_id, "stale-contradicted");
        assert_eq!(report.transitions[2].to_state, "archived");
    }

    #[test]
    fn backwards_compatible_deserialization_without_evidence_fields() {
        let legacy_policy = r#"{
            "intervalHours": 12,
            "staleAfterDays": 14,
            "archiveAfterStaleDays": 21,
            "frictionReviewThreshold": 2
        }"#;
        let policy: CuratorPolicy = serde_json::from_str(legacy_policy).unwrap();
        assert_eq!(policy.interval_hours, 12);
        assert_eq!(policy.contradiction_weight, 5.0);
        assert_eq!(policy.decay_gamma, 0.8);
        assert_eq!(policy.min_firing_rate, 0.40);
        assert_eq!(policy.min_exercised_for_gate, 4);
        assert!(policy.enable_evidence_decay);

        let legacy_cand = r#"{"skillId": "s1", "state": "active"}"#;
        let cand: CuratorSkillCandidate = serde_json::from_str(legacy_cand).unwrap();
        assert_eq!(cand.skill_id, "s1");
        assert_eq!(cand.fire_num, 0);
        assert_eq!(cand.fire_den, 0);
        assert_eq!(cand.contradict_count, 0);
        assert_eq!(cand.evidence_score, None);
    }
}
