use crate::persist::{default_argos_primary_agent, AgentProfile, ARGOS_PRIMARY_AGENT_ID};
use crate::remote::push_quota_rpc::build_oob_notice_for_event;
use crate::remote::voice_watch_routing::{
    attach_voice_target_fields, extract_voice_target_routing, resolve_headless_target_thread_id,
    should_use_headless_voice_fallback, VoiceTargetRouting,
};
use crate::remote::watch_digest::{
    build_local_hub_digest_from_snapshots, build_watch_digest_from_snapshots,
    classify_approval_risk_tier, find_watch_rpc_spec, resolve_pack_figure_id,
    MAX_APPROVAL_SUMMARY_CHARS, MAX_WATCH_DIGEST_BYTES, MAX_WATCH_ROSTER,
};
use serde_json::{json, Value};

fn make_agent(id: &str, name: &str, purpose: &str, pinned: bool, order: i32) -> AgentProfile {
    let mut base = default_argos_primary_agent();
    base.id = id.to_string();
    base.name = name.to_string();
    base.purpose = purpose.to_string();
    base.pinned = pinned;
    base.order = order;
    base.avatar = None;
    base
}

#[test]
fn watch_rpc_registry_registers_observe_scoped_digest() {
    let spec = find_watch_rpc_spec("watch.digest").expect("watch.digest spec");
    assert_eq!(spec.method, "watch.digest");
    assert_eq!(spec.required_scope.as_str(), "observe");
    assert!(find_watch_rpc_spec("watch.unknown").is_none());
}

#[test]
fn pack_figure_resolution_maps_argos_and_pack_archetypes() {
    assert_eq!(resolve_pack_figure_id(&default_argos_primary_agent()), "argos");
    assert_eq!(
        resolve_pack_figure_id(&make_agent("a-1", "Hunter", "Code fixes", true, 1)),
        "hunter"
    );
    assert_eq!(
        resolve_pack_figure_id(&make_agent("a-2", "Sentinel", "Security audit", true, 2)),
        "sentinel"
    );
    assert_eq!(
        resolve_pack_figure_id(&make_agent("a-3", "Tracker", "Explore codebase", true, 3)),
        "tracker"
    );
    assert_eq!(
        resolve_pack_figure_id(&make_agent("a-4", "Scout", "Browser QA", true, 4)),
        "scout"
    );
    assert_eq!(
        resolve_pack_figure_id(&make_agent("a-5", "Watcher", "Monitor prod", true, 5)),
        "watcher"
    );
    assert_eq!(
        resolve_pack_figure_id(&make_agent("a-6", "Generalist", "Helper", true, 6)),
        "alpha"
    );
}

#[test]
fn approval_risk_tier_classifies_critical_high_and_low() {
    assert_eq!(
        classify_approval_risk_tier(&json!({ "command": "git push --force origin main" })),
        "critical"
    );
    assert_eq!(
        classify_approval_risk_tier(&json!({ "command": "rm -rf /tmp/build" })),
        "critical"
    );
    assert_eq!(
        classify_approval_risk_tier(&json!({ "tool": "shell", "summary": "Run cargo test" })),
        "high"
    );
    assert_eq!(
        classify_approval_risk_tier(&json!({ "tool": "read_file", "summary": "Read README" })),
        "low"
    );
    assert_eq!(
        classify_approval_risk_tier(&json!({ "riskTier": "critical", "summary": "Custom" })),
        "critical"
    );
}

