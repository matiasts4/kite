use crate::agent_campaigns::debate::{
    arbitrate_debate_round, build_judge_prompt, build_scout_prompt, build_scout_revise_prompt,
    diagnostic_preview, format_internal_references_block, is_proposal_suppressed, json_get_f64,
    json_get_field, json_get_non_empty_string, json_get_string, json_get_string_list,
    json_has_any_field, load_verified_evidence_snippets, mine_odd_corpus_with_context,
    parse_candidate_proposal, parse_json_object_matching, parse_judge_verdict, CandidateProposal,
};
use crate::agent_campaigns::quota_guard::{
    evaluate_quota_budget, is_within_active_hours, provider_id_for_agent, QuotaDecision,
};
use crate::agent_campaigns::{
    default_refinement_pass, effective_execution_mode, emit_campaigns_changed, get_campaign_in_conn,
    get_slice_in_conn, is_system_pause_reason, list_campaigns_in_conn, list_slices_in_conn,
    now_ms, upsert_campaign_in_conn, upsert_debate_in_conn, upsert_slice_in_conn,
    CampaignQuotaSnapshot, CampaignSlice, DebateJudgeVerdict, DebateRecord, EvidenceArtifact,
    EvidenceBundle, EvolutionCampaign, FocusCharter, RefinementPassRecord, TasteRejection,
};
use crate::persist::db_connection;
use crate::quota::types::ProviderQuotaStatus;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use uuid::Uuid;

#[derive(Clone)]
struct ActiveCampaignRun {
    run_token: u64,
    stop: Arc<AtomicBool>,
    active_thread_id: Arc<Mutex<Option<String>>>,
}

static NEXT_RUN_TOKEN: AtomicU64 = AtomicU64::new(1);
static ACTIVE_CAMPAIGNS: OnceLock<Mutex<HashMap<String, ActiveCampaignRun>>> = OnceLock::new();
static CAMPAIGN_SCHEDULER_STARTED: AtomicBool = AtomicBool::new(false);
const CAMPAIGN_SCHEDULER_TICK_SECS: u64 = 60;

fn active_map() -> &'static Mutex<HashMap<String, ActiveCampaignRun>> {
    ACTIVE_CAMPAIGNS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_campaign_active(campaign_id: &str) -> bool {
    active_map()
        .lock()
        .ok()
        .and_then(|map| map.get(campaign_id).map(|e| !e.stop.load(Ordering::SeqCst)))
        .unwrap_or(false)
}

pub fn signal_stop_campaign(campaign_id: &str) {
    let tid_opt = if let Ok(map) = active_map().lock() {
        if let Some(entry) = map.get(campaign_id) {
            entry.stop.store(true, Ordering::SeqCst);
            entry
                .active_thread_id
                .lock()
                .ok()
                .and_then(|g| g.clone())
        } else {
            None
        }
    } else {
        None
    };
    if let Some(tid) = tid_opt {
        crate::chat::cancel_turn(&tid);
    }
}

fn register_active_flag(campaign_id: &str) -> Option<ActiveCampaignRun> {
    let mut map = active_map().lock().ok()?;
    if let Some(existing) = map.get(campaign_id) {
        if !existing.stop.load(Ordering::SeqCst) {
            return None;
        }
    }
    let run = ActiveCampaignRun {
        run_token: NEXT_RUN_TOKEN.fetch_add(1, Ordering::SeqCst),
        stop: Arc::new(AtomicBool::new(false)),
        active_thread_id: Arc::new(Mutex::new(None)),
    };
    map.insert(campaign_id.to_string(), run.clone());
    Some(run)
}

fn unregister_active_flag(campaign_id: &str, run_token: u64) {
    if let Ok(mut map) = active_map().lock() {
        if map.get(campaign_id).map(|e| e.run_token) == Some(run_token) {
            map.remove(campaign_id);
        }
    }
}

fn normalize_rel_path(raw: &str) -> String {
    raw.trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_ascii_lowercase()
}

fn is_test_or_odd_or_evidence_path(norm: &str) -> bool {
    norm.starts_with("odd/tasks/")
        || norm.starts_with(".kite/campaigns/")
        || norm.contains(".test.")
        || norm.contains("_test.")
        || norm.ends_with("/tests.rs")
        || norm == "tests.rs"
}

fn is_ui_file(path: &str) -> bool {
    let low = path.trim().to_ascii_lowercase();
    low.ends_with(".tsx") || low.ends_with(".css") || low.ends_with(".jsx") || low.ends_with(".html")
}

pub fn check_diff_guardrails(
    changed_files: &[String],
    forbidden_zones: &[String],
    _scope_paths: &[String],
) -> Result<(), String> {
    let mut normalized_zones: Vec<String> = vec!["titlebar.tsx".to_string()];
    for z in forbidden_zones {
        let nz = normalize_rel_path(z);
        if !nz.is_empty() && !nz.contains(' ') {
            normalized_zones.push(nz);
        }
    }

    for file in changed_files {
        let nf = normalize_rel_path(file);
        if nf.is_empty() {
            continue;
        }
        for zone in &normalized_zones {
            if nf == *zone
                || nf.starts_with(&format!("{zone}/"))
                || nf.ends_with(&format!("/{zone}"))
            {
                return Err(format!(
                    "Forbidden zone violation: '{file}' matches protected zone '{zone}'."
                ));
            }
        }
    }
    Ok(())
}

pub fn should_run_blind_debate(
    campaign: &EvolutionCampaign,
    proposal: &CandidateProposal,
    has_matching_open_odd: bool,
) -> bool {
    match super::normalize_debate_mode(&campaign.debate_mode) {
        "skip" => false,
        "always" => true,
        _ => proposal.tier.eq_ignore_ascii_case("tier3") && !has_matching_open_odd,
    }
}

