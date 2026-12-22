use super::close_guard::{
    check_item_close_guard_at, format_close_guard_error, has_force_close_override,
    parse_github_pr_url, resolve_campaign_launch_action, resolve_live_tool_approval_decision,
};
use super::mutations::{
    answer_agent_work_item_at, clear_usage_limit_wait_at, clear_usage_limit_wait_for_thread_at,
    create_agent_work_item_at, delete_agent_work_item_at, record_wait_ended_on_item_at,
    resolve_snooze_preset_until_ms, set_usage_limit_wait_at, set_usage_limit_wait_for_thread_at,
    update_agent_work_item_at,
};
use super::queries::{
    agent_cockpit_summary_at, agent_items_rail_summary_at, build_answer_display_and_meta,
    build_answer_resume_prompt, is_positive_work_item_decision, is_work_item_stale,
    is_work_item_stale_with_runner, list_agent_work_items_at,
};
use super::store::{
    cancel_orphaned_approval_items_at, notify_needs_you, upsert_sensitive_approval_work_item_at,
    upsert_sensitive_approval_work_item_at_with_gate_meta,
    upsert_sensitive_approval_work_item_at_with_options,
};
use super::types::{
    now_ms, AgentWorkItem, AgentWorkItemOption, ApprovalGateDecisionMeta,
    SensitiveApprovalWorkItemRequest, DAY_MS, MAX_SNOOZE_MS,
};
use super::work_links::{
    active_work_links_at, list_agent_work_links_at, record_work_link_at,
    render_active_work_link_note_at, AgentWorkLink,
};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use uuid::Uuid;

fn temp_root() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kite-agent-items-test-{}", Uuid::new_v4().simple()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn blank_item(id: &str, agent_id: &str, status: &str) -> AgentWorkItem {
    AgentWorkItem {
        id: id.to_string(),
        agent_id: agent_id.to_string(),
        title: "Sample".to_string(),
        description: None,
        status: status.to_string(),
        question: None,
        options: vec![],
        answer: None,
        selected_option_id: None,
        wait_note: None,
        linked_thread_id: None,
        linked_dispatch_id: None,
        external_url: None,
        snooze_until_unix_ms: None,
        gate_kind: None,
        approval_request_id: None,
        linked_routine_id: None,
        linked_campaign_id: None,
        sensitive_modules: vec![],
        target_paths: vec![],
        command_preview: None,
        diff_stat: None,
        worktree_branch: None,
        worktree_path: None,
        deciding_layer: None,
        deciding_label: None,
        decision_reason: None,
        provider_clamp_notice: None,
        version: 1,
        created_at_unix_ms: 1,
        updated_at_unix_ms: 2,
        answered_at_unix_ms: None,
    }
}

fn init_temp_git_repo() -> PathBuf {
    let dir = temp_root();
    let run = |args: &[&str]| {
        let out = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(args)
            .output()
            .expect("git exec");
        assert!(out.status.success(), "git {:?} failed: {}", args, String::from_utf8_lossy(&out.stderr));
    };
    run(&["init"]);
    run(&["config", "user.name", "Kite Test"]);
    run(&["config", "user.email", "kite@example.com"]);
    fs::write(dir.join("README.md"), "# Base\n").unwrap();
    run(&["add", "--", "README.md"]);
    run(&["commit", "-m", "chore: initial commit"]);
    dir
}

