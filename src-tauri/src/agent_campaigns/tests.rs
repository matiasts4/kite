use super::debate::{
    arbitrate_debate_round, build_judge_prompt, is_proposal_suppressed, mine_odd_corpus,
    parse_candidate_proposal, parse_judge_verdict, CandidateProposal,
};
use super::quota_guard::{evaluate_quota_budget, is_within_active_hours, QuotaDecision};
use super::runner::{
    run_campaign_loop_with_store, validate_evidence_verdict, BuildOutcome, CampaignStore,
    StageExecutor, VerifyOutcome,
};
use super::*;
use crate::quota::types::{ProviderQuotaStatus, QuotaWindow};
use rusqlite::Connection;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

fn make_focus(id: &str, title: &str, priority: i32, max_slices: u32) -> FocusCharter {
    FocusCharter {
        id: id.to_string(),
        title: title.to_string(),
        goal: format!("Make {title} solid"),
        scope_paths: vec!["src/components/views/chat".to_string()],
        odd_filters: vec!["thread".to_string()],
        target_slices_min: 1,
        target_slices_max: max_slices,
        forbidden_zones: vec!["src/components/TitleBar.tsx".to_string()],
        priority,
        status: "queued".to_string(),
        completed_slices: 0,
        execution_mode: None,
        references: Vec::new(),
    }
}

fn make_campaign(focuses: Vec<FocusCharter>) -> EvolutionCampaign {
    let now = now_ms();
    EvolutionCampaign {
        id: "camp-test-1".to_string(),
        name: "Nightly Thread Polish".to_string(),
        goal: None,
        agent_id: "agent-evo".to_string(),
        workspace_id: None,
        node_id: None,
        budget_policy: None,
        execution_mode: "autonomous".to_string(),
        debate_mode: "adaptive".to_string(),
        require_visual_pair: false,
        dry_run: false,
        max_refinement_passes: 3,
        status: "running".to_string(),
        pause_reason: None,
        current_focus_id: None,
        current_stage: "idle".to_string(),
        current_slice_id: None,
        consecutive_failures: 0,
        quota_policy: CampaignQuotaPolicy::default(),
        quota_snapshot: None,
        focuses,
        taste_rejections: Vec::new(),
        created_at_unix_ms: now,
        updated_at_unix_ms: now,
    }
}

fn make_quota_status(windows: Vec<QuotaWindow>, primary_rem: f64) -> ProviderQuotaStatus {
    ProviderQuotaStatus {
        provider_id: "antigravity".to_string(),
        display_name: "Antigravity".to_string(),
        is_available: true,
        is_auth: true,
        primary_usage_percent: 100.0 - primary_rem,
        primary_remaining_percent: primary_rem,
        primary_reset_at: None,
        time_until_reset_ms: None,
        windows,
        metadata: HashMap::new(),
        last_updated_ms: now_ms(),
        error: None,
    }
}

struct InMemoryCampaignStore {
    conn: Connection,
}

impl InMemoryCampaignStore {
    fn new() -> Self {
        let conn = Connection::open_in_memory().unwrap();
        ensure_schema_on(&conn).unwrap();
        Self { conn }
    }
}

impl CampaignStore for InMemoryCampaignStore {
    fn get_campaign(&mut self, id: &str) -> Result<Option<EvolutionCampaign>, String> {
        get_campaign_in_conn(&self.conn, id)
    }
    fn save_campaign(&mut self, c: &EvolutionCampaign) -> Result<(), String> {
        upsert_campaign_in_conn(&self.conn, c)
    }
    fn save_slice(&mut self, s: &CampaignSlice) -> Result<(), String> {
        upsert_slice_in_conn(&self.conn, s)
    }
    fn list_slices(&mut self, campaign_id: &str) -> Result<Vec<CampaignSlice>, String> {
        list_slices_in_conn(&self.conn, Some(campaign_id), None)
    }
    fn save_debate(&mut self, d: &DebateRecord) -> Result<(), String> {
        upsert_debate_in_conn(&self.conn, d)
    }
    fn workspace_repo_root(&self, _workspace_id: Option<&str>) -> Option<(PathBuf, PathBuf)> {
        None
    }
}

struct MockExecutor {
    quotas: Mutex<VecDeque<Option<ProviderQuotaStatus>>>,
    scouts: Mutex<VecDeque<Result<CandidateProposal, String>>>,
    judges: Mutex<VecDeque<Result<DebateJudgeVerdict, String>>>,
    builds: Mutex<VecDeque<Result<BuildOutcome, String>>>,
    verifies: Mutex<VecDeque<Result<VerifyOutcome, String>>>,
    notifications: Mutex<Vec<(String, f64)>>,
    needs_you: Mutex<Vec<(String, String)>>,
    build_call_count: Mutex<usize>,
    scout_call_count: Mutex<usize>,
    fix_feedbacks: Mutex<Vec<Option<String>>>,
}

impl MockExecutor {
    fn new() -> Self {
        Self {
            quotas: Mutex::new(VecDeque::new()),
            scouts: Mutex::new(VecDeque::new()),
            judges: Mutex::new(VecDeque::new()),
            builds: Mutex::new(VecDeque::new()),
            verifies: Mutex::new(VecDeque::new()),
            notifications: Mutex::new(Vec::new()),
            needs_you: Mutex::new(Vec::new()),
            build_call_count: Mutex::new(0),
            scout_call_count: Mutex::new(0),
            fix_feedbacks: Mutex::new(Vec::new()),
        }
    }
}

impl StageExecutor for MockExecutor {
    fn fetch_quota(&self, _provider_id: &str) -> Option<ProviderQuotaStatus> {
        self.quotas.lock().unwrap().pop_front().flatten()
    }
    fn run_scout(
        &self,
        _campaign: &EvolutionCampaign,
        focus: &FocusCharter,
        _workspace_dir: Option<&Path>,
    ) -> Result<CandidateProposal, String> {
        *self.scout_call_count.lock().unwrap() += 1;
        self.scouts.lock().unwrap().pop_front().unwrap_or_else(|| {
            Ok(CandidateProposal {
                title: "Focus Done".to_string(),
                focus_id: focus.id.clone(),
                problem_evidence: vec![],
                proposed_change: "".to_string(),
                expected_user_value: "".to_string(),
                verification_plan: "".to_string(),
                tier: "tier2".to_string(),
                non_goals: vec![],
                focus_solid: true,
                code_snippets: String::new(),
            })
        })
    }
    fn run_judge(
        &self,
        _campaign: &EvolutionCampaign,
        role: &str,
        _focus: &FocusCharter,
        _proposal: &CandidateProposal,
    ) -> Result<DebateJudgeVerdict, String> {
        self.judges.lock().unwrap().pop_front().unwrap_or_else(|| {
            Ok(DebateJudgeVerdict {
                judge_role: role.to_string(),
                verdict: "APPROVE".to_string(),
                confidence: 0.9,
                rationale: "Solid improvement".to_string(),
                blocking_objections: vec![],
                required_guards: vec![],
            })
        })
    }
    fn run_build(
        &self,
        _campaign: &EvolutionCampaign,
        _focus: &FocusCharter,
        slice: &CampaignSlice,
        _proposal: &CandidateProposal,
        _guards: &[String],
        fix_feedback: Option<&str>,
        _round: u32,
        _worktree_dir: Option<&Path>,
    ) -> Result<BuildOutcome, String> {
        *self.build_call_count.lock().unwrap() += 1;
        self.fix_feedbacks
            .lock()
            .unwrap()
            .push(fix_feedback.map(str::to_string));
        self.builds.lock().unwrap().pop_front().unwrap_or_else(|| {
            Ok(BuildOutcome {
                odd_path: Some("odd/tasks/sample.md".to_string()),
                commit_sha: Some("abc1234".to_string()),
                diff_stat: Some("1 file changed, 15 insertions(+)".to_string()),
                summary: format!("Built {}", slice.title),
                needs_you_question: None,
            })
        })
    }
    fn run_verify_and_evidence(
        &self,
        _campaign: &EvolutionCampaign,
        _focus: &FocusCharter,
        slice: &CampaignSlice,
        proposal: &CandidateProposal,
        build: &BuildOutcome,
        _worktree_dir: Option<&Path>,
    ) -> Result<VerifyOutcome, String> {
        self.verifies.lock().unwrap().pop_front().unwrap_or_else(|| {
            Ok(VerifyOutcome {
                evidence: EvidenceBundle {
                    odd_path: build.odd_path.clone(),
                    branch_name: slice.branch_name.clone(),
                    merged_branch: None,
                    commit_sha: build.commit_sha.clone(),
                    diff_stat: build.diff_stat.clone(),
                    gate_verdict: "PASS".to_string(),
                    tier: proposal.tier.clone(),
                    verifier_verdict: Some("APPROVE".to_string()),
                    test_summary: Some("All tests passed".to_string()),
                    artifacts: vec![EvidenceArtifact {
                        kind: "png".to_string(),
                        label: "Desktop 1366x840".to_string(),
                        path: "evidence/desktop.png".to_string(),
                        viewport: Some("1366x840".to_string()),
                        phase: Some("after".to_string()),
                    }],
                },
                failure_reason: None,
                non_blocking_note: None,
                quality_score: Some(90),
                refinement_findings: Vec::new(),
            })
        })
    }
    fn notify_quota(
        &self,
        _dedup_key: &str,
        _campaign_id: &str,
        _campaign_name: &str,
        level: &str,
        delta: f64,
        _threshold: f64,
        _window_name: Option<&str>,
    ) {
        self.notifications
            .lock()
            .unwrap()
            .push((level.to_string(), delta));
    }
    fn park_needs_you(
        &self,
        _campaign: &EvolutionCampaign,
        slice: &CampaignSlice,
        question: &str,
    ) -> Result<String, String> {
        self.needs_you
            .lock()
            .unwrap()
            .push((slice.id.clone(), question.to_string()));
        Ok(format!("item-{}", slice.id))
    }
    fn on_state_changed(&self, _campaign_id: &str) {}
}

fn sample_proposal(focus_id: &str, title: &str) -> CandidateProposal {
    CandidateProposal {
        title: title.to_string(),
        focus_id: focus_id.to_string(),
        problem_evidence: vec!["src/components/views/chat/Composer.tsx:42".to_string()],
        proposed_change: "Add keyboard shortcut hint".to_string(),
        expected_user_value: "Faster discovery".to_string(),
        verification_plan: "Vitest unit + CDP PNG".to_string(),
        tier: "tier2".to_string(),
        non_goals: vec![],
        focus_solid: false,
        code_snippets: "const hint = 'Ctrl+Enter';".to_string(),
    }
}

#[test]
fn quota_guard_tracks_weekly_delta_rollover_warn_and_pause_and_fallback() {
    let policy = CampaignQuotaPolicy::default();
    let mut snap = CampaignQuotaSnapshot {
        provider_id: "antigravity".to_string(),
        ..Default::default()
    };

    let w1 = make_quota_status(
        vec![QuotaWindow {
            name: "Gemini Pro Weekly Limit".to_string(),
            usage_percent: 30.0,
            remaining_fraction: 0.70,
            resets_at: Some("2026-12-13T00:00:00Z".to_string()),
            time_until_reset_ms: Some(500_000),
            is_exhausted: false,
        }],
        70.0,
    );
    assert_eq!(evaluate_quota_budget(&policy, &mut snap, Some(&w1)), QuotaDecision::Allow);
    assert!(!snap.fallback_active);

    // +16% delta -> Warn once at 15%
    let mut w2 = w1.clone();
    w2.windows[0].usage_percent = 46.0;
    w2.windows[0].remaining_fraction = 0.54;
    assert!(matches!(
        evaluate_quota_budget(&policy, &mut snap, Some(&w2)),
        QuotaDecision::Warn { .. }
    ));
    // Subsequent call at same 16% does not spam warn again
    assert_eq!(evaluate_quota_budget(&policy, &mut snap, Some(&w2)), QuotaDecision::Allow);

    // +21% delta -> Hard pause at 20%
    let mut w3 = w1.clone();
    w3.windows[0].usage_percent = 51.0;
    w3.windows[0].remaining_fraction = 0.49;
    assert!(matches!(
        evaluate_quota_budget(&policy, &mut snap, Some(&w3)),
        QuotaDecision::Pause { .. }
    ));

    // Rollover resets baseline cleanly
    let w_reset = make_quota_status(
        vec![QuotaWindow {
            name: "Gemini Pro Weekly Limit".to_string(),
            usage_percent: 5.0,
            remaining_fraction: 0.95,
            resets_at: Some("2026-12-20T00:00:00Z".to_string()),
            time_until_reset_ms: Some(500_000),
            is_exhausted: false,
        }],
        95.0,
    );
    assert_eq!(evaluate_quota_budget(&policy, &mut snap, Some(&w_reset)), QuotaDecision::Allow);
    assert_eq!(snap.baseline_usage_percent, 5.0);

    // Fallback without weekly window (only 5h bucket): pauses at fallback_max_slices_per_cycle (default 8)
    let mut fb_snap = CampaignQuotaSnapshot {
        provider_id: "antigravity".to_string(),
        slices_in_cycle: 8,
        ..Default::default()
    };
    let only_5h = make_quota_status(
        vec![QuotaWindow {
            name: "Gemini Models (Five Hour)".to_string(),
            usage_percent: 25.0,
            remaining_fraction: 0.75,
            resets_at: Some("2026-12-06T14:00:00Z".to_string()),
            time_until_reset_ms: Some(10_000),
            is_exhausted: false,
        }],
        75.0,
    );
    assert!(matches!(
        evaluate_quota_budget(&policy, &mut fb_snap, Some(&only_5h)),
        QuotaDecision::Pause { .. }
    ));
    assert!(fb_snap.fallback_active);

    // fallback_max_slices_per_cycle = 0 disables slice-count cap in fallback mode
    let mut unlimited_policy = policy.clone();
    unlimited_policy.fallback_max_slices_per_cycle = 0;
    assert_eq!(
        evaluate_quota_budget(&unlimited_policy, &mut fb_snap, Some(&only_5h)),
        QuotaDecision::Allow
    );
}

#[test]
fn active_hours_supports_overnight_windows() {
    // 23:00 UTC
    let h23 = 23 * 3600 * 1000;
    // 03:00 UTC
    let h03 = 3 * 3600 * 1000;
    // 14:00 UTC
    let h14 = 14 * 3600 * 1000;
    assert!(is_within_active_hours(h23, Some(22), Some(7), 0));
    assert!(is_within_active_hours(h03, Some(22), Some(7), 0));
    assert!(!is_within_active_hours(h14, Some(22), Some(7), 0));
}

