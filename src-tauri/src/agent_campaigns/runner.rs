use crate::agent_campaigns::debate::{
    arbitrate_debate_round, build_judge_prompt, build_scout_prompt,
    format_internal_references_block, is_proposal_suppressed, mine_odd_corpus,
    parse_candidate_proposal, parse_judge_verdict, CandidateProposal,
};
use crate::agent_campaigns::quota_guard::{
    evaluate_quota_budget, is_within_active_hours, provider_id_for_agent, QuotaDecision,
};
use crate::agent_campaigns::{
    effective_execution_mode, emit_campaigns_changed, get_campaign_in_conn,
    list_slices_in_conn, now_ms, upsert_campaign_in_conn, upsert_debate_in_conn,
    upsert_slice_in_conn, CampaignQuotaSnapshot, CampaignSlice, DebateJudgeVerdict, DebateRecord,
    EvidenceArtifact, EvidenceBundle, EvolutionCampaign, FocusCharter, TasteRejection,
};
use crate::persist::db_connection;
use crate::quota::types::ProviderQuotaStatus;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use uuid::Uuid;

static ACTIVE_CAMPAIGNS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();

fn active_map() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    ACTIVE_CAMPAIGNS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn signal_stop_campaign(campaign_id: &str) {
    if let Ok(map) = active_map().lock() {
        if let Some(flag) = map.get(campaign_id) {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

fn register_active_flag(campaign_id: &str) -> Option<Arc<AtomicBool>> {
    let mut map = active_map().lock().ok()?;
    if let Some(existing) = map.get(campaign_id) {
        if !existing.load(Ordering::SeqCst) {
            return None;
        }
    }
    let flag = Arc::new(AtomicBool::new(false));
    map.insert(campaign_id.to_string(), flag.clone());
    Some(flag)
}

fn unregister_active_flag(campaign_id: &str) {
    if let Ok(mut map) = active_map().lock() {
        map.remove(campaign_id);
    }
}

pub fn validate_evidence_verdict(
    tier: &str,
    gate_verdict: &str,
    verifier_verdict: Option<&str>,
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
    pub odd_path: Option<String>,
    pub commit_sha: Option<String>,
    pub diff_stat: Option<String>,
    pub summary: String,
    pub needs_you_question: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyOutcome {
    pub evidence: EvidenceBundle,
    pub failure_reason: Option<String>,
}

pub trait StageExecutor {
    fn fetch_quota(&self, provider_id: &str) -> Option<ProviderQuotaStatus>;
    fn run_scout(
        &self,
        campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        workspace_dir: Option<&Path>,
    ) -> Result<CandidateProposal, String>;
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
}

impl Default for LiveStageExecutor {
    fn default() -> Self {
        Self {
            agents_root: crate::agent_mind::agents_root(),
        }
    }
}

impl LiveStageExecutor {
    fn run_agent_turn(
        &self,
        campaign: &EvolutionCampaign,
        title: &str,
        prompt: String,
        worktree_dir: Option<&Path>,
        read_only_mode: bool,
    ) -> Result<String, String> {
        let agent = crate::persist::agents()
            .lock()
            .ok()
            .and_then(|list| list.iter().find(|a| a.id == campaign.agent_id).cloned());
        let provider = agent
            .as_ref()
            .map(|a| crate::agent_playbooks::chat_provider_for_engine(&a.engine))
            .unwrap_or("antigravity");

        let thread = crate::chat::create_thread(
            Some(&campaign.agent_id),
            title,
            provider,
            campaign.workspace_id.as_deref(),
        );
        let thread_id = thread
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .ok_or_else(|| format!("Failed to create thread for '{title}'."))?;

        let mut patch = json!({ "provider": provider });
        if read_only_mode {
            patch["mode"] = json!("readOnly");
        } else if let Some(ref ag) = agent {
            if let Some(mode) = ag.default_mode.as_deref().filter(|s| !s.trim().is_empty()) {
                patch["mode"] = json!(mode);
            }
            if let Some(model) = ag.default_model.as_deref().filter(|s| !s.trim().is_empty()) {
                patch["model"] = json!(model);
            }
        }
        let _ = crate::chat::configure_thread(&thread_id, &patch);

        if let Some(wt) = worktree_dir {
            let wt_str = wt.to_string_lossy().to_string();
            if let Ok(mut all) = crate::persist::threads().lock() {
                if let Some(t) = all
                    .iter_mut()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
                {
                    t["workspaceMode"] = json!("branch");
                    t["worktreePath"] = json!(wt_str);
                    t["workingDirectory"] = json!(wt_str);
                    crate::chat::threads::touch(t);
                }
            }
            crate::persist::persist();
        }

        let started = crate::chat::start_turn(
            &thread_id,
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
        crate::agent_playbooks::await_turn_settlement(&thread_id, &run_id, timeout)
    }
}

impl StageExecutor for LiveStageExecutor {
    fn fetch_quota(&self, provider_id: &str) -> Option<ProviderQuotaStatus> {
        let val = crate::quota::service::get_subscription_quotas_direct(
            Some(json!({ "providers": [provider_id], "force": false })),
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
        let corpus = workspace_dir
            .map(|dir| mine_odd_corpus(dir, focus, &campaign.taste_rejections))
            .unwrap_or_default();
        let prompt = build_scout_prompt(campaign, focus, &corpus);
        let raw = self.run_agent_turn(
            campaign,
            &format!("Campaign Scout: {} · {}", campaign.name, focus.title),
            prompt,
            workspace_dir,
            true,
        )?;
        parse_candidate_proposal(&raw, &focus.id)
    }

    fn run_judge(
        &self,
        campaign: &EvolutionCampaign,
        role: &str,
        focus: &FocusCharter,
        proposal: &CandidateProposal,
    ) -> Result<DebateJudgeVerdict, String> {
        let prompt = build_judge_prompt(role, focus, proposal, &proposal.code_snippets);
        let raw = self.run_agent_turn(
            campaign,
            &format!("Blind Judge ({role}): {}", proposal.title),
            prompt,
            None,
            true,
        )?;
        parse_judge_verdict(role, &raw)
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
            1. For UI/visual slices (tier2/tier3), capture baseline BEFORE screenshots (`1366x840` & `960x680`) into `.kite/campaigns/{}/slices/{}/evidence/before-1366x840.png` and `before-960x680.png` before making edits.\n\
            2. Write or update the clean-room ODD spec under odd/tasks/ BEFORE the first source edit (never leaking external reference names/URLs).\n\
            3. Act as heavy orchestrator: delegate bounded implementation + RED/GREEN tests to `antigravity/gemini-4-hydrogen` subagents (`kite_subagent_run`, `workspace: inherit` inside this isolated worktree).\n\
            4. Commit your verified slice cleanly on branch `{}`. NEVER run `git push` or merge into main/feature branches.{}\n\n\
            Reply ONLY with valid JSON matching:\n\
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
            campaign.id,
            slice.id,
            slice.branch_name.as_deref().unwrap_or("auto/evolve"),
            fix_section
        );

        let raw = self.run_agent_turn(
            campaign,
            &format!("Campaign Build: {}", proposal.title),
            prompt,
            worktree_dir,
            false,
        )?;
        let json_text = super::debate::extract_json_payload(&raw);
        if let Ok(parsed) = serde_json::from_str::<BuildOutcome>(&json_text) {
            return Ok(parsed);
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
            1. Run `npm run verify:gate` matching the honest tier (never mark verified on FAILED, INCOMPLETE, or FAST_ONLY for tier2/tier3), unit/Cargo tests, and `node .kite/sanitizer/audit-references.mjs --check`.\n\
            2. For any UI change, capture AFTER PNGs (`after-1366x840.png` & `after-960x680.png`, plus optional video) inside `.kite/campaigns/{}/slices/{}/evidence/`, compare BEFORE vs AFTER screenshots for visual polish, and tag every artifact with `phase: \"before\" | \"after\"`.\n\
            3. Inspect the diff, test outputs, and screenshots independently; return concrete visual/test defects in `failureReason` if `verifierVerdict` is `REJECT`.\n\n\
            Reply ONLY with valid JSON:\n\
            {{\"gateVerdict\":\"PASS|FAST_ONLY|FAILED|INCOMPLETE\",\"verifierVerdict\":\"APPROVE|REJECT\",\"testSummary\":\"...\",\"failureReason\":null,\"artifacts\":[{{\"kind\":\"png|video|log|diff\",\"label\":\"...\",\"path\":\"...\",\"viewport\":\"1366x840\",\"phase\":\"before|after\"}}]}}",
            proposal.title,
            proposal.tier,
            focus.forbidden_zones,
            build.odd_path,
            build.diff_stat,
            proposal.verification_plan,
            refs_block,
            campaign.id,
            slice.id
        );

        let raw = self.run_agent_turn(
            campaign,
            &format!("Campaign Verifier: {}", proposal.title),
            prompt,
            worktree_dir,
            true,
        )?;
        let json_text = super::debate::extract_json_payload(&raw);
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct RawVerify {
            gate_verdict: String,
            verifier_verdict: Option<String>,
            test_summary: Option<String>,
            failure_reason: Option<String>,
            #[serde(default)]
            artifacts: Vec<EvidenceArtifact>,
        }
        let parsed: RawVerify = serde_json::from_str(&json_text)
            .map_err(|e| format!("Verifier returned unparseable verdict JSON: {e}"))?;

        let (sha, stat) = worktree_dir
            .map(read_worktree_git_evidence)
            .unwrap_or((build.commit_sha.clone(), build.diff_stat.clone()));

        let bundle = EvidenceBundle {
            odd_path: build.odd_path.clone(),
            branch_name: slice.branch_name.clone(),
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

        let failure_reason = match validate_evidence_verdict(
            &bundle.tier,
            &bundle.gate_verdict,
            bundle.verifier_verdict.as_deref(),
        ) {
            Ok(()) => None,
            Err(err) => Some(parsed.failure_reason.unwrap_or(err)),
        };

        Ok(VerifyOutcome {
            evidence: bundle,
            failure_reason,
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
    let Some(cancel_flag) = register_active_flag(&campaign_id) else {
        return;
    };
    std::thread::spawn(move || {
        let executor = LiveStageExecutor::default();
        let res = {
            // Each stage updates SQLite briefly without holding the lock across turns.
            run_campaign_loop_with_db(&campaign_id, &cancel_flag, &executor)
        };
        if let Err(err) = res {
            if let Ok(conn) = db_connection().lock() {
                if let Ok(Some(mut c)) = get_campaign_in_conn(&conn, &campaign_id) {
                    c.status = "failed".to_string();
                    c.pause_reason = Some(err);
                    c.current_stage = "idle".to_string();
                    c.updated_at_unix_ms = now_ms();
                    let _ = upsert_campaign_in_conn(&conn, &c);
                }
            }
            emit_campaigns_changed(&campaign_id);
        }
        unregister_active_flag(&campaign_id);
    });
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
                campaign.quota_snapshot = Some(snapshot);
                campaign.status = "paused".to_string();
                campaign.pause_reason = Some(reason);
                campaign.current_stage = "idle".to_string();
                campaign.updated_at_unix_ms = now_ms();
                store.save_campaign(&campaign)?;
                executor.on_state_changed(campaign_id);
                return Ok(());
            }
            QuotaDecision::Allow => {}
        }
        campaign.quota_snapshot = Some(snapshot);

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
                        campaign.status = "paused".to_string();
                        campaign.current_stage = "idle".to_string();
                        campaign.current_focus_id = None;
                        campaign.pause_reason = Some(
                            "Proposals awaiting your approval in Campaigns.".to_string(),
                        );
                    } else {
                        campaign.status = "completed".to_string();
                        campaign.current_stage = "idle".to_string();
                        campaign.current_focus_id = None;
                        campaign.pause_reason = None;
                    }
                    campaign.updated_at_unix_ms = now_ms();
                    store.save_campaign(&campaign)?;
                    executor.on_state_changed(campaign_id);
                    return Ok(());
                };

                let focus = campaign.focuses[focus_idx].clone();
                if focus.completed_slices >= focus.target_slices_max {
                    campaign.focuses[focus_idx].status = "solid".to_string();
                    campaign.updated_at_unix_ms = now_ms();
                    store.save_campaign(&campaign)?;
                    executor.on_state_changed(campaign_id);
                    continue;
                }

                campaign.focuses[focus_idx].status = "active".to_string();
                campaign.current_focus_id = Some(focus.id.clone());
                campaign.current_stage = "scout".to_string();
                campaign.updated_at_unix_ms = now_ms();
                store.save_campaign(&campaign)?;
                executor.on_state_changed(campaign_id);

                // STAGE 1: SCOUT
                let mut proposal = match executor.run_scout(&campaign, &focus, ws_dir) {
                    Ok(p) => p,
                    Err(err) => {
                        campaign.consecutive_failures += 1;
                        campaign.pause_reason = Some(format!("Scout stage failed: {err}"));
                        campaign.updated_at_unix_ms = now_ms();
                        store.save_campaign(&campaign)?;
                        executor.on_state_changed(campaign_id);
                        continue;
                    }
                };

                if proposal.focus_solid {
                    campaign.focuses[focus_idx].status = "solid".to_string();
                    campaign.current_stage = "idle".to_string();
                    campaign.updated_at_unix_ms = now_ms();
                    store.save_campaign(&campaign)?;
                    executor.on_state_changed(campaign_id);
                    continue;
                }

                let dup_active = existing_slices.iter().any(|s| {
                    matches!(
                        s.status.as_str(),
                        "awaiting_approval" | "approved_for_build" | "ready_for_review" | "accepted"
                    ) && super::debate::normalize_title(&s.title)
                        == super::debate::normalize_title(&proposal.title)
                });
                if dup_active || is_proposal_suppressed(&proposal.title, &campaign.taste_rejections)
                {
                    campaign.consecutive_failures += 1;
                    campaign.updated_at_unix_ms = now_ms();
                    store.save_campaign(&campaign)?;
                    continue;
                }

                // Create slice checkpoint
                let slice_id = format!("slice-{}", &Uuid::new_v4().simple().to_string()[..8]);
                let branch_slug = sanitize_slug(&focus.title);
                let branch_name = format!("auto/evolve-{branch_slug}-{}", &slice_id[6..]);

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
                    review_note: None,
                    created_at_unix_ms: now_ms(),
                    updated_at_unix_ms: now_ms(),
                };
                campaign.current_slice_id = Some(slice_id.clone());
                campaign.current_stage = "blind_debate".to_string();
                store.save_slice(&slice)?;
                store.save_campaign(&campaign)?;
                executor.on_state_changed(campaign_id);

                // STAGE 2: BLIND DEBATE (max 1 revision round)
                let mut final_decision = "REJECT";
                let mut last_debate: Option<DebateRecord> = None;
                let mut required_guards = Vec::new();
                for round in 1..=2u32 {
                    let judge_a =
                        executor.run_judge(&campaign, "product_value", &focus, &proposal)?;
                    let judge_b =
                        executor.run_judge(&campaign, "skeptic_blast_radius", &focus, &proposal)?;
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
                            proposal.non_goals.extend(objections);
                        }
                        continue;
                    }
                    break;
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
                    store.save_campaign(&campaign)?;
                    executor.on_state_changed(campaign_id);
                    continue;
                }

                // Propose-first gate: park approved proposal before worktree provisioning or build spend
                if effective_execution_mode(&campaign, &focus) == "propose_first" {
                    slice.status = "awaiting_approval".to_string();
                    slice.branch_name = None;
                    slice.updated_at_unix_ms = now_ms();
                    store.save_slice(&slice)?;
                    campaign.consecutive_failures = 0;
                    campaign.current_stage = "idle".to_string();
                    campaign.current_slice_id = None;
                    campaign.updated_at_unix_ms = now_ms();
                    store.save_campaign(&campaign)?;
                    executor.on_state_changed(campaign_id);
                    continue;
                }

                (focus_idx, focus, slice, proposal, required_guards, branch_name)
            };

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

        let mut fix_feedback: Option<String> = None;
        let mut parked_reason: Option<String> = None;
        let mut verified_bundle: Option<EvidenceBundle> = None;

        for round in 0..=2u32 {
            slice.status = "building".to_string();
            slice.updated_at_unix_ms = now_ms();
            campaign.current_stage = "odd_and_build".to_string();
            store.save_slice(&slice)?;
            store.save_campaign(&campaign)?;
            executor.on_state_changed(campaign_id);

            let build_res = executor.run_build(
                &campaign,
                &focus,
                &slice,
                &proposal,
                &required_guards,
                fix_feedback.as_deref(),
                round,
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
            store.save_campaign(&campaign)?;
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
                    if let Err(err) = validate_evidence_verdict(
                        &v.evidence.tier,
                        &v.evidence.gate_verdict,
                        v.evidence.verifier_verdict.as_deref(),
                    ) {
                        fix_feedback = Some(err.clone());
                        parked_reason = Some(err);
                    } else {
                        verified_bundle = Some(v.evidence);
                        parked_reason = None;
                        break;
                    }
                }
                Ok(v) => {
                    let msg = v
                        .failure_reason
                        .unwrap_or_else(|| "Verification gate failed.".to_string());
                    fix_feedback = Some(msg.clone());
                    parked_reason = Some(msg);
                    slice.evidence = Some(v.evidence);
                }
                Err(err) => {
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
            campaign.current_stage = "idle".to_string();
            campaign.current_slice_id = None;
            campaign.updated_at_unix_ms = now_ms();
            store.save_campaign(&campaign)?;
            executor.on_state_changed(campaign_id);
        } else {
            let reason = parked_reason
                .unwrap_or_else(|| "Slice failed verification after maximum fix rounds.".to_string());
            let item_id = executor
                .park_needs_you(&campaign, &slice, &reason)
                .ok()
                .filter(|s| !s.is_empty());
            if let (Some((_, repo_root)), Some(ref wt)) = (ws_paths.as_ref(), wt_path.as_ref()) {
                let _ = crate::chat::subagents::remove_campaign_worktree(repo_root, wt, true);
                slice.worktree_path = None;
            }
            slice.status = "needs_you".to_string();
            slice.needs_you_item_id = item_id;
            slice.review_note = Some(reason);
            slice.updated_at_unix_ms = now_ms();
            store.save_slice(&slice)?;

            campaign.consecutive_failures += 1;
            campaign.current_stage = "idle".to_string();
            campaign.current_slice_id = None;
            campaign.updated_at_unix_ms = now_ms();
            store.save_campaign(&campaign)?;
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