#[test]
fn watch_digest_caps_roster_at_six_orders_by_urgency_and_respects_4kb_budget() {
    let mut agents = vec![default_argos_primary_agent()];
    for idx in 1..=9 {
        agents.push(make_agent(
            &format!("agent-{idx}"),
            &format!("Hunter {idx}"),
            "Code agent",
            idx <= 8, // 8 pinned + Argos = 9 candidates -> must cap at 6
            idx,
        ));
    }

    let long_text = "x".repeat(400);
    let threads = vec![
        json!({
            "id": "t-needs-you",
            "profileId": "agent-3",
            "title": "Deploy prod pipeline with very long descriptive title beyond forty chars",
            "status": "idle",
            "updatedAtUnixMs": 5000,
            "pendingApproval": {
                "id": "apr-1",
                "command": "git push --force origin main --tags --verbose-flag-extra-long",
                "createdAtUnixMs": 5100
            },
            "items": [{ "role": "assistant", "text": long_text }]
        }),
        json!({
            "id": "t-working",
            "profileId": "agent-2",
            "title": "Refactor watch bridge",
            "status": "running",
            "updatedAtUnixMs": 4000,
            "items": [{ "role": "assistant", "text": "Building watch digest endpoint now." }]
        }),
        json!({
            "id": "t-archived",
            "profileId": "agent-4",
            "title": "Archived",
            "archivedAtUnixMs": 1000,
            "pendingApproval": { "id": "apr-ignored", "command": "rm -rf /" }
        }),
    ];
    let live_runs = vec![json!({ "runId": "r-1", "threadId": "t-working", "profileId": "agent-2" })];

    let digest = build_watch_digest_from_snapshots(
        &agents,
        &threads,
        &live_runs,
        true,
        42,
        "Workstation",
        9999,
    );

    let serialized = serde_json::to_vec(&digest).expect("serialize watch digest");
    assert!(
        serialized.len() <= MAX_WATCH_DIGEST_BYTES,
        "watch digest size {} exceeded {}",
        serialized.len(),
        MAX_WATCH_DIGEST_BYTES
    );

    let roster = digest["roster"].as_array().expect("roster array");
    assert_eq!(roster.len(), MAX_WATCH_ROSTER);
    assert_eq!(roster[0]["agentId"], ARGOS_PRIMARY_AGENT_ID);
    assert_eq!(roster[0]["figureId"], "argos");
    // Second slot should be agent-3 (needs_you beats working & waiting)
    assert_eq!(roster[1]["agentId"], "agent-3");
    assert_eq!(roster[1]["liveState"], "needs_you");
    assert_eq!(roster[1]["figureId"], "hunter");
    // Third slot should be agent-2 (working)
    assert_eq!(roster[2]["agentId"], "agent-2");
    assert_eq!(roster[2]["liveState"], "working");

    let approvals = digest["pendingApprovals"]
        .as_array()
        .expect("pendingApprovals");
    assert_eq!(approvals.len(), 1);
    assert_eq!(approvals[0]["approvalId"], "apr-1");
    assert_eq!(approvals[0]["riskTier"], "critical");
    assert!(
        approvals[0]["summary"].as_str().unwrap().chars().count() <= MAX_APPROVAL_SUMMARY_CHARS
    );
    assert_eq!(digest["estopActive"], true);
    assert_eq!(digest["runningCount"], 1);
    assert_eq!(digest["latestSeq"], 42);
}

#[test]
fn local_hub_digest_populates_non_zero_live_and_approval_counts() {
    let threads = vec![
        json!({
            "id": "t-1",
            "title": "Fix auth",
            "status": "error",
            "updatedAtUnixMs": 2000,
            "pendingApproval": { "id": "apr-9", "command": "cargo test" }
        }),
        json!({
            "id": "t-2",
            "title": "Subagent child",
            "parentThreadId": "t-1",
            "status": "error",
            "updatedAtUnixMs": 3000
        }),
    ];
    let live_runs = vec![json!({ "runId": "run-1", "threadId": "t-1" })];
    let digest = build_local_hub_digest_from_snapshots(&threads, &live_runs, 3, "DevPC", 5555);
    assert_eq!(digest.live_run_count, 1);
    assert_eq!(digest.pending_approval_count, 1);
    assert_eq!(digest.error_count, 1);
    assert_eq!(digest.workspace_count, 3);
    assert_eq!(digest.threads.len(), 1);
    assert_eq!(digest.approvals.len(), 1);
    assert_eq!(digest.approvals[0]["approvalId"], "apr-9");
}