#[test]
fn debate_prompt_is_isolated_and_arbiter_caps_revisions() {
    let focus = make_focus("f1", "Thread UX", 1, 3);
    let prop = sample_proposal("f1", "Add keyboard hint");
    let judge_prompt = build_judge_prompt("skeptic_blast_radius", &focus, &prop, &prop.code_snippets);
    assert!(judge_prompt.contains("You have NO prior conversation context"));
    assert!(judge_prompt.contains("Add keyboard hint"));
    assert!(!judge_prompt.contains("Scout brainstorming monologue"));

    let approve = parse_judge_verdict(
        "product_value",
        r#"```json
        {"verdict":"APPROVE","confidence":0.92,"rationale":"Clear gain","blockingObjections":[],"requiredGuards":[]}
        ```"#,
    )
    .unwrap();
    let revise = parse_judge_verdict(
        "skeptic_blast_radius",
        r#"{"verdict":"REVISE","confidence":0.7,"rationale":"Add edge test","blockingObjections":["Missing edge test"],"requiredGuards":["Keep shortcut scoped"]}"#,
    )
    .unwrap();
    let reject = parse_judge_verdict(
        "skeptic_blast_radius",
        r#"{"verdict":"REJECT","confidence":0.88,"rationale":"Bloat","blockingObjections":["Unneeded"],"requiredGuards":[]}"#,
    )
    .unwrap();

    assert_eq!(arbitrate_debate_round(1, &approve, &approve), "APPROVE");
    assert_eq!(arbitrate_debate_round(1, &approve, &revise), "REVISE");
    assert_eq!(arbitrate_debate_round(2, &approve, &revise), "REJECT");
    assert_eq!(arbitrate_debate_round(1, &approve, &reject), "REJECT");

    let parsed = parse_candidate_proposal(
        r#"{"title":"Improve timeline scroll","focusId":"","problemEvidence":["a.ts:1"],"proposedChange":"Smooth restore","expectedUserValue":"No jump","verificationPlan":"Vitest","tier":"tier2","nonGoals":[],"focusSolid":false}"#,
        "f1",
    )
    .unwrap();
    assert_eq!(parsed.focus_id, "f1");
}

#[test]
fn odd_corpus_miner_reads_open_and_completed_specs() {
    let tmp = std::env::temp_dir().join(format!("kite-odd-miner-{}", Uuid::new_v4()));
    let odd_dir = tmp.join("odd").join("tasks");
    fs::create_dir_all(&odd_dir).unwrap();
    fs::write(
        odd_dir.join("thread-scroll.md"),
        "# Thread Scroll Polish\n\n- [x] **T1**: Done item\n- [ ] **T2**: Fix scroll restore\n",
    )
    .unwrap();
    let focus = make_focus("f1", "Thread", 1, 3);
    let rej = vec![TasteRejection {
        title: "Old rejected idea".to_string(),
        reason: "Bloat".to_string(),
        source: "user".to_string(),
        recorded_at_unix_ms: 1,
    }];
    let corpus = mine_odd_corpus(&tmp, &focus, &rej);
    assert_eq!(corpus.total_odd_files, 1);
    assert_eq!(corpus.open_matching_tasks.len(), 1);
    assert!(corpus.open_matching_tasks[0].contains("T2"));
    assert!(is_proposal_suppressed("  old   rejected IDEA ", &rej));
    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn evidence_gate_rejects_failed_incomplete_and_tier2_fast_only() {
    assert!(validate_evidence_verdict("tier2", "PASS", Some("APPROVE")).is_ok());
    assert!(validate_evidence_verdict("tier1", "FAST_ONLY", Some("APPROVE")).is_ok());
    assert!(validate_evidence_verdict("tier2", "FAST_ONLY", Some("APPROVE")).is_err());
    assert!(validate_evidence_verdict("tier2", "INCOMPLETE", Some("APPROVE")).is_err());
    assert!(validate_evidence_verdict("tier3", "FAILED", Some("APPROVE")).is_err());
    assert!(validate_evidence_verdict("tier2", "PASS", Some("REJECT")).is_err());
}

#[test]
fn campaign_loop_completes_focus_advances_and_produces_ready_slices() {
    let mut store = InMemoryCampaignStore::new();
    let f1 = make_focus("f1", "Thread UX", 1, 1);
    let f2 = make_focus("f2", "Settings Polish", 2, 1);
    let camp = make_campaign(vec![f1, f2]);
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    for _ in 0..4 {
        exec.quotas.lock().unwrap().push_back(Some(make_quota_status(
            vec![QuotaWindow {
                name: "Weekly Limit".to_string(),
                usage_percent: 10.0,
                remaining_fraction: 0.90,
                resets_at: Some("2026-12-13T00:00:00Z".to_string()),
                time_until_reset_ms: Some(100_000),
                is_exhausted: false,
            }],
            90.0,
        )));
    }
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Thread Shortcut Hint")));
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f2", "Settings Keyboard Trap Fix")));

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    let final_c = store.get_campaign(&camp.id).unwrap().unwrap();
    assert_eq!(final_c.status, "completed");
    assert_eq!(final_c.focuses[0].status, "solid");
    assert_eq!(final_c.focuses[1].status, "solid");

    let slices = list_slices_in_conn(&store.conn, Some(&camp.id), Some("ready_for_review")).unwrap();
    assert_eq!(slices.len(), 2);
    assert!(slices[0].evidence.as_ref().unwrap().artifacts.len() == 1);
    let digest = build_digest_in_conn(&store.conn, Some(&camp.id)).unwrap();
    assert_eq!(digest["readyForReviewCount"], 2);
}

#[test]
fn campaign_loop_parks_needs_you_and_continues_then_trips_circuit_breaker() {
    let mut store = InMemoryCampaignStore::new();
    let mut camp = make_campaign(vec![make_focus("f1", "Thread UX", 1, 5)]);
    camp.quota_policy.max_consecutive_failures = 2;
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    // Slice 1: fails all 3 verify attempts -> parks in Needs You, loop continues
    // Slice 2: passes -> resets consecutive_failures = 0!
    // Slices 3 & 4: fail -> trips circuit breaker at 2!
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Flaky Slice 1")));
    for _ in 0..3 {
        exec.verifies.lock().unwrap().push_back(Ok(VerifyOutcome {
            evidence: EvidenceBundle {
                odd_path: None,
                branch_name: None,
                merged_branch: None,
                commit_sha: None,
                diff_stat: None,
                gate_verdict: "FAILED".to_string(),
                tier: "tier2".to_string(),
                verifier_verdict: Some("REJECT".to_string()),
                test_summary: Some("E2E failed".to_string()),
                artifacts: vec![],
            },
            failure_reason: Some("Button clipped at 960x680".to_string()),
            non_blocking_note: None,
            quality_score: Some(40),
            refinement_findings: vec!["Fix button clipping at 960x680".to_string()],
        }));
    }
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Good Slice 2")));
    exec.verifies.lock().unwrap().push_back(Ok(VerifyOutcome {
        evidence: EvidenceBundle {
            odd_path: Some("odd/tasks/good.md".to_string()),
            branch_name: None,
            merged_branch: None,
            commit_sha: Some("deadbeef".to_string()),
            diff_stat: None,
            gate_verdict: "PASS".to_string(),
            tier: "tier2".to_string(),
            verifier_verdict: Some("APPROVE".to_string()),
            test_summary: None,
            artifacts: vec![],
        },
        failure_reason: None,
        non_blocking_note: None,
        quality_score: Some(92),
        refinement_findings: Vec::new(),
    }));

    for name in ["Bad Slice 3", "Bad Slice 4"] {
        exec.scouts
            .lock()
            .unwrap()
            .push_back(Ok(sample_proposal("f1", name)));
        for _ in 0..3 {
            exec.verifies.lock().unwrap().push_back(Err("Compile error".to_string()));
        }
    }

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    let final_c = store.get_campaign(&camp.id).unwrap().unwrap();
    assert_eq!(final_c.status, "paused");
    assert!(final_c
        .pause_reason
        .unwrap_or_default()
        .contains("Circuit breaker"));
    assert_eq!(exec.needs_you.lock().unwrap().len(), 3);
    let ready = list_slices_in_conn(&store.conn, Some(&camp.id), Some("ready_for_review")).unwrap();
    assert_eq!(ready.len(), 1);
    assert_eq!(ready[0].title, "Good Slice 2");
}

#[test]
fn campaign_loop_handles_blind_debate_rejection_and_quota_pause_and_reconcile() {
    let mut store = InMemoryCampaignStore::new();
    let mut camp = make_campaign(vec![make_focus("f1", "Thread UX", 1, 3)]);
    camp.debate_mode = "always".to_string();
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    // 1st quota check: 0% delta -> allow; 2nd check: 22% delta -> pause!
    exec.quotas.lock().unwrap().push_back(Some(make_quota_status(
        vec![QuotaWindow {
            name: "Weekly Cap".to_string(),
            usage_percent: 10.0,
            remaining_fraction: 0.90,
            resets_at: Some("2026-12-13".to_string()),
            time_until_reset_ms: None,
            is_exhausted: false,
        }],
        90.0,
    )));
    exec.quotas.lock().unwrap().push_back(Some(make_quota_status(
        vec![QuotaWindow {
            name: "Weekly Cap".to_string(),
            usage_percent: 32.0,
            remaining_fraction: 0.68,
            resets_at: Some("2026-12-13".to_string()),
            time_until_reset_ms: None,
            is_exhausted: false,
        }],
        68.0,
    )));

    // Slice 1 rejected by blind Judge B -> zero builds run, stored in taste_rejections
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Overengineered Abstraction")));
    exec.judges.lock().unwrap().push_back(Ok(DebateJudgeVerdict {
        judge_role: "product_value".to_string(),
        verdict: "APPROVE".to_string(),
        confidence: 0.8,
        rationale: "Nice".to_string(),
        blocking_objections: vec![],
        required_guards: vec![],
    }));
    exec.judges.lock().unwrap().push_back(Ok(DebateJudgeVerdict {
        judge_role: "skeptic_blast_radius".to_string(),
        verdict: "REJECT".to_string(),
        confidence: 0.95,
        rationale: "Unrequested complexity".to_string(),
        blocking_objections: vec!["Bloat".to_string()],
        required_guards: vec![],
    }));

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    let after = store.get_campaign(&camp.id).unwrap().unwrap();
    assert_eq!(after.status, "paused");
    assert_eq!(after.taste_rejections.len(), 1);
    assert_eq!(after.taste_rejections[0].source, "blind_debate");
    assert_eq!(exec.notifications.lock().unwrap()[0].0, "paused");

    let rejected_slices =
        list_slices_in_conn(&store.conn, Some(&camp.id), Some("debate_rejected")).unwrap();
    assert_eq!(rejected_slices.len(), 1);

    // Reconcile interrupted running campaign on boot
    let mut running = make_campaign(vec![make_focus("f1", "Boot Check", 1, 2)]);
    running.id = "camp-boot".to_string();
    running.status = "running".to_string();
    upsert_campaign_in_conn(&store.conn, &running).unwrap();
    assert_eq!(reconcile_interrupted_campaigns_in_conn(&store.conn).unwrap(), 1);
    let reconciled = get_campaign_in_conn(&store.conn, "camp-boot").unwrap().unwrap();
    assert_eq!(reconciled.status, "paused");
}

#[test]
fn propose_first_parks_approved_debate_without_building_then_resumes_after_user_approval() {
    let mut store = InMemoryCampaignStore::new();
    let mut camp = make_campaign(vec![make_focus("f1", "New Feature Focus", 1, 1)]);
    camp.execution_mode = "propose_first".to_string();
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Add Timeline Filter Pill")));

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    // Must park in awaiting_approval with ZERO build spend
    assert_eq!(*exec.build_call_count.lock().unwrap(), 0);
    assert_eq!(*exec.scout_call_count.lock().unwrap(), 1);
    let paused = store.get_campaign(&camp.id).unwrap().unwrap();
    assert_eq!(paused.status, "paused");
    assert!(paused.pause_reason.unwrap_or_default().contains("approval"));

    let digest = build_digest_in_conn(&store.conn, Some(&camp.id)).unwrap();
    assert_eq!(digest["awaitingApprovalCount"], 1);
    let awaiting = list_slices_in_conn(&store.conn, Some(&camp.id), Some("awaiting_approval")).unwrap();
    assert_eq!(awaiting.len(), 1);
    let slice_id = awaiting[0].id.clone();

    // User approves proposal -> transitions to approved_for_build and completes build without re-scouting
    let approved = approve_proposal_in_conn(&store.conn, &slice_id).unwrap();
    assert_eq!(approved.status, "approved_for_build");

    let mut resumed = store.get_campaign(&camp.id).unwrap().unwrap();
    resumed.status = "running".to_string();
    resumed.pause_reason = None;
    store.save_campaign(&resumed).unwrap();

    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    assert_eq!(*exec.scout_call_count.lock().unwrap(), 1, "must NOT re-scout approved proposal");
    assert_eq!(*exec.build_call_count.lock().unwrap(), 1);
    let completed = store.get_campaign(&camp.id).unwrap().unwrap();
    assert_eq!(completed.status, "completed");
    let ready = list_slices_in_conn(&store.conn, Some(&camp.id), Some("ready_for_review")).unwrap();
    assert_eq!(ready.len(), 1);
    assert_eq!(ready[0].title, "Add Timeline Filter Pill");
}

#[test]
fn focus_execution_mode_override_beats_campaign_default() {
    let mut store = InMemoryCampaignStore::new();
    let mut f_auto = make_focus("f1", "Visual Polish", 1, 1);
    f_auto.execution_mode = Some("autonomous".to_string());
    let mut f_prop = make_focus("f2", "Major Feature", 2, 1);
    f_prop.execution_mode = None;

    let mut camp = make_campaign(vec![f_auto, f_prop]);
    camp.execution_mode = "propose_first".to_string();
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Fix Icon Contrast")));
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f2", "New Command Drawer")));

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    // f1 ran autonomously (1 build), f2 parked in awaiting_approval (0 builds for f2)
    assert_eq!(*exec.build_call_count.lock().unwrap(), 1);
    let ready = list_slices_in_conn(&store.conn, Some(&camp.id), Some("ready_for_review")).unwrap();
    assert_eq!(ready.len(), 1);
    assert_eq!(ready[0].focus_id, "f1");
    let awaiting = list_slices_in_conn(&store.conn, Some(&camp.id), Some("awaiting_approval")).unwrap();
    assert_eq!(awaiting.len(), 1);
    assert_eq!(awaiting[0].focus_id, "f2");
}

#[test]
fn internal_references_inject_clean_room_barrier_into_scout_and_judge_prompts() {
    let mut focus = make_focus("f1", "Dock Polish", 1, 2);
    focus.references = vec![FocusReference {
        label: "Sample Open Source Layout".to_string(),
        url_or_path: "https://example.org/layout-reference".to_string(),
        notes: "Match compact 28px toolbar density".to_string(),
    }];
    let camp = make_campaign(vec![focus.clone()]);
    let corpus = super::debate::OddCorpusSummary::default();

    let scout_prompt = super::debate::build_scout_prompt(&camp, &focus, &corpus);
    assert!(scout_prompt.contains("Sample Open Source Layout"));
    assert!(scout_prompt.contains("https://example.org/layout-reference"));
    assert!(scout_prompt.contains("CLEAN-ROOM RULE"));

    let prop = sample_proposal("f1", "Tighten Dock Toolbar");
    let judge_prompt = build_judge_prompt("skeptic_blast_radius", &focus, &prop, &prop.code_snippets);
    assert!(judge_prompt.contains("Sample Open Source Layout"));
    assert!(judge_prompt.contains("CLEAN-ROOM RULE"));
    assert!(judge_prompt.contains("REJECT if any external reference brand/URL leaks"));
}

#[test]
fn visual_before_after_helper_detects_paired_phase_artifacts() {
    let only_after = vec![EvidenceArtifact {
        kind: "png".to_string(),
        label: "After".to_string(),
        path: "after.png".to_string(),
        viewport: Some("1366x840".to_string()),
        phase: Some("after".to_string()),
    }];
    assert!(!super::runner::has_before_after_visual_pair(&only_after));

    let paired = vec![
        EvidenceArtifact {
            kind: "png".to_string(),
            label: "Before".to_string(),
            path: "before.png".to_string(),
            viewport: Some("1366x840".to_string()),
            phase: Some("before".to_string()),
        },
        EvidenceArtifact {
            kind: "png".to_string(),
            label: "After".to_string(),
            path: "after.png".to_string(),
            viewport: Some("1366x840".to_string()),
            phase: Some("after".to_string()),
        },
    ];
    assert!(super::runner::has_before_after_visual_pair(&paired));
}

struct TempSqliteCampaignStore {
    conn: Connection,
    db_path: PathBuf,
    repo_root: Option<PathBuf>,
}

impl TempSqliteCampaignStore {
    fn new(name: &str, repo_root: Option<PathBuf>) -> Self {
        let db_path = std::env::temp_dir().join(format!(
            "kite_camp_test_{name}_{}.sqlite",
            uuid::Uuid::new_v4().simple()
        ));
        let conn = Connection::open(&db_path).expect("open temp sqlite");
        ensure_schema_on(&conn).expect("init schema");
        Self {
            conn,
            db_path,
            repo_root,
        }
    }
}

impl Drop for TempSqliteCampaignStore {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.db_path);
    }
}

impl CampaignStore for TempSqliteCampaignStore {
    fn get_campaign(&mut self, id: &str) -> Result<Option<EvolutionCampaign>, String> {
        get_campaign_in_conn(&self.conn, id)
    }
    fn save_campaign(&mut self, c: &EvolutionCampaign) -> Result<(), String> {
        upsert_campaign_in_conn(&self.conn, c)
    }
    fn save_slice(&mut self, s: &CampaignSlice) -> Result<(), String> {
        upsert_slice_in_conn(&self.conn, s)
    }
    fn list_slices(&mut self, campaign_id: &str) -> Result<Vec<CampaignSlice>, String> {
        list_slices_in_conn(&self.conn, Some(campaign_id), None)
    }
    fn save_debate(&mut self, d: &DebateRecord) -> Result<(), String> {
        upsert_debate_in_conn(&self.conn, d)
    }
    fn workspace_repo_root(&self, _workspace_id: Option<&str>) -> Option<(PathBuf, PathBuf)> {
        self.repo_root.as_ref().map(|r| (r.clone(), r.clone()))
    }
}

fn init_temp_git_repo(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "kite_camp_git_{name}_{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&dir).expect("create temp git dir");
    let run_git = |args: &[&str]| {
        let out = crate::hidden_exec::hidden_command("git")
            .arg("-C")
            .arg(&dir)
            .args(args)
            .output()
            .expect("run git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run_git(&["init"]);
    run_git(&["config", "user.email", "test@kite.local"]);
    run_git(&["config", "user.name", "Kite Test"]);
    fs::write(dir.join("README.md"), "init\n").expect("write readme");
    run_git(&["add", "README.md"]);
    run_git(&["commit", "-m", "chore: initial commit"]);
    dir
}

#[test]
fn diff_guardrails_blocks_titlebar_and_out_of_scope_and_allows_valid_paths() {
    let forbidden = vec!["src/components/TitleBar.tsx".to_string()];
    let scope = vec!["src/components/views/campaigns".to_string()];

    let ok_files = vec![
        "src/components/views/campaigns/CampaignsView.tsx".to_string(),
        "odd/tasks/autonomous-evolution-campaigns.md".to_string(),
        "src/components/views/campaigns/CampaignsView.test.tsx".to_string(),
    ];
    assert!(super::runner::check_diff_guardrails(&ok_files, &forbidden, &scope).is_ok());

    let titlebar_hit = vec!["src/components/TitleBar.tsx".to_string()];
    assert!(super::runner::check_diff_guardrails(&titlebar_hit, &forbidden, &scope).is_err());

    let out_of_scope = vec!["src/App.tsx".to_string()];
    assert!(
        super::runner::check_diff_guardrails(&out_of_scope, &forbidden, &scope).is_ok(),
        "scope_paths should be soft focus guidance rather than hard-failing valid edits"
    );
}

#[test]
fn accept_slice_with_repo_preserves_worktree_on_collision_and_merges_when_clean() {
    let repo = init_temp_git_repo("accept_merge");
    let store = TempSqliteCampaignStore::new("accept_merge", Some(repo.clone()));
    let camp = make_campaign(vec![make_focus("f1", "Repo Slice", 1, 3)]);
    upsert_campaign_in_conn(&store.conn, &camp).unwrap();

    // Helper to create a committed slice branch + worktree
    let make_slice = |slice_id: &str, branch: &str, file_name: &str, content: &str| {
        let wt_path = crate::chat::subagents::provision_campaign_worktree(&repo, branch, slice_id)
            .expect("provision worktree");
        fs::write(wt_path.join(file_name), content).unwrap();
        assert!(crate::hidden_exec::hidden_command("git")
            .arg("-C")
            .arg(&wt_path)
            .args(["add", file_name])
            .output()
            .unwrap()
            .status
            .success());
        assert!(crate::hidden_exec::hidden_command("git")
            .arg("-C")
            .arg(&wt_path)
            .args(["commit", "-m", &format!("feat: {slice_id}")])
            .output()
            .unwrap()
            .status
            .success());
        let slice = CampaignSlice {
            id: slice_id.to_string(),
            campaign_id: camp.id.clone(),
            focus_id: "f1".to_string(),
            title: format!("Add {file_name} ({slice_id})"),
            summary: format!("Adds {file_name}"),
            status: "ready_for_review".to_string(),
            branch_name: Some(branch.to_string()),
            worktree_path: Some(wt_path.to_string_lossy().to_string()),
            workspace_tx_id: None,
            workspace_backend: None,
            workspace_env: None,
            odd_path: None,
            debate_id: None,
            debate: None,
            evidence: Some(EvidenceBundle {
                odd_path: None,
                branch_name: Some(branch.to_string()),
                merged_branch: None,
                commit_sha: None,
                diff_stat: None,
                gate_verdict: "PASS".to_string(),
                tier: "tier1".to_string(),
                verifier_verdict: Some("APPROVE".to_string()),
                test_summary: None,
                artifacts: Vec::new(),
            }),
            proposal: None,
            required_guards: Vec::new(),
            needs_you_item_id: None,
            needs_you_question: None,
            active_thread_id: None,
            review_note: None,
            refinement_pass: 1,
            max_refinement_passes: 3,
            refinement_history: Vec::new(),
            created_at_unix_ms: now_ms(),
            updated_at_unix_ms: now_ms(),
        };
        upsert_slice_in_conn(&store.conn, &slice).unwrap();
        wt_path
    };

    // (a) Dirty main checkout with default "auto" -> merges cleanly into kite/integration without
    // mutating the dirty main file, and sets merged_branch = Some("kite/integration")
    let wt1 = make_slice(
        "slice-accept01",
        "auto/evolve-repo-slice-accept01",
        "feature.txt",
        "from slice 1\n",
    );
    fs::write(repo.join("feature.txt"), "dirty local\n").unwrap();
    let accepted_integ = accept_slice_with_repo(&store.conn, "slice-accept01", Some(&repo))
        .expect("auto target should merge into kite/integration when main is dirty");
    assert_eq!(accepted_integ.status, "accepted");
    assert_eq!(
        accepted_integ
            .evidence
            .as_ref()
            .and_then(|e| e.merged_branch.as_deref()),
        Some("kite/integration")
    );
    assert_eq!(
        fs::read_to_string(repo.join("feature.txt")).unwrap(),
        "dirty local\n"
    );
    assert!(!wt1.exists(), "slice 1 worktree should be cleaned up");

    // (b) Explicit "current" target on dirty collision -> fails preserving worktree, then merges when clean
    let wt2 = make_slice(
        "slice-accept02",
        "auto/evolve-repo-slice-accept02",
        "feature.txt",
        "from slice 2\n",
    );
    assert!(
        accept_slice_with_repo_target(&store.conn, "slice-accept02", Some(&repo), "current")
            .is_err()
    );
    assert!(wt2.exists(), "worktree must be preserved when current merge fails");

    fs::remove_file(repo.join("feature.txt")).unwrap();
    let accepted_cur =
        accept_slice_with_repo_target(&store.conn, "slice-accept02", Some(&repo), "current")
            .unwrap();
    assert_eq!(accepted_cur.status, "accepted");
    assert_eq!(
        accepted_cur
            .evidence
            .as_ref()
            .and_then(|e| e.merged_branch.as_deref()),
        None
    );
    assert!(repo.join("feature.txt").is_file());
    assert!(!wt2.exists(), "worktree should be cleaned up after current merge");

    // (c) Conflicting slice into kite/integration -> returns Err with conflict path and preserves worktree
    let wt3 = make_slice(
        "slice-accept03",
        "auto/evolve-repo-slice-accept03",
        "feature.txt",
        "conflicting slice 3\n",
    );
    let conflict_err =
        accept_slice_with_repo_target(&store.conn, "slice-accept03", Some(&repo), "integration")
            .expect_err("conflicting slice into kite/integration must fail");
    assert!(
        conflict_err.contains("feature.txt"),
        "expected conflict path in error: {conflict_err}"
    );
    assert!(wt3.exists(), "worktree must be preserved on integration conflict");

    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn save_campaign_preserving_external_pause_never_clobbers_paused_status() {
    let mut store = TempSqliteCampaignStore::new("ext_pause", None);
    let mut camp = make_campaign(vec![make_focus("f1", "Focus", 1, 2)]);
    camp.status = "paused".to_string();
    camp.pause_reason = Some("Paused by user".to_string());
    store.save_campaign(&camp).unwrap();

    // Simulate an in-flight stage trying to save `status = "running"`
    let mut stale_in_flight = camp.clone();
    stale_in_flight.status = "running".to_string();
    stale_in_flight.current_stage = "scout".to_string();
    let saved = super::runner::save_campaign_preserving_external_pause(
        &mut store,
        &mut stale_in_flight,
    )
    .unwrap();
    assert!(!saved);

    let persisted = store.get_campaign(&camp.id).unwrap().unwrap();
    assert_eq!(persisted.status, "paused");
    assert_eq!(persisted.pause_reason.as_deref(), Some("Paused by user"));
}

#[test]
fn reconcile_interrupted_campaigns_recovers_orphaned_inflight_slices() {
    let store = TempSqliteCampaignStore::new("reconcile_slices", None);
    let mut camp = make_campaign(vec![make_focus("f1", "Focus", 1, 2)]);
    camp.status = "running".to_string();
    camp.current_stage = "odd_and_build".to_string();
    camp.current_slice_id = Some("slice-orphan".to_string());
    upsert_campaign_in_conn(&store.conn, &camp).unwrap();

    let slice = CampaignSlice {
        id: "slice-orphan".to_string(),
        campaign_id: camp.id.clone(),
        focus_id: "f1".to_string(),
        title: "Orphaned Build".to_string(),
        summary: String::new(),
        status: "building".to_string(),
        branch_name: None,
        worktree_path: None,
        workspace_tx_id: None,
        workspace_backend: None,
        workspace_env: None,
        odd_path: None,
        debate_id: None,
        debate: None,
        evidence: None,
        proposal: None,
        required_guards: Vec::new(),
        needs_you_item_id: None,
        needs_you_question: None,
        active_thread_id: Some("thread-dead".to_string()),
        review_note: None,
        refinement_pass: 1,
        max_refinement_passes: 3,
        refinement_history: Vec::new(),
        created_at_unix_ms: now_ms(),
        updated_at_unix_ms: now_ms(),
    };
    upsert_slice_in_conn(&store.conn, &slice).unwrap();

    let count = reconcile_interrupted_campaigns_in_conn(&store.conn).unwrap();
    assert_eq!(count, 1);

    let updated_camp = get_campaign_in_conn(&store.conn, &camp.id).unwrap().unwrap();
    assert_eq!(updated_camp.status, "paused");
    assert_eq!(updated_camp.current_stage, "idle");
    assert!(updated_camp.current_slice_id.is_none());

    let updated_slice = get_slice_in_conn(&store.conn, "slice-orphan").unwrap().unwrap();
    assert_eq!(updated_slice.status, "needs_you");
    assert!(updated_slice.active_thread_id.is_none());
    assert!(updated_slice
        .needs_you_question
        .as_deref()
        .unwrap_or("")
        .contains("Interrupted by app restart during building"));
}

#[test]
fn round1_revise_invokes_run_scout_revise_before_round2_rejudge() {
    struct ReviseExecutor {
        revise_calls: Mutex<u32>,
        judge_calls: Mutex<u32>,
    }
    impl StageExecutor for ReviseExecutor {
        fn fetch_quota(&self, _provider_id: &str) -> Option<ProviderQuotaStatus> {
            Some(make_quota_status(vec![], 90.0))
        }
        fn run_scout(
            &self,
            _c: &EvolutionCampaign,
            focus: &FocusCharter,
            _ws: Option<&Path>,
        ) -> Result<CandidateProposal, String> {
            Ok(sample_proposal(&focus.id, "Initial Proposal"))
        }
        fn run_scout_revise(
            &self,
            _c: &EvolutionCampaign,
            _focus: &FocusCharter,
            previous: &CandidateProposal,
            _objections: &[String],
            _guards: &[String],
            _ws: Option<&Path>,
        ) -> Result<CandidateProposal, String> {
            *self.revise_calls.lock().unwrap() += 1;
            let mut revised = previous.clone();
            revised.title = "Revised Proposal".to_string();
            Ok(revised)
        }
        fn run_judge(
            &self,
            _c: &EvolutionCampaign,
            role: &str,
            _focus: &FocusCharter,
            proposal: &CandidateProposal,
        ) -> Result<DebateJudgeVerdict, String> {
            let mut cnt = self.judge_calls.lock().unwrap();
            *cnt += 1;
            if proposal.title == "Initial Proposal" && role == "skeptic_blast_radius" {
                Ok(DebateJudgeVerdict {
                    judge_role: role.to_string(),
                    verdict: "REVISE".to_string(),
                    confidence: 0.7,
                    rationale: "Needs tighter scope".to_string(),
                    blocking_objections: vec!["Add unit test guard".to_string()],
                    required_guards: vec!["unit test".to_string()],
                })
            } else {
                Ok(DebateJudgeVerdict {
                    judge_role: role.to_string(),
                    verdict: "APPROVE".to_string(),
                    confidence: 0.9,
                    rationale: "Revised scope looks solid".to_string(),
                    blocking_objections: vec![],
                    required_guards: vec![],
                })
            }
        }
        fn run_build(
            &self,
            _c: &EvolutionCampaign,
            _f: &FocusCharter,
            _s: &CampaignSlice,
            _p: &CandidateProposal,
            _g: &[String],
            _fb: Option<&str>,
            _r: u32,
            _wt: Option<&Path>,
        ) -> Result<BuildOutcome, String> {
            Ok(BuildOutcome {
                odd_path: None,
                commit_sha: Some("abc".to_string()),
                diff_stat: None,
                summary: "Built".to_string(),
                needs_you_question: None,
            })
        }
        fn run_verify_and_evidence(
            &self,
            _c: &EvolutionCampaign,
            _f: &FocusCharter,
            _s: &CampaignSlice,
            p: &CandidateProposal,
            _b: &BuildOutcome,
            _wt: Option<&Path>,
        ) -> Result<VerifyOutcome, String> {
            Ok(VerifyOutcome {
                evidence: EvidenceBundle {
                    odd_path: None,
                    branch_name: None,
                    merged_branch: None,
                    commit_sha: Some("abc".to_string()),
                    diff_stat: None,
                    gate_verdict: "PASS".to_string(),
                    tier: p.tier.clone(),
                    verifier_verdict: Some("APPROVE".to_string()),
                    test_summary: None,
                    artifacts: vec![],
                },
                failure_reason: None,
                non_blocking_note: None,
                quality_score: Some(90),
                refinement_findings: Vec::new(),
            })
        }
        fn notify_quota(&self, _: &str, _: &str, _: &str, _: &str, _: f64, _: f64, _: Option<&str>) {}
        fn park_needs_you(&self, _: &EvolutionCampaign, _: &CampaignSlice, _: &str) -> Result<String, String> {
            Ok(String::new())
        }
        fn on_state_changed(&self, _: &str) {}
    }

    let mut store = TempSqliteCampaignStore::new("revise_round", None);
    let mut camp = make_campaign(vec![make_focus("f1", "Focus", 1, 1)]);
    camp.execution_mode = "propose_first".to_string();
    camp.debate_mode = "always".to_string();
    store.save_campaign(&camp).unwrap();

    let exec = ReviseExecutor {
        revise_calls: Mutex::new(0),
        judge_calls: Mutex::new(0),
    };
    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    assert_eq!(*exec.revise_calls.lock().unwrap(), 1);
    assert_eq!(*exec.judge_calls.lock().unwrap(), 4);
    let slices = store.list_slices(&camp.id).unwrap();
    assert_eq!(slices[0].title, "Revised Proposal");
    assert_eq!(slices[0].status, "awaiting_approval");
}

#[test]
fn dry_run_mode_halts_cleanly_after_blind_debate_with_zero_builds() {
    let mut store = TempSqliteCampaignStore::new("dry_run", None);
    let mut camp = make_campaign(vec![make_focus("f1", "Focus", 1, 3)]);
    camp.execution_mode = "autonomous".to_string();
    camp.dry_run = true;
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Dry Run Candidate")));

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    assert_eq!(*exec.build_call_count.lock().unwrap(), 0);
    let final_camp = store.get_campaign(&camp.id).unwrap().unwrap();
    assert_eq!(final_camp.status, "completed");
    let slices = store.list_slices(&camp.id).unwrap();
    assert_eq!(slices.len(), 1);
    assert_eq!(slices[0].status, "awaiting_approval");
}

#[test]
fn media_resolver_serves_valid_evidence_and_rejects_traversal() {
    let repo = std::env::temp_dir().join(format!(
        "kite_media_test_{}",
        uuid::Uuid::new_v4().simple()
    ));
    let ev_dir = repo.join(".kite").join("campaigns").join("camp-1").join("slices").join("slice-m1").join("evidence");
    fs::create_dir_all(&ev_dir).unwrap();
    let img_path = ev_dir.join("after-1366x840.png");
    fs::write(&img_path, b"PNGDATA").unwrap();
    let outside_path = repo.join("secret.txt");
    fs::write(&outside_path, b"SECRET").unwrap();

    let store = TempSqliteCampaignStore::new("media_jail", Some(repo.clone()));
    let slice = CampaignSlice {
        id: "slice-m1".to_string(),
        campaign_id: "camp-1".to_string(),
        focus_id: "f1".to_string(),
        title: "Media Test".to_string(),
        summary: String::new(),
        status: "ready_for_review".to_string(),
        branch_name: None,
        worktree_path: None,
        workspace_tx_id: None,
        workspace_backend: None,
        workspace_env: None,
        odd_path: None,
        debate_id: None,
        debate: None,
        evidence: Some(EvidenceBundle {
            odd_path: None,
            branch_name: None,
            merged_branch: None,
            commit_sha: None,
            diff_stat: None,
            gate_verdict: "PASS".to_string(),
            tier: "tier2".to_string(),
            verifier_verdict: Some("APPROVE".to_string()),
            test_summary: None,
            artifacts: vec![
                EvidenceArtifact {
                    kind: "png".to_string(),
                    label: "After".to_string(),
                    path: ".kite/campaigns/camp-1/slices/slice-m1/evidence/after-1366x840.png".to_string(),
                    viewport: Some("1366x840".to_string()),
                    phase: Some("after".to_string()),
                },
                EvidenceArtifact {
                    kind: "log".to_string(),
                    label: "Traversal".to_string(),
                    path: ".kite/campaigns/camp-1/slices/slice-m1/evidence/../../../../../secret.txt".to_string(),
                    viewport: None,
                    phase: None,
                },
                EvidenceArtifact {
                    kind: "log".to_string(),
                    label: "Outside".to_string(),
                    path: outside_path.to_string_lossy().to_string(),
                    viewport: None,
                    phase: None,
                },
            ],
        }),
        proposal: None,
        required_guards: Vec::new(),
        needs_you_item_id: None,
        needs_you_question: None,
        active_thread_id: None,
        review_note: None,
        refinement_pass: 1,
        max_refinement_passes: 3,
        refinement_history: Vec::new(),
        created_at_unix_ms: now_ms(),
        updated_at_unix_ms: now_ms(),
    };
    upsert_slice_in_conn(&store.conn, &slice).unwrap();

    let (resolved, mime) = super::media::resolve_campaign_evidence_path_in_conn(
        &store.conn,
        "slice-m1",
        0,
        Some(&repo),
        None,
    )
    .unwrap();
    assert_eq!(mime, "image/png");
    assert_eq!(resolved, fs::canonicalize(&img_path).unwrap());

    assert!(super::media::resolve_campaign_evidence_path_in_conn(
        &store.conn,
        "slice-m1",
        1,
        Some(&repo),
        None,
    )
    .is_err());
    assert!(super::media::resolve_campaign_evidence_path_in_conn(
        &store.conn,
        "slice-m1",
        2,
        Some(&repo),
        None,
    )
    .is_err());

    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn load_verified_evidence_snippets_reads_real_lines_and_rejects_traversal() {
    let repo = std::env::temp_dir().join(format!(
        "kite_snippets_test_{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(repo.join("src")).unwrap();
    fs::write(
        repo.join("src").join("demo.rs"),
        "line1\nline2\nfn target() {}\nline4\n",
    )
    .unwrap();

    let out = super::debate::load_verified_evidence_snippets(
        &repo,
        &[
            "src/demo.rs:3 - target function".to_string(),
            "../outside.txt:1".to_string(),
        ],
    );
    assert!(out.contains("fn target() {}"));
    assert!(!out.contains("outside.txt"));

    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn extract_odd_taste_profile_parses_dislikes_preferences_and_open_tasks_bounded() {
    let repo = std::env::temp_dir().join(format!(
        "kite_taste_test_{}",
        uuid::Uuid::new_v4().simple()
    ));
    let odd_dir = repo.join("odd").join("tasks");
    fs::create_dir_all(&odd_dir).unwrap();

    let long_quote = "No me gustó este diseño porque tiene demasiados botones innecesarios y ruido visual que confunde al usuario cuando intenta revisar el estado del agente en la barra lateral izquierda y derecha.";
    fs::write(
        odd_dir.join("thread-polish.md"),
        format!(
            "# Thread Polish\n\n\
            ## Tasks\n\
            - [ ] Finish inline composer focus\n\
            - [x] Done task\n\n\
            ## Log\n\
            > [!NOTE] Template callout should be ignored even if it says evitar\n\
            > \"{long_quote}\"\n\
            > \"Me gustó más la versión compacta siguiendo mi línea limpia.\"\n\
            ```md\n\
            > \"no me gustó inside code fence must be ignored\"\n\
            ```\n"
        ),
    )
    .unwrap();

    let profile = super::debate::extract_odd_taste_profile(&repo, &[]);
    assert_eq!(profile.open_tasks.len(), 1);
    assert!(profile.open_tasks[0].contains("Finish inline composer focus"));
    assert_eq!(profile.dislike_signals.len(), 1);
    assert!(profile.dislike_signals[0].starts_with("[thread-polish.md] "));
    assert!(profile.dislike_signals[0].chars().count() <= 180);
    assert!(!profile
        .dislike_signals
        .iter()
        .any(|s| s.contains("code fence") || s.contains("Template callout")));
    assert_eq!(profile.preference_signals.len(), 1);
    assert!(profile.preference_signals[0].contains("Me gustó más"));

    let focus = make_focus("f1", "Thread Polish", 1, 2);
    let corpus = mine_odd_corpus(&repo, &focus, &[]);
    assert_eq!(corpus.user_dislike_signals.len(), 1);
    assert_eq!(corpus.user_preference_signals.len(), 1);

    let camp = make_campaign(vec![focus.clone()]);
    let scout_prompt = super::debate::build_scout_prompt(&camp, &focus, &corpus);
    assert!(scout_prompt.contains("User Dislike / Rejection Signals from ODDs"));
    assert!(scout_prompt.contains("User Preference / Product Direction Signals from ODDs"));
    assert!(scout_prompt.contains("thread-polish.md"));

    let prop = CandidateProposal {
        title: "Compact inline composer".to_string(),
        focus_id: focus.id.clone(),
        problem_evidence: vec!["src/components/views/chat/Composer.tsx:10".to_string()],
        proposed_change: "Streamline focus".to_string(),
        expected_user_value: "Faster keyboard flow".to_string(),
        verification_plan: "Vitest".to_string(),
        tier: "tier2".to_string(),
        non_goals: vec![],
        focus_solid: false,
        code_snippets: String::new(),
    };
    let judge_a = super::debate::build_judge_a_prompt(&focus, &prop, &corpus, "fn demo() {}");
    assert!(judge_a.contains("User Dislike / Rejection Signals from ODDs"));
    assert!(judge_a.contains("User Preference / Product Direction Signals from ODDs"));

    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn campaign_scout_and_judge_prompts_enforce_builder_proposal_language() {
    let focus = make_focus("focus-lang", "Language Focus", 1, 2);
    let camp = make_campaign(vec![focus.clone()]);
    let corpus = super::debate::OddCorpusSummary::default();
    let prop = sample_proposal("focus-lang", "Propuesta de prueba");

    let expected_lang = crate::agent_mind::memory::resolve_builder_proposal_language();
    let scout = super::debate::build_scout_prompt(&camp, &focus, &corpus);
    assert!(scout.contains(&format!("in {expected_lang}")));

    let revise = super::debate::build_scout_revise_prompt(
        &camp,
        &focus,
        &prop,
        &["obj".to_string()],
        &["guard".to_string()],
    );
    assert!(revise.contains(&format!("in {expected_lang}")));

    let judge = super::debate::build_judge_prompt("skeptic", &focus, &prop, "fn demo() {}");
    assert!(judge.contains(&format!("in {expected_lang}")));
}