#[test]
fn work_item_lifecycle_and_option_answer_transitions_to_working() {
    let root = temp_root();
    let created = create_agent_work_item_at(
        &root,
        &json!({
            "agentId": "agent-1",
            "title": "Choose deployment target",
            "status": "needs_you",
            "question": "Which region should we deploy to?",
            "options": [
                { "id": "us", "label": "US East", "description": "Lowest latency", "recommended": true },
                { "id": "eu", "label": "EU West", "recommended": false }
            ],
            "linkedThreadId": "thread-42"
        }),
    )
    .unwrap();
    let item_id = created["item"]["id"].as_str().unwrap().to_string();
    assert_eq!(created["item"]["version"], 1);
    assert_eq!(created["summary"]["needsYouCount"], 1);

    let answered = answer_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-1", "itemId": item_id, "expectedVersion": 1, "optionId": "us" }),
    )
    .unwrap();
    assert_eq!(answered["answered"], true);
    assert_eq!(answered["item"]["status"], "working");
    assert_eq!(answered["item"]["answer"], "US East");
    assert_eq!(answered["item"]["selectedOptionId"], "us");
    assert_eq!(answered["item"]["version"], 2);
    assert_eq!(answered["summary"]["needsYouCount"], 0);
    assert_eq!(answered["summary"]["workingCount"], 1);

    let listed = list_agent_work_items_at(&root, &json!({ "agentId": "agent-1" })).unwrap();
    assert_eq!(listed["items"].as_array().unwrap().len(), 1);
    let deleted = delete_agent_work_item_at(&root, &json!({ "agentId": "agent-1", "itemId": item_id })).unwrap();
    assert_eq!(deleted["deleted"], true);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn enforces_optimistic_concurrency_with_version_conflict() {
    let root = temp_root();
    let created = create_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-2", "title": "Review migration", "status": "needs_you", "question": "Approve?" }),
    )
    .unwrap();
    let item_id = created["item"]["id"].as_str().unwrap().to_string();
    let updated = update_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-2", "itemId": item_id, "expectedVersion": 1, "waitNote": "Checking index size" }),
    )
    .unwrap();
    assert_eq!(updated["item"]["version"], 2);

    let stale_update = update_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-2", "itemId": item_id, "expectedVersion": 1, "status": "done" }),
    )
    .unwrap_err();
    let parsed_err: Value = serde_json::from_str(&stale_update).unwrap();
    assert_eq!(parsed_err["code"], "version_conflict");
    assert_eq!(parsed_err["expectedVersion"], 1);
    assert_eq!(parsed_err["currentVersion"], 2);

    let stale_answer = answer_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-2", "itemId": item_id, "expectedVersion": 1, "answer": "Approved" }),
    )
    .unwrap_err();
    let parsed_ans_err: Value = serde_json::from_str(&stale_answer).unwrap();
    assert_eq!(parsed_ans_err["code"], "version_conflict");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn excludes_snoozed_items_from_needs_you_rail_summary() {
    let root = temp_root();
    let now = now_ms();
    create_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-3", "title": "Snoozed", "status": "needs_you", "snoozeUntilUnixMs": now + 3_600_000 }),
    )
    .unwrap();
    create_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-3", "title": "Expired", "status": "needs_you", "snoozeUntilUnixMs": now - 60_000 }),
    )
    .unwrap();
    let summary = agent_items_rail_summary_at(&root, "agent-3", now);
    assert_eq!(summary.needs_you_count, 1);
    assert_eq!(summary.snoozed_count, 1);
    assert_eq!(summary.active_item_count, 2);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn accepts_snake_case_keys_and_formats_answer_resume_prompt() {
    let root = temp_root();
    let created = create_agent_work_item_at(
        &root,
        &json!({
            "agent_id": "agent-snake",
            "title": "Approve deploy window",
            "status": "needs_you",
            "question": "Deploy at 18:00 UTC?",
            "options": [{ "id": "ship", "label": "Ship at 18:00", "recommended": true }],
            "wait_note": "Waiting on sign-off",
            "linked_thread_id": "thr-snake-1",
            "linked_dispatch_id": "disp-1",
            "external_url": "https://example.com/pr/1"
        }),
    )
    .unwrap();
    let item_id = created["item"]["id"].as_str().unwrap().to_string();
    assert_eq!(created["item"]["waitNote"], "Waiting on sign-off");
    assert_eq!(created["item"]["linkedThreadId"], "thr-snake-1");
    assert_eq!(created["item"]["linkedDispatchId"], "disp-1");
    assert_eq!(created["item"]["externalUrl"], "https://example.com/pr/1");

    let updated = update_agent_work_item_at(
        &root,
        &json!({ "agent_id": "agent-snake", "item_id": item_id, "expected_version": 1, "wait_note": "Updated note", "snooze_until_unix_ms": null }),
    )
    .unwrap();
    assert_eq!(updated["item"]["version"], 2);
    assert_eq!(updated["item"]["waitNote"], "Updated note");

    let answered = answer_agent_work_item_at(
        &root,
        &json!({ "agent_id": "agent-snake", "item_id": item_id, "expected_version": 2, "option_id": "ship", "resume_thread": false }),
    )
    .unwrap();
    assert_eq!(answered["answered"], true);
    let item: AgentWorkItem = serde_json::from_value(answered["item"].clone()).unwrap();
    let prompt = build_answer_resume_prompt(&item);
    assert!(prompt.contains("Approve deploy window") && prompt.contains("Ship at 18:00"));
    assert_eq!(list_agent_work_items_at(&root, &json!({ "agent_id": "agent-snake" })).unwrap()["items"].as_array().unwrap().len(), 1);
    assert_eq!(delete_agent_work_item_at(&root, &json!({ "agent_id": "agent-snake", "item_id": item_id })).unwrap()["deleted"], true);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn update_reports_became_needs_you_only_on_transition() {
    let root = temp_root();
    let created = create_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-ny", "title": "Check API schema", "status": "working" }),
    )
    .unwrap();
    let item_id = created["item"]["id"].as_str().unwrap();
    assert_eq!(update_agent_work_item_at(&root, &json!({ "agentId": "agent-ny", "itemId": item_id, "status": "working" })).unwrap()["becameNeedsYou"], json!(false));
    assert_eq!(update_agent_work_item_at(&root, &json!({ "agentId": "agent-ny", "itemId": item_id, "status": "needs_you", "question": "Proceed?" })).unwrap()["becameNeedsYou"], json!(true));
    assert_eq!(update_agent_work_item_at(&root, &json!({ "agentId": "agent-ny", "itemId": item_id, "status": "needs_you" })).unwrap()["becameNeedsYou"], json!(false));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn sensitive_approval_upsert_dedups_rail_summary_and_orphan_cancel() {
    let root = temp_root();
    let first = upsert_sensitive_approval_work_item_at(
        &root,
        SensitiveApprovalWorkItemRequest {
            agent_id: "agent-sec".to_string(),
            gate_kind: "live_tool_approval".to_string(),
            title: "Approve Swarm edit".to_string(),
            description: Some("Edit swarm/state.rs".to_string()),
            question: Some("Allow Swarm modification?".to_string()),
            linked_thread_id: Some("thread:thr-1".to_string()),
            approval_request_id: Some("req-1".to_string()),
            linked_routine_id: None,
            sensitive_modules: vec!["Swarm".to_string(), "Chat".to_string()],
            target_paths: vec!["src-tauri/src/chat/swarm/state.rs".to_string()],
            command_preview: None,
            diff_stat: None,
            worktree_branch: None,
            worktree_path: None,
        },
    )
    .unwrap();
    assert_eq!(first["created"], true);
    let first_id = first["item"]["id"].as_str().unwrap().to_string();
    assert_eq!(first["summary"]["sensitiveApprovalCount"], 1);
    assert_eq!(first["summary"]["sensitiveModules"], json!(["Swarm", "Chat"]));
    assert_eq!(
        first["item"]["options"].as_array().unwrap().iter().map(|o| o["id"].as_str().unwrap()).collect::<Vec<_>>(),
        vec!["allow_once", "deny", "deny_and_stop"]
    );

    let second = upsert_sensitive_approval_work_item_at(
        &root,
        SensitiveApprovalWorkItemRequest {
            agent_id: "agent-sec".to_string(),
            gate_kind: "live_tool_approval".to_string(),
            title: "Approve Swarm edit (updated)".to_string(),
            description: None,
            question: Some("Updated question?".to_string()),
            linked_thread_id: Some("thr-1".to_string()),
            approval_request_id: Some("req-1".to_string()),
            linked_routine_id: None,
            sensitive_modules: vec!["Swarm".to_string()],
            target_paths: vec!["src-tauri/src/chat/swarm/state.rs".to_string()],
            command_preview: None,
            diff_stat: None,
            worktree_branch: None,
            worktree_path: None,
        },
    )
    .unwrap();
    assert_eq!(second["created"], false);
    assert_eq!(second["item"]["id"], first_id);
    assert_eq!(second["item"]["version"], 2);
    assert_eq!(cancel_orphaned_approval_items_at(&root, "agent-sec", "thread:thr-1", None).unwrap(), 1);
    let summary = agent_items_rail_summary_at(&root, "agent-sec", now_ms());
    assert_eq!(summary.needs_you_count, 0);
    assert_eq!(summary.sensitive_approval_count, 0);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn live_tool_approval_resolution_fails_closed_and_sets_expected_status() {
    let root = temp_root();
    let req_base = |tid: &str, rid: &str| SensitiveApprovalWorkItemRequest {
        agent_id: "agent-live".to_string(),
        gate_kind: "live_tool_approval".to_string(),
        title: "Approve edit".to_string(),
        description: None,
        question: Some("Approve?".to_string()),
        linked_thread_id: Some(tid.to_string()),
        approval_request_id: Some(rid.to_string()),
        linked_routine_id: None,
        sensitive_modules: vec!["Chat".to_string()],
        target_paths: vec!["src-tauri/src/chat/mod.rs".to_string()],
        command_preview: None,
        diff_stat: None,
        worktree_branch: None,
        worktree_path: None,
    };
    let id1 = upsert_sensitive_approval_work_item_at(&root, req_base("thr-live-1", "req-live-1")).unwrap()["item"]["id"].as_str().unwrap().to_string();
    let ambig = answer_agent_work_item_at(&root, &json!({ "agentId": "agent-live", "itemId": id1, "expectedVersion": 1, "answer": "looks fine I guess" })).unwrap();
    assert_eq!(ambig["item"]["status"], "done");
    assert_eq!(resolve_live_tool_approval_decision(ambig["item"]["selectedOptionId"].as_str(), ambig["item"]["answer"].as_str()), crate::chat::ApprovalDecision::Deny);

    let id2 = upsert_sensitive_approval_work_item_at(&root, req_base("thr-live-2", "req-live-2")).unwrap()["item"]["id"].as_str().unwrap().to_string();
    let stopped = answer_agent_work_item_at(&root, &json!({ "agentId": "agent-live", "itemId": id2, "expectedVersion": 1, "optionId": "deny_and_stop" })).unwrap();
    assert_eq!(stopped["item"]["status"], "canceled");
    assert_eq!(resolve_live_tool_approval_decision(stopped["item"]["selectedOptionId"].as_str(), stopped["item"]["answer"].as_str()), crate::chat::ApprovalDecision::DenyAndStop);

    let created3 = upsert_sensitive_approval_work_item_at_with_options(&root, req_base("thr-live-3", "req-live-3"), true).unwrap();
    assert_eq!(created3["item"]["options"].as_array().unwrap().iter().map(|o| o["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["allow_once", "allow_risky_commands", "deny", "deny_and_stop"]);
    assert_eq!(resolve_live_tool_approval_decision(Some("allow_risky_commands"), None), crate::chat::ApprovalDecision::AllowRiskyCommandsForSession);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn worktree_merge_approval_merges_preserves_on_failure_and_discards_cleanly() {
    let root = temp_root();
    let repo = init_temp_git_repo();
    let branch = "auto/evolve-test-merge";
    let wt = crate::chat::subagents::provision_campaign_worktree(&repo, branch, "merge-ok").unwrap();
    fs::write(wt.join("docs_note.md"), "safe change\n").unwrap();
    let git_wt = |args: &[&str]| assert!(crate::hidden_exec::hidden_command("git").current_dir(&wt).args(args).output().unwrap().status.success());
    git_wt(&["add", "--", "docs_note.md"]);
    git_wt(&["commit", "-m", "docs: add note"]);
    fs::write(repo.join("docs_note.md"), "conflicting local edit\n").unwrap();

    let item_id = upsert_sensitive_approval_work_item_at(
        &root,
        SensitiveApprovalWorkItemRequest {
            agent_id: "agent-wt".to_string(),
            gate_kind: "worktree_merge_approval".to_string(),
            title: "Merge routine worktree".to_string(),
            description: None,
            question: Some("Merge branch?".to_string()),
            linked_thread_id: None,
            approval_request_id: None,
            linked_routine_id: Some("rout-1".to_string()),
            sensitive_modules: vec!["Swarm".to_string()],
            target_paths: vec!["docs_note.md".to_string()],
            command_preview: None,
            diff_stat: Some("1 file changed".to_string()),
            worktree_branch: Some(branch.to_string()),
            worktree_path: Some(wt.to_string_lossy().to_string()),
        },
    ).unwrap()["item"]["id"].as_str().unwrap().to_string();

    let failed = answer_agent_work_item_at(&root, &json!({ "agentId": "agent-wt", "itemId": item_id, "expectedVersion": 1, "optionId": "approve_and_apply", "repoRoot": repo.to_string_lossy() })).unwrap_err();
    assert!(failed.contains("worktree_merge_failed"), "got: {failed}");
    assert!(wt.exists());
    fs::remove_file(repo.join("docs_note.md")).unwrap();
    let merged = answer_agent_work_item_at(&root, &json!({ "agentId": "agent-wt", "itemId": item_id, "expectedVersion": 1, "optionId": "approve_and_apply", "repoRoot": repo.to_string_lossy() })).unwrap();
    assert_eq!(merged["item"]["status"], "done");
    assert!(repo.join("docs_note.md").is_file() && !wt.exists());

    let branch_d = "auto/evolve-test-discard";
    let wt_d = crate::chat::subagents::provision_campaign_worktree(&repo, branch_d, "discard-ok").unwrap();
    fs::write(wt_d.join("discard_only.md"), "discard me\n").unwrap();
    let discard_id = upsert_sensitive_approval_work_item_at(
        &root,
        SensitiveApprovalWorkItemRequest {
            agent_id: "agent-wt".to_string(),
            gate_kind: "worktree_merge_approval".to_string(),
            title: "Discard routine worktree".to_string(),
            description: None,
            question: Some("Discard?".to_string()),
            linked_thread_id: None,
            approval_request_id: None,
            linked_routine_id: Some("rout-2".to_string()),
            sensitive_modules: vec!["Chat".to_string()],
            target_paths: vec!["discard_only.md".to_string()],
            command_preview: None,
            diff_stat: None,
            worktree_branch: Some(branch_d.to_string()),
            worktree_path: Some(wt_d.to_string_lossy().to_string()),
        },
    ).unwrap()["item"]["id"].as_str().unwrap().to_string();
    let discarded = answer_agent_work_item_at(&root, &json!({ "agentId": "agent-wt", "itemId": discard_id, "expectedVersion": 1, "optionId": "discard", "repoRoot": repo.to_string_lossy() })).unwrap();
    assert_eq!(discarded["item"]["status"], "canceled");
    assert!(!wt_d.exists() && !repo.join("discard_only.md").exists());
    let _ = fs::remove_dir_all(&repo);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn commit_approval_enforces_explicit_paths_blocks_secrets_and_commits_cleanly() {
    let root = temp_root();
    let repo = init_temp_git_repo();
    fs::write(repo.join("safe_doc.md"), "clean documentation\n").unwrap();
    fs::write(repo.join("unrelated.txt"), "do not commit me\n").unwrap();
    fs::write(repo.join(".env.local"), "SECRET_KEY=sk-test1234567890\n").unwrap();
    fs::write(repo.join("leaked.txt"), "api_key=sk-1234567890abcdef\n").unwrap();

    let mk = |rid: &str, title: &str, path: &str| upsert_sensitive_approval_work_item_at(
        &root,
        SensitiveApprovalWorkItemRequest {
            agent_id: "agent-commit".to_string(),
            gate_kind: "commit_approval".to_string(),
            title: title.to_string(),
            description: None,
            question: Some("Commit?".to_string()),
            linked_thread_id: None,
            approval_request_id: None,
            linked_routine_id: Some(rid.to_string()),
            sensitive_modules: vec!["Chat".to_string()],
            target_paths: vec![path.to_string()],
            command_preview: None,
            diff_stat: None,
            worktree_branch: None,
            worktree_path: None,
        },
    ).unwrap()["item"]["id"].as_str().unwrap().to_string();

    let bad_err = answer_agent_work_item_at(&root, &json!({ "agentId": "agent-commit", "itemId": mk("rout-c1", "Env", ".env.local"), "expectedVersion": 1, "optionId": "approve_and_apply", "repoRoot": repo.to_string_lossy() })).unwrap_err();
    assert!(bad_err.contains("invalid_commit_paths"), "got: {bad_err}");
    let sec_err = answer_agent_work_item_at(&root, &json!({ "agentId": "agent-commit", "itemId": mk("rout-c2", "Leak", "leaked.txt"), "expectedVersion": 1, "optionId": "approve_and_apply", "repoRoot": repo.to_string_lossy() })).unwrap_err();
    assert!(sec_err.contains("secret_detected"), "got: {sec_err}");
    let ok = answer_agent_work_item_at(&root, &json!({ "agentId": "agent-commit", "itemId": mk("rout-c3", "docs: add safe documentation", "safe_doc.md"), "expectedVersion": 1, "optionId": "approve_and_apply", "repoRoot": repo.to_string_lossy() })).unwrap();
    assert_eq!(ok["item"]["status"], "done");
    let show = String::from_utf8_lossy(&crate::hidden_exec::hidden_command("git").current_dir(&repo).args(["show", "--stat", "HEAD"]).output().unwrap().stdout).to_string();
    assert!(show.contains("docs: add safe documentation") && show.contains("safe_doc.md") && !show.contains("unrelated.txt") && !show.to_ascii_lowercase().contains("co-authored-by"));
    let _ = fs::remove_dir_all(&repo);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn positive_macro_work_item_decision_enriches_resume_prompt_with_autonomy_directive() {
    assert!(is_positive_work_item_decision(Some("approve"), None));
    assert!(is_positive_work_item_decision(None, Some("Sí, adelante con la propuesta")));
    assert!(!is_positive_work_item_decision(Some("deny"), None));
    assert!(!is_positive_work_item_decision(Some("discard"), None));
    assert!(!is_positive_work_item_decision(Some("cancel_proposal"), None));
    assert!(!is_positive_work_item_decision(Some("no_thanks"), None));
    assert!(!is_positive_work_item_decision(None, Some("No, cancelar")));
    assert!(!is_positive_work_item_decision(None, Some("don't approve")));

    let mut item = blank_item("item-macro-1", "agent-macro", "done");
    item.title = "Implementar inspector de propuestas".to_string();
    item.question = Some("¿Aprobar implementación?".to_string());
    item.selected_option_id = Some("approve".to_string());
    item.answer = Some("Aprobado".to_string());
    assert!(build_answer_resume_prompt(&item).contains("Builder approved this macro decision"));
    item.selected_option_id = Some("reject".to_string());
    assert!(build_answer_resume_prompt(&item).contains("Continue from this decision."));
}

#[test]
fn build_answer_display_and_meta_resolves_option_label_and_fallbacks() {
    let mut item = blank_item("item-chip-1", "agent-chip", "done");
    item.title = "Deploy release".to_string();
    item.options = vec![
        AgentWorkItemOption { id: "ship_now".to_string(), label: "Ship to production".to_string(), description: None, recommended: true },
        AgentWorkItemOption { id: "hold".to_string(), label: "Hold".to_string(), description: None, recommended: false },
    ];
    item.selected_option_id = Some("ship_now".to_string());
    item.answer = Some("fallback text".to_string());
    let (display, meta) = build_answer_display_and_meta(&item);
    assert_eq!(display, "Deploy release — Ship to production");
    assert_eq!(meta["workItemAnswer"]["decisionLabel"], json!("Ship to production"));

    item.selected_option_id = Some("custom".to_string());
    assert_eq!(build_answer_display_and_meta(&item).0, "Deploy release — fallback text");
    item.answer = Some("   ".to_string());
    assert_eq!(build_answer_display_and_meta(&item).0, "Deploy release — custom");
}

#[test]
fn campaign_launch_approval_supports_keep_draft_and_action_resolution() {
    assert_eq!(resolve_campaign_launch_action(Some("approve_and_start"), "x"), "approve_and_start");
    assert_eq!(resolve_campaign_launch_action(Some("keep_draft"), "x"), "keep_draft");
    assert_eq!(resolve_campaign_launch_action(Some("discard"), "x"), "discard");
    assert_eq!(resolve_campaign_launch_action(None, "Dejalo como borrador por ahora"), "keep_draft");
    assert_eq!(resolve_campaign_launch_action(None, "Mejor descartar"), "discard");

    let tmp = temp_root();
    let created = create_agent_work_item_at(
        &tmp,
        &json!({
            "agentId": "agent-evo", "title": "Aprobar campaña", "status": "needs_you",
            "gateKind": "campaign_launch_approval", "linkedCampaignId": "camp-demo-1",
            "options": [{ "id": "keep_draft", "label": "Dejar como borrador" }]
        }),
    )
    .unwrap();
    let answered = answer_agent_work_item_at(
        &tmp,
        &json!({ "agentId": "agent-evo", "itemId": created["item"]["id"], "optionId": "keep_draft" }),
    )
    .unwrap();
    assert_eq!(answered["item"]["status"], json!("done"));
    assert_eq!(answered["campaignStarted"], json!(false));
    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn live_tool_approval_work_item_persists_autonomy_decision_metadata() {
    let root = temp_root();
    let meta = ApprovalGateDecisionMeta {
        deciding_layer: Some("provider_clamp".to_string()),
        deciding_label: Some("provider clamp".to_string()),
        decision_reason: Some("clamped to 'supervised'".to_string()),
        provider_clamp_notice: Some("fx clamped".to_string()),
    };
    let res = upsert_sensitive_approval_work_item_at_with_gate_meta(
        &root,
        SensitiveApprovalWorkItemRequest {
            agent_id: "agent-why".to_string(),
            gate_kind: "live_tool_approval".to_string(),
            title: "Approval required".to_string(),
            description: None,
            question: Some("Allow bash?".to_string()),
            linked_thread_id: Some("thr-why-1".to_string()),
            approval_request_id: Some("req-why-1".to_string()),
            linked_routine_id: None,
            sensitive_modules: vec![],
            target_paths: vec![],
            command_preview: Some("ls".to_string()),
            diff_stat: None,
            worktree_branch: None,
            worktree_path: None,
        },
        false,
        Some(&meta),
    )
    .unwrap();
    assert_eq!(res["item"]["decidingLayer"], json!("provider_clamp"));
    assert_eq!(res["item"]["decidingLabel"], json!("provider clamp"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn notify_needs_you_routes_non_argos_item_to_argos_once() {
    crate::persist::initial_state();
    let agents_root = crate::agent_mind::agents_root();
    let agent_id = format!("agent-needs-you-dedup-{}", Uuid::new_v4().simple());
    let created = create_agent_work_item_at(
        &agents_root,
        &json!({ "agentId": agent_id, "title": "Confirm migration", "status": "needs_you", "question": "Proceed?" }),
    )
    .unwrap();
    let item: AgentWorkItem = serde_json::from_value(created["item"].clone()).unwrap();
    notify_needs_you(&item);
    let routed = crate::argos_brief::list_routed_proactive_items_at(&agents_root);
    let matching: Vec<_> = routed.iter().filter(|e| e.source_agent_id == agent_id).collect();
    assert_eq!(matching.len(), 1);
    assert_eq!(matching[0].linked_item_id.as_deref(), Some(item.id.as_str()));
    let _ = fs::remove_dir_all(agents_root.join(&agent_id));
}

#[test]
fn work_links_supersede_prior_active_render_note_and_prune_old_closed() {
    let root = temp_root();
    let now = now_ms();
    let old = AgentWorkLink {
        id: "wlink-old".to_string(),
        agent_id: "agent-wl".to_string(),
        thread_id: "thr-1".to_string(),
        dispatch_id: Some("disp-old".to_string()),
        subagent_thread_id: None,
        worktree_path: None,
        pr_url: None,
        status: "completed".to_string(),
        created_at_unix_ms: now - 40 * DAY_MS,
        updated_at_unix_ms: now - 40 * DAY_MS,
    };
    record_work_link_at(&root, old).unwrap();

    let first = record_work_link_at(
        &root,
        AgentWorkLink {
            id: "wlink-1".to_string(),
            agent_id: "agent-wl".to_string(),
            thread_id: "thread:thr-1".to_string(),
            dispatch_id: Some("disp-1".to_string()),
            subagent_thread_id: Some("sub-1".to_string()),
            worktree_path: Some("/tmp/wt-1".to_string()),
            pr_url: None,
            status: "active".to_string(),
            created_at_unix_ms: now - 1000,
            updated_at_unix_ms: now - 1000,
        },
    )
    .unwrap();
    assert_eq!(first.status, "active");

    let second = record_work_link_at(
        &root,
        AgentWorkLink {
            id: "wlink-2".to_string(),
            agent_id: "agent-wl".to_string(),
            thread_id: "thr-1".to_string(),
            dispatch_id: Some("disp-2".to_string()),
            subagent_thread_id: Some("sub-2".to_string()),
            worktree_path: Some("/tmp/wt-2".to_string()),
            pr_url: Some("https://github.com/acme/kite/pull/42".to_string()),
            status: "active".to_string(),
            created_at_unix_ms: now,
            updated_at_unix_ms: now,
        },
    )
    .unwrap();
    assert_eq!(second.status, "active");

    let active = active_work_links_at(&root, "agent-wl");
    assert_eq!(active.len(), 1);
    assert_eq!(active[0].id, "wlink-2");

    let all = list_agent_work_links_at(&root, &json!({ "agentId": "agent-wl", "includeClosed": true })).unwrap();
    let arr = all["links"].as_array().unwrap();
    assert_eq!(arr.len(), 2, "40-day-old completed link must be pruned");
    assert_eq!(arr.iter().find(|l| l["id"] == "wlink-1").unwrap()["status"], "superseded");

    let note = render_active_work_link_note_at(&root, "agent-wl", "thread:thr-1").unwrap();
    assert!(note.contains("disp-2") && note.contains("sub-2") && note.contains("/tmp/wt-2") && note.contains("pull/42"));
    assert!(render_active_work_link_note_at(&root, "agent-wl", "unknown-thr").is_none());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn close_guard_blocks_open_work_and_allows_force_with_reason() {
    assert_eq!(
        parse_github_pr_url("https://github.com/acme/kite/pull/128"),
        Some(("acme".to_string(), "kite".to_string(), 128))
    );
    assert_eq!(parse_github_pr_url("https://example.com/pull/128"), None);

    let mut item = blank_item("item-cg", "agent-cg", "working");
    item.linked_dispatch_id = Some("disp-run".to_string());
    item.linked_thread_id = Some("thread:thr-run".to_string());
    item.external_url = Some("https://github.com/acme/kite/pull/9".to_string());

    let blocked = check_item_close_guard_at(
        &item,
        |id| id == "disp-run" || id == "thr-run",
        |id| id == "item-cg",
        |url| url.contains("/pull/9"),
    );
    assert!(!blocked.allowed);
    assert_eq!(blocked.blockers.len(), 4);
    assert!(format_close_guard_error(&blocked).starts_with("item_has_open_work: "));

    let allowed = check_item_close_guard_at(&item, |_| false, |_| false, |_| false);
    assert!(allowed.allowed && allowed.blockers.is_empty());

    assert!(!has_force_close_override(&json!({ "force": true })));
    assert!(!has_force_close_override(&json!({ "force": true, "forceReason": "   " })));
    assert!(has_force_close_override(&json!({ "force": true, "forceReason": "Merged manually" })));
}

#[test]
fn snooze_presets_clamp_and_update_integration() {
    // 2026-01-07T12:00:00Z (Wednesday)
    let wed_ms = 1_767_787_200_000_i64;
    assert_eq!(resolve_snooze_preset_until_ms("later", wed_ms).unwrap(), wed_ms + 3 * 3_600_000);
    assert_eq!(resolve_snooze_preset_until_ms("tomorrow", wed_ms).unwrap(), wed_ms + DAY_MS);
    assert_eq!(resolve_snooze_preset_until_ms("week", wed_ms).unwrap(), wed_ms + 7 * DAY_MS);
    let monday = resolve_snooze_preset_until_ms("monday", wed_ms).unwrap();
    let expected_monday = (wed_ms.div_euclid(DAY_MS) + 5) * DAY_MS + 9 * 3_600_000;
    assert_eq!(monday, expected_monday);
    assert!(resolve_snooze_preset_until_ms("invalid", wed_ms).is_err());

    let root = temp_root();
    let created = create_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-snz", "title": "Clamp me", "status": "needs_you", "snoozeUntilUnixMs": now_ms() + 900 * DAY_MS }),
    )
    .unwrap();
    let item_id = created["item"]["id"].as_str().unwrap().to_string();
    let clamped = created["item"]["snoozeUntilUnixMs"].as_i64().unwrap();
    assert!(clamped <= now_ms() + MAX_SNOOZE_MS + 5_000);

    let updated = update_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-snz", "itemId": item_id, "snoozePreset": "later" }),
    )
    .unwrap();
    let snoozed_until = updated["item"]["snoozeUntilUnixMs"].as_i64().unwrap();
    assert!(snoozed_until >= now_ms() + 3 * 3_600_000 - 5_000);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn stale_detection_usage_limit_wait_wait_ended_and_cockpit_summary() {
    let root = temp_root();
    let now = now_ms();
    let mut item = blank_item("item-stale", "agent-cp", "working");
    item.updated_at_unix_ms = now - 6 * DAY_MS;
    assert!(is_work_item_stale(&item, now, 5));
    item.linked_dispatch_id = Some("dispatch-1".to_string());
    assert!(!is_work_item_stale_with_runner(&item, now, 5, |_| true));
    item.linked_dispatch_id = None;
    item.snooze_until_unix_ms = Some(now + DAY_MS);
    assert!(!is_work_item_stale(&item, now, 5));
    item.snooze_until_unix_ms = None;
    item.status = "needs_you".to_string();
    assert!(!is_work_item_stale(&item, now, 5));

    let created = create_agent_work_item_at(
        &root,
        &json!({ "agentId": "agent-cp", "title": "Quota task", "status": "working" }),
    )
    .unwrap();
    let quota_id = created["item"]["id"].as_str().unwrap().to_string();

    let paused = set_usage_limit_wait_at(&root, "agent-cp", &quota_id, "429 reset at 04:00Z").unwrap();
    assert_eq!(paused.status, "waiting");
    assert_eq!(paused.wait_note.as_deref(), Some("usage-limit: 429 reset at 04:00Z"));

    let resumed = clear_usage_limit_wait_at(&root, "agent-cp", &quota_id).unwrap().unwrap();
    assert_eq!(resumed.status, "working");
    assert!(resumed.wait_note.is_none());
    assert!(clear_usage_limit_wait_at(&root, "agent-cp", &quota_id).unwrap().is_none());

    assert!(record_wait_ended_on_item_at(&root, "agent-cp", &quota_id, "event", Some("CI green"), now).unwrap());
    let loaded = list_agent_work_items_at(&root, &json!({ "agentId": "agent-cp" })).unwrap();
    assert_eq!(loaded["items"][0]["waitNote"], json!("wait_ended (event): CI green"));

    upsert_sensitive_approval_work_item_at(
        &root,
        SensitiveApprovalWorkItemRequest {
            agent_id: "agent-cp".to_string(),
            gate_kind: "live_tool_approval".to_string(),
            title: "Approve write".to_string(),
            description: None,
            question: Some("Allow?".to_string()),
            linked_thread_id: Some("thr-cp".to_string()),
            approval_request_id: Some("req-cp".to_string()),
            linked_routine_id: None,
            sensitive_modules: vec![],
            target_paths: vec![],
            command_preview: None,
            diff_stat: None,
            worktree_branch: None,
            worktree_path: None,
        },
    )
    .unwrap();
    record_work_link_at(
        &root,
        AgentWorkLink {
            id: "wlink-cp".to_string(),
            agent_id: "agent-cp".to_string(),
            thread_id: "thr-cp".to_string(),
            dispatch_id: Some("disp-cp".to_string()),
            subagent_thread_id: None,
            worktree_path: None,
            pr_url: None,
            status: "active".to_string(),
            created_at_unix_ms: now,
            updated_at_unix_ms: now,
        },
    )
    .unwrap();

    let cockpit = agent_cockpit_summary_at(&root, "agent-cp", now, 3, 2).unwrap();
    assert_eq!(cockpit["agentId"], json!("agent-cp"));
    assert_eq!(cockpit["needsYouCount"], json!(1));
    assert_eq!(cockpit["liveApprovalCount"], json!(1));
    assert_eq!(cockpit["workingCount"], json!(1));
    assert_eq!(cockpit["openItemsCount"], json!(2));
    assert_eq!(cockpit["upcomingCount"], json!(3));
    assert_eq!(cockpit["activeWorkLinksCount"], json!(1));
    assert_eq!(cockpit["prWatchCount"], json!(2));
    assert!(cockpit["pendingWritesCount"].as_u64().is_some());
    assert!(cockpit["lastSummary"].as_str().is_some());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn close_guard_blocks_closing_when_active_once_wait_routine_exists() {
    crate::persist::initial_state();
    let root = temp_root();
    let agent_id = format!("agent-once-cg-{}", Uuid::new_v4().simple());
    let created = create_agent_work_item_at(
        &root,
        &json!({ "agentId": agent_id, "title": "Await CI", "status": "working" }),
    )
    .unwrap();
    let item_id = created["item"]["id"].as_str().unwrap().to_string();
    let routine_id = Uuid::new_v4().to_string();
    {
        let mut list = crate::persist::routines().lock().unwrap();
        list.push(json!({
            "id": routine_id,
            "agentId": agent_id,
            "enabled": true,
            "once": true,
            "linkedWorkItemId": item_id,
        }));
    }

    let blocked = update_agent_work_item_at(
        &root,
        &json!({ "agentId": agent_id, "itemId": item_id, "status": "done" }),
    )
    .unwrap_err();
    let forced = update_agent_work_item_at(
        &root,
        &json!({
            "agentId": agent_id,
            "itemId": item_id,
            "status": "done",
            "force": true,
            "forceReason": "Closed manually after override"
        }),
    );

    {
        let mut list = crate::persist::routines().lock().unwrap_or_else(|e| e.into_inner());
        list.retain(|r| r.get("id").and_then(Value::as_str) != Some(routine_id.as_str()));
    }
    let _ = fs::remove_dir_all(&root);

    assert!(blocked.contains("item_has_open_work"), "got: {blocked}");
    assert!(blocked.contains("one-shot wait"), "got: {blocked}");
    assert_eq!(forced.unwrap()["item"]["status"], json!("done"));
}

#[test]
fn usage_limit_wait_and_clear_by_thread_updates_matching_items_only() {
    let root = temp_root();
    let matching = create_agent_work_item_at(
        &root,
        &json!({
            "agentId": "agent-ul",
            "title": "Matching thread item",
            "status": "working",
            "linkedThreadId": "thread:thr-quota-1"
        }),
    )
    .unwrap();
    let other = create_agent_work_item_at(
        &root,
        &json!({
            "agentId": "agent-ul",
            "title": "Other thread item",
            "status": "working",
            "linkedThreadId": "thr-other"
        }),
    )
    .unwrap();
    let matching_id = matching["item"]["id"].as_str().unwrap();
    let other_id = other["item"]["id"].as_str().unwrap();

    assert_eq!(
        set_usage_limit_wait_for_thread_at(&root, "agent-ul", "thr-quota-1", "429 quota hit"),
        1
    );
    let after_wait = list_agent_work_items_at(&root, &json!({ "agentId": "agent-ul" })).unwrap();
    let items = after_wait["items"].as_array().unwrap();
    let m_after = items.iter().find(|i| i["id"] == matching_id).unwrap();
    let o_after = items.iter().find(|i| i["id"] == other_id).unwrap();
    assert_eq!(m_after["status"], json!("waiting"));
    assert_eq!(m_after["waitNote"], json!("usage-limit: 429 quota hit"));
    assert_eq!(o_after["status"], json!("working"));

    assert_eq!(
        clear_usage_limit_wait_for_thread_at(&root, "agent-ul", "thread:thr-quota-1"),
        1
    );
    assert_eq!(
        clear_usage_limit_wait_for_thread_at(&root, "agent-ul", "thr-quota-1"),
        0
    );
    let after_clear = list_agent_work_items_at(&root, &json!({ "agentId": "agent-ul" })).unwrap();
    let m_cleared = after_clear["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == matching_id)
        .unwrap();
    assert_eq!(m_cleared["status"], json!("working"));
    assert!(m_cleared["waitNote"].is_null());

    let _ = fs::remove_dir_all(&root);
}
