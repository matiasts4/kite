use super::*;
use std::path::Path;

#[test]
fn test_slugify() {
    assert_eq!(slugify("Implement Login Modal"), "implement-login-modal");
    assert_eq!(
        slugify("Refactor auth & tokens / v2"),
        "refactor-auth-tokens-v2"
    );
    assert_eq!(slugify("   ---hello---world---   "), "hello-world");
    assert_eq!(slugify(""), "task");
}

#[test]
fn test_create_and_manage_odd_task() {
    let temp_dir = std::env::temp_dir().join(format!("kite_odd_test_{}", now_unix_ms()));
    let temp_dir_str = temp_dir.to_str().unwrap();

    // 1. Create ODD Task
    let create_res = create_odd_task_file(json!({
        "cwd": temp_dir_str,
        "title": "Migrate Token Auth",
        "subagentEngine": "grok",
        "objective": "Migrate from local storage to secure cookie tokens",
        "spec": "Replace localStorage.getItem with httpOnly cookie calls",
        "constraints": ["No breaking API changes", "Maintain backward compatibility"],
        "verificationSteps": ["cargo test", "npm run test:auth"],
        "acceptanceCriteria": ["Cookies sent on requests", "Token refreshed on 401"]
    }));

    assert_eq!(create_res["success"], true);
    let slug = create_res["slug"].as_str().unwrap();
    assert_eq!(slug, "migrate-token-auth");
    let task_file_path = create_res["taskFilePath"].as_str().unwrap();
    assert!(Path::new(task_file_path).is_file());

    // 2. Read content
    let content_res = get_odd_task_content(json!({
        "cwd": temp_dir_str,
        "slug": slug
    }));
    assert_eq!(content_res["success"], true);
    let content = content_res["content"].as_str().unwrap();
    assert!(content.contains("# Task: Migrate Token Auth"));
    assert!(content.contains("**Assigned Engine**: grok"));
    assert!(content.contains("## 1. Objective"));
    assert!(content.contains("## 5. Acceptance Checklist"));
    assert!(content.contains("- [ ] Cookies sent on requests"));

    // 3. List tasks
    let list_res = list_odd_task_files(json!({
        "cwd": temp_dir_str
    }));
    let tasks = list_res["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0]["slug"], "migrate-token-auth");
    assert_eq!(tasks[0]["status"], "pending");
    assert_eq!(tasks[0]["total_checks"], 2);
    assert_eq!(tasks[0]["completed_checks"], 0);

    // 4. Update status
    let update_res = update_odd_task_status(json!({
        "cwd": temp_dir_str,
        "slug": slug,
        "status": "completed"
    }));
    assert_eq!(update_res["success"], true);
    assert_eq!(update_res["status"], "completed");

    let updated_content = fs::read_to_string(task_file_path).unwrap();
    assert!(updated_content.contains("**Status**: completed"));

    // Clean up
    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_parse_odd_spec_markdown_full_syntax_and_ranges() {
    let long_obj = "A".repeat(280);
    let md = format!(
        "# Task: ODD Tracker Mod\n\
Objective: {long_obj}\n\n\
## Specs\n\
- **S1 — Scanner**: details\n\
**S2 — Registry**: details\n\
### S3 — Panel\n\
  - Nested note about S99 shouldn't count\n\n\
## Tasks\n\
- [x] **T1** (`S1`–`S3`, Risk: `item 3 (adds shared IPC command)`, route: `delegated (Rust Worker)`): Build scanner.\n\
- [ ] **T2** (S1-S2, Risk: `none`, route: `inline`): Wire data hook.\n\
- [X] T12: Ship legacy style task\n\
- [ ] Plain checklist item without explicit id\n\
```markdown\n\
- [ ] **T99** (S1): Must be ignored inside code fence\n\
```\n\n\
## Log\n\
- [ ] Ignored checkbox outside Tasks section\n"
    );

    let item = parse_odd_spec_markdown(
        "odd-tracker-mod",
        "odd/tasks/odd-tracker-mod.md",
        OddSpecTier::Public,
        &md,
        1_700_000_000_000,
    );

    assert_eq!(item.title, "ODD Tracker Mod");
    assert_eq!(item.objective.as_deref().map(str::len), Some(240));
    assert_eq!(item.tier, OddSpecTier::Public);
    assert_eq!(item.relative_path, "odd/tasks/odd-tracker-mod.md");
    assert_eq!(item.specs_count, 3);
    assert_eq!(item.total_tasks, 4);
    assert_eq!(item.completed_tasks, 2);
    assert_eq!(item.pending_tasks, 2);
    assert_eq!(item.progress_pct, 50);
    assert_eq!(item.status, OddSpecStatus::InProgress);
    assert_eq!(item.tasks.len(), 4);

    let t1 = &item.tasks[0];
    assert_eq!(t1.id, "T1");
    assert!(t1.completed);
    assert_eq!(t1.specs, vec!["S1", "S2", "S3"]);
    assert_eq!(t1.risk.as_deref(), Some("item 3 (adds shared IPC command)"));
    assert!(t1.high_risk);
    assert_eq!(t1.description, "Build scanner.");

    let t2 = &item.tasks[1];
    assert_eq!(t2.id, "T2");
    assert!(!t2.completed);
    assert_eq!(t2.specs, vec!["S1", "S2"]);
    assert_eq!(t2.risk.as_deref(), Some("none"));
    assert!(!t2.high_risk);
    assert_eq!(t2.description, "Wire data hook.");

    let t12 = &item.tasks[2];
    assert_eq!(t12.id, "T12");
    assert!(t12.completed);
    assert!(t12.specs.is_empty());
    assert_eq!(t12.risk, None);
    assert!(!t12.high_risk);
    assert_eq!(t12.description, "Ship legacy style task");

    let t4 = &item.tasks[3];
    assert_eq!(t4.id, "T4");
    assert!(!t4.completed);
    assert_eq!(t4.description, "Plain checklist item without explicit id");
}

#[test]
fn test_parse_odd_spec_fallback_tasks_range_cap_and_slug_title() {
    let md = "\
## 5. Acceptance Checklist\n\
- [x] **T1** (S1-S25, Risk: item 2 (security boundary)): Cap range to 16 specs\n\
- [x] **T2** (S2, S1, S2): Deduplicate specs preserving order\n";

    let item = parse_odd_spec_markdown(
        "fallback-slug-name",
        ".kite/tasks/fallback-slug-name.md",
        OddSpecTier::Internal,
        md,
        42,
    );

    assert_eq!(item.title, "Fallback Slug Name");
    assert_eq!(item.objective, None);
    assert_eq!(item.status, OddSpecStatus::Completed);
    assert_eq!(item.progress_pct, 100);
    assert_eq!(item.tasks.len(), 2);
    assert_eq!(item.tasks[0].specs.len(), 16);
    assert_eq!(item.tasks[0].specs.first().map(String::as_str), Some("S1"));
    assert_eq!(item.tasks[0].specs.last().map(String::as_str), Some("S16"));
    assert!(item.tasks[0].high_risk);
    assert_eq!(item.tasks[1].specs, vec!["S2", "S1"]);
}

#[test]
fn test_scan_odd_specs_at_missing_dir_returns_empty_snapshot() {
    let temp_dir = std::env::temp_dir().join(format!("kite_odd_missing_{}", now_unix_ms()));
    let snapshot = scan_odd_specs_at(Some(temp_dir.to_str().unwrap()), true);

    assert_eq!(snapshot.total_odd_count, 0);
    assert_eq!(snapshot.open_count, 0);
    assert_eq!(snapshot.in_progress_count, 0);
    assert_eq!(snapshot.completed_count, 0);
    assert_eq!(snapshot.total_tasks, 0);
    assert_eq!(snapshot.total_completed_tasks, 0);
    assert_eq!(snapshot.total_pending_tasks, 0);
    assert!(snapshot.specs.is_empty());
}

#[test]
fn test_scan_odd_specs_at_sorting_guardrails_and_camel_case_json() {
    let temp_dir = std::env::temp_dir().join(format!("kite_odd_scan_{}", now_unix_ms()));
    let public_dir = temp_dir.join("odd").join("tasks");
    let internal_dir = temp_dir.join(".kite").join("tasks");
    fs::create_dir_all(&public_dir).unwrap();
    fs::create_dir_all(&internal_dir).unwrap();

    fs::write(
        public_dir.join("z-completed.md"),
        "# Completed Spec\n## Tasks\n- [x] **T1**: Done\n",
    )
    .unwrap();
    fs::write(
        public_dir.join("b-pending.md"),
        "# Pending B\n## Tasks\n- [ ] **T1**: Todo\n",
    )
    .unwrap();
    fs::write(
        public_dir.join("a-in-progress.md"),
        "# In Progress A\n## Tasks\n- [x] **T1**: Done\n- [ ] **T2**: Pending\n",
    )
    .unwrap();
    fs::write(
        internal_dir.join("internal-spec.md"),
        "# Internal Spec\n## Tasks\n- [ ] **T1**: Internal\n",
    )
    .unwrap();

    // Oversized file (> 512 KiB) must be skipped
    let oversized = format!("# Too Big\n## Tasks\n- [ ] **T1**: {}\n", "x".repeat(520 * 1024));
    fs::write(public_dir.join("oversized.md"), oversized).unwrap();

    // Symlinked file (best-effort on Windows if privilege allows)
    let target_outside = temp_dir.join("outside.md");
    fs::write(&target_outside, "# Outside\n## Tasks\n- [ ] **T1**: Secret\n").unwrap();
    #[cfg(windows)]
    let _ = std::os::windows::fs::symlink_file(&target_outside, public_dir.join("linked.md"));
    #[cfg(unix)]
    let _ = std::os::unix::fs::symlink(&target_outside, public_dir.join("linked.md"));

    // Default scan excludes internal specs
    let public_only = scan_odd_specs_at(Some(temp_dir.to_str().unwrap()), false);
    assert_eq!(public_only.total_odd_count, 3);
    assert_eq!(public_only.in_progress_count, 1);
    assert_eq!(public_only.open_count, 2);
    assert_eq!(public_only.completed_count, 1);
    assert_eq!(public_only.total_tasks, 4);
    assert_eq!(public_only.total_completed_tasks, 2);
    assert_eq!(public_only.total_pending_tasks, 2);

    // Verify ranking: in-progress -> pending -> completed
    assert_eq!(public_only.specs[0].slug, "a-in-progress");
    assert_eq!(public_only.specs[0].status, OddSpecStatus::InProgress);
    assert_eq!(public_only.specs[1].slug, "b-pending");
    assert_eq!(public_only.specs[1].status, OddSpecStatus::Pending);
    assert_eq!(public_only.specs[2].slug, "z-completed");
    assert_eq!(public_only.specs[2].status, OddSpecStatus::Completed);
    assert!(!public_only.specs.iter().any(|s| s.slug == "oversized"));
    assert!(!public_only.specs.iter().any(|s| s.slug == "linked"));

    // Verify camelCase JSON contract
    let serialized = serde_json::to_value(&public_only).unwrap();
    assert!(serialized.get("totalOddCount").is_some());
    assert!(serialized.get("inProgressCount").is_some());
    assert!(serialized.get("totalCompletedTasks").is_some());
    assert_eq!(serialized["specs"][0]["status"], "in-progress");
    assert_eq!(serialized["specs"][0]["tier"], "public");
    assert_eq!(
        serialized["specs"][0]["relativePath"],
        "odd/tasks/a-in-progress.md"
    );
    assert!(serialized["specs"][0]["tasks"][0].get("highRisk").is_some());

    // Scan with include_internal = true includes .kite/tasks
    let with_internal = scan_odd_specs_at(Some(temp_dir.to_str().unwrap()), true);
    assert_eq!(with_internal.total_odd_count, 4);
    assert!(with_internal
        .specs
        .iter()
        .any(|s| s.slug == "internal-spec" && s.tier == OddSpecTier::Internal));

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_scan_real_repo_odd_tasks_directory() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .expect("kite-odd crate lives under src-tauri/crates/kite-odd");
    let snapshot = scan_odd_specs_at(Some(repo_root.to_str().unwrap()), false);

    assert!(snapshot.total_odd_count > 0);
    let tracker_spec = snapshot
        .specs
        .iter()
        .find(|s| s.slug == "odd-tracker-region-mod")
        .expect("odd-tracker-region-mod.md should be scanned from repo odd/tasks/");

    assert_eq!(tracker_spec.tier, OddSpecTier::Public);
    assert_eq!(tracker_spec.relative_path, "odd/tasks/odd-tracker-region-mod.md");
    assert_eq!(tracker_spec.specs_count, 3);
    assert_eq!(tracker_spec.total_tasks, 6);
    assert_eq!(tracker_spec.tasks[0].id, "T1");
    assert_eq!(tracker_spec.tasks[0].specs, vec!["S1", "S2"]);
    assert!(tracker_spec.tasks[0].high_risk);
    assert_eq!(tracker_spec.tasks[4].id, "T5");
    assert_eq!(tracker_spec.tasks[4].specs, vec!["S1", "S2", "S3"]);
    assert_eq!(tracker_spec.tasks[5].id, "T6");
    assert_eq!(tracker_spec.tasks[5].specs, vec!["S3"]);
}

#[test]
fn test_parse_odd_lifecycle_headers_and_reverse_superseded_by_links() {
    let temp_dir = std::env::temp_dir().join(format!("kite_odd_lifecycle_{}", now_unix_ms()));
    let public_dir = temp_dir.join("odd").join("tasks");
    fs::create_dir_all(&public_dir).unwrap();

    fs::write(
        public_dir.join("legacy-panel.md"),
        "# Legacy Panel\n\
         Module: ui-shell\n\n\
         ## Specs\n\
         - **S1**: Old spec\n\n\
         ## Tasks\n\
         - [ ] **T1**: Stale unchecked task\n",
    )
    .unwrap();

    fs::write(
        public_dir.join("next-panel.md"),
        "# Next Panel\n\
         **Status**: active\n\
         **Module**: `ui-shell`\n\
         **Supersedes**: odd/tasks/legacy-panel.md, nonexistent-old\n\
         **Fixes**: bug-a, odd/tasks/bug-b.md\n\n\
         ## Specs\n\
         - **S1**: Replacement spec\n\n\
         ## Tasks\n\
         - [ ] **T1**: Active work\n",
    )
    .unwrap();

    fs::write(
        public_dir.join("parked-idea.md"),
        "# Parked Idea\n\
         Status: parked\n\
         Module: experiments\n\n\
         ## Tasks\n\
         - [ ] **T1**: Deferred task 1\n\
         - [ ] **T2**: Deferred task 2\n",
    )
    .unwrap();

    fs::write(
        public_dir.join("explicit-done.md"),
        "# Explicit Done\n\
         Status: completed\n\
         Module: ui-shell\n\n\
         ## Tasks\n\
         - [x] **T1**: Shipped\n\
         - [ ] **T2**: Optional follow-up\n",
    )
    .unwrap();

    fs::write(
        public_dir.join("v2-done-override.md"),
        "# V2 Done Override\n\
         Supersedes: explicit-done\n\n\
         ## Tasks\n\
         - [x] **T1**: Done\n",
    )
    .unwrap();

    let snap = scan_odd_specs_at(Some(temp_dir.to_str().unwrap()), false);
    assert_eq!(snap.total_odd_count, 5);
    assert_eq!(snap.open_count, 1);
    assert_eq!(snap.completed_count, 2);
    assert_eq!(snap.superseded_count, 1);
    assert_eq!(snap.parked_count, 1);
    // Only `next-panel` is active with 1 pending task; parked/superseded/explicit-completed are excluded
    assert_eq!(snap.total_pending_tasks, 1);

    let legacy = snap.specs.iter().find(|s| s.slug == "legacy-panel").unwrap();
    assert_eq!(legacy.lifecycle_status, OddLifecycleStatus::Superseded);
    assert_eq!(legacy.superseded_by, vec!["next-panel"]);
    assert_eq!(legacy.module.as_deref(), Some("ui-shell"));

    let next = snap.specs.iter().find(|s| s.slug == "next-panel").unwrap();
    assert_eq!(next.lifecycle_status, OddLifecycleStatus::Active);
    assert_eq!(next.supersedes, vec!["legacy-panel", "nonexistent-old"]);
    assert_eq!(next.fixes, vec!["bug-a", "bug-b"]);
    assert_eq!(next.module.as_deref(), Some("ui-shell"));

    let parked = snap.specs.iter().find(|s| s.slug == "parked-idea").unwrap();
    assert_eq!(parked.lifecycle_status, OddLifecycleStatus::Parked);

    // Explicit `Status: completed` stays Completed even if another spec lists `Supersedes: explicit-done`
    let explicit_done = snap.specs.iter().find(|s| s.slug == "explicit-done").unwrap();
    assert_eq!(explicit_done.lifecycle_status, OddLifecycleStatus::Completed);
    assert_eq!(explicit_done.superseded_by, vec!["v2-done-override"]);

    let json_val = serde_json::to_value(&snap).unwrap();
    assert_eq!(json_val["supersededCount"], 1);
    assert_eq!(json_val["parkedCount"], 1);
    assert_eq!(
        json_val["specs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["slug"] == "legacy-panel")
            .unwrap()["lifecycleStatus"],
        "superseded"
    );

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_normalize_odd_slug_ref_handles_multibyte_utf8_safely() {
    assert_eq!(
        normalize_odd_slug_ref("odd/tasks/spec—1", "other"),
        Some("spec—1".to_string())
    );
    assert_eq!(
        normalize_odd_slug_ref("odd/tasks/spec—1.MD", "other"),
        Some("spec—1".to_string())
    );
    assert_eq!(
        normalize_odd_slug_ref("—.md", "other"),
        Some("—".to_string())
    );
    assert_eq!(
        normalize_odd_slug_ref("café", "other"),
        Some("café".to_string())
    );
    assert_eq!(normalize_odd_slug_ref("spec—1.md", "spec—1"), None);
}

#[test]
fn test_odd_task_slug_validation_and_confinement() {
    let temp_dir =
        std::env::temp_dir().join(format!("kite-odd-slug-sec-{}", uuid::Uuid::new_v4()));
    let tasks_dir = temp_dir.join(".kite").join("tasks");
    fs::create_dir_all(&tasks_dir).unwrap();
    fs::write(tasks_dir.join("valid-task_1.md"), "# Task: Valid\n**Status**: pending\n")
        .unwrap();
    fs::write(temp_dir.join("secret.md"), "# Secret").unwrap();

    let cwd_str = temp_dir.to_string_lossy().to_string();

    for bad in ["", "../secret", "../../secret", "a/b", "a\\b", "foo.bar", "foo bar"] {
        assert!(validate_odd_slug(bad).is_err(), "slug '{bad}' must fail");
        let get_res = get_odd_task_content(json!({ "cwd": cwd_str, "slug": bad }));
        assert_eq!(get_res["success"], json!(false));
        let upd_res = update_odd_task_status(
            json!({ "cwd": cwd_str, "slug": bad, "status": "completed" }),
        );
        assert_eq!(upd_res["success"], json!(false));
    }

    let ok_res = get_odd_task_content(json!({ "cwd": cwd_str, "slug": "valid-task_1" }));
    assert_eq!(ok_res["success"], json!(true));
    let ok_upd = update_odd_task_status(
        json!({ "cwd": cwd_str, "slug": "valid-task_1", "status": "completed" }),
    );
    assert_eq!(ok_upd["success"], json!(true));

    let _ = fs::remove_dir_all(&temp_dir);
}
