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
        agent_id: "agent-evo".to_string(),
        workspace_id: None,
        execution_mode: "autonomous".to_string(),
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
        _fix_feedback: Option<&str>,
        _round: u32,
        _worktree_dir: Option<&Path>,
    ) -> Result<BuildOutcome, String> {
        *self.build_call_count.lock().unwrap() += 1;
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

    // Fallback without weekly window (only 5h bucket): pauses at fallback_max_slices_per_cycle
    let mut fb_snap = CampaignQuotaSnapshot {
        provider_id: "antigravity".to_string(),
        slices_in_cycle: 4,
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
                commit_sha: None,
                diff_stat: None,
                gate_verdict: "FAILED".to_string(),
                tier: "tier2".to_string(),
                verifier_verdict: Some("REJECT".to_string()),
                test_summary: Some("E2E failed".to_string()),
                artifacts: vec![],
            },
            failure_reason: Some("Button clipped at 960x680".to_string()),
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
            commit_sha: Some("deadbeef".to_string()),
            diff_stat: None,
            gate_verdict: "PASS".to_string(),
            tier: "tier2".to_string(),
            verifier_verdict: Some("APPROVE".to_string()),
            test_summary: None,
            artifacts: vec![],
        },
        failure_reason: None,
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
    let camp = make_campaign(vec![make_focus("f1", "Thread UX", 1, 3)]);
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