#[test]
fn zero_config_save_campaign_synthesizes_focus_and_defaults() {
    let store = TempSqliteCampaignStore::new("zero_config_save", None);
    let saved = save_campaign_in_conn(
        &store.conn,
        &json!({
            "goal": "Polish campaign flows and remove friction",
            "executionMode": "propose_first"
        }),
    )
    .unwrap();
    assert!(!saved.id.is_empty());
    assert!(!saved.agent_id.is_empty());
    assert_eq!(saved.debate_mode, "adaptive");
    assert!(!saved.require_visual_pair);
    assert_eq!(saved.quota_policy.fallback_max_slices_per_cycle, 8);
    assert_eq!(saved.focuses.len(), 1);
    assert!(saved.focuses[0].scope_paths.is_empty());
    assert!(saved.focuses[0]
        .forbidden_zones
        .iter()
        .any(|z| z.contains("TitleBar.tsx")));
}

#[test]
fn adaptive_blind_debate_skips_tier1_tier2_and_open_odd_tier3() {
    let mut camp = make_campaign(vec![make_focus("f1", "Focus", 1, 2)]);
    let mut prop = sample_proposal("f1", "Small UX Polish");

    camp.debate_mode = "adaptive".to_string();
    prop.tier = "tier2".to_string();
    assert!(!super::runner::should_run_blind_debate(&camp, &prop, false));

    prop.tier = "tier3".to_string();
    assert!(super::runner::should_run_blind_debate(&camp, &prop, false));
    assert!(!super::runner::should_run_blind_debate(&camp, &prop, true));

    camp.debate_mode = "always".to_string();
    prop.tier = "tier1".to_string();
    assert!(super::runner::should_run_blind_debate(&camp, &prop, true));

    camp.debate_mode = "skip".to_string();
    prop.tier = "tier3".to_string();
    assert!(!super::runner::should_run_blind_debate(&camp, &prop, false));
}