#[test]
fn headless_voice_routing_prefers_explicit_thread_then_agent_workspace_then_recent() {
    let threads = vec![
        json!({ "id": "t-old", "profileId": "hunter", "workspaceId": "ws-1", "updatedAtUnixMs": 100 }),
        json!({ "id": "t-new-ws2", "profileId": "hunter", "workspaceId": "ws-2", "updatedAtUnixMs": 300 }),
        json!({ "id": "t-argos", "profileId": Value::Null, "workspaceId": "ws-1", "updatedAtUnixMs": 500 }),
        json!({ "id": "t-child", "profileId": "hunter", "parentThreadId": "t-old", "updatedAtUnixMs": 999 }),
    ];

    assert_eq!(
        resolve_headless_target_thread_id(
            &VoiceTargetRouting {
                agent_id: Some("hunter".into()),
                thread_id: Some("t-old".into()),
                workspace_id: Some("ws-2".into()),
            },
            &threads
        ),
        Some("t-old".to_string())
    );
    assert_eq!(
        resolve_headless_target_thread_id(
            &VoiceTargetRouting {
                agent_id: Some("hunter".into()),
                thread_id: None,
                workspace_id: Some("ws-1".into()),
            },
            &threads
        ),
        Some("t-old".to_string())
    );
    assert_eq!(
        resolve_headless_target_thread_id(
            &VoiceTargetRouting {
                agent_id: Some("hunter".into()),
                thread_id: None,
                workspace_id: None,
            },
            &threads
        ),
        Some("t-new-ws2".to_string())
    );
    assert_eq!(
        resolve_headless_target_thread_id(
            &VoiceTargetRouting {
                agent_id: Some(ARGOS_PRIMARY_AGENT_ID.into()),
                thread_id: None,
                workspace_id: None,
            },
            &threads
        ),
        Some("t-argos".to_string())
    );

    let mut payload = json!({ "requestId": "req-1" });
    attach_voice_target_fields(
        &mut payload,
        &json!({ "agentId": "hunter", "threadId": "t-old" }),
    );
    assert_eq!(payload["agentId"], "hunter");
    assert_eq!(payload["threadId"], "t-old");
    assert_eq!(
        extract_voice_target_routing(&json!({ "agent_id": "a1", "thread_id": "t1" })),
        VoiceTargetRouting {
            agent_id: Some("a1".into()),
            thread_id: Some("t1".into()),
            workspace_id: None,
        }
    );
    assert!(!should_use_headless_voice_fallback(
        &json!({ "transcript": "hola" }),
        &VoiceTargetRouting::default()
    ));
    assert!(should_use_headless_voice_fallback(
        &json!({ "transcript": "hola", "agentId": "hunter" }),
        &VoiceTargetRouting {
            agent_id: Some("hunter".into()),
            ..Default::default()
        }
    ));
    assert!(should_use_headless_voice_fallback(
        &json!({ "transcript": "hola", "allowHeadlessFallback": true }),
        &VoiceTargetRouting::default()
    ));
}

#[test]
fn oob_push_builds_zero_content_notices_for_needs_you_and_estop() {
    let estop_on = build_oob_notice_for_event("estop_changed", None, &json!({ "active": true }))
        .expect("estop active notice");
    assert_eq!(estop_on.state, "estop");
    assert_eq!(estop_on.thread_id, "estop");
    assert!(build_oob_notice_for_event("estop_changed", None, &json!({ "active": false })).is_none());

    let needs = build_oob_notice_for_event(
        "agent_items_changed",
        None,
        &json!({ "agentId": "agent-1", "needsYouCount": 2, "title": "Hunter" }),
    )
    .expect("needs_you notice");
    assert_eq!(needs.state, "needs_you");
    assert_eq!(needs.thread_id, "agent-1");

    let campaign_needs = build_oob_notice_for_event(
        "campaign.needs_you",
        Some("t-camp"),
        &json!({ "title": "Campaign Alpha" }),
    )
    .expect("campaign needs_you notice");
    assert_eq!(campaign_needs.state, "needs_you");
    assert_eq!(campaign_needs.thread_id, "t-camp");
}

#[test]
fn watch_digest_includes_chronological_multiline_recent_messages_within_budget() {
    let agents = vec![
        default_argos_primary_agent(),
        make_agent("agent-hunter", "Hunter", "Code fixes", true, 1),
    ];
    let threads = vec![json!({
        "id": "t-chat",
        "profileId": "agent-hunter",
        "title": "Watch v2",
        "status": "idle",
        "updatedAtUnixMs": 8000,
        "items": [
            { "role": "user", "text": "Oldest message dropped by cap", "createdAtUnixMs": 100 },
            { "role": "assistant", "text": "First kept line 1\nFirst kept line 2", "createdAtUnixMs": 200 },
            { "role": "user", "text": "Run sanitizer and push", "createdAtUnixMs": 300 },
            { "role": "system", "text": "Internal ignored system note" },
            { "role": "assistant", "text": "Sanitizer clean across 1112 files.\nReady for review.", "createdAtUnixMs": 400 },
            { "role": "user", "text": "Great, open the PR", "createdAtUnixMs": 500 }
        ]
    })];

    let digest = build_watch_digest_from_snapshots(
        &agents,
        &threads,
        &[],
        false,
        10,
        "Workstation",
        9000,
    );
    let serialized = serde_json::to_vec(&digest).expect("serialize");
    assert!(serialized.len() <= MAX_WATCH_DIGEST_BYTES);

    let hunter = digest["roster"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["agentId"] == "agent-hunter")
        .expect("hunter entry");
    let msgs = hunter["recentMessages"].as_array().expect("recentMessages");
    assert_eq!(msgs.len(), 4);
    assert_eq!(msgs[0]["role"], "assistant");
    assert_eq!(msgs[0]["text"], "First kept line 1\nFirst kept line 2");
    assert_eq!(msgs[1]["role"], "user");
    assert_eq!(msgs[2]["text"], "Sanitizer clean across 1112 files.\nReady for review.");
    assert_eq!(msgs[3]["role"], "user");
    assert_eq!(msgs[3]["text"], "Great, open the PR");
}