pub fn collect_worktree_diff_files(
    worktree_dir: &Path,
    base_sha: &str,
) -> Result<(String, Vec<String>), String> {
    let head_out = crate::hidden_exec::hidden_command("git")
        .arg("-C")
        .arg(worktree_dir)
        .args(["rev-parse", "HEAD"])
        .output()
        .map_err(|e| format!("Failed to run git rev-parse HEAD: {e}"))?;
    if !head_out.status.success() {
        return Err(format!(
            "git rev-parse HEAD failed: {}",
            String::from_utf8_lossy(&head_out.stderr).trim()
        ));
    }
    let head_sha = String::from_utf8_lossy(&head_out.stdout).trim().to_string();

    let range = format!("{base_sha}..HEAD");
    let diff_out = crate::hidden_exec::hidden_command("git")
        .arg("-C")
        .arg(worktree_dir)
        .args(["diff", "--name-only", &range])
        .output()
        .map_err(|e| format!("Failed to run git diff --name-only: {e}"))?;
    if !diff_out.status.success() {
        return Err(format!(
            "git diff --name-only failed: {}",
            String::from_utf8_lossy(&diff_out.stderr).trim()
        ));
    }
    let files = String::from_utf8_lossy(&diff_out.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(ToString::to_string)
        .collect();
    Ok((head_sha, files))
}

pub fn validate_evidence_verdict(
    tier: &str,
    gate_verdict: &str,
    verifier_verdict: Option<&str>,
) -> Result<(), String> {
    validate_evidence_verdict_full(tier, gate_verdict, verifier_verdict, false, &[])
}

pub fn validate_evidence_verdict_gate_only(
    tier: &str,
    gate_verdict: &str,
    requires_visual_pair: bool,
    artifacts: &[EvidenceArtifact],
) -> Result<(), String> {
    let gate = gate_verdict.trim().to_ascii_uppercase();
    if gate == "FAILED" || gate == "INCOMPLETE" || gate.is_empty() {
        return Err(format!("Verification gate verdict '{gate_verdict}' is not acceptable."));
    }
    let norm_tier = tier.trim().to_ascii_lowercase();
    if gate == "FAST_ONLY" && matches!(norm_tier.as_str(), "tier2" | "tier3") {
        return Err(format!(
            "Verification gate returned FAST_ONLY which is disallowed for {norm_tier}."
        ));
    }
    if gate != "PASS" && gate != "FAST_ONLY" {
        return Err(format!("Unknown verification gate verdict '{gate_verdict}'."));
    }
    if requires_visual_pair && !has_before_after_visual_pair(artifacts) {
        return Err(format!(
            "UI {norm_tier} slice requires both 'before' and 'after' visual evidence artifacts."
        ));
    }
    Ok(())
}

pub fn validate_evidence_verdict_full(
    tier: &str,
    gate_verdict: &str,
    verifier_verdict: Option<&str>,
    requires_visual_pair: bool,
    artifacts: &[EvidenceArtifact],
) -> Result<(), String> {
    validate_evidence_verdict_gate_only(tier, gate_verdict, requires_visual_pair, artifacts)?;
    if let Some(ver) = verifier_verdict {
        let v = ver.trim().to_ascii_uppercase();
        if v != "APPROVE" {
            return Err(format!("Post-build independent verifier returned '{ver}'."));
        }
    }
    Ok(())
}

pub fn has_before_after_visual_pair(artifacts: &[EvidenceArtifact]) -> bool {
    let is_visual = |a: &EvidenceArtifact| {
        matches!(a.kind.trim().to_ascii_lowercase().as_str(), "png" | "video")
    };
    let has_before = artifacts.iter().any(|a| {
        is_visual(a)
            && a.phase
                .as_deref()
                .map(|p| p.eq_ignore_ascii_case("before"))
                .unwrap_or(false)
    });
    let has_after = artifacts.iter().any(|a| {
        is_visual(a)
            && a.phase
                .as_deref()
                .map(|p| p.eq_ignore_ascii_case("after"))
                .unwrap_or(false)
    });
    has_before && has_after
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildOutcome {
    #[serde(default)]
    pub odd_path: Option<String>,
    #[serde(default)]
    pub commit_sha: Option<String>,
    #[serde(default)]
    pub diff_stat: Option<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub needs_you_question: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedVerifyResponse {
    pub gate_verdict: String,
    pub verifier_verdict: Option<String>,
    pub quality_score: Option<u8>,
    pub refinement_findings: Vec<String>,
    pub test_summary: Option<String>,
    pub failure_reason: Option<String>,
    pub artifacts: Vec<EvidenceArtifact>,
}

const SCOUT_JSON_SCHEMA_HINT: &str = r#"{"title":"...","focusId":"...","problemEvidence":["path:line - fact"],"proposedChange":"...","expectedUserValue":"...","verificationPlan":"...","tier":"tier1|tier2|tier3","nonGoals":["..."],"focusSolid":false,"codeSnippets":"..."}"#;
const JUDGE_JSON_SCHEMA_HINT: &str = r#"{"verdict":"APPROVE|REVISE|REJECT","confidence":0.0,"rationale":"...","blockingObjections":["..."],"requiredGuards":["..."]}"#;
const VERIFY_JSON_SCHEMA_HINT: &str = r#"{"gateVerdict":"PASS|FAST_ONLY|FAILED|INCOMPLETE","verifierVerdict":"APPROVE|REFINE|REJECT","qualityScore":88,"refinementFindings":[],"testSummary":"...","failureReason":null,"artifacts":[{"kind":"png|video|log|diff","label":"...","path":"...","viewport":"1366x840","phase":"before|after"}]}"#;

pub fn parse_with_single_repair<T, P, R>(
    initial_raw: &str,
    mut parse: P,
    repair: R,
) -> Result<T, String>
where
    P: FnMut(&str) -> Result<T, String>,
    R: FnOnce(&str) -> Result<String, String>,
{
    match parse(initial_raw) {
        Ok(val) => Ok(val),
        Err(initial_err) => {
            let repaired_raw = repair(&initial_err).map_err(|repair_err| {
                format!("{initial_err} (format repair turn failed: {repair_err})")
            })?;
            parse(&repaired_raw).map_err(|retry_err| {
                format!(
                    "{retry_err} (after 1 JSON format repair attempt; initial error: {initial_err})"
                )
            })
        }
    }
}

fn normalize_optional_field(val: Option<String>) -> Option<String> {
    val.map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("null"))
}

pub fn parse_build_outcome(raw: &str) -> Result<BuildOutcome, String> {
    let map = parse_json_object_matching(
        raw,
        &[
            "oddPath",
            "commitSha",
            "diffStat",
            "summary",
            "needsYouQuestion",
        ],
    )
    .map_err(|e| format!("Failed to parse Build outcome JSON: {e}"))?;

    if !json_has_any_field(
        &map,
        &[
            "oddPath",
            "commitSha",
            "diffStat",
            "summary",
            "needsYouQuestion",
        ],
    ) {
        return Err(format!(
            "Failed to parse Build outcome JSON: object is missing BuildOutcome fields (preview: {:?}).",
            diagnostic_preview(raw)
        ));
    }

    Ok(BuildOutcome {
        odd_path: normalize_optional_field(json_get_string(&map, &["oddPath", "odd_path"])),
        commit_sha: normalize_optional_field(json_get_string(&map, &["commitSha", "commit_sha"])),
        diff_stat: normalize_optional_field(json_get_string(&map, &["diffStat", "diff_stat"])),
        summary: json_get_string(&map, &["summary"])
            .unwrap_or_default()
            .trim()
            .to_string(),
        needs_you_question: normalize_optional_field(json_get_string(
            &map,
            &["needsYouQuestion", "needs_you_question"],
        )),
    })
}

fn normalize_gate_verdict(raw: &str) -> String {
    let norm = raw
        .trim()
        .to_ascii_uppercase()
        .replace(['-', ' '], "_");
    match norm.as_str() {
        "PASS" | "PASSED" | "OK" => "PASS".to_string(),
        "FAST_ONLY" | "FAST" => "FAST_ONLY".to_string(),
        "FAILED" | "FAIL" | "ERROR" => "FAILED".to_string(),
        "INCOMPLETE" | "SKIPPED" | "PARTIAL" => "INCOMPLETE".to_string(),
        _ => norm,
    }
}

fn normalize_verifier_verdict(raw: &str) -> String {
    let norm = raw
        .trim()
        .to_ascii_uppercase()
        .replace(['-', ' '], "_");
    match norm.as_str() {
        "APPROVE" | "APPROVED" | "PASS" | "PASSED" | "ACCEPT" | "ACCEPTED" => "APPROVE".to_string(),
        "REFINE" | "REFINEMENT" | "NEEDS_REFINEMENT" | "REVISE" | "NEEDS_REVISION" | "POLISH" => {
            "REFINE".to_string()
        }
        "REJECT" | "REJECTED" | "FAIL" | "FAILED" | "DENY" | "DENIED" => "REJECT".to_string(),
        _ => norm,
    }
}

fn infer_artifact_kind(path: &str) -> String {
    let low = path.trim().to_ascii_lowercase();
    if low.ends_with(".png") || low.ends_with(".webp") || low.ends_with(".jpg") || low.ends_with(".jpeg") {
        "png".to_string()
    } else if low.ends_with(".mp4") || low.ends_with(".webm") || low.ends_with(".mov") {
        "video".to_string()
    } else if low.ends_with(".diff") || low.ends_with(".patch") {
        "diff".to_string()
    } else {
        "log".to_string()
    }
}

pub fn parse_verify_response(raw: &str) -> Result<ParsedVerifyResponse, String> {
    let map = parse_json_object_matching(
        raw,
        &[
            "gateVerdict",
            "verifierVerdict",
            "qualityScore",
            "refinementFindings",
            "testSummary",
            "failureReason",
            "artifacts",
        ],
    )
    .map_err(|e| format!("Verifier returned unparseable verdict JSON: {e}"))?;

    let raw_gate = json_get_non_empty_string(&map, &["gateVerdict", "gate_verdict"]).ok_or_else(|| {
        format!(
            "Verifier returned unparseable verdict JSON: missing field `gateVerdict` (preview: {:?}).",
            diagnostic_preview(raw)
        )
    })?;
    let gate_verdict = normalize_gate_verdict(&raw_gate);
    let verifier_verdict =
        json_get_non_empty_string(&map, &["verifierVerdict", "verifier_verdict"])
            .map(|v| normalize_verifier_verdict(&v));
    let quality_score = json_get_f64(&map, &["qualityScore", "quality_score"])
        .filter(|v| v.is_finite())
        .map(|v| v.round().clamp(0.0, 100.0) as u8);
    let refinement_findings: Vec<String> =
        json_get_string_list(&map, &["refinementFindings", "refinement_findings"])
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
    let test_summary =
        normalize_optional_field(json_get_string(&map, &["testSummary", "test_summary"]));
    let failure_reason =
        normalize_optional_field(json_get_string(&map, &["failureReason", "failure_reason"]));

    let mut artifacts = Vec::new();
    if let Some(Value::Array(arr)) = json_get_field(&map, &["artifacts"]) {
        for item in arr {
            let Some(obj) = item.as_object() else {
                continue;
            };
            let Some(path) = json_get_non_empty_string(obj, &["path", "file", "artifactPath"]) else {
                continue;
            };
            let kind = json_get_non_empty_string(obj, &["kind", "type"])
                .map(|k| k.to_ascii_lowercase())
                .unwrap_or_else(|| infer_artifact_kind(&path));
            let label = json_get_non_empty_string(obj, &["label", "name", "title"]).unwrap_or_else(|| {
                Path::new(&path)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| kind.clone())
            });
            let viewport = normalize_optional_field(json_get_string(obj, &["viewport"]));
            let phase = normalize_optional_field(json_get_string(obj, &["phase"]));
            artifacts.push(EvidenceArtifact {
                kind,
                label,
                path,
                viewport,
                phase,
            });
        }
    }

    Ok(ParsedVerifyResponse {
        gate_verdict,
        verifier_verdict,
        quality_score,
        refinement_findings,
        test_summary,
        failure_reason,
        artifacts,
    })
}

/// Resolves `.kite/sanitizer/audit-references.mjs` inside `worktree_dir`, falling back
/// to the parent git common-dir repository root when `.kite/` is gitignored in worktrees.
pub fn resolve_worktree_sanitizer_path(worktree_dir: &Path) -> Option<PathBuf> {
    let local = worktree_dir
        .join(".kite")
        .join("sanitizer")
        .join("audit-references.mjs");
    if local.is_file() {
        return Some(local);
    }
    let out = crate::hidden_exec::hidden_command("git")
        .arg("-C")
        .arg(worktree_dir)
        .args(["rev-parse", "--git-common-dir"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let raw_common = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if raw_common.is_empty() {
        return None;
    }
    let common_path = {
        let p = PathBuf::from(&raw_common);
        if p.is_absolute() {
            p
        } else {
            worktree_dir.join(p)
        }
    };
    let repo_root = common_path.canonicalize().ok()?.parent()?.to_path_buf();
    let shared = repo_root
        .join(".kite")
        .join("sanitizer")
        .join("audit-references.mjs");
    shared.is_file().then_some(shared)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyOutcome {
    pub evidence: EvidenceBundle,
    pub failure_reason: Option<String>,
    #[serde(default)]
    pub non_blocking_note: Option<String>,
    #[serde(default)]
    pub quality_score: Option<u8>,
    #[serde(default)]
    pub refinement_findings: Vec<String>,
}

pub trait StageExecutor: Sync {
    fn fetch_quota(&self, provider_id: &str) -> Option<ProviderQuotaStatus>;
    fn run_scout(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        workspace_dir: Option<&Path>,
    ) -> Result<CandidateProposal, String>;
    fn run_scout_with_skips(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        workspace_dir: Option<&Path>,
        _skipped_titles: &[String],
    ) -> Result<CandidateProposal, String> {
        self.run_scout(campaign, focus, workspace_dir)
    }
    fn run_scout_revise(
        &self,
        _campaign: &EvolutionCampaign,
        _focus: &FocusCharter,
        previous: &CandidateProposal,
        _objections: &[String],
        _required_guards: &[String],
        _workspace_dir: Option<&Path>,
    ) -> Result<CandidateProposal, String> {
        Ok(previous.clone())
    }
    fn run_judge(
        &self,
        campaign: &EvolutionCampaign,
        role: &str,
        focus: &FocusCharter,
        proposal: &CandidateProposal,
    ) -> Result<DebateJudgeVerdict, String>;
    fn run_build(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        slice: &CampaignSlice,
        proposal: &CandidateProposal,
        guards: &[String],
        fix_feedback: Option<&str>,
        round: u32,
        worktree_dir: Option<&Path>,
    ) -> Result<BuildOutcome, String>;
    fn run_verify_and_evidence(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        slice: &CampaignSlice,
        proposal: &CandidateProposal,
        build: &BuildOutcome,
        worktree_dir: Option<&Path>,
    ) -> Result<VerifyOutcome, String>;
    fn notify_quota(
        &self,
        dedup_key: &str,
        campaign_id: &str,
        campaign_name: &str,
        level: &str,
        delta: f64,
        threshold: f64,
        window_name: Option<&str>,
    );
    fn park_needs_you(
        &self,
        campaign: &EvolutionCampaign,
        slice: &CampaignSlice,
        question: &str,
    ) -> Result<String, String>;
    fn on_state_changed(&self, campaign_id: &str);
}

pub struct LiveStageExecutor {
    pub agents_root: PathBuf,
    pub active_thread_slot: Option<Arc<Mutex<Option<String>>>>,
}

impl Default for LiveStageExecutor {
    fn default() -> Self {
        Self {
            agents_root: crate::agent_mind::agents_root(),
            active_thread_slot: None,
        }
    }
}

struct ActiveThreadGuard {
    slot: Option<Arc<Mutex<Option<String>>>>,
    slice_id: Option<String>,
    campaign_id: String,
}

impl Drop for ActiveThreadGuard {
    fn drop(&mut self) {
        if let Some(ref slot) = self.slot {
            if let Ok(mut g) = slot.lock() {
                *g = None;
            }
        }
        if let Some(ref sid) = self.slice_id {
            if let Ok(conn) = db_connection().lock() {
                if let Ok(Some(mut s)) = get_slice_in_conn(&conn, sid) {
                    if s.active_thread_id.is_some() {
                        s.active_thread_id = None;
                        s.updated_at_unix_ms = now_ms();
                        let _ = upsert_slice_in_conn(&conn, &s);
                    }
                }
            }
            emit_campaigns_changed(&self.campaign_id);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedCampaignStageConfig {
    pub provider: String,
    pub mode: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub provider_options: Vec<Value>,
    pub plan: Option<bool>,
}

pub(crate) fn find_latest_user_agent_thread_defaults(
    threads: &[Value],
    agent_id: &str,
    provider: &str,
) -> (Option<String>, Option<String>) {
    let mut best_ts: i64 = -1;
    let mut best: (Option<String>, Option<String>) = (None, None);
    for t in threads {
        if t.get("profileId").and_then(Value::as_str) != Some(agent_id) {
            continue;
        }
        let is_internal = t.get("sideChat").and_then(Value::as_bool) == Some(true)
            || t.get("ephemeral").and_then(Value::as_bool) == Some(true)
            || t.get("startedByAgent").and_then(Value::as_bool) == Some(true)
            || t.get("campaignId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            || t.get("routineId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            || t.get("parentThreadId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            || t.get("swarmId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
        if is_internal {
            continue;
        }
        let t_prov = t
            .get("provider")
            .and_then(Value::as_str)
            .and_then(crate::chat::models::canonical_thread_provider_id)
            .unwrap_or("");
        if !t_prov.eq_ignore_ascii_case(provider) {
            continue;
        }
        let model = t
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let effort = t
            .get("effort")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                t.get("providerOptions")
                    .and_then(Value::as_array)
                    .and_then(|arr| crate::chat::models::extract_effort_from_provider_options(arr))
            });
        if model.is_none() && effort.is_none() {
            continue;
        }
        let ts = t
            .get("updatedAtUnixMs")
            .and_then(Value::as_i64)
            .or_else(|| t.get("createdAtUnixMs").and_then(Value::as_i64))
            .unwrap_or(0);
        if ts >= best_ts {
            best_ts = ts;
            best = (model, effort);
        }
    }
    best
}

pub(crate) fn resolve_campaign_stage_config(
    agent: Option<&crate::persist::AgentProfile>,
    settings: &crate::subagent_settings::SubagentSettings,
    recent_thread_model: Option<&str>,
    recent_thread_effort: Option<&str>,
) -> ResolvedCampaignStageConfig {
    let provider = agent
        .map(|a| crate::agent_playbooks::chat_provider_for_engine(&a.engine))
        .unwrap_or("antigravity")
        .to_string();

    let mode = agent
        .and_then(|a| a.default_mode.as_deref())
        .and_then(crate::subagent_settings::normalize_access_mode)
        .unwrap_or_else(|| settings.effective_default_access_mode())
        .to_string();

    let orch = settings
        .resolve_default_orchestrator()
        .filter(|o| o.provider.eq_ignore_ascii_case(&provider));

    let model = agent
        .and_then(|a| a.default_model.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| orch.as_ref().map(|o| o.model.clone()))
        .or_else(|| {
            recent_thread_model
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });

    let mut provider_options = agent
        .map(|a| crate::chat::models::sanitize_options(&a.default_provider_options))
        .unwrap_or_default();
    let agent_effort = agent.and_then(|a| {
        crate::chat::models::extract_effort_from_provider_options(&a.default_provider_options)
    });
    let orch_effort = orch.as_ref().and_then(|o| o.effort.clone());
    let recent_effort = recent_thread_effort
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let effort = agent_effort.or(orch_effort).or(recent_effort);
    if let Some(ref eff) = effort {
        let has_effort = provider_options
            .iter()
            .any(|o| o.get("id").and_then(Value::as_str) == Some("effort"));
        if !has_effort {
            provider_options.push(json!({ "id": "effort", "value": eff }));
        }
    }

    let plan = agent.and_then(|a| a.default_plan).filter(|p| {
        if *p && mode == "fullAccess" {
            false
        } else {
            true
        }
    });

    ResolvedCampaignStageConfig {
        provider,
        mode,
        model,
        effort,
        provider_options,
        plan,
    }
}

impl LiveStageExecutor {
    pub(crate) fn create_stage_thread(
        &self,
        campaign: &EvolutionCampaign,
        stage: &str,
        title: &str,
        worktree_dir: Option<&Path>,
        _read_only_stage: bool,
    ) -> Result<String, String> {
        let agent = crate::persist::agents()
            .lock()
            .ok()
            .and_then(|list| list.iter().find(|a| a.id == campaign.agent_id).cloned());
        let settings = crate::subagent_settings::get_subagent_settings();
        let base_provider = agent
            .as_ref()
            .map(|a| crate::agent_playbooks::chat_provider_for_engine(&a.engine))
            .unwrap_or("antigravity");
        let (recent_model, recent_effort) = crate::persist::threads()
            .lock()
            .ok()
            .map(|all| find_latest_user_agent_thread_defaults(&all, &campaign.agent_id, base_provider))
            .unwrap_or((None, None));
        let cfg = resolve_campaign_stage_config(
            agent.as_ref(),
            &settings,
            recent_model.as_deref(),
            recent_effort.as_deref(),
        );

        let thread = crate::chat::create_thread(
            Some(&campaign.agent_id),
            title,
            &cfg.provider,
            campaign.workspace_id.as_deref(),
        );
        let thread_id = thread
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .ok_or_else(|| format!("Failed to create thread for '{title}'."))?;

        let is_isolated_worktree =
            matches!(stage, "odd_and_build" | "refine" | "verify_and_evidence");
        {
            let wt_str = worktree_dir.map(|wt| wt.to_string_lossy().to_string());
            if let Ok(mut all) = crate::persist::threads().lock() {
                if let Some(t) = all
                    .iter_mut()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
                {
                    t["campaignId"] = json!(campaign.id);
                    t["campaignStage"] = json!(stage);
                    t["titleOrigin"] = json!("campaign");
                    t["startedByAgent"] = json!(true);
                    t["sideChat"] = json!(true);
                    if let Some(ref wt_s) = wt_str {
                        if is_isolated_worktree {
                            t["workspaceMode"] = json!("branch");
                            t["worktreePath"] = json!(wt_s);
                        }
                        t["workingDirectory"] = json!(wt_s);
                    }
                    crate::chat::threads::touch(t);
                }
            }
        }

        let mut patch = json!({
            "provider": cfg.provider,
            "mode": cfg.mode,
            "modeSource": "inherited",
            "preserveGlobalDefaults": true,
        });
        if let Some(ref model) = cfg.model {
            patch["model"] = json!(model);
        }
        if !cfg.provider_options.is_empty() {
            patch["providerOptions"] = json!(cfg.provider_options);
        }
        if let Some(ref effort) = cfg.effort {
            patch["effort"] = json!(effort);
        }
        if let Some(plan) = cfg.plan {
            patch["plan"] = json!(plan);
        }
        let _ = crate::chat::configure_thread(&thread_id, &patch);

        Ok(thread_id)
    }

    fn execute_turn_on_thread(
        &self,
        campaign: &EvolutionCampaign,
        slice_id: Option<&str>,
        thread_id: &str,
        title: &str,
        prompt: String,
    ) -> Result<String, String> {
        if let Some(ref slot) = self.active_thread_slot {
            if let Ok(mut g) = slot.lock() {
                *g = Some(thread_id.to_string());
            }
        }
        if let Some(sid) = slice_id {
            if let Ok(conn) = db_connection().lock() {
                if let Ok(Some(mut s)) = get_slice_in_conn(&conn, sid) {
                    s.active_thread_id = Some(thread_id.to_string());
                    s.updated_at_unix_ms = now_ms();
                    let _ = upsert_slice_in_conn(&conn, &s);
                }
            }
            emit_campaigns_changed(&campaign.id);
        }
        let _guard = ActiveThreadGuard {
            slot: self.active_thread_slot.clone(),
            slice_id: slice_id.map(ToString::to_string),
            campaign_id: campaign.id.clone(),
        };

        let started = crate::chat::start_turn(
            thread_id,
            Some(&campaign.agent_id),
            &prompt,
            Vec::new(),
            Some(&campaign.id),
        );
        let run_id = started
            .get("runId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("Failed to start turn for '{title}'."))?
            .to_string();

        let timeout = crate::chat::runtime::spawn::autonomous_outer_wait_timeout(
            crate::agents::load_agent_autonomy_config(&campaign.agent_id).max_duration_secs,
            900,
        );
        crate::agent_playbooks::await_turn_settlement(thread_id, &run_id, timeout)
    }

    #[allow(clippy::too_many_arguments)]
    fn run_stage_turn_parsed<T, P>(
        &self,
        campaign: &EvolutionCampaign,
        slice_id: Option<&str>,
        stage: &str,
        title: &str,
        prompt: String,
        worktree_dir: Option<&Path>,
        read_only_mode: bool,
        schema_hint: &str,
        parse: P,
    ) -> Result<T, String>
    where
        P: FnMut(&str) -> Result<T, String>,
    {
        let thread_id =
            self.create_stage_thread(campaign, stage, title, worktree_dir, read_only_mode)?;
        let initial_raw =
            self.execute_turn_on_thread(campaign, slice_id, &thread_id, title, prompt)?;
        parse_with_single_repair(&initial_raw, parse, |parse_err| {
            let repair_prompt = format!(
                "Your previous reply could not be parsed as valid JSON ({parse_err}).\n\
                Re-emit your exact findings NOW as ONLY a single valid raw JSON object matching:\n\
                {schema_hint}\n\
                Rules: no prose outside the JSON object, no markdown code fences inside JSON string values, and valid JSON escaping."
            );
            self.execute_turn_on_thread(campaign, slice_id, &thread_id, title, repair_prompt)
        })
    }

    fn run_agent_turn(
        &self,
        campaign: &EvolutionCampaign,
        slice_id: Option<&str>,
        stage: &str,
        title: &str,
        prompt: String,
        worktree_dir: Option<&Path>,
        read_only_mode: bool,
    ) -> Result<String, String> {
        let thread_id =
            self.create_stage_thread(campaign, stage, title, worktree_dir, read_only_mode)?;
        self.execute_turn_on_thread(campaign, slice_id, &thread_id, title, prompt)
    }
}

impl LiveStageExecutor {
    fn run_scout_internal(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        workspace_dir: Option<&Path>,
        skipped_titles: &[String],
    ) -> Result<CandidateProposal, String> {
        let existing_slices = db_connection()
            .lock()
            .ok()
            .and_then(|conn| list_slices_in_conn(&conn, Some(&campaign.id), None).ok())
            .unwrap_or_default();
        let mut corpus = workspace_dir
            .map(|dir| {
                mine_odd_corpus_with_context(
                    dir,
                    focus,
                    &campaign.taste_rejections,
                    &existing_slices,
                )
            })
            .unwrap_or_default();
        for skipped in skipped_titles {
            let clean = skipped.trim();
            if !clean.is_empty()
                && !corpus
                    .suppressed_titles
                    .iter()
                    .any(|t| crate::agent_suggestions::is_semantically_similar_title(t, clean))
            {
                corpus.suppressed_titles.push(clean.to_string());
            }
        }
        let prompt = build_scout_prompt(campaign, focus, &corpus);
        let focus_id = focus.id.clone();
        self.run_stage_turn_parsed(
            campaign,
            None,
            "scout",
            &format!("Campaign Scout: {} · {}", campaign.name, focus.title),
            prompt,
            workspace_dir,
            true,
            SCOUT_JSON_SCHEMA_HINT,
            |raw| parse_candidate_proposal(raw, &focus_id),
        )
    }
}

impl StageExecutor for LiveStageExecutor {
    fn fetch_quota(&self, provider_id: &str) -> Option<ProviderQuotaStatus> {
        let val = crate::quota::service::get_subscription_quotas_direct(
            Some(json!({ "providers": [provider_id], "force": true })),
            Some(false),
        );
        val.get(provider_id)
            .and_then(|v| serde_json::from_value::<ProviderQuotaStatus>(v.clone()).ok())
    }

    fn run_scout(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        workspace_dir: Option<&Path>,
    ) -> Result<CandidateProposal, String> {
        self.run_scout_internal(campaign, focus, workspace_dir, &[])
    }

    fn run_scout_with_skips(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        workspace_dir: Option<&Path>,
        skipped_titles: &[String],
    ) -> Result<CandidateProposal, String> {
        self.run_scout_internal(campaign, focus, workspace_dir, skipped_titles)
    }

    fn run_scout_revise(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        previous: &CandidateProposal,
        objections: &[String],
        required_guards: &[String],
        workspace_dir: Option<&Path>,
    ) -> Result<CandidateProposal, String> {
        let prompt =
            build_scout_revise_prompt(campaign, focus, previous, objections, required_guards);
        let focus_id = focus.id.clone();
        self.run_stage_turn_parsed(
            campaign,
            None,
            "scout_revise",
            &format!("Campaign Scout Revise: {} · {}", campaign.name, focus.title),
            prompt,
            workspace_dir,
            true,
            SCOUT_JSON_SCHEMA_HINT,
            |raw| parse_candidate_proposal(raw, &focus_id),
        )
    }

    fn run_judge(
        &self,
        campaign: &EvolutionCampaign,
        role: &str,
        focus: &FocusCharter,
        proposal: &CandidateProposal,
    ) -> Result<DebateJudgeVerdict, String> {
        let ws_dir = campaign
            .workspace_id
            .as_deref()
            .and_then(|ws| crate::agent_playbooks::resolve_workspace_dir(Some(ws)));
        let disk_snippets = ws_dir
            .as_deref()
            .map(|dir| load_verified_evidence_snippets(dir, &proposal.problem_evidence))
            .unwrap_or_default();
        let snippets = if disk_snippets.is_empty() {
            proposal.code_snippets.as_str()
        } else {
            disk_snippets.as_str()
        };
        let prompt = build_judge_prompt(role, focus, proposal, snippets);
        self.run_stage_turn_parsed(
            campaign,
            None,
            "blind_debate",
            &format!("Blind Judge ({role}): {}", proposal.title),
            prompt,
            None,
            true,
            JUDGE_JSON_SCHEMA_HINT,
            |raw| parse_judge_verdict(role, raw),
        )
    }

    fn run_build(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        slice: &CampaignSlice,
        proposal: &CandidateProposal,
        guards: &[String],
        fix_feedback: Option<&str>,
        round: u32,
        worktree_dir: Option<&Path>,
    ) -> Result<BuildOutcome, String> {
        let fix_section = fix_feedback
            .map(|f| format!("\n\nPrevious Verification Fix Feedback (round {round}):\n{f}"))
            .unwrap_or_default();
        let refs_block = format_internal_references_block(&focus.references);
        let orchestration_rule = if proposal.tier.eq_ignore_ascii_case("tier1") {
            "3. Keep execution lightweight for this tier1 slice: implement directly or use a single focused `kite_subagent_run` (`workspace: \"inherit\"` inside this isolated worktree) with RED/GREEN tests. Reserve `kite_teammate` strictly for 1-hop domain consultation, never open-ended code co-editing."
        } else {
            "3. 2-Tier Orchestration: for build and iterative refinement passes inside this isolated worktree, orchestrate via `kite_swarm` (La Manada roles `tracker`/`architect`/`hunter`/`frontend`/`backend`/`tester`/`sentinel`/`scout`, all using `workspace: \"inherit\"` with disjoint file ownership and zero chatter). Reserve `kite_teammate` strictly for 1-hop domain/priority consultation, never open-ended code co-editing or nested delegation loops."
        };
        let visual_rule = if campaign.require_visual_pair {
            format!(
                "1. Visual pair required: capture baseline BEFORE screenshots (`1366x840` & `960x680`) into `.kite/campaigns/{}/slices/{}/evidence/before-1366x840.png` and `before-960x680.png` before making edits.",
                campaign.id, slice.id
            )
        } else {
            format!(
                "1. Optional visual evidence: capture before/after screenshots into `.kite/campaigns/{}/slices/{}/evidence/` when helpful for UI review (non-blocking).",
                campaign.id, slice.id
            )
        };
        let prompt = format!(
            "Evolution Campaign Build Orchestrator — Focus '{}'\n\
            Isolated Worktree Branch: {}\n\
            Slice Title: {}\n\
            Problem Evidence: {:?}\n\
            Proposed Change: {}\n\
            Verification Plan: {}\n\
            Required Blind-Debate Guards: {:?}\n\
            Forbidden Zones (NEVER modify): {:?}\n\n\
            Internal Design References (Clean-Room Only):\n{}\n\n\
            Execution Rules:\n\
            {visual_rule}\n\
            2. Write or update the clean-room ODD spec under odd/tasks/ BEFORE the first source edit (never leaking external reference names/URLs).\n\
            {orchestration_rule}\n\
            4. Commit your verified slice cleanly on branch `{}`. NEVER run `git push` or merge into main/feature branches.{}\n\n\
            Reply ONLY with a single valid raw JSON object (no prose outside the JSON, no triple-backtick fences inside string values) matching:\n\
            {{\"oddPath\":\"odd/tasks/...md\",\"commitSha\":\"...\",\"diffStat\":\"...\",\"summary\":\"...\",\"needsYouQuestion\":null}}",
            focus.title,
            slice.branch_name.as_deref().unwrap_or("auto/evolve"),
            proposal.title,
            proposal.problem_evidence,
            proposal.proposed_change,
            proposal.verification_plan,
            guards,
            focus.forbidden_zones,
            refs_block,
            slice.branch_name.as_deref().unwrap_or("auto/evolve"),
            fix_section
        );

        let base_sha = worktree_dir.and_then(|wt| {
            crate::hidden_exec::hidden_command("git")
                .arg("-C")
                .arg(wt)
                .args(["rev-parse", "HEAD"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|s| !s.is_empty())
        });

        let raw = self.run_agent_turn(
            campaign,
            Some(&slice.id),
            if round == 0 { "odd_and_build" } else { "refine" },
            &format!("Campaign Build: {}", proposal.title),
            prompt,
            worktree_dir,
            false,
        )?;
        let parsed = parse_build_outcome(&raw).ok();
        if let Some(ref p) = parsed {
            if p.needs_you_question
                .as_deref()
                .map(|q| !q.trim().is_empty())
                .unwrap_or(false)
            {
                return Ok(p.clone());
            }
        }

        if let (Some(wt), Some(base)) = (worktree_dir, base_sha.as_deref()) {
            let (head_sha, changed) = collect_worktree_diff_files(wt, base)?;
            if head_sha == base || changed.is_empty() {
                return Err(format!(
                    "Build produced 0 new commits ahead of base SHA ({base})."
                ));
            }
            if let Some(mut p) = parsed {
                p.commit_sha = Some(head_sha);
                if p.diff_stat.is_none() {
                    p.diff_stat = read_worktree_git_evidence(wt).1;
                }
                return Ok(p);
            }
            let (_, stat) = read_worktree_git_evidence(wt);
            return Ok(BuildOutcome {
                odd_path: slice.odd_path.clone(),
                commit_sha: Some(head_sha),
                diff_stat: stat,
                summary: raw.chars().take(600).collect(),
                needs_you_question: None,
            });
        }

        if let Some(p) = parsed {
            return Ok(p);
        }

        // Fallback: inspect actual git state in worktree if model responded with prose.
        let (sha, stat) = worktree_dir
            .map(read_worktree_git_evidence)
            .unwrap_or((None, None));
        Ok(BuildOutcome {
            odd_path: slice.odd_path.clone(),
            commit_sha: sha,
            diff_stat: stat,
            summary: raw.chars().take(600).collect(),
            needs_you_question: None,
        })
    }

    fn run_verify_and_evidence(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        slice: &CampaignSlice,
        proposal: &CandidateProposal,
        build: &BuildOutcome,
        worktree_dir: Option<&Path>,
    ) -> Result<VerifyOutcome, String> {
        let evidence_dir = worktree_dir
            .map(|wt| {
                wt.join(".kite")
                    .join("campaigns")
                    .join(&campaign.id)
                    .join("slices")
                    .join(&slice.id)
                    .join("evidence")
            });
        if let Some(ref dir) = evidence_dir {
            let _ = fs::create_dir_all(dir);
        }

        let sanitizer_cmd = worktree_dir
            .and_then(resolve_worktree_sanitizer_path)
            .map(|p| format!("node \"{}\" --check", p.to_string_lossy().replace('\\', "/")))
            .unwrap_or_else(|| "node .kite/sanitizer/audit-references.mjs --check (when present)".to_string());
        let refs_block = format_internal_references_block(&focus.references);
        let prompt = format!(
            "Independent Post-Build Blind Verifier — Slice '{}'\n\
            Tier: {}\n\
            Focus Forbidden Zones: {:?}\n\
            Build ODD Path: {:?}\n\
            Build Diff Stat: {:?}\n\
            Verification Plan: {}\n\n\
            Internal Design References (Clean-Room Check):\n{}\n\n\
            Instructions:\n\
            1. Run `npm run verify:gate` matching the honest tier (never mark verified on FAILED, INCOMPLETE, or FAST_ONLY for tier2/tier3), unit/Cargo tests, and `{}`.\n\
            2. For any UI change, capture AFTER PNGs (`after-1366x840.png` & `after-960x680.png`, plus optional video) inside `.kite/campaigns/{}/slices/{}/evidence/`, compare BEFORE vs AFTER screenshots for visual polish, and tag every artifact with `phase: \"before\" | \"after\"`.\n\
            3. Evaluate BOTH correctness (gate, tests, clean-room audit) AND professional craft (`qualityScore` 0-100):\n\
               - `APPROVE`: Gate passes AND implementation meets a high professional craft bar with no meaningful polish gaps.\n\
               - `REFINE`: Gate passes (or minor polish/edge-case/test-depth gaps remain) and another refinement pass can elevate craft — list concrete improvements in `refinementFindings`.\n\
               - `REJECT`: Hard gate failure, failing tests, guardrail violation, or broken behavior — list concrete defects in `failureReason` and `refinementFindings`.\n\n\
            Reply ONLY with a single valid raw JSON object (no prose outside the JSON, no triple-backtick fences inside string values):\n\
            {{\"gateVerdict\":\"PASS|FAST_ONLY|FAILED|INCOMPLETE\",\"verifierVerdict\":\"APPROVE|REFINE|REJECT\",\"qualityScore\":88,\"refinementFindings\":[],\"testSummary\":\"...\",\"failureReason\":null,\"artifacts\":[{{\"kind\":\"png|video|log|diff\",\"label\":\"...\",\"path\":\"...\",\"viewport\":\"1366x840\",\"phase\":\"before|after\"}}]}}",
            proposal.title,
            proposal.tier,
            focus.forbidden_zones,
            build.odd_path,
            build.diff_stat,
            proposal.verification_plan,
            refs_block,
            sanitizer_cmd,
            campaign.id,
            slice.id
        );

        let parsed = self.run_stage_turn_parsed(
            campaign,
            Some(&slice.id),
            "verify_and_evidence",
            &format!("Campaign Verifier: {}", proposal.title),
            prompt,
            worktree_dir,
            true,
            VERIFY_JSON_SCHEMA_HINT,
            parse_verify_response,
        )?;
        let quality_score = parsed.quality_score.map(|s| s.min(100));
        let refinement_findings = parsed.refinement_findings;

        let (sha, stat) = worktree_dir
            .map(read_worktree_git_evidence)
            .unwrap_or((build.commit_sha.clone(), build.diff_stat.clone()));

        let bundle = EvidenceBundle {
            odd_path: build.odd_path.clone(),
            branch_name: slice.branch_name.clone(),
            merged_branch: None,
            commit_sha: sha.or_else(|| build.commit_sha.clone()),
            diff_stat: stat.or_else(|| build.diff_stat.clone()),
            gate_verdict: parsed.gate_verdict.clone(),
            tier: proposal.tier.clone(),
            verifier_verdict: parsed.verifier_verdict.clone(),
            test_summary: parsed.test_summary,
            artifacts: parsed.artifacts,
        };

        if let Some(ref dir) = evidence_dir {
            let _ = fs::write(
                dir.join("summary.json"),
                serde_json::to_string_pretty(&bundle).unwrap_or_default(),
            );
        }

        let mut deterministic_err: Option<String> = None;
        let mut requires_visual_pair = false;
        let mut non_blocking_note: Option<String> = None;

        if let Some(wt) = worktree_dir {
            if let Ok((_, changed_files)) = collect_worktree_diff_files(wt, "HEAD~1") {
                if let Err(err) = check_diff_guardrails(
                    &changed_files,
                    &focus.forbidden_zones,
                    &focus.scope_paths,
                ) {
                    deterministic_err = Some(err);
                } else {
                    let norm_tier = bundle.tier.trim().to_ascii_lowercase();
                    let has_ui_changes = matches!(norm_tier.as_str(), "tier2" | "tier3")
                        && changed_files.iter().any(|f| is_ui_file(f));
                    requires_visual_pair = campaign.require_visual_pair && has_ui_changes;
                    if !campaign.require_visual_pair
                        && has_ui_changes
                        && !has_before_after_visual_pair(&bundle.artifacts)
                    {
                        non_blocking_note = Some(format!(
                            "UI {norm_tier} slice verified without before/after visual pair (requireVisualPair=false)."
                        ));
                    }
                }
            }

            if deterministic_err.is_none() {
                if let Some(sanitizer) = resolve_worktree_sanitizer_path(wt) {
                    let out = crate::hidden_exec::hidden_command("node")
                        .current_dir(wt)
                        .arg(&sanitizer)
                        .arg("--check")
                        .output();
                    match out {
                        Ok(o) if o.status.success() => {}
                        Ok(o) => {
                            let msg = String::from_utf8_lossy(&o.stderr).trim().to_string();
                            let stdout_msg = String::from_utf8_lossy(&o.stdout).trim().to_string();
                            deterministic_err = Some(format!(
                                "Clean-room reference audit failed: {}",
                                if msg.is_empty() { stdout_msg } else { msg }
                            ));
                        }
                        Err(e) => {
                            deterministic_err = Some(format!(
                                "Failed to execute clean-room reference audit: {e}"
                            ));
                        }
                    }
                }
            }

            if deterministic_err.is_none() {
                for art in &bundle.artifacts {
                    let p = Path::new(art.path.trim());
                    let exists = if p.is_absolute() {
                        p.is_file()
                    } else {
                        wt.join(p).is_file()
                    };
                    if !exists {
                        deterministic_err = Some(format!(
                            "Referenced evidence artifact does not exist on disk: '{}'.",
                            art.path
                        ));
                        break;
                    }
                }
            }
        }

        let failure_reason = if let Some(err) = deterministic_err {
            Some(err)
        } else if bundle
            .verifier_verdict
            .as_deref()
            .is_some_and(|v| v.trim().eq_ignore_ascii_case("REFINE"))
        {
            match validate_evidence_verdict_gate_only(
                &bundle.tier,
                &bundle.gate_verdict,
                requires_visual_pair,
                &bundle.artifacts,
            ) {
                Ok(()) => None,
                Err(err) => Some(parsed.failure_reason.unwrap_or(err)),
            }
        } else {
            match validate_evidence_verdict_full(
                &bundle.tier,
                &bundle.gate_verdict,
                bundle.verifier_verdict.as_deref(),
                requires_visual_pair,
                &bundle.artifacts,
            ) {
                Ok(()) => None,
                Err(err) => Some(parsed.failure_reason.unwrap_or(err)),
            }
        };

        Ok(VerifyOutcome {
            evidence: bundle,
            failure_reason,
            non_blocking_note,
            quality_score,
            refinement_findings,
        })
    }

    fn notify_quota(
        &self,
        dedup_key: &str,
        campaign_id: &str,
        campaign_name: &str,
        level: &str,
        delta: f64,
        threshold: f64,
        window_name: Option<&str>,
    ) {
        let _ = crate::notifications::upsert_campaign_quota_notification(
            dedup_key,
            campaign_id,
            campaign_name,
            level,
            delta,
            threshold,
            window_name,
        );
    }

    fn park_needs_you(
        &self,
        campaign: &EvolutionCampaign,
        slice: &CampaignSlice,
        question: &str,
    ) -> Result<String, String> {
        let res = crate::agent_items::create_agent_work_item_at(
            &self.agents_root,
            &json!({
                "agentId": campaign.agent_id,
                "title": format!("Campaign Slice Blocked: {}", slice.title),
                "description": format!("Campaign '{}' parked slice '{}' on branch {:?}.", campaign.name, slice.title, slice.branch_name),
                "status": "needs_you",
                "question": question,
                "options": [
                    { "id": "skip", "label": "Skip slice and continue", "recommended": true },
                    { "id": "retry", "label": "Keep branch for manual review", "recommended": false }
                ]
            }),
        )?;
        Ok(res
            .get("item")
            .and_then(|i| i.get("id"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string())
    }

    fn on_state_changed(&self, campaign_id: &str) {
        emit_campaigns_changed(campaign_id);
    }
}

fn read_worktree_git_evidence(wt_dir: &Path) -> (Option<String>, Option<String>) {
    let sha = crate::git::run_git(wt_dir, &["rev-parse", "HEAD"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());
    let stat = crate::git::run_git(wt_dir, &["diff", "--stat", "HEAD~1..HEAD"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());
    (sha, stat)
}

pub fn spawn_campaign_loop(campaign_id: String) {
    let Some(active_run) = register_active_flag(&campaign_id) else {
        return;
    };
    let cancel_flag = active_run.stop.clone();
    let run_token = active_run.run_token;
    let active_thread_slot = active_run.active_thread_id.clone();
    std::thread::spawn(move || {
        let executor = LiveStageExecutor {
            agents_root: crate::agent_mind::agents_root(),
            active_thread_slot: Some(active_thread_slot),
        };
        let res = {
            // Each stage updates SQLite briefly without holding the lock across turns.
            run_campaign_loop_with_db(&campaign_id, &cancel_flag, &executor)
        };
        if let Err(err) = res {
            if let Ok(conn) = db_connection().lock() {
                if let Ok(Some(mut c)) = get_campaign_in_conn(&conn, &campaign_id) {
                    if c.status != "paused" && c.status != "stopped" {
                        c.status = "failed".to_string();
                        c.pause_reason = Some(err);
                        c.current_stage = "idle".to_string();
                        c.updated_at_unix_ms = now_ms();
                        let _ = upsert_campaign_in_conn(&conn, &c);
                    }
                }
            }
            emit_campaigns_changed(&campaign_id);
        }
        unregister_active_flag(&campaign_id, run_token);
    });
}

fn auto_resume_scheduled_campaigns_in_conn_at_filtered<F, A>(
    conn: &Connection,
    now_unix_ms: i64,
    mut is_active: A,
    mut fetch_quota: F,
) -> Result<Vec<String>, String>
where
    F: FnMut(&str) -> Option<ProviderQuotaStatus>,
    A: FnMut(&str) -> bool,
{
    let campaigns = list_campaigns_in_conn(conn, None)?;
    let mut resumed_ids = Vec::new();
    for mut c in campaigns {
        if c.status != "paused" || is_active(&c.id) {
            continue;
        }
        let Some(reason) = c.pause_reason.as_deref() else {
            continue;
        };
        if !is_system_pause_reason(reason) {
            continue;
        }
        if !is_within_active_hours(
            now_unix_ms,
            c.quota_policy.active_window_start_hour,
            c.quota_policy.active_window_end_hour,
            c.quota_policy.utc_offset_minutes,
        ) {
            continue;
        }
        if c.consecutive_failures >= c.quota_policy.max_consecutive_failures {
            c.pause_reason = Some(format!(
                "Circuit breaker tripped after {} consecutive failed slices.",
                c.consecutive_failures
            ));
            c.current_stage = "idle".to_string();
            c.updated_at_unix_ms = now_unix_ms;
            upsert_campaign_in_conn(conn, &c)?;
            continue;
        }

        let provider_id = provider_id_for_agent(&c.agent_id);
        let live_quota = fetch_quota(&provider_id);
        let mut snapshot = c.quota_snapshot.clone().unwrap_or_else(|| {
            CampaignQuotaSnapshot {
                provider_id: provider_id.clone(),
                ..Default::default()
            }
        });
        if let QuotaDecision::Pause { reason, .. } =
            evaluate_quota_budget(&c.quota_policy, &mut snapshot, live_quota.as_ref())
        {
            c.quota_snapshot = Some(snapshot);
            c.pause_reason = Some(reason);
            c.current_stage = "idle".to_string();
            c.updated_at_unix_ms = now_unix_ms;
            upsert_campaign_in_conn(conn, &c)?;
            continue;
        }

        c.status = "running".to_string();
        c.pause_reason = None;
        c.updated_at_unix_ms = now_unix_ms;
        upsert_campaign_in_conn(conn, &c)?;
        resumed_ids.push(c.id);
    }
    Ok(resumed_ids)
}

/// Evaluates system-paused campaigns (`active_hours` / `app_restart`) at `now_unix_ms`
/// and transitions eligible campaigns back to `"running"` when inside `active_hours`
/// and within quota/circuit-breaker limits. Explicit manual pauses are never touched.
pub fn auto_resume_scheduled_campaigns_in_conn_at<F>(
    conn: &Connection,
    now_unix_ms: i64,
    fetch_quota: F,
) -> Result<Vec<String>, String>
where
    F: FnMut(&str) -> Option<ProviderQuotaStatus>,
{
    auto_resume_scheduled_campaigns_in_conn_at_filtered(conn, now_unix_ms, |_| false, fetch_quota)
}

/// Checks for system-paused campaigns whose `active_hours` window is now active
/// (and quota/circuit-breaker guards permit execution) and spawns their loops.
pub fn maybe_auto_resume_scheduled_campaigns() -> usize {
    let now = now_ms();
    let resumed_ids = {
        let Ok(conn) = db_connection().lock() else {
            return 0;
        };
        auto_resume_scheduled_campaigns_in_conn_at_filtered(
            &conn,
            now,
            is_campaign_active,
            |provider_id| {
                let val = crate::quota::service::get_subscription_quotas_direct(
                    Some(json!({ "providers": [provider_id], "force": false })),
                    Some(false),
                );
                val.get(provider_id)
                    .and_then(|v| serde_json::from_value::<ProviderQuotaStatus>(v.clone()).ok())
            },
        )
        .unwrap_or_default()
    };
    for cid in &resumed_ids {
        spawn_campaign_loop(cid.clone());
        emit_campaigns_changed(cid);
    }
    resumed_ids.len()
}

/// Starts the background campaign scheduler loop once per process to auto-resume
/// system-paused campaigns (`active_hours` / `app_restart`) on startup and tick.
pub fn start_campaign_scheduler() {
    if CAMPAIGN_SCHEDULER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("kite-campaign-scheduler".to_string())
        .spawn(|| {
            std::thread::sleep(std::time::Duration::from_secs(5));
            loop {
                maybe_auto_resume_scheduled_campaigns();
                std::thread::sleep(std::time::Duration::from_secs(CAMPAIGN_SCHEDULER_TICK_SECS));
            }
        });
}

/// Checks DB campaign status before saving so an exiting stage never overwrites
/// an external `"paused"` or `"stopped"` transition back to `"running"`.
pub fn save_campaign_preserving_external_pause(
    store: &mut dyn CampaignStore,
    campaign: &mut EvolutionCampaign,
) -> Result<bool, String> {
    if let Some(db_c) = store.get_campaign(&campaign.id)? {
        if db_c.status == "paused" || db_c.status == "stopped" {
            campaign.status = db_c.status;
            campaign.pause_reason = db_c.pause_reason;
            return Ok(false);
        }
    }
    store.save_campaign(campaign)?;
    Ok(true)
}

fn emit_lifecycle_event_and_notification(
    campaign: &EvolutionCampaign,
    slice: &CampaignSlice,
    event_kind: &str,
    remote_event: &str,
    title: &str,
    body_text: &str,
    waiting_for_input: bool,
) {
    let dedup = format!("{}:{}:{}", campaign.id, event_kind, slice.id);
    let _ = crate::notifications::upsert_campaign_lifecycle_notification(
        &dedup,
        &campaign.id,
        &campaign.name,
        event_kind,
        title,
        body_text,
        waiting_for_input,
    );
    crate::remote::publish_remote_event(
        remote_event,
        json!({
            "campaignId": campaign.id,
            "campaignName": campaign.name,
            "sliceId": slice.id,
            "sliceTitle": slice.title,
            "status": slice.status,
            "waitingForInput": waiting_for_input,
        }),
    );
}

fn check_and_apply_quota_guard(
    campaign: &mut EvolutionCampaign,
    executor: &dyn StageExecutor,
    store: &mut dyn CampaignStore,
) -> Result<bool, String> {
    let provider_id = provider_id_for_agent(&campaign.agent_id);
    let live_quota = executor.fetch_quota(&provider_id);
    let mut snapshot = campaign.quota_snapshot.clone().unwrap_or_else(|| {
        CampaignQuotaSnapshot {
            provider_id: provider_id.clone(),
            ..Default::default()
        }
    });
    match evaluate_quota_budget(&campaign.quota_policy, &mut snapshot, live_quota.as_ref()) {
        QuotaDecision::Warn {
            delta,
            threshold,
            window_name,
        } => {
            let dedup = format!(
                "{}:warn:{}:{}",
                campaign.id,
                snapshot.resets_at.as_deref().unwrap_or("cycle"),
                threshold as i64
            );
            executor.notify_quota(
                &dedup,
                &campaign.id,
                &campaign.name,
                "warning",
                delta,
                threshold,
                window_name.as_deref(),
            );
            crate::remote::publish_remote_event(
                "campaign.quota_alert",
                json!({
                    "campaignId": campaign.id,
                    "campaignName": campaign.name,
                    "level": "warning",
                    "delta": delta,
                    "threshold": threshold,
                    "windowName": window_name,
                }),
            );
        }
        QuotaDecision::Pause {
            reason,
            delta,
            threshold,
            window_name,
        } => {
            let dedup = format!(
                "{}:pause:{}:{}",
                campaign.id,
                snapshot.resets_at.as_deref().unwrap_or("cycle"),
                threshold as i64
            );
            executor.notify_quota(
                &dedup,
                &campaign.id,
                &campaign.name,
                "paused",
                delta,
                threshold,
                window_name.as_deref(),
            );
            crate::remote::publish_remote_event(
                "campaign.quota_alert",
                json!({
                    "campaignId": campaign.id,
                    "campaignName": campaign.name,
                    "level": "paused",
                    "delta": delta,
                    "threshold": threshold,
                    "windowName": window_name,
                    "reason": reason,
                }),
            );
            campaign.quota_snapshot = Some(snapshot);
            campaign.status = "paused".to_string();
            campaign.pause_reason = Some(reason);
            campaign.current_stage = "idle".to_string();
            campaign.updated_at_unix_ms = now_ms();
            store.save_campaign(campaign)?;
            executor.on_state_changed(&campaign.id);
            return Ok(false);
        }
        QuotaDecision::Allow => {}
    }
    campaign.quota_snapshot = Some(snapshot);
    Ok(true)
}

fn run_campaign_loop_with_db(
    campaign_id: &str,
    cancel_flag: &AtomicBool,
    executor: &dyn StageExecutor,
) -> Result<(), String> {
    let mut store = SqliteCampaignStore;
    run_campaign_loop_with_store(campaign_id, cancel_flag, executor, &mut store)
}

pub trait CampaignStore {
    fn get_campaign(&mut self, id: &str) -> Result<Option<EvolutionCampaign>, String>;
    fn save_campaign(&mut self, c: &EvolutionCampaign) -> Result<(), String>;
    fn save_slice(&mut self, s: &CampaignSlice) -> Result<(), String>;
    fn list_slices(&mut self, campaign_id: &str) -> Result<Vec<CampaignSlice>, String>;
    fn save_debate(&mut self, d: &DebateRecord) -> Result<(), String>;
    fn workspace_repo_root(&self, workspace_id: Option<&str>) -> Option<(PathBuf, PathBuf)>;
}

struct SqliteCampaignStore;

impl CampaignStore for SqliteCampaignStore {
    fn get_campaign(&mut self, id: &str) -> Result<Option<EvolutionCampaign>, String> {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        get_campaign_in_conn(&conn, id)
    }
    fn save_campaign(&mut self, c: &EvolutionCampaign) -> Result<(), String> {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        upsert_campaign_in_conn(&conn, c)
    }
    fn save_slice(&mut self, s: &CampaignSlice) -> Result<(), String> {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        upsert_slice_in_conn(&conn, s)
    }
    fn list_slices(&mut self, campaign_id: &str) -> Result<Vec<CampaignSlice>, String> {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        list_slices_in_conn(&conn, Some(campaign_id), None)
    }
    fn save_debate(&mut self, d: &DebateRecord) -> Result<(), String> {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        upsert_debate_in_conn(&conn, d)
    }
    fn workspace_repo_root(&self, workspace_id: Option<&str>) -> Option<(PathBuf, PathBuf)> {
        let dir = crate::agent_playbooks::resolve_workspace_dir(workspace_id)?;
        let root = crate::chat::subagents::resolve_git_repo_root(&dir)?;
        Some((dir, root))
    }
}

pub fn run_campaign_loop_with_store(
    campaign_id: &str,
    cancel_flag: &AtomicBool,
    executor: &dyn StageExecutor,
    store: &mut dyn CampaignStore,
) -> Result<(), String> {
    let max_iterations = 64usize;
    let mut skipped_focus_id: Option<String> = None;
    let mut skipped_duplicate_titles: Vec<String> = Vec::new();
    let mut consecutive_dup_skips: usize = 0;
    for _ in 0..max_iterations {
        if cancel_flag.load(Ordering::SeqCst) {
            return Ok(());
        }

        let Some(mut campaign) = store.get_campaign(campaign_id)? else {
            return Ok(());
        };
        if campaign.status != "running" {
            return Ok(());
        }

        let now = now_ms();
        if !is_within_active_hours(
            now,
            campaign.quota_policy.active_window_start_hour,
            campaign.quota_policy.active_window_end_hour,
            campaign.quota_policy.utc_offset_minutes,
        ) {
            campaign.status = "paused".to_string();
            campaign.pause_reason = Some("Outside configured active hours window.".to_string());
            campaign.current_stage = "idle".to_string();
            campaign.updated_at_unix_ms = now;
            store.save_campaign(&campaign)?;
            executor.on_state_changed(campaign_id);
            return Ok(());
        }

        if campaign.consecutive_failures >= campaign.quota_policy.max_consecutive_failures {
            campaign.status = "paused".to_string();
            campaign.pause_reason = Some(format!(
                "Circuit breaker tripped after {} consecutive failed slices.",
                campaign.consecutive_failures
            ));
            campaign.current_stage = "idle".to_string();
            campaign.updated_at_unix_ms = now;
            store.save_campaign(&campaign)?;
            executor.on_state_changed(campaign_id);
            return Ok(());
        }

        // Quota budget check
        if !check_and_apply_quota_guard(&mut campaign, executor, store)? {
            return Ok(());
        }

        let existing_slices = store.list_slices(campaign_id)?;
        let ws_paths = store.workspace_repo_root(campaign.workspace_id.as_deref());
        let ws_dir = ws_paths.as_ref().map(|(d, _)| d.as_path());

        // Resume any user-approved proposal directly at Stage 3 (ODD_AND_BUILD -> VERIFY -> SETTLE)
        let approved_opt = existing_slices
            .iter()
            .find(|s| s.status == "approved_for_build")
            .cloned();

        let (focus_idx, focus, mut slice, proposal, required_guards, branch_name) =
            if let Some(mut approved_slice) = approved_opt {
                let Some(f_idx) = campaign
                    .focuses
                    .iter()
                    .position(|f| f.id == approved_slice.focus_id)
                else {
                    approved_slice.status = "needs_you".to_string();
                    approved_slice.review_note = Some(
                        "Approved proposal references a Focus Charter that no longer exists."
                            .to_string(),
                    );
                    store.save_slice(&approved_slice)?;
                    continue;
                };
                let f = campaign.focuses[f_idx].clone();
                let prop = approved_slice.proposal.clone().unwrap_or_else(|| {
                    CandidateProposal {
                        title: approved_slice.title.clone(),
                        focus_id: f.id.clone(),
                        problem_evidence: vec![],
                        proposed_change: approved_slice.summary.clone(),
                        expected_user_value: String::new(),
                        verification_plan: "Run unit/E2E checks and verify:gate.".to_string(),
                        tier: "tier2".to_string(),
                        non_goals: vec![],
                        focus_solid: false,
                        code_snippets: String::new(),
                    }
                });
                let guards = approved_slice.required_guards.clone();
                let b_name = approved_slice.branch_name.clone().unwrap_or_else(|| {
                    format!(
                        "auto/evolve-{}-{}",
                        sanitize_slug(&f.title),
                        approved_slice.id.trim_start_matches("slice-")
                    )
                });
                approved_slice.branch_name = Some(b_name.clone());
                campaign.focuses[f_idx].status = "active".to_string();
                campaign.current_focus_id = Some(f.id.clone());
                campaign.current_slice_id = Some(approved_slice.id.clone());
                campaign.pause_reason = None;
                (f_idx, f, approved_slice, prop, guards, b_name)
            } else {
                // Select next unfinished focus ordered by priority (respecting awaiting_approval quota)
                let focus_idx_opt =
                    select_next_focus_index_with_slices(&campaign, &existing_slices);
                let Some(focus_idx) = focus_idx_opt else {
                    let any_awaiting = existing_slices
                        .iter()
                        .any(|s| s.status == "awaiting_approval");
                    if any_awaiting {
                        campaign.status = if campaign.dry_run {
                            "completed".to_string()
                        } else {
                            "paused".to_string()
                        };
                        campaign.current_stage = "idle".to_string();
                        campaign.current_focus_id = None;
                        campaign.pause_reason = Some(if campaign.dry_run {
                            "Dry-run completed: proposals generated and parked for review.".to_string()
                        } else {
                            "Proposals awaiting your approval in Campaigns.".to_string()
                        });
                    } else {
                        campaign.status = "completed".to_string();
                        campaign.current_stage = "idle".to_string();
                        campaign.current_focus_id = None;
                        campaign.pause_reason = None;
                    }
                    campaign.updated_at_unix_ms = now_ms();
                    if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                        return Ok(());
                    }
                    executor.on_state_changed(campaign_id);
                    return Ok(());
                };

                let focus = campaign.focuses[focus_idx].clone();
                if skipped_focus_id.as_deref() != Some(focus.id.as_str()) {
                    skipped_focus_id = Some(focus.id.clone());
                    skipped_duplicate_titles.clear();
                    consecutive_dup_skips = 0;
                }
                if focus.completed_slices >= focus.target_slices_max {
                    campaign.focuses[focus_idx].status = "solid".to_string();
                    campaign.updated_at_unix_ms = now_ms();
                    if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                        return Ok(());
                    }
                    executor.on_state_changed(campaign_id);
                    continue;
                }

                campaign.focuses[focus_idx].status = "active".to_string();
                campaign.current_focus_id = Some(focus.id.clone());
                campaign.current_stage = "scout".to_string();
                campaign.updated_at_unix_ms = now_ms();
                if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                    return Ok(());
                }
                executor.on_state_changed(campaign_id);

                // STAGE 1: SCOUT
                let mut proposal = match executor.run_scout_with_skips(
                    &campaign,
                    &focus,
                    ws_dir,
                    &skipped_duplicate_titles,
                ) {
                    Ok(p) => p,
                    Err(err) => {
                        campaign.consecutive_failures += 1;
                        campaign.pause_reason = Some(format!("Scout stage failed: {err}"));
                        campaign.updated_at_unix_ms = now_ms();
                        if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                            return Ok(());
                        }
                        executor.on_state_changed(campaign_id);
                        continue;
                    }
                };
                if cancel_flag.load(Ordering::SeqCst) {
                    return Ok(());
                }

                if proposal.focus_solid {
                    skipped_duplicate_titles.clear();
                    consecutive_dup_skips = 0;
                    campaign.focuses[focus_idx].status = "solid".to_string();
                    campaign.current_stage = "idle".to_string();
                    campaign.pause_reason = None;
                    campaign.updated_at_unix_ms = now_ms();
                    if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                        return Ok(());
                    }
                    executor.on_state_changed(campaign_id);
                    continue;
                }

                let dup_active = existing_slices.iter().any(|s| {
                    matches!(
                        s.status.as_str(),
                        "awaiting_approval" | "approved_for_build" | "ready_for_review" | "accepted"
                    ) && crate::agent_suggestions::is_semantically_similar_title(
                        &s.title,
                        &proposal.title,
                    )
                });
                let dup_skipped = skipped_duplicate_titles.iter().any(|t| {
                    crate::agent_suggestions::is_semantically_similar_title(t, &proposal.title)
                });
                if dup_active
                    || dup_skipped
                    || is_proposal_suppressed(&proposal.title, &campaign.taste_rejections)
                {
                    consecutive_dup_skips += 1;
                    let clean_title = proposal.title.trim();
                    if !clean_title.is_empty()
                        && !skipped_duplicate_titles.iter().any(|t| {
                            crate::agent_suggestions::is_semantically_similar_title(t, clean_title)
                        })
                    {
                        skipped_duplicate_titles.push(clean_title.to_string());
                    }
                    if consecutive_dup_skips >= 2 {
                        campaign.focuses[focus_idx].status = "solid".to_string();
                        campaign.current_stage = "idle".to_string();
                        campaign.pause_reason = None;
                        skipped_duplicate_titles.clear();
                        consecutive_dup_skips = 0;
                    }
                    campaign.updated_at_unix_ms = now_ms();
                    if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                        return Ok(());
                    }
                    executor.on_state_changed(campaign_id);
                    continue;
                }
                skipped_duplicate_titles.clear();
                consecutive_dup_skips = 0;

                // Create slice checkpoint
                let slice_id = format!("slice-{}", &Uuid::new_v4().simple().to_string()[..8]);
                let branch_slug = sanitize_slug(&focus.title);
                let branch_name = format!("auto/evolve-{branch_slug}-{}", &slice_id[6..]);

                let max_passes = campaign.max_refinement_passes.clamp(1, 5);
                let mut slice = CampaignSlice {
                    id: slice_id.clone(),
                    campaign_id: campaign.id.clone(),
                    focus_id: focus.id.clone(),
                    title: proposal.title.clone(),
                    summary: proposal.proposed_change.clone(),
                    status: "debating".to_string(),
                    branch_name: Some(branch_name.clone()),
                    worktree_path: None,
                    odd_path: None,
                    debate_id: None,
                    debate: None,
                    evidence: None,
                    proposal: Some(proposal.clone()),
                    required_guards: Vec::new(),
                    needs_you_item_id: None,
                    needs_you_question: None,
                    active_thread_id: None,
                    review_note: None,
                    refinement_pass: default_refinement_pass(),
                    max_refinement_passes: max_passes,
                    refinement_history: Vec::new(),
                    created_at_unix_ms: now_ms(),
                    updated_at_unix_ms: now_ms(),
                };
                let has_matching_open_odd = ws_dir.is_some_and(|dir| {
                    !super::debate::mine_odd_corpus(dir, &focus, &campaign.taste_rejections)
                        .open_matching_tasks
                        .is_empty()
                });
                let run_debate =
                    should_run_blind_debate(&campaign, &proposal, has_matching_open_odd);

                campaign.current_slice_id = Some(slice_id.clone());
                campaign.pause_reason = None;
                campaign.current_stage = if run_debate {
                    "blind_debate".to_string()
                } else {
                    "odd_and_build".to_string()
                };
                store.save_slice(&slice)?;
                if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                    return Ok(());
                }
                executor.on_state_changed(campaign_id);

                // STAGE 2: BLIND DEBATE (adaptive: skip for tier1/tier2 or open-ODD-backed proposals)
                let mut final_decision = "APPROVE";
                let mut last_debate: Option<DebateRecord> = None;
                let mut required_guards = Vec::new();
                let mut judge_stage_failed: Option<String> = None;
                if run_debate {
                    final_decision = "REJECT";
                    for round in 1..=2u32 {
                        let (res_a, res_b) = std::thread::scope(|s| {
                            let h_a = s.spawn(|| {
                                executor.run_judge(&campaign, "product_value", &focus, &proposal)
                            });
                            let h_b = s.spawn(|| {
                                executor.run_judge(
                                    &campaign,
                                    "skeptic_blast_radius",
                                    &focus,
                                    &proposal,
                                )
                            });
                            let a = h_a.join().unwrap_or_else(|_| {
                                Err("product_value judge thread panicked".to_string())
                            });
                            let b = h_b.join().unwrap_or_else(|_| {
                                Err("skeptic_blast_radius judge thread panicked".to_string())
                            });
                            (a, b)
                        });
                        let judge_a = match res_a {
                            Ok(v) => v,
                            Err(err) => {
                                judge_stage_failed = Some(err);
                                break;
                            }
                        };
                        let judge_b = match res_b {
                            Ok(v) => v,
                            Err(err) => {
                                judge_stage_failed = Some(err);
                                break;
                            }
                        };
                        let decision = arbitrate_debate_round(round, &judge_a, &judge_b);
                        required_guards = judge_a
                            .required_guards
                            .iter()
                            .chain(judge_b.required_guards.iter())
                            .cloned()
                            .collect();
                        let debate_rec = DebateRecord {
                            id: format!("deb-{}", &Uuid::new_v4().simple().to_string()[..8]),
                            campaign_id: campaign.id.clone(),
                            slice_id: slice_id.clone(),
                            proposal_title: proposal.title.clone(),
                            round,
                            judges: vec![judge_a.clone(), judge_b.clone()],
                            final_decision: decision.to_string(),
                            created_at_unix_ms: now_ms(),
                        };
                        store.save_debate(&debate_rec)?;
                        last_debate = Some(debate_rec);
                        final_decision = decision;
                        if decision == "REVISE" && round == 1 {
                            let objections: Vec<String> = judge_a
                                .blocking_objections
                                .into_iter()
                                .chain(judge_b.blocking_objections)
                                .collect();
                            if !objections.is_empty() {
                                proposal.non_goals.extend(objections.clone());
                            }
                            match executor.run_scout_revise(
                                &campaign,
                                &focus,
                                &proposal,
                                &objections,
                                &required_guards,
                                ws_dir,
                            ) {
                                Ok(revised) => {
                                    proposal = revised;
                                    slice.title = proposal.title.clone();
                                    slice.summary = proposal.proposed_change.clone();
                                    slice.proposal = Some(proposal.clone());
                                }
                                Err(err) => {
                                    judge_stage_failed =
                                        Some(format!("Scout revision stage failed: {err}"));
                                    break;
                                }
                            }
                            continue;
                        }
                        break;
                    }
                }

                if let Some(err) = judge_stage_failed {
                    slice.status = "debate_rejected".to_string();
                    slice.review_note = Some(err.clone());
                    slice.updated_at_unix_ms = now_ms();
                    store.save_slice(&slice)?;
                    campaign.consecutive_failures += 1;
                    campaign.pause_reason = Some(format!("Debate stage failed: {err}"));
                    campaign.current_stage = "idle".to_string();
                    campaign.current_slice_id = None;
                    campaign.updated_at_unix_ms = now_ms();
                    if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                        return Ok(());
                    }
                    executor.on_state_changed(campaign_id);
                    continue;
                }

                if let Some(ref deb) = last_debate {
                    slice.debate_id = Some(deb.id.clone());
                    slice.debate = Some(deb.clone());
                }
                slice.proposal = Some(proposal.clone());
                slice.required_guards = required_guards.clone();

                if final_decision != "APPROVE" {
                    let reason = last_debate
                        .as_ref()
                        .and_then(|d| d.judges.iter().find(|j| j.verdict != "APPROVE"))
                        .map(|j| j.rationale.clone())
                        .filter(|r| !r.is_empty())
                        .unwrap_or_else(|| "Rejected during blind pre-build debate.".to_string());
                    slice.status = "debate_rejected".to_string();
                    slice.review_note = Some(reason.clone());
                    slice.updated_at_unix_ms = now_ms();
                    store.save_slice(&slice)?;
                    campaign.taste_rejections.push(TasteRejection {
                        title: proposal.title.clone(),
                        reason,
                        source: "blind_debate".to_string(),
                        recorded_at_unix_ms: now_ms(),
                    });
                    campaign.current_stage = "idle".to_string();
                    campaign.current_slice_id = None;
                    campaign.updated_at_unix_ms = now_ms();
                    if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                        return Ok(());
                    }
                    executor.on_state_changed(campaign_id);
                    continue;
                }

                // Propose-first or dry-run gate: park approved proposal before worktree provisioning or build spend
                if campaign.dry_run || effective_execution_mode(&campaign, &focus) == "propose_first"
                {
                    slice.status = "awaiting_approval".to_string();
                    slice.branch_name = None;
                    slice.updated_at_unix_ms = now_ms();
                    store.save_slice(&slice)?;
                    campaign.consecutive_failures = 0;
                    campaign.pause_reason = None;
                    campaign.current_stage = "idle".to_string();
                    campaign.current_slice_id = None;
                    campaign.updated_at_unix_ms = now_ms();
                    if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                        return Ok(());
                    }
                    emit_lifecycle_event_and_notification(
                        &campaign,
                        &slice,
                        "campaignProposalReady",
                        "campaign.proposal_ready",
                        &format!("Proposal ready: {}", slice.title),
                        &format!(
                            "Campaign '{}' has a debated proposal awaiting approval.",
                            campaign.name
                        ),
                        true,
                    );
                    executor.on_state_changed(campaign_id);
                    continue;
                }

                (focus_idx, focus, slice, proposal, required_guards, branch_name)
            };

        if cancel_flag.load(Ordering::SeqCst) {
            return Ok(());
        }
        // Re-evaluate quota right before ODD_AND_BUILD so a single slice cannot blow past 20%.
        if !check_and_apply_quota_guard(&mut campaign, executor, store)? {
            return Ok(());
        }

        let slice_id = slice.id.clone();

        // STAGE 3 & 4: ODD_AND_BUILD + VERIFY_AND_EVIDENCE (isolated D1 worktree, max 2 fix rounds)
        let wt_path = match ws_paths.as_ref() {
            Some((_, repo_root)) => Some(crate::chat::subagents::provision_campaign_worktree(
                repo_root,
                &branch_name,
                &slice_id,
            )?),
            None => None,
        };
        if let Some(ref wt) = wt_path {
            slice.worktree_path = Some(wt.to_string_lossy().to_string());
        }

        let max_passes = slice.max_refinement_passes.clamp(1, 5);
        let mut fix_feedback: Option<String> = None;
        let mut parked_reason: Option<String> = None;
        let mut verified_bundle: Option<EvidenceBundle> = None;

        for pass in 1..=max_passes {
            if cancel_flag.load(Ordering::SeqCst) {
                return Ok(());
            }
            if pass >= 2 && !check_and_apply_quota_guard(&mut campaign, executor, store)? {
                slice.updated_at_unix_ms = now_ms();
                store.save_slice(&slice)?;
                return Ok(());
            }
            slice.refinement_pass = pass;
            slice.status = if pass == 1 {
                "building".to_string()
            } else {
                "refining".to_string()
            };
            slice.updated_at_unix_ms = now_ms();
            campaign.current_stage = if pass == 1 {
                "odd_and_build".to_string()
            } else {
                "refine".to_string()
            };
            store.save_slice(&slice)?;
            if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                return Ok(());
            }
            executor.on_state_changed(campaign_id);

            let build_res = executor.run_build(
                &campaign,
                &focus,
                &slice,
                &proposal,
                &required_guards,
                fix_feedback.as_deref(),
                pass - 1,
                wt_path.as_deref(),
            );
            let build = match build_res {
                Ok(b) => b,
                Err(err) => {
                    parked_reason = Some(format!("Build stage error: {err}"));
                    break;
                }
            };
            if let Some(ref q) = build.needs_you_question {
                if !q.trim().is_empty() {
                    parked_reason = Some(q.trim().to_string());
                    break;
                }
            }
            if build.odd_path.is_some() {
                slice.odd_path = build.odd_path.clone();
            }
            slice.summary = build.summary.clone();

            slice.status = "verifying".to_string();
            campaign.current_stage = "verify_and_evidence".to_string();
            slice.updated_at_unix_ms = now_ms();
            store.save_slice(&slice)?;
            if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                return Ok(());
            }
            executor.on_state_changed(campaign_id);

            match executor.run_verify_and_evidence(
                &campaign,
                &focus,
                &slice,
                &proposal,
                &build,
                wt_path.as_deref(),
            ) {
                Ok(v) if v.failure_reason.is_none() => {
                    let verdict_upper = v
                        .evidence
                        .verifier_verdict
                        .as_deref()
                        .map(|s| s.trim().to_ascii_uppercase());
                    if verdict_upper.as_deref() == Some("REFINE") {
                        slice.refinement_history.push(RefinementPassRecord {
                            pass,
                            phase: "verify_and_evidence".to_string(),
                            verdict: "REFINE".to_string(),
                            quality_score: v.quality_score,
                            findings: v.refinement_findings.clone(),
                            summary: v.evidence.test_summary.clone(),
                            recorded_at_unix_ms: now_ms(),
                        });
                        if pass < max_passes {
                            let next_pass = pass + 1;
                            let score_line = v
                                .quality_score
                                .map(|s| format!("Prior Quality Score: {s}/100\n"))
                                .unwrap_or_default();
                            let findings_block = if v.refinement_findings.is_empty() {
                                "- Polish implementation quality, edge cases, and test coverage."
                                    .to_string()
                            } else {
                                v.refinement_findings
                                    .iter()
                                    .map(|f| format!("- {f}"))
                                    .collect::<Vec<_>>()
                                    .join("\n")
                            };
                            fix_feedback = Some(format!(
                                "## Iterative Refinement Pass {next_pass}/{max_passes}\n\
                                {score_line}Refinement Findings to Address:\n{findings_block}"
                            ));
                            slice.status = "refining".to_string();
                            slice.refinement_pass = next_pass;
                            slice.evidence = Some(v.evidence);
                            slice.updated_at_unix_ms = now_ms();
                            campaign.current_stage = "refine".to_string();
                            store.save_slice(&slice)?;
                            if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                                return Ok(());
                            }
                            executor.on_state_changed(campaign_id);
                            continue;
                        }
                        match validate_evidence_verdict_gate_only(
                            &v.evidence.tier,
                            &v.evidence.gate_verdict,
                            false,
                            &v.evidence.artifacts,
                        ) {
                            Ok(()) => {
                                if slice.review_note.is_none() {
                                    let note = if !v.refinement_findings.is_empty() {
                                        Some(format!(
                                            "Settled after pass {pass}/{max_passes} with passing gate; non-blocking polish notes: {}",
                                            v.refinement_findings.join("; ")
                                        ))
                                    } else {
                                        v.non_blocking_note.clone()
                                    };
                                    slice.review_note = note;
                                }
                                verified_bundle = Some(v.evidence);
                                parked_reason = None;
                                break;
                            }
                            Err(err) => {
                                parked_reason = Some(err);
                            }
                        }
                    } else if let Err(err) = validate_evidence_verdict(
                        &v.evidence.tier,
                        &v.evidence.gate_verdict,
                        v.evidence.verifier_verdict.as_deref(),
                    ) {
                        slice.refinement_history.push(RefinementPassRecord {
                            pass,
                            phase: "verify_and_evidence".to_string(),
                            verdict: verdict_upper.unwrap_or_else(|| "REJECT".to_string()),
                            quality_score: v.quality_score,
                            findings: if v.refinement_findings.is_empty() {
                                vec![err.clone()]
                            } else {
                                v.refinement_findings.clone()
                            },
                            summary: v.evidence.test_summary.clone(),
                            recorded_at_unix_ms: now_ms(),
                        });
                        fix_feedback = Some(err.clone());
                        parked_reason = Some(err);
                    } else {
                        slice.refinement_history.push(RefinementPassRecord {
                            pass,
                            phase: "verify_and_evidence".to_string(),
                            verdict: verdict_upper.unwrap_or_else(|| "APPROVE".to_string()),
                            quality_score: v.quality_score,
                            findings: v.refinement_findings.clone(),
                            summary: v.evidence.test_summary.clone(),
                            recorded_at_unix_ms: now_ms(),
                        });
                        if v.non_blocking_note.is_some() && slice.review_note.is_none() {
                            slice.review_note = v.non_blocking_note.clone();
                        }
                        verified_bundle = Some(v.evidence);
                        parked_reason = None;
                        break;
                    }
                }
                Ok(v) => {
                    let msg = v
                        .failure_reason
                        .unwrap_or_else(|| "Verification gate failed.".to_string());
                    let verdict = v
                        .evidence
                        .verifier_verdict
                        .as_deref()
                        .map(|s| s.trim().to_ascii_uppercase())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "REJECT".to_string());
                    slice.refinement_history.push(RefinementPassRecord {
                        pass,
                        phase: "verify_and_evidence".to_string(),
                        verdict,
                        quality_score: v.quality_score,
                        findings: if v.refinement_findings.is_empty() {
                            vec![msg.clone()]
                        } else {
                            v.refinement_findings.clone()
                        },
                        summary: v.evidence.test_summary.clone(),
                        recorded_at_unix_ms: now_ms(),
                    });
                    fix_feedback = Some(msg.clone());
                    parked_reason = Some(msg);
                    slice.evidence = Some(v.evidence);
                }
                Err(err) => {
                    slice.refinement_history.push(RefinementPassRecord {
                        pass,
                        phase: "verify_and_evidence".to_string(),
                        verdict: "REJECT".to_string(),
                        quality_score: None,
                        findings: vec![err.clone()],
                        summary: None,
                        recorded_at_unix_ms: now_ms(),
                    });
                    fix_feedback = Some(err.clone());
                    parked_reason = Some(err);
                }
            }
        }

        // STAGE 5: SETTLE
        campaign.current_stage = "settle".to_string();
        if let Some(evidence) = verified_bundle {
            slice.status = "ready_for_review".to_string();
            slice.evidence = Some(evidence);
            slice.updated_at_unix_ms = now_ms();
            store.save_slice(&slice)?;

            campaign.focuses[focus_idx].completed_slices += 1;
            if campaign.focuses[focus_idx].completed_slices
                >= campaign.focuses[focus_idx].target_slices_max
            {
                campaign.focuses[focus_idx].status = "solid".to_string();
            }
            if let Some(ref mut snap) = campaign.quota_snapshot {
                snap.slices_in_cycle += 1;
            }
            campaign.consecutive_failures = 0;
            campaign.pause_reason = None;
            campaign.current_stage = "idle".to_string();
            campaign.current_slice_id = None;
            campaign.updated_at_unix_ms = now_ms();
            if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                return Ok(());
            }
            emit_lifecycle_event_and_notification(
                &campaign,
                &slice,
                "campaignSliceReady",
                "campaign.slice_ready",
                &format!("Ready for review: {}", slice.title),
                &format!(
                    "Campaign '{}' finished verifying slice '{}' for morning review.",
                    campaign.name, slice.title
                ),
                true,
            );
            executor.on_state_changed(campaign_id);
        } else {
            let reason = parked_reason
                .unwrap_or_else(|| "Slice failed verification after maximum fix rounds.".to_string());
            let item_id = executor
                .park_needs_you(&campaign, &slice, &reason)
                .ok()
                .filter(|s| !s.is_empty());
            // Keep slice.worktree_path and slice.branch_name intact on needs_you so partial
            // progress can be inspected/resumed; reject_slice_with_repo and delete_agent_campaign
            // handle cleanup when discarded.
            slice.status = "needs_you".to_string();
            slice.needs_you_item_id = item_id;
            slice.needs_you_question = Some(reason.clone());
            slice.review_note = Some(reason.clone());
            slice.updated_at_unix_ms = now_ms();
            store.save_slice(&slice)?;

            campaign.consecutive_failures += 1;
            campaign.current_stage = "idle".to_string();
            campaign.current_slice_id = None;
            campaign.updated_at_unix_ms = now_ms();
            if !save_campaign_preserving_external_pause(store, &mut campaign)? {
                return Ok(());
            }
            emit_lifecycle_event_and_notification(
                &campaign,
                &slice,
                "campaignNeedsYou",
                "campaign.needs_you",
                &format!("Needs your input: {}", slice.title),
                &reason,
                true,
            );
            executor.on_state_changed(campaign_id);
        }
    }

    Ok(())
}

fn select_next_focus_index_with_slices(
    campaign: &EvolutionCampaign,
    slices: &[CampaignSlice],
) -> Option<usize> {
    let mut best: Option<(i32, usize)> = None;
    for (idx, f) in campaign.focuses.iter().enumerate() {
        if f.status == "solid" || f.status == "paused" {
            continue;
        }
        let awaiting_count = slices
            .iter()
            .filter(|s| s.focus_id == f.id && s.status == "awaiting_approval")
            .count() as u32;
        if campaign.dry_run && awaiting_count >= 1 {
            continue;
        }
        if f.completed_slices + awaiting_count >= f.target_slices_max {
            continue;
        }
        match best {
            None => best = Some((f.priority, idx)),
            Some((p, _)) if f.priority < p => best = Some((f.priority, idx)),
            _ => {}
        }
    }
    best.map(|(_, idx)| idx)
}

fn sanitize_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 28 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "focus".to_string()
    } else {
        trimmed
    }
}