#[test]
fn upsert_remove_focus_and_roadmap_draft_and_launch_approval() {
    let tmp = std::env::temp_dir().join(format!("kite_camp_roadmap_{}", Uuid::new_v4().simple()));
    let odd_dir = tmp.join("odd");
    let tasks_dir = odd_dir.join("tasks");
    fs::create_dir_all(&tasks_dir).unwrap();
    fs::write(
        odd_dir.join("ROADMAP.md"),
        "# Roadmap\n\n## Active Focus\n- `core-ux`\n\n## Modules\n\n### Core UX (`core-ux`)\n- Status: active\n- Priority: P1\n- Definition of Done: Smooth zero-config UX.\n- Next Milestone: Ship 1-step creator.\n",
    )
    .unwrap();

    let store = TempSqliteCampaignStore::new("roadmap_draft", Some(tmp.clone()));
    let drafted = draft_campaign_from_roadmap_in_conn(
        &store.conn,
        &json!({ "moduleSlug": "core-ux" }),
        Some(&tmp),
    )
    .unwrap();
    assert_eq!(drafted.focuses.len(), 1);
    assert_eq!(drafted.focuses[0].title, "Core UX");
    assert_eq!(drafted.debate_mode, "adaptive");

    let updated = upsert_focus_in_conn(
        &store.conn,
        &drafted.id,
        &json!({
            "title": "Secondary Focus",
            "goal": "Extra focus"
        }),
    )
    .unwrap();
    assert_eq!(updated.focuses.len(), 2);

    let second_id = updated.focuses[1].id.clone();
    let after_rm = remove_focus_in_conn(&store.conn, &drafted.id, &second_id).unwrap();
    assert_eq!(after_rm.focuses.len(), 1);

    let items_root = tmp.join("agents_items");
    let (_, work_item) = request_campaign_launch_approval_in_conn(
        &store.conn,
        &drafted.id,
        None,
        Some("Ready for review"),
        Some(&items_root),
    )
    .unwrap();
    assert_eq!(
        work_item.get("gateKind").and_then(Value::as_str),
        Some("campaign_launch_approval")
    );
    assert_eq!(
        work_item.get("linkedCampaignId").and_then(Value::as_str),
        Some(drafted.id.as_str())
    );

    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn global_db_commands_zero_config_save_draft_and_request_launch_do_not_deadlock() {
    let saved = save_agent_campaign(Some(json!({
        "goal": "Deadlock regression zero-config campaign"
    })))
    .expect("save_agent_campaign with omitted agentId must not deadlock");
    let cid = saved["campaign"]["id"]
        .as_str()
        .expect("saved campaign id")
        .to_string();

    let launch_res = request_campaign_launch(Some(json!({
        "campaignId": cid,
        "agentId": "test-deadlock-campaign-agent",
        "message": "Verify no db_connection lock re-entrancy"
    })))
    .expect("request_campaign_launch must drop db_connection before agent_items/notifications");
    assert_eq!(
        launch_res["workItem"]["gateKind"].as_str(),
        Some("campaign_launch_approval")
    );
    assert_eq!(
        launch_res["workItem"]["linkedCampaignId"].as_str(),
        Some(cid.as_str())
    );

    let accept_all = accept_all_ready_campaign_slices(Some(json!({
        "campaignId": cid
    })))
    .expect("accept_all_ready_campaign_slices must succeed without deadlock");
    assert_eq!(accept_all["acceptedCount"].as_u64(), Some(0));

    let _ = delete_agent_campaign(Some(json!({ "campaignId": cid })));
    let _ = fs::remove_dir_all(crate::agent_mind::agents_root().join("test-deadlock-campaign-agent"));
}

#[test]
fn save_campaign_clamps_max_refinement_passes_and_defaults_to_three() {
    let store = InMemoryCampaignStore::new();
    let defaulted = save_campaign_in_conn(
        &store.conn,
        &json!({ "name": "Default Passes", "agentId": "agent-evo" }),
    )
    .unwrap();
    assert_eq!(defaulted.max_refinement_passes, 3);

    let clamped_low = save_campaign_in_conn(
        &store.conn,
        &json!({ "name": "Low Passes", "agentId": "agent-evo", "maxRefinementPasses": 0 }),
    )
    .unwrap();
    assert_eq!(clamped_low.max_refinement_passes, 1);

    let clamped_high = save_campaign_in_conn(
        &store.conn,
        &json!({ "name": "High Passes", "agentId": "agent-evo", "maxRefinementPasses": 99 }),
    )
    .unwrap();
    assert_eq!(clamped_high.max_refinement_passes, 5);
}

#[test]
fn multi_pass_refinement_converges_from_refine_to_approve_and_persists_history() {
    let mut store = TempSqliteCampaignStore::new("refine_converge", None);
    let mut camp = make_campaign(vec![make_focus("f1", "Focus", 1, 1)]);
    camp.max_refinement_passes = 3;
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Polish Card Layout")));
    exec.verifies.lock().unwrap().push_back(Ok(VerifyOutcome {
        evidence: EvidenceBundle {
            odd_path: Some("odd/tasks/polish.md".to_string()),
            branch_name: None,
            merged_branch: None,
            commit_sha: Some("sha-pass-1".to_string()),
            diff_stat: None,
            gate_verdict: "PASS".to_string(),
            tier: "tier2".to_string(),
            verifier_verdict: Some("REFINE".to_string()),
            test_summary: Some("Gate passed; needs spacing polish".to_string()),
            artifacts: vec![],
        },
        failure_reason: None,
        non_blocking_note: None,
        quality_score: Some(74),
        refinement_findings: vec!["Align card header padding to 8px grid".to_string()],
    }));
    exec.verifies.lock().unwrap().push_back(Ok(VerifyOutcome {
        evidence: EvidenceBundle {
            odd_path: Some("odd/tasks/polish.md".to_string()),
            branch_name: None,
            merged_branch: None,
            commit_sha: Some("sha-pass-2".to_string()),
            diff_stat: None,
            gate_verdict: "PASS".to_string(),
            tier: "tier2".to_string(),
            verifier_verdict: Some("APPROVE".to_string()),
            test_summary: Some("All checks and polish verified".to_string()),
            artifacts: vec![],
        },
        failure_reason: None,
        non_blocking_note: None,
        quality_score: Some(93),
        refinement_findings: Vec::new(),
    }));

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    assert_eq!(*exec.build_call_count.lock().unwrap(), 2);
    let feedbacks = exec.fix_feedbacks.lock().unwrap();
    assert!(feedbacks[0].is_none());
    let pass2_fb = feedbacks[1].as_deref().expect("pass 2 feedback");
    assert!(pass2_fb.contains("Iterative Refinement Pass 2/3"));
    assert!(pass2_fb.contains("74/100"));
    assert!(pass2_fb.contains("Align card header padding to 8px grid"));

    let reloaded = list_slices_in_conn(&store.conn, Some(&camp.id), None).unwrap();
    assert_eq!(reloaded.len(), 1);
    let s = &reloaded[0];
    assert_eq!(s.status, "ready_for_review");
    assert_eq!(s.refinement_pass, 2);
    assert_eq!(s.max_refinement_passes, 3);
    assert_eq!(s.refinement_history.len(), 2);
    assert_eq!(s.refinement_history[0].pass, 1);
    assert_eq!(s.refinement_history[0].verdict, "REFINE");
    assert_eq!(s.refinement_history[0].quality_score, Some(74));
    assert_eq!(s.refinement_history[1].pass, 2);
    assert_eq!(s.refinement_history[1].verdict, "APPROVE");
    assert_eq!(s.refinement_history[1].quality_score, Some(93));
}

#[test]
fn multi_pass_refinement_max_pass_with_passing_gate_settles_ready_for_review() {
    let mut store = TempSqliteCampaignStore::new("refine_max_pass", None);
    let mut camp = make_campaign(vec![make_focus("f1", "Focus", 1, 1)]);
    camp.max_refinement_passes = 2;
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Max Pass Slice")));
    for (pass, score, note) in [
        (1, 72, "Tighten empty-state copy"),
        (2, 84, "Minor tooltip phrasing nit"),
    ] {
        exec.verifies.lock().unwrap().push_back(Ok(VerifyOutcome {
            evidence: EvidenceBundle {
                odd_path: Some("odd/tasks/max.md".to_string()),
                branch_name: None,
                merged_branch: None,
                commit_sha: Some(format!("sha-{pass}")),
                diff_stat: None,
                gate_verdict: "PASS".to_string(),
                tier: "tier2".to_string(),
                verifier_verdict: Some("REFINE".to_string()),
                test_summary: Some("Gate passed".to_string()),
                artifacts: vec![],
            },
            failure_reason: None,
            non_blocking_note: None,
            quality_score: Some(score),
            refinement_findings: vec![note.to_string()],
        }));
    }

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    assert_eq!(*exec.build_call_count.lock().unwrap(), 2);
    let slices = store.list_slices(&camp.id).unwrap();
    assert_eq!(slices.len(), 1);
    assert_eq!(slices[0].status, "ready_for_review");
    assert_eq!(slices[0].refinement_history.len(), 2);
    let review_note = slices[0].review_note.as_deref().unwrap_or("");
    assert!(review_note.contains("Minor tooltip phrasing nit"));
}

#[test]
fn multi_pass_refinement_quota_pause_mid_refinement_preserves_checkpoint() {
    let mut store = TempSqliteCampaignStore::new("refine_quota_pause", None);
    let mut camp = make_campaign(vec![make_focus("f1", "Focus", 1, 1)]);
    camp.max_refinement_passes = 3;
    camp.quota_policy.weekly_pause_percent = 20.0;
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    // 1st quota check (loop start): 95% rem (delta 0%)
    // 2nd quota check (pre-build): 90% rem (delta 5%)
    // 3rd quota check (before pass 2): 70% rem (delta 25% >= 20% pause!)
    for rem in [95.0, 90.0, 70.0] {
        exec.quotas.lock().unwrap().push_back(Some(make_quota_status(
            vec![QuotaWindow {
                name: "Weekly".to_string(),
                usage_percent: 100.0 - rem,
                remaining_fraction: rem / 100.0,
                resets_at: Some("2026-12-17T00:00:00Z".to_string()),
                time_until_reset_ms: None,
                is_exhausted: false,
            }],
            rem,
        )));
    }
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Quota Paused Refinement")));
    exec.verifies.lock().unwrap().push_back(Ok(VerifyOutcome {
        evidence: EvidenceBundle {
            odd_path: Some("odd/tasks/qp.md".to_string()),
            branch_name: None,
            merged_branch: None,
            commit_sha: Some("sha-1".to_string()),
            diff_stat: None,
            gate_verdict: "PASS".to_string(),
            tier: "tier2".to_string(),
            verifier_verdict: Some("REFINE".to_string()),
            test_summary: Some("Gate passed".to_string()),
            artifacts: vec![],
        },
        failure_reason: None,
        non_blocking_note: None,
        quality_score: Some(78),
        refinement_findings: vec!["Add extra unit test".to_string()],
    }));

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    assert_eq!(*exec.build_call_count.lock().unwrap(), 1);
    let final_camp = store.get_campaign(&camp.id).unwrap().unwrap();
    assert_eq!(final_camp.status, "paused");
    assert_eq!(final_camp.current_stage, "idle");

    let slices = store.list_slices(&camp.id).unwrap();
    assert_eq!(slices.len(), 1);
    assert_eq!(slices[0].status, "refining");
    assert_eq!(slices[0].refinement_pass, 2);
    assert_eq!(slices[0].refinement_history.len(), 1);
    assert!(slices[0].needs_you_item_id.is_none());
}

#[test]
fn extract_json_payload_handles_embedded_fences_prose_braces_trailing_commas_and_large_payload() {
    use super::debate::{build_scout_revise_prompt, extract_json_payload};

    // 1. Bare JSON with triple-backtick code fences inside string values
    let bare_with_fences = r#"{
      "title": "Harden preview cache",
      "focusId": "f1",
      "problemEvidence": ["src/a.rs:10 - missing hash check"],
      "proposedChange": "Wrap check:\n```rust\nfn check() { let x = { 1 }; }\n```",
      "expectedUserValue": "No stale previews",
      "verificationPlan": "cargo test",
      "tier": "tier1",
      "nonGoals": [],
      "focusSolid": false,
      "codeSnippets": "```rs\nlet a = 1;\n```"
    }"#;
    let parsed_bare = parse_candidate_proposal(bare_with_fences, "f1").unwrap();
    assert_eq!(parsed_bare.title, "Harden preview cache");
    assert!(parsed_bare.proposed_change.contains("```rust"));

    // 2. Outer ```json fence with inner ```ts fence inside a string value
    let fenced_with_inner_fence = concat!(
        "Here is my analysis of src/{a,b}.rs and {\"note\":\"ignore\"}:\n\n",
        "```rust\nfn unrelated() { println!(\"hi\"); }\n```\n\n",
        "```json\n",
        "{\n",
        "  \"title\": \"Guard epoch race\",\n",
        "  \"focusId\": \"f1\",\n",
        "  \"problemEvidence\": [\"src/hook.ts:90 - missing epoch\"],\n",
        "  \"proposedChange\": \"Use ```ts\\nconst ok = { a: 1 };\\n```\",\n",
        "  \"expectedUserValue\": \"Fresh cache after refresh\",\n",
        "  \"verificationPlan\": \"vitest\",\n",
        "  \"tier\": \"tier2\",\n",
        "  \"nonGoals\": [\"No CSS changes\",],\n",
        "  \"focusSolid\": false,\n",
        "}\n",
        "```\n",
        "Done! {trailing}"
    );
    let parsed_fenced = parse_candidate_proposal(fenced_with_inner_fence, "f1").unwrap();
    assert_eq!(parsed_fenced.title, "Guard epoch race");
    assert_eq!(parsed_fenced.non_goals, vec!["No CSS changes".to_string()]);
    assert!(extract_json_payload(fenced_with_inner_fence).contains("Guard epoch race"));

    // 3. Large >14KB payload containing JSX `{true}` inside strings
    let padding = "x".repeat(14_000);
    let large_json = serde_json::json!({
        "title": "Large proposal with JSX",
        "focusId": "f1",
        "problemEvidence": [
            format!("src/Card.tsx:123 - <WireframePreview imageFailed={{true}} /> {padding}")
        ],
        "proposedChange": "Pass enabled: !imageFailed",
        "expectedUserValue": "Avoid duplicate IPC calls",
        "verificationPlan": "vitest",
        "tier": "tier2",
        "nonGoals": [],
        "focusSolid": false
    })
    .to_string();
    assert!(large_json.len() > 14_000);
    let parsed_large = parse_candidate_proposal(&large_json, "f1").unwrap();
    assert_eq!(parsed_large.title, "Large proposal with JSX");

    // 4. Scout revise prompt explicitly includes the JSON schema keys
    let focus = make_focus("f1", "Gallery", 1, 1);
    let camp = make_campaign(vec![focus.clone()]);
    let revise_prompt = build_scout_revise_prompt(
        &camp,
        &focus,
        &parsed_bare,
        &["Narrow scope".to_string()],
        &["Keep TitleBar untouched".to_string()],
    );
    assert!(revise_prompt.contains("\"focusId\":\"f1\""));
    assert!(revise_prompt.contains("\"problemEvidence\""));
    assert!(revise_prompt.contains("\"proposedChange\""));
    assert!(revise_prompt.contains("\"focusSolid\""));
}

#[test]
fn stage_parsers_normalize_snake_case_nulls_objects_floats_and_verdict_synonyms() {
    use super::runner::{parse_build_outcome, parse_verify_response};

    // focusSolid=true with omitted/null fields
    let solid = parse_candidate_proposal(
        r#"{"focus_solid": true, "title": null, "proposed_change": null}"#,
        "focus-1",
    )
    .unwrap();
    assert!(solid.focus_solid);
    assert_eq!(solid.focus_id, "focus-1");

    // snake_case proposal with object problem_evidence, array code_snippets, and tier alias
    let snake_prop = parse_candidate_proposal(
        r#"{
            "title": "Validate remote SHA-256",
            "focus_id": null,
            "problem_evidence": [
                {"path": "preview_images.rs", "line": 396, "fact": "skips expected_sha256"}
            ],
            "proposed_change": "Check sha256_hex(&bytes) before writing cache.",
            "expected_user_value": "Prevents cache poisoning",
            "verification_plan": "cargo test -p kite-templates",
            "tier": "Tier 1",
            "non_goals": "Do not change IPC signature",
            "focus_solid": "false",
            "code_snippets": ["line 1", "line 2"]
        }"#,
        "focus-default",
    )
    .unwrap();
    assert_eq!(snake_prop.focus_id, "focus-default");
    assert_eq!(snake_prop.tier, "tier1");
    assert_eq!(
        snake_prop.problem_evidence,
        vec!["preview_images.rs:396 - skips expected_sha256".to_string()]
    );
    assert_eq!(snake_prop.non_goals, vec!["Do not change IPC signature".to_string()]);
    assert_eq!(snake_prop.code_snippets, "line 1\nline 2");

    // Wrapped single-key object {"proposal": {...}} unwraps cleanly
    let wrapped_prop = parse_candidate_proposal(
        r#"{"proposal": {"title": "Wrapped fix", "proposedChange": "Check cache"}}"#,
        "focus-wrap",
    )
    .unwrap();
    assert_eq!(wrapped_prop.title, "Wrapped fix");
    assert_eq!(wrapped_prop.focus_id, "focus-wrap");

    // Judge verdict normalization: synonyms, percentage confidence, snake_case, nulls
    let judge_approve = parse_judge_verdict(
        "product_value",
        r#"{"verdict": "approved", "confidence": 94, "rationale": "Solid fix", "blocking_objections": null, "required_guards": "Add test"}"#,
    )
    .unwrap();
    assert_eq!(judge_approve.verdict, "APPROVE");
    assert!((judge_approve.confidence - 0.94).abs() < 1e-6);
    assert_eq!(judge_approve.required_guards, vec!["Add test".to_string()]);

    let judge_revise = parse_judge_verdict(
        "skeptic_blast_radius",
        r#"{"verdict": "NEEDS_REVISION", "confidence": "0.85", "rationale": null, "blocking_objections": [{"issue": "Missing edge case"}]}"#,
    )
    .unwrap();
    assert_eq!(judge_revise.verdict, "REVISE");
    assert!((judge_revise.confidence - 0.85).abs() < 1e-6);
    assert_eq!(judge_revise.blocking_objections, vec!["Missing edge case".to_string()]);

    assert!(parse_judge_verdict("product_value", r#"{"verdict": "MAYBE"}"#).is_err());

    // BuildOutcome normalization
    let build = parse_build_outcome(
        r#"{"odd_path": "odd/tasks/foo.md", "commit_sha": "abc123", "summary": null, "needs_you_question": ""}"#,
    )
    .unwrap();
    assert_eq!(build.odd_path.as_deref(), Some("odd/tasks/foo.md"));
    assert_eq!(build.commit_sha.as_deref(), Some("abc123"));
    assert_eq!(build.summary, "");
    assert!(build.needs_you_question.is_none());

    // VerifyResponse normalization (float qualityScore, verdict synonyms, missing artifact label/kind)
    let verify = parse_verify_response(
        r#"Checked everything!
        ```json
        {
          "gate_verdict": "passed",
          "verifier_verdict": "needs_refinement",
          "quality_score": 88.6,
          "refinement_findings": [{"file": "a.rs", "issue": "add boundary test"}],
          "test_summary": "12/12 passed",
          "failure_reason": "",
          "artifacts": [
            {"path": ".kite/campaigns/c/slices/s/evidence/after-1366x840.png", "phase": "after"},
            {"path": ".kite/campaigns/c/slices/s/evidence/demo.webm"}
          ]
        }
        ```"#,
    )
    .unwrap();
    assert_eq!(verify.gate_verdict, "PASS");
    assert_eq!(verify.verifier_verdict.as_deref(), Some("REFINE"));
    assert_eq!(verify.quality_score, Some(89));
    assert_eq!(verify.refinement_findings, vec!["a.rs - add boundary test".to_string()]);
    assert!(verify.failure_reason.is_none());
    assert_eq!(verify.artifacts.len(), 2);
    assert_eq!(verify.artifacts[0].kind, "png");
    assert_eq!(verify.artifacts[0].label, "after-1366x840.png");
    assert_eq!(verify.artifacts[1].kind, "video");
}

#[test]
fn parse_with_single_repair_recovers_once_and_skips_when_already_valid() {
    use super::runner::parse_with_single_repair;

    let mut repair_calls = 0usize;
    let ok_direct = parse_with_single_repair(
        r#"{"verdict":"APPROVE","confidence":0.9,"rationale":"ok"}"#,
        |raw| parse_judge_verdict("product_value", raw),
        |_err| {
            repair_calls += 1;
            Ok(String::new())
        },
    )
    .unwrap();
    assert_eq!(ok_direct.verdict, "APPROVE");
    assert_eq!(repair_calls, 0);

    let mut observed_err = String::new();
    let recovered = parse_with_single_repair(
        "I reviewed the proposal and think it looks solid overall.",
        |raw| parse_judge_verdict("product_value", raw),
        |err| {
            repair_calls += 1;
            observed_err = err.to_string();
            Ok(r#"{"verdict":"APPROVE","confidence":0.91,"rationale":"Repaired JSON"}"#.to_string())
        },
    )
    .unwrap();
    assert_eq!(repair_calls, 1);
    assert!(observed_err.contains("Failed to parse product_value judge verdict JSON"));
    assert_eq!(recovered.verdict, "APPROVE");
    assert_eq!(recovered.rationale, "Repaired JSON");

    let failed = parse_with_single_repair(
        "still prose",
        |raw| parse_judge_verdict("product_value", raw),
        |_err| Ok("still broken prose".to_string()),
    )
    .unwrap_err();
    assert!(failed.contains("after 1 JSON format repair attempt"));
}

#[test]
fn campaign_loop_clears_stale_pause_reason_after_scout_recovery() {
    let mut store = InMemoryCampaignStore::new();
    let mut camp = make_campaign(vec![make_focus("f1", "Gallery Integrity", 1, 1)]);
    camp.debate_mode = "skip".to_string();
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    for _ in 0..4 {
        exec.quotas.lock().unwrap().push_back(Some(make_quota_status(
            vec![QuotaWindow {
                name: "Weekly Limit".to_string(),
                usage_percent: 10.0,
                remaining_fraction: 0.90,
                resets_at: Some("2026-12-19T00:00:00Z".to_string()),
                time_until_reset_ms: Some(100_000),
                is_exhausted: false,
            }],
            90.0,
        )));
    }
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Err("Failed to parse Scout candidate proposal JSON: key must be a string".to_string()));
    exec.scouts
        .lock()
        .unwrap()
        .push_back(Ok(sample_proposal("f1", "Recovered Gallery Proposal")));
    exec.builds.lock().unwrap().push_back(Ok(BuildOutcome {
        odd_path: Some("odd/tasks/gallery.md".to_string()),
        commit_sha: Some("sha-recovered".to_string()),
        diff_stat: Some("1 file changed".to_string()),
        summary: "Implemented".to_string(),
        needs_you_question: None,
    }));
    exec.verifies.lock().unwrap().push_back(Ok(VerifyOutcome {
        evidence: EvidenceBundle {
            odd_path: Some("odd/tasks/gallery.md".to_string()),
            branch_name: None,
            merged_branch: None,
            commit_sha: Some("sha-recovered".to_string()),
            diff_stat: Some("1 file changed".to_string()),
            gate_verdict: "PASS".to_string(),
            tier: "tier2".to_string(),
            verifier_verdict: Some("APPROVE".to_string()),
            test_summary: Some("All green".to_string()),
            artifacts: vec![],
        },
        failure_reason: None,
        non_blocking_note: None,
        quality_score: Some(95),
        refinement_findings: vec![],
    }));

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    let final_camp = store.get_campaign(&camp.id).unwrap().unwrap();
    assert_eq!(final_camp.status, "completed");
    assert_eq!(final_camp.consecutive_failures, 0);
    assert!(
        final_camp.pause_reason.is_none(),
        "stale pause_reason should be cleared after recovery, got {:?}",
        final_camp.pause_reason
    );
    let slices = store.list_slices(&camp.id).unwrap();
    assert_eq!(slices.len(), 1);
    assert_eq!(slices[0].status, "ready_for_review");
}

#[test]
fn resolve_worktree_sanitizer_path_falls_back_to_main_repo_root() {
    use super::runner::resolve_worktree_sanitizer_path;

    let tmp_repo = std::env::temp_dir().join(format!(
        "kite-campaign-sanitizer-repo-{}",
        Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&tmp_repo).unwrap();
    let run_git = |args: &[&str]| {
        let out = crate::hidden_exec::hidden_command("git")
            .arg("-C")
            .arg(&tmp_repo)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run_git(&["init"]);
    run_git(&["config", "user.email", "test@kite.local"]);
    run_git(&["config", "user.name", "Kite Test"]);
    fs::write(tmp_repo.join(".gitignore"), ".kite/\n").unwrap();
    fs::write(tmp_repo.join("README.md"), "# Test\n").unwrap();
    run_git(&["add", ".gitignore", "README.md"]);
    run_git(&["commit", "-m", "chore: init"]);

    let sanitizer = tmp_repo
        .join(".kite")
        .join("sanitizer")
        .join("audit-references.mjs");
    fs::create_dir_all(sanitizer.parent().unwrap()).unwrap();
    fs::write(&sanitizer, "console.log('clean');\n").unwrap();

    let wt = crate::chat::subagents::provision_campaign_worktree(
        &tmp_repo,
        "auto/evolve-sanitizer-check",
        "slice-san1",
    )
    .unwrap();
    assert!(
        !wt.join(".kite")
            .join("sanitizer")
            .join("audit-references.mjs")
            .exists(),
        "gitignored sanitizer should not exist inside worktree"
    );

    let resolved = resolve_worktree_sanitizer_path(&wt)
        .expect("should resolve sanitizer from main repo common root");
    assert_eq!(
        fs::canonicalize(&resolved).unwrap(),
        fs::canonicalize(&sanitizer).unwrap()
    );

    let _ = crate::chat::subagents::remove_campaign_worktree(&tmp_repo, &wt, true);
    let _ = fs::remove_dir_all(&tmp_repo);
}

#[test]
fn campaign_stage_thread_inherits_full_access_model_and_effort_and_isolates_global_defaults() {
    use super::runner::{
        find_latest_user_agent_thread_defaults, resolve_campaign_stage_config, LiveStageExecutor,
    };
    use crate::persist::AgentProfile;
    use crate::subagent_settings::{DefaultDelegation, SubagentSettings};

    let make_agent = |id: &str, mode: Option<&str>, model: Option<&str>, opts: Vec<Value>| AgentProfile {
        id: id.to_string(),
        name: "Evolution Architect".to_string(),
        engine: "antigravity".to_string(),
        purpose: "Evolve".to_string(),
        brief: "Evolve".to_string(),
        avatar: None,
        created_at_unix_ms: 1,
        pinned: false,
        order: 0,
        memory_budget: None,
        reflection_mode: None,
        allow_agent_scheduling: None,
        allow_agent_messaging: None,
        default_mode: mode.map(str::to_string),
        default_plan: Some(false),
        default_model: model.map(str::to_string),
        default_provider_options: opts,
        place_display_names: Vec::new(),
        disabled_plugin_ids: Vec::new(),
        proactive_posture: None,
        default_node_id: None,
    };

    // 1. Legacy `{ provider, effort }` option from Agent Settings UI is normalized & honored.
    let ag_legacy = make_agent(
        "ag-camp-legacy",
        Some("fullAccess"),
        Some("gemini-4-neon"),
        vec![json!({ "provider": "antigravity", "effort": "high" })],
    );
    let cfg_legacy = resolve_campaign_stage_config(
        Some(&ag_legacy),
        &SubagentSettings::default(),
        None,
        None,
    );
    assert_eq!(cfg_legacy.provider, "antigravity");
    assert_eq!(cfg_legacy.mode, "fullAccess");
    assert_eq!(cfg_legacy.model.as_deref(), Some("gemini-4-neon"));
    assert_eq!(cfg_legacy.effort.as_deref(), Some("high"));
    assert_eq!(
        cfg_legacy.provider_options,
        vec![json!({ "id": "effort", "value": "high" })]
    );

    // 2. Unset agent mode/model/effort falls back to SubagentSettings global access mode & default_orchestrator.
    let ag_auto = make_agent("ag-camp-auto", None, None, Vec::new());
    let settings_orch = SubagentSettings {
        default_access_mode: Some("fullAccess".to_string()),
        default_orchestrator: Some(DefaultDelegation {
            provider: "antigravity".to_string(),
            model: "gemini-4-argon".to_string(),
            effort: Some("xhigh".to_string()),
        }),
        ..SubagentSettings::default()
    };
    let cfg_orch = resolve_campaign_stage_config(Some(&ag_auto), &settings_orch, None, None);
    assert_eq!(cfg_orch.mode, "fullAccess");
    assert_eq!(cfg_orch.model.as_deref(), Some("gemini-4-argon"));
    assert_eq!(cfg_orch.effort.as_deref(), Some("xhigh"));

    // 3. Latest non-internal user thread for the agent provides effort fallback while ignoring sideChat/campaign threads.
    let sample_threads = vec![
        json!({
            "id": "t-user-chat",
            "profileId": "ag-camp-chat",
            "provider": "antigravity",
            "model": "gemini-4-neon",
            "effort": "high",
            "updatedAtUnixMs": 100
        }),
        json!({
            "id": "t-review-noise",
            "profileId": "ag-camp-chat",
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "effort": "low",
            "sideChat": true,
            "ephemeral": true,
            "updatedAtUnixMs": 999
        }),
    ];
    let (recent_m, recent_e) =
        find_latest_user_agent_thread_defaults(&sample_threads, "ag-camp-chat", "antigravity");
    assert_eq!(recent_m.as_deref(), Some("gemini-4-neon"));
    assert_eq!(recent_e.as_deref(), Some("high"));

    // 4. End-to-end LiveStageExecutor::create_stage_thread never forces readOnly on Scout/Judge/Verifier
    //    and never poisons global last_model / last_effort.
    let agent_id = format!("evo-cfg-{}", uuid::Uuid::new_v4().simple());
    {
        let mut agents = crate::persist::agents().lock().unwrap();
        agents.push(make_agent(
            &agent_id,
            Some("fullAccess"),
            Some("gemini-4-neon"),
            vec![json!({ "provider": "antigravity", "effort": "high" })],
        ));
    }
    let prev_global_model = crate::persist::last_model().lock().unwrap().clone();
    let prev_global_effort = crate::persist::last_effort().lock().unwrap().clone();
    *crate::persist::last_model().lock().unwrap() = Some("claude-opus-4-6".to_string());
    *crate::persist::last_effort().lock().unwrap() = Some("xhigh".to_string());

    let mut camp = make_campaign(vec![make_focus("f1", "Gallery", 1, 1)]);
    camp.agent_id = agent_id.clone();
    let exec = LiveStageExecutor::default();
    let scout_tid = exec
        .create_stage_thread(&camp, "scout", "Campaign Scout: Test", None, true)
        .expect("stage thread created");
    let verify_tid = exec
        .create_stage_thread(&camp, "verify_and_evidence", "Campaign Verifier: Test", None, true)
        .expect("verifier thread created");

    {
        let all = crate::persist::threads().lock().unwrap();
        for tid in [&scout_tid, &verify_tid] {
            let t = all
                .iter()
                .find(|row| row.get("id").and_then(Value::as_str) == Some(tid.as_str()))
                .expect("created campaign stage thread");
            assert_eq!(t["mode"].as_str(), Some("fullAccess"), "stage thread must not force readOnly");
            assert_eq!(t["modeSource"].as_str(), Some("inherited"));
            assert_eq!(t["model"].as_str(), Some("gemini-4-neon"));
            assert_eq!(t["effort"].as_str(), Some("high"));
            assert_eq!(t["campaignId"].as_str(), Some(camp.id.as_str()));
            assert_eq!(t["titleOrigin"].as_str(), Some("campaign"));
        }
    }

    assert_eq!(
        crate::persist::last_model().lock().unwrap().as_deref(),
        Some("claude-opus-4-6"),
        "campaign stage thread must not overwrite global last_model"
    );
    assert_eq!(
        crate::persist::last_effort().lock().unwrap().as_deref(),
        Some("xhigh"),
        "campaign stage thread must not overwrite global last_effort"
    );

    *crate::persist::last_model().lock().unwrap() = prev_global_model;
    *crate::persist::last_effort().lock().unwrap() = prev_global_effort;
    crate::chat::threads::remove_thread(&scout_tid);
    crate::chat::threads::remove_thread(&verify_tid);
    crate::persist::agents()
        .lock()
        .unwrap()
        .retain(|a| a.id != agent_id);
}

#[test]
fn s2_campaign_node_id_persists_and_dispatches_to_fake_node() {
    let temp = std::env::temp_dir().join(format!(
        "kite-camp-s2-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&temp).unwrap();
    let conn = Connection::open_in_memory().unwrap();
    ensure_schema_on(&conn).unwrap();

    // 1. Existing DB row without nodeId / budgetPolicy deserializes cleanly with None.
    conn.execute(
        "INSERT INTO agent_campaigns (id, agent_id, status, data, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![
            "camp-legacy-1",
            "agent-evo",
            "idle",
            json!({
                "id": "camp-legacy-1",
                "name": "Legacy Campaign",
                "agentId": "agent-evo",
                "executionMode": "autonomous",
                "debateMode": "adaptive",
                "requireVisualPair": false,
                "dryRun": false,
                "maxRefinementPasses": 2,
                "status": "idle",
                "currentStage": "idle",
                "consecutiveFailures": 0,
                "quotaPolicy": CampaignQuotaPolicy::default(),
                "focuses": [],
                "tasteRejections": [],
                "createdAtUnixMs": 1000,
                "updatedAtUnixMs": 1000
            })
            .to_string(),
            1000_i64
        ],
    )
    .unwrap();
    let legacy = get_campaign_in_conn(&conn, "camp-legacy-1")
        .unwrap()
        .expect("legacy campaign loads");
    assert_eq!(legacy.node_id, None);
    assert_eq!(legacy.budget_policy, None);

    // 2. Save campaign with nodeId, budgetPolicy, and local paths inside workspaceId/references.
    let saved = save_campaign_in_conn(
        &conn,
        &json!({
            "id": "camp-remote-1",
            "name": "Remote Nightly Campaign",
            "goal": "Polish mobile views",
            "agentId": "agent-evo",
            "workspaceId": "C:\\Users\\PC\\Desktop\\Proyectos\\kite",
            "nodeId": "vps-host-1",
            "budgetPolicy": {
                "maxTokensPerDay": 250_000,
                "maxWallTimeSecs": 900,
                "maxRunsPerDay": 6,
                "circuitBreakerThreshold": 3
            },
            "focuses": [{
                "id": "f-rem-1",
                "title": "Thread polish",
                "goal": "Improve scroll",
                "scopePaths": ["src/components/views/chat", "/Users/local/private-dir"],
                "forbiddenZones": ["src/components/TitleBar.tsx", "C:\\Windows\\System32"],
                "references": [
                    { "label": "ODD", "urlOrPath": "odd/tasks/remote-always-on-agent-host.md", "notes": "" },
                    { "label": "Local Secret", "urlOrPath": "/home/alice/secret.md", "notes": "" }
                ]
            }]
        }),
    )
    .unwrap();
    assert_eq!(saved.node_id.as_deref(), Some("vps-host-1"));
    assert_eq!(
        saved.budget_policy.as_ref().and_then(|p| p.max_tokens_per_day),
        Some(250_000)
    );
    let saved_id = saved.id.clone();
    let hydrated = get_campaign_in_conn(&conn, &saved_id)
        .unwrap()
        .unwrap();
    assert_eq!(hydrated.node_id.as_deref(), Some("vps-host-1"));
    assert_eq!(hydrated.budget_policy, saved.budget_policy);

    // 3. Start campaign routes to fake remote node (campaign.save + campaign.start) without local paths or local loop.
    let budget_store =
        crate::remote::budgets::BudgetGuardStore::new(temp.join("budgets.json"));
    let mut rpc_calls: Vec<(String, String, Value)> = Vec::new();
    let mut local_spawned = false;
    let started = start_agent_campaign_with_store(
        &saved_id,
        &budget_store,
        |id| get_campaign_in_conn(&conn, id),
        |c| upsert_campaign_in_conn(&conn, c),
        |nid, method, params| {
            rpc_calls.push((nid.to_string(), method.to_string(), params));
            Ok(json!({ "ok": true, "tokensUsed": 1200, "wallTimeSecs": 15 }))
        },
        |_aid, _scope, _nid, _reason| None,
        |_id| {
            local_spawned = true;
        },
    )
    .expect("remote campaign start succeeds");

    assert!(!local_spawned, "remote campaign must not spawn local loop");
    assert_eq!(rpc_calls.len(), 2);
    assert_eq!(rpc_calls[0].0, "vps-host-1");
    assert_eq!(rpc_calls[0].1, "campaign.save");
    let sent_camp = &rpc_calls[0].2["campaign"];
    assert!(
        sent_camp.get("nodeId").is_none() || sent_camp["nodeId"].is_null(),
        "remote campaign.save must clear nodeId so node executes locally"
    );
    assert!(
        sent_camp.get("workspaceId").is_none() || sent_camp["workspaceId"].is_null(),
        "local path workspaceId must be stripped"
    );
    let serialized = sent_camp.to_string();
    assert!(!serialized.contains("C:\\Users\\PC"));
    assert!(!serialized.contains("/Users/local/private-dir"));
    assert!(!serialized.contains("C:\\Windows\\System32"));
    assert!(!serialized.contains("/home/alice/secret.md"));
    assert!(serialized.contains("src/components/views/chat"));
    assert!(serialized.contains("odd/tasks/remote-always-on-agent-host.md"));

    assert_eq!(rpc_calls[1].0, "vps-host-1");
    assert_eq!(rpc_calls[1].1, "campaign.start");
    assert_eq!(rpc_calls[1].2["campaignId"], json!(saved_id));
    assert_eq!(started["campaign"]["status"], json!("running"));

    // 4. Setting nodeId to "local" clears back to None.
    let cleared = save_campaign_in_conn(
        &conn,
        &json!({
            "id": saved_id,
            "name": "Remote Nightly Campaign",
            "nodeId": "local"
        }),
    )
    .unwrap();
    assert_eq!(cleared.node_id, None);

    let _ = fs::remove_dir_all(&temp);
}

#[test]
fn s6_campaign_budget_and_circuit_breaker_pauses_campaign() {
    let temp = std::env::temp_dir().join(format!(
        "kite-camp-s6-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let mind_root = temp.join("agents");
    fs::create_dir_all(&mind_root).unwrap();
    let conn = Connection::open_in_memory().unwrap();
    ensure_schema_on(&conn).unwrap();

    // 1. Daily run/token budget trips and pauses campaign with Needs You item.
    let budget_camp = save_campaign_in_conn(
        &conn,
        &json!({
            "name": "Budgeted Campaign",
            "agentId": "agent-evo",
            "nodeId": "vps-1",
            "budgetPolicy": {
                "maxTokensPerDay": 500,
                "maxWallTimeSecs": 600,
                "maxRunsPerDay": 1,
                "circuitBreakerThreshold": 3
            },
            "focuses": [{
                "id": "f1",
                "title": "Focus",
                "goal": "Polish"
            }]
        }),
    )
    .unwrap();
    let budget_camp_id = budget_camp.id.clone();

    let budget_store =
        crate::remote::budgets::BudgetGuardStore::new(temp.join("budgets.json"));

    let first = start_agent_campaign_with_store(
        &budget_camp_id,
        &budget_store,
        |id| get_campaign_in_conn(&conn, id),
        |c| upsert_campaign_in_conn(&conn, c),
        |_nid, _method, _params| Ok(json!({ "ok": true, "tokensUsed": 600, "wallTimeSecs": 10 })),
        |aid, scope, nid, reason| {
            crate::remote::budgets::emit_budget_or_breaker_needs_you_at(
                &mind_root, aid, scope, nid, reason, false,
            )
        },
        |_id| {},
    )
    .unwrap();
    assert_eq!(first["campaign"]["status"], json!("paused"));
    assert!(first["campaign"]["pauseReason"]
        .as_str()
        .unwrap_or("")
        .contains("Daily token budget exceeded"));

    // Subsequent start is blocked BEFORE dispatching RPC.
    let mut rpc_called = false;
    let blocked_err = start_agent_campaign_with_store(
        &budget_camp_id,
        &budget_store,
        |id| get_campaign_in_conn(&conn, id),
        |c| upsert_campaign_in_conn(&conn, c),
        |_nid, _method, _params| {
            rpc_called = true;
            Ok(json!({}))
        },
        |aid, scope, nid, reason| {
            crate::remote::budgets::emit_budget_or_breaker_needs_you_at(
                &mind_root, aid, scope, nid, reason, false,
            )
        },
        |_id| {},
    )
    .expect_err("budget trip must block subsequent start");
    assert!(!rpc_called);
    assert!(
        blocked_err.contains("Daily token budget exceeded")
            || blocked_err.contains("Daily run limit exceeded")
    );

    // 2. Circuit breaker trips after 3 consecutive identical remote failures.
    let cb_camp_saved = save_campaign_in_conn(
        &conn,
        &json!({
            "name": "Breaker Campaign",
            "agentId": "agent-evo",
            "nodeId": "vps-1",
            "budgetPolicy": {
                "maxTokensPerDay": 500_000,
                "maxWallTimeSecs": 1800,
                "maxRunsPerDay": 24,
                "circuitBreakerThreshold": 3
            },
            "focuses": [{
                "id": "f1",
                "title": "Focus",
                "goal": "Polish"
            }]
        }),
    )
    .unwrap();
    let cb_camp_id = cb_camp_saved.id.clone();

    for attempt in 1..=3 {
        let err = start_agent_campaign_with_store(
            &cb_camp_id,
            &budget_store,
            |id| get_campaign_in_conn(&conn, id),
            |c| upsert_campaign_in_conn(&conn, c),
            |_nid, _method, _params| Err(format!("Remote RPC timeout at 176562000{attempt}")),
            |aid, scope, nid, reason| {
                crate::remote::budgets::emit_budget_or_breaker_needs_you_at(
                    &mind_root, aid, scope, nid, reason, false,
                )
            },
            |_id| {},
        )
        .expect_err("remote failure expected");
        if attempt == 3 {
            assert!(
                err.contains("Circuit breaker tripped"),
                "expected circuit breaker pause on 3rd identical failure, got: {err}"
            );
        }
    }

    let cb_camp = get_campaign_in_conn(&conn, &cb_camp_id)
        .unwrap()
        .unwrap();
    assert_eq!(cb_camp.status, "paused");
    assert!(cb_camp
        .pause_reason
        .as_deref()
        .unwrap_or("")
        .contains("Circuit breaker tripped"));

    let items_store = crate::agent_items::load_items_store_at(&mind_root, "agent-evo");
    let camp_needs_you: Vec<_> = items_store
        .items
        .iter()
        .filter(|i| {
            i.gate_kind.as_deref() == Some("budget_or_breaker_paused")
                && (i.linked_campaign_id.as_deref() == Some(budget_camp_id.as_str())
                    || i.linked_campaign_id.as_deref() == Some(cb_camp_id.as_str()))
        })
        .collect();
    assert_eq!(camp_needs_you.len(), 2, "each tripped campaign must emit ONE Needs You item");

    let _ = fs::remove_dir_all(&temp);
}

struct RestoreCampaignAutomationsDisabled;
impl Drop for RestoreCampaignAutomationsDisabled {
    fn drop(&mut self) {
        crate::remote::set_automations_disabled(false);
    }
}

#[test]
fn on_demand_kill_switch_and_node_policy_gate_campaigns() {
    let _restore = RestoreCampaignAutomationsDisabled;

    // 1. Global kill-switch blocks start and resume.
    crate::remote::set_automations_disabled(true);
    let start_err = start_agent_campaign(Some(json!({ "campaignId": "camp-missing-1" })))
        .expect_err("start_agent_campaign must fail closed when automations are disabled");
    assert!(start_err.contains("Background campaigns are disabled on this host"));

    let resume_err = resume_agent_campaign(Some(json!({ "campaignId": "camp-missing-1" })))
        .expect_err("resume_agent_campaign must fail closed when automations are disabled");
    assert!(resume_err.contains("Background campaigns are disabled on this host"));
    crate::remote::set_automations_disabled(false);

    // 2. Per-node policy blocks saving/starting/resuming a campaign targeting an unknown/disabled node.
    let save_err = save_agent_campaign(Some(json!({
        "name": "Blocked Remote Campaign",
        "goal": "Should fail closed",
        "agentId": "agent-evo-policy-test",
        "nodeId": "unknown-disabled-vps-node"
    })))
    .expect_err("save_agent_campaign targeting disabled remote node must fail closed");
    assert!(!save_err.is_empty());

    // 3. Clearing nodeId back to local ("local" or null) is allowed, and start/resume on a persisted
    // campaign whose nodeId is now disabled fails closed.
    let saved_local = save_agent_campaign(Some(json!({
        "name": "Local Campaign",
        "goal": "Runs locally",
        "agentId": "agent-evo-policy-test",
        "nodeId": "local"
    })))
    .expect("clearing nodeId to local must succeed");
    let cid = saved_local["campaign"]["id"].as_str().unwrap().to_string();

    {
        let conn = db_connection().lock().unwrap();
        let mut camp = get_campaign_in_conn(&conn, &cid).unwrap().unwrap();
        camp.node_id = Some("unknown-disabled-vps-node".to_string());
        upsert_campaign_in_conn(&conn, &camp).unwrap();
    }

    let start_node_err = start_agent_campaign(Some(json!({ "campaignId": cid })))
        .expect_err("start_agent_campaign on disabled remote node must fail closed");
    assert!(!start_node_err.is_empty());

    let resume_node_err = resume_agent_campaign(Some(json!({ "campaignId": cid })))
        .expect_err("resume_agent_campaign on disabled remote node must fail closed");
    assert!(!resume_node_err.is_empty());

    {
        let conn = db_connection().lock().unwrap();
        let _ = delete_campaign_in_conn(&conn, &cid);
    }
}

#[test]
fn blind_debate_judges_run_concurrently() {
    struct ParallelJudgeExecutor {
        barrier: std::sync::Barrier,
        roles_seen: Mutex<Vec<String>>,
    }

    impl StageExecutor for ParallelJudgeExecutor {
        fn fetch_quota(&self, _provider_id: &str) -> Option<ProviderQuotaStatus> {
            Some(make_quota_status(vec![], 90.0))
        }
        fn run_scout(
            &self,
            _c: &EvolutionCampaign,
            focus: &FocusCharter,
            _ws: Option<&Path>,
        ) -> Result<CandidateProposal, String> {
            let mut prop = sample_proposal(&focus.id, "Tier 3 Parallel Debate Slice");
            prop.tier = "tier3".to_string();
            Ok(prop)
        }
        fn run_judge(
            &self,
            _c: &EvolutionCampaign,
            role: &str,
            _focus: &FocusCharter,
            _proposal: &CandidateProposal,
        ) -> Result<DebateJudgeVerdict, String> {
            self.roles_seen.lock().unwrap().push(role.to_string());
            // Deterministic proof of concurrent execution: sequential calls would deadlock here.
            self.barrier.wait();
            Ok(DebateJudgeVerdict {
                judge_role: role.to_string(),
                verdict: "REJECT".to_string(),
                confidence: 0.9,
                rationale: "Parallel test reject".to_string(),
                blocking_objections: vec![],
                required_guards: vec![],
            })
        }
        fn run_build(
            &self,
            _c: &EvolutionCampaign,
            _f: &FocusCharter,
            _s: &CampaignSlice,
            _p: &CandidateProposal,
            _g: &[String],
            _fb: Option<&str>,
            _r: u32,
            _wt: Option<&Path>,
        ) -> Result<BuildOutcome, String> {
            unreachable!("debate rejects before build")
        }
        fn run_verify_and_evidence(
            &self,
            _c: &EvolutionCampaign,
            _f: &FocusCharter,
            _s: &CampaignSlice,
            _p: &CandidateProposal,
            _b: &BuildOutcome,
            _wt: Option<&Path>,
        ) -> Result<VerifyOutcome, String> {
            unreachable!("debate rejects before verify")
        }
        fn notify_quota(&self, _: &str, _: &str, _: &str, _: &str, _: f64, _: f64, _: Option<&str>) {
        }
        fn park_needs_you(&self, _: &EvolutionCampaign, _: &CampaignSlice, _: &str) -> Result<String, String> {
            Ok(String::new())
        }
        fn on_state_changed(&self, _: &str) {}
    }

    let mut store = InMemoryCampaignStore::new();
    let mut camp = make_campaign(vec![make_focus("f1", "Parallel Debate", 1, 1)]);
    camp.debate_mode = "always".to_string();
    store.save_campaign(&camp).unwrap();

    let exec = ParallelJudgeExecutor {
        barrier: std::sync::Barrier::new(2),
        roles_seen: Mutex::new(Vec::new()),
    };
    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    let roles = exec.roles_seen.lock().unwrap();
    assert_eq!(roles.len(), 2);
    assert!(roles.iter().any(|r| r == "product_value"));
    assert!(roles.iter().any(|r| r == "skeptic_blast_radius"));
}

#[test]
fn duplicate_scout_proposals_do_not_increment_failures_and_mark_focus_solid() {
    struct DupScoutExecutor {
        seen_skips: Mutex<Vec<Vec<String>>>,
        calls: Mutex<usize>,
    }

    impl StageExecutor for DupScoutExecutor {
        fn fetch_quota(&self, _provider_id: &str) -> Option<ProviderQuotaStatus> {
            Some(make_quota_status(vec![], 90.0))
        }
        fn run_scout(
            &self,
            _c: &EvolutionCampaign,
            focus: &FocusCharter,
            _ws: Option<&Path>,
        ) -> Result<CandidateProposal, String> {
            Ok(sample_proposal(&focus.id, "Improve keyboard focus rings"))
        }
        fn run_scout_with_skips(
            &self,
            c: &EvolutionCampaign,
            focus: &FocusCharter,
            ws: Option<&Path>,
            skipped_titles: &[String],
        ) -> Result<CandidateProposal, String> {
            *self.calls.lock().unwrap() += 1;
            self.seen_skips.lock().unwrap().push(skipped_titles.to_vec());
            self.run_scout(c, focus, ws)
        }
        fn run_judge(
            &self,
            _c: &EvolutionCampaign,
            _role: &str,
            _focus: &FocusCharter,
            _proposal: &CandidateProposal,
        ) -> Result<DebateJudgeVerdict, String> {
            unreachable!("duplicate scout skips before debate")
        }
        fn run_build(
            &self,
            _c: &EvolutionCampaign,
            _f: &FocusCharter,
            _s: &CampaignSlice,
            _p: &CandidateProposal,
            _g: &[String],
            _fb: Option<&str>,
            _r: u32,
            _wt: Option<&Path>,
        ) -> Result<BuildOutcome, String> {
            unreachable!("duplicate scout skips before build")
        }
        fn run_verify_and_evidence(
            &self,
            _c: &EvolutionCampaign,
            _f: &FocusCharter,
            _s: &CampaignSlice,
            _p: &CandidateProposal,
            _b: &BuildOutcome,
            _wt: Option<&Path>,
        ) -> Result<VerifyOutcome, String> {
            unreachable!("duplicate scout skips before verify")
        }
        fn notify_quota(&self, _: &str, _: &str, _: &str, _: &str, _: f64, _: f64, _: Option<&str>) {
        }
        fn park_needs_you(&self, _: &EvolutionCampaign, _: &CampaignSlice, _: &str) -> Result<String, String> {
            Ok(String::new())
        }
        fn on_state_changed(&self, _: &str) {}
    }

    let mut store = InMemoryCampaignStore::new();
    let mut camp = make_campaign(vec![make_focus("f1", "Focus Ring", 1, 2)]);
    camp.quota_policy.max_consecutive_failures = 2;
    store.save_campaign(&camp).unwrap();

    // Seed an accepted slice whose title is semantically similar to what the scout proposes
    let existing = CampaignSlice {
        id: "slice-existing".to_string(),
        campaign_id: camp.id.clone(),
        focus_id: "f1".to_string(),
        title: "Improve keyboard focus ring".to_string(),
        summary: "Already accepted".to_string(),
        status: "accepted".to_string(),
        branch_name: None,
        worktree_path: None,
        workspace_tx_id: None,
        workspace_backend: None,
        workspace_env: None,
        odd_path: None,
        debate_id: None,
        debate: None,
        evidence: None,
        proposal: None,
        required_guards: Vec::new(),
        needs_you_item_id: None,
        needs_you_question: None,
        active_thread_id: None,
        review_note: None,
        refinement_pass: 1,
        max_refinement_passes: 3,
        refinement_history: Vec::new(),
        created_at_unix_ms: now_ms(),
        updated_at_unix_ms: now_ms(),
    };
    store.save_slice(&existing).unwrap();

    let exec = DupScoutExecutor {
        seen_skips: Mutex::new(Vec::new()),
        calls: Mutex::new(0),
    };
    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    let after = store.get_campaign(&camp.id).unwrap().unwrap();
    assert_eq!(after.consecutive_failures, 0);
    assert_eq!(after.focuses[0].status, "solid");
    assert_eq!(after.status, "completed");

    let skips = exec.seen_skips.lock().unwrap();
    assert_eq!(skips.len(), 2);
    assert!(skips[0].is_empty());
    assert_eq!(skips[1], vec!["Improve keyboard focus rings".to_string()]);
}

#[test]
fn needs_you_preserves_worktree_and_branch_until_rejected() {
    let repo = init_temp_git_repo("needs_you_wt");
    let mut store = TempSqliteCampaignStore::new("needs_you_wt", Some(repo.clone()));
    let mut camp = make_campaign(vec![make_focus("f1", "Needs You Wt", 1, 1)]);
    camp.quota_policy.max_consecutive_failures = 1;
    store.save_campaign(&camp).unwrap();

    let exec = MockExecutor::new();
    let mut prop = sample_proposal("f1", "Blocked Slice");
    prop.tier = "tier1".to_string();
    exec.scouts.lock().unwrap().push_back(Ok(prop));
    exec.builds.lock().unwrap().push_back(Ok(BuildOutcome {
        odd_path: None,
        commit_sha: None,
        diff_stat: None,
        summary: "Partial build blocked on product decision".to_string(),
        needs_you_question: Some("Need product decision on fallback behavior".to_string()),
    }));

    let cancel = AtomicBool::new(false);
    run_campaign_loop_with_store(&camp.id, &cancel, &exec, &mut store).unwrap();

    let slices = store.list_slices(&camp.id).unwrap();
    assert_eq!(slices.len(), 1);
    let parked = &slices[0];
    assert_eq!(parked.status, "needs_you");

    let wt_str = parked
        .worktree_path
        .as_deref()
        .expect("worktree_path must be preserved on needs_you");
    let branch = parked
        .branch_name
        .as_deref()
        .expect("branch_name must be preserved on needs_you");
    assert!(
        Path::new(wt_str).exists(),
        "worktree directory must remain on disk while slice is in needs_you"
    );
    let branch_check = crate::hidden_exec::hidden_command("git")
        .arg("-C")
        .arg(&repo)
        .args(["branch", "--list", branch])
        .output()
        .unwrap();
    assert!(
        !String::from_utf8_lossy(&branch_check.stdout)
            .trim()
            .is_empty(),
        "campaign branch must remain while slice is in needs_you"
    );

    let rejected = reject_slice_with_repo(
        &store.conn,
        &parked.id,
        "Discard partial progress",
        Some(&repo),
        None,
    )
    .unwrap();
    assert_eq!(rejected.status, "rejected");
    assert!(rejected.worktree_path.is_none());
    assert!(
        !Path::new(wt_str).exists(),
        "reject_slice_with_repo must clean up preserved needs_you worktree"
    );
    let branch_after = crate::hidden_exec::hidden_command("git")
        .arg("-C")
        .arg(&repo)
        .args(["branch", "--list", branch])
        .output()
        .unwrap();
    assert!(
        String::from_utf8_lossy(&branch_after.stdout)
            .trim()
            .is_empty(),
        "reject_slice_with_repo must delete preserved needs_you branch"
    );

    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn scout_and_judges_inject_calibration_rubric_and_rebalanced_macro_rules() {
    let focus = make_focus("f-calib", "Architecture & UX", 1, 2);
    let camp = make_campaign(vec![focus.clone()]);
    let corpus = super::debate::OddCorpusSummary::default();
    let prop = sample_proposal("f-calib", "Unified thread drawer experience");
    let calibration_section = "## Builder Taste & Calibration\n\n- **Macro Consolidated Waves**: Prefer cohesive upgrades.";

    let scout_prompt = super::debate::build_scout_prompt_with_calibration(
        &camp,
        &focus,
        &corpus,
        Some(calibration_section),
    );
    assert!(scout_prompt.contains("## Builder Taste & Calibration"));
    assert!(scout_prompt.contains("Macro Consolidated Waves"));
    assert!(scout_prompt.contains("holistic multi-file systemic refactors"));
    assert!(scout_prompt.contains("scan sibling files sharing the same architectural pattern"));
    assert!(scout_prompt.contains("Keep card-face fields (`title` and `expectedUserValue`) plain, behavioral, and non-technical"));

    let judge_a = super::debate::build_judge_a_prompt_with_calibration(
        &focus,
        &prop,
        &corpus,
        "fn demo() {}",
        Some(calibration_section),
    );
    assert!(judge_a.contains("## Builder Taste & Calibration"));
    assert!(judge_a.contains("Reward bold macro product/UX upgrades and holistic multi-file systemic refactors"));
    assert!(judge_a.contains("penalize isolated single-file chores or overly technical card-face copy"));

    let judge_b = super::debate::build_judge_prompt_with_calibration(
        "skeptic_blast_radius",
        &focus,
        &prop,
        "fn demo() {}",
        Some(calibration_section),
    );
    assert!(judge_b.contains("## Builder Taste & Calibration"));
    assert!(judge_b.contains("Do NOT reject bold macro UX or architectural waves merely for touching multiple files"));
    assert!(judge_b.contains("flag narrow single-file refactors that missed sibling monoliths sharing the same pattern"));
}

#[test]
fn estop_blocks_campaign_start_resume_and_loop_execution() {
    struct EstopResetGuard {
        was_active: bool,
    }
    impl Drop for EstopResetGuard {
        fn drop(&mut self) {
            if !self.was_active {
                crate::estop::resume_estop_inner();
            }
        }
    }

    let was_active = crate::estop::is_estop_active();
    let _guard = EstopResetGuard { was_active };
    crate::estop::activate_estop_inner(
        Some("unit test estop".to_string()),
        Some("test".to_string()),
    );

    let start_err = start_agent_campaign(Some(json!({ "campaignId": "camp-estop-1" })))
        .expect_err("start_agent_campaign must fail when ESTOP is active");
    assert!(start_err.contains("ESTOP"));

    let resume_err = resume_agent_campaign(Some(json!({ "campaignId": "camp-estop-1" })))
        .expect_err("resume_agent_campaign must fail when ESTOP is active");
    assert!(resume_err.contains("ESTOP"));

    assert_eq!(super::runner::maybe_auto_resume_scheduled_campaigns(), 0);

    let mut store = InMemoryCampaignStore::new();
    let executor = MockExecutor::new();
    let cancel = AtomicBool::new(false);
    let loop_err = run_campaign_loop_with_store("camp-estop-1", &cancel, &executor, &mut store)
        .expect_err("run_campaign_loop_with_store must abort when ESTOP is active");
    assert!(loop_err.contains("ESTOP"));
}

#[test]
fn kitespace_campaign_slice_accept_and_reject_recycle_warm_slots() {
    use crate::workspace_backend::{backend_for_kind, ProvisionScope, WorkspaceBackendKind};

    let tmp = std::env::temp_dir().join(format!("kite-camp-ks-{}", Uuid::new_v4()));
    fs::create_dir_all(&tmp).unwrap();
    let run = |args: &[&str]| {
        let out = crate::hidden_exec::hidden_command("git")
            .current_dir(&tmp)
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?} failed");
    };
    run(&["init", "-b", "main"]);
    run(&["config", "user.email", "test@kite.local"]);
    run(&["config", "user.name", "Test"]);
    fs::write(tmp.join("README.md"), "base\n").unwrap();
    run(&["add", "."]);
    run(&["commit", "-m", "init"]);

    let store = TempSqliteCampaignStore::new("camp_ks", Some(tmp.clone()));
    let camp = make_campaign(vec![make_focus("f1", "Focus", 1, 2)]);
    upsert_campaign_in_conn(&store.conn, &camp).unwrap();

    // 1. Accept KiteSpace slice onto kite/integration (main checkout dirty) -> lands & recycles slot.
    let prov1 = backend_for_kind(WorkspaceBackendKind::KiteSpace)
        .provision(
            &tmp,
            ProvisionScope::Campaign {
                branch_name: "auto/evolve-ks-1".to_string(),
                dir_slug: "ks-1".to_string(),
                slice_id: "slice-ks-1".to_string(),
            },
        )
        .unwrap();
    fs::write(prov1.worktree_path.join("ks_feature.txt"), "from kitespace\n").unwrap();
    fs::write(tmp.join("README.md"), "dirty main\n").unwrap();

    let slice1 = CampaignSlice {
        id: "slice-ks-1".to_string(),
        campaign_id: camp.id.clone(),
        focus_id: "f1".to_string(),
        title: "KiteSpace Accept".to_string(),
        summary: "Adds ks_feature.txt".to_string(),
        status: "ready_for_review".to_string(),
        branch_name: Some("auto/evolve-ks-1".to_string()),
        worktree_path: Some(prov1.worktree_path.to_string_lossy().to_string()),
        workspace_tx_id: prov1.tx_id.clone(),
        workspace_backend: Some("kite_space".to_string()),
        workspace_env: Some(prov1.env.clone()),
        odd_path: None,
        debate_id: None,
        debate: None,
        evidence: Some(EvidenceBundle {
            odd_path: None,
            branch_name: Some("auto/evolve-ks-1".to_string()),
            merged_branch: None,
            commit_sha: None,
            diff_stat: None,
            gate_verdict: "PASS".to_string(),
            tier: "tier1".to_string(),
            verifier_verdict: Some("APPROVE".to_string()),
            test_summary: None,
            artifacts: Vec::new(),
        }),
        proposal: None,
        required_guards: Vec::new(),
        needs_you_item_id: None,
        needs_you_question: None,
        active_thread_id: None,
        review_note: None,
        refinement_pass: 1,
        max_refinement_passes: 3,
        refinement_history: Vec::new(),
        created_at_unix_ms: now_ms(),
        updated_at_unix_ms: now_ms(),
    };
    upsert_slice_in_conn(&store.conn, &slice1).unwrap();

    let accepted = accept_slice_with_repo(&store.conn, "slice-ks-1", Some(&tmp))
        .expect("accept kitespace slice into integration");
    assert_eq!(accepted.status, "accepted");
    assert!(accepted.workspace_tx_id.is_none());
    assert_eq!(
        accepted.evidence.as_ref().and_then(|e| e.merged_branch.as_deref()),
        Some("kite/integration")
    );
    let eng = kite_space_core::KiteSpaceEngine::open(&tmp).unwrap();
    assert_eq!(eng.pool_status().unwrap().warm, 1);
    assert!(eng.list_actionable_transactions().unwrap().is_empty());

    // 2. Reject KiteSpace slice -> aborts & recycles slot with zero orphans.
    let prov2 = backend_for_kind(WorkspaceBackendKind::KiteSpace)
        .provision(
            &tmp,
            ProvisionScope::Campaign {
                branch_name: "auto/evolve-ks-2".to_string(),
                dir_slug: "ks-2".to_string(),
                slice_id: "slice-ks-2".to_string(),
            },
        )
        .unwrap();
    assert!(prov2.reused_existing, "expected warm slot reuse for slice 2");
    fs::write(prov2.worktree_path.join("discarded.txt"), "discard me\n").unwrap();

    let slice2 = CampaignSlice {
        id: "slice-ks-2".to_string(),
        campaign_id: camp.id.clone(),
        focus_id: "f1".to_string(),
        title: "KiteSpace Reject".to_string(),
        summary: "Will be rejected".to_string(),
        status: "ready_for_review".to_string(),
        branch_name: Some("auto/evolve-ks-2".to_string()),
        worktree_path: Some(prov2.worktree_path.to_string_lossy().to_string()),
        workspace_tx_id: prov2.tx_id.clone(),
        workspace_backend: Some("kite_space".to_string()),
        workspace_env: Some(prov2.env.clone()),
        odd_path: None,
        debate_id: None,
        debate: None,
        evidence: None,
        proposal: None,
        required_guards: Vec::new(),
        needs_you_item_id: None,
        needs_you_question: None,
        active_thread_id: None,
        review_note: None,
        refinement_pass: 1,
        max_refinement_passes: 3,
        refinement_history: Vec::new(),
        created_at_unix_ms: now_ms(),
        updated_at_unix_ms: now_ms(),
    };
    upsert_slice_in_conn(&store.conn, &slice2).unwrap();

    let rejected = reject_slice_with_repo(&store.conn, "slice-ks-2", "not needed", Some(&tmp), None)
        .expect("reject kitespace slice");
    assert_eq!(rejected.status, "rejected");
    assert!(rejected.workspace_tx_id.is_none());
    assert_eq!(eng.pool_status().unwrap().warm, 1);
    assert!(eng.list_actionable_transactions().unwrap().is_empty());

    let _ = fs::remove_dir_all(&tmp);
}
