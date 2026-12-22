use std::path::PathBuf;

use serde_json::{json, Value};

use super::store::{
    delete_view_in, export_browser_page_in, format_answer_text, get_version_in, get_view_in,
    list_versions_in, list_views_in, now_ms, record_and_deliver_answer_with, record_answer_in,
    run_log_command_in, sanitize_thread_id, upsert_view_in, LogApprovalGate, MAX_VIEW_HISTORY,
    SEVEN_DAYS_MS,
};
use super::types::{ShowAnswerRequest, ShowLogRunRequest, ShowPlacement, ShowViewSpec};
use super::validation::validate_view_input;

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "kite-show-test-{prefix}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        Self { path: dir }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn valid_all_14_blocks_payload() -> Value {
    json!({
        "pane": "full-14-demo",
        "title": "All 14 Blocks Demo",
        "thread_id": "thread:th-abc",
        "placement": "right",
        "blocks": [
            { "type": "markdown", "text": "## Summary\nAll systems operational." },
            {
                "type": "stats",
                "items": [
                    { "label": "P95", "value": 42, "delta": "-8%", "good": true, "spark": [50, 46, 42] }
                ]
            },
            {
                "type": "table",
                "columns": ["Service", { "key": "rps", "label": "RPS" }],
                "rows": [["api", 1200], { "Service": "web", "rps": 850 }]
            },
            {
                "type": "chart",
                "kind": "bar",
                "horizontal": true,
                "unit": "ms",
                "x": ["A", "B"],
                "y": [12, 24]
            },
            {
                "type": "flow",
                "direction": "right",
                "nodes": [
                    { "id": "n1", "label": "Start", "kind": "round" },
                    { "id": "n2", "label": "Check", "kind": "decision" }
                ],
                "edges": [{ "from": "n1", "to": "n2", "label": "next" }]
            },
            {
                "type": "sequence",
                "actors": ["Client", "API"],
                "messages": [
                    { "from": "Client", "to": "API", "label": "POST /run" },
                    { "note": "Validates token", "over": "API" },
                    { "from": "API", "to": "Client", "label": "200 OK", "reply": true }
                ]
            },
            { "type": "mermaid", "text": "stateDiagram-v2\n  Idle --> Running" },
            {
                "type": "blueprint",
                "text": "---\ntitle: Auth Plan\n---\n%% comment\nflowchart TD\n  A[Spec] --> B[Build]"
            },
            { "type": "image", "url": "https://example.com/chart.png", "width": 640 },
            { "type": "compare", "before": "/tmp/before.png", "after": "https://example.com/after.png" },
            { "type": "diff", "patch": "--- a/x.rs\n+++ b/x.rs\n@@ -1 +1 @@\n-old\n+new\n" },
            { "type": "log", "command": "echo ok", "every": 5, "lines": 50 },
            {
                "type": "choice",
                "question": "Which rollout?",
                "options": [
                    { "label": "Canary", "preview": "10% traffic" },
                    { "label": "Full", "preview": "100% traffic" }
                ]
            },
            { "type": "confirm", "summary": "Deploy build #42\nAffects prod" }
        ]
    })
}

#[test]
fn validates_all_14_core_blocks_and_reports_exact_json_pointers() {
    let valid = valid_all_14_blocks_payload();
    validate_view_input(&valid).expect("all 14 core blocks should pass validation");

    let bad_pane = json!({ "pane": "Bad_Slug!", "title": "T", "blocks": [{ "type": "markdown", "text": "hi" }] });
    let err = validate_view_input(&bad_pane).unwrap_err();
    assert!(err.starts_with("at /pane:"), "got: {err}");

    let bad_chart_horiz = json!({
        "pane": "c1",
        "title": "Chart",
        "blocks": [{ "type": "chart", "kind": "line", "horizontal": true, "y": [1, 2] }]
    });
    let err = validate_view_input(&bad_chart_horiz).unwrap_err();
    assert!(err.starts_with("at /blocks/0/horizontal:"), "got: {err}");

    let bad_chart_y = json!({
        "pane": "c2",
        "title": "Chart",
        "blocks": [{ "type": "chart", "kind": "bar", "y": [1, "oops"] }]
    });
    let err = validate_view_input(&bad_chart_y).unwrap_err();
    assert!(err.starts_with("at /blocks/0/y/1:"), "got: {err}");

    let bad_image_both = json!({
        "pane": "img",
        "title": "Img",
        "blocks": [{ "type": "image", "path": "/tmp/a.png", "url": "https://example.com/a.png" }]
    });
    let err = validate_view_input(&bad_image_both).unwrap_err();
    assert!(err.starts_with("at /blocks/0:"), "got: {err}");

    let bad_blueprint_dup = json!({
        "pane": "bp",
        "title": "BP",
        "blocks": [
            { "type": "blueprint", "text": "flowchart TD\nA-->B" },
            { "type": "blueprint", "text": "graph LR\nC-->D" }
        ]
    });
    let err = validate_view_input(&bad_blueprint_dup).unwrap_err();
    assert!(err.starts_with("at /blocks/1:"), "got: {err}");

    let bad_blueprint_hdr = json!({
        "pane": "bp2",
        "title": "BP",
        "blocks": [{ "type": "blueprint", "text": "sequenceDiagram\nA->>B: hi" }]
    });
    let err = validate_view_input(&bad_blueprint_hdr).unwrap_err();
    assert!(err.starts_with("at /blocks/0/text:"), "got: {err}");

    let bad_flow_edge = json!({
        "pane": "f1",
        "title": "Flow",
        "blocks": [{
            "type": "flow",
            "nodes": [{ "id": "a", "label": "A" }],
            "edges": [{ "from": "a", "to": "missing" }]
        }]
    });
    let err = validate_view_input(&bad_flow_edge).unwrap_err();
    assert!(err.starts_with("at /blocks/0/edges/0/to:"), "got: {err}");

    let bad_choice = json!({
        "pane": "ch",
        "title": "Choice",
        "blocks": [{ "type": "choice", "options": [{ "label": "Only one" }] }]
    });
    let err = validate_view_input(&bad_choice).unwrap_err();
    assert!(err.starts_with("at /blocks/0/options:"), "got: {err}");
}

#[test]
fn store_persists_thread_isolated_views_hydrates_mmd_and_prunes_after_7_days() {
    let tmp = TempDirGuard::new("store");
    let res = upsert_view_in(
        &tmp.path,
        &json!({
            "pane": "arch-plan",
            "title": "Architecture Plan",
            "thread_id": "thread:th-1",
            "blocks": [
                { "type": "blueprint", "text": "flowchart TD\n  A[Start] --> B[End]" }
            ]
        }),
    )
    .expect("upsert");
    assert!(!res.updated);
    let mmd_path = PathBuf::from(res.blueprint_path.as_ref().expect("blueprint_path"));
    assert!(mmd_path.is_file());

    // Edit .mmd on disk directly to verify live blueprint watch hydration
    let updated_mmd = "flowchart LR\n  A[Start] --> B[Verified]";
    std::fs::write(&mmd_path, updated_mmd).unwrap();

    let fetched = get_view_in(&tmp.path, "th-1", "arch-plan")
        .unwrap()
        .expect("view exists");
    assert_eq!(fetched.blocks[0]["text"], updated_mmd);
    assert!(list_views_in(&tmp.path, "other-thread").unwrap().is_empty());

    // Write an 8-day-old view and verify next upsert prunes it
    let old_dir = tmp.path.join(sanitize_thread_id("old-thread"));
    std::fs::create_dir_all(&old_dir).unwrap();
    let old_ts = now_ms().saturating_sub(SEVEN_DAYS_MS + 60_000);
    let old_view = ShowViewSpec {
        pane: "stale-pane".to_string(),
        title: "Old".to_string(),
        thread_id: "old-thread".to_string(),
        placement: ShowPlacement::Right,
        at: old_ts,
        updated_at: old_ts,
        version: 1,
        version_count: 1,
        url: None,
        cwd: None,
        blueprint_path: None,
        blocks: vec![json!({ "type": "markdown", "text": "old" })],
        surface_kind: None,
        surface_spec: None,
        closed: false,
        events: Vec::new(),
    };
    std::fs::write(
        old_dir.join("stale-pane.json"),
        serde_json::to_string(&old_view).unwrap(),
    )
    .unwrap();
    std::fs::write(
        old_dir.join("stale-pane.history.json"),
        serde_json::to_string(&vec![&old_view]).unwrap(),
    )
    .unwrap();

    let res2 = upsert_view_in(
        &tmp.path,
        &json!({
            "pane": "arch-plan",
            "title": "Architecture Plan v2",
            "thread_id": "th-1",
            "blocks": [{ "type": "markdown", "text": "updated" }]
        }),
    )
    .unwrap();
    assert!(res2.updated);
    assert!(!old_dir.join("stale-pane.json").exists());
    assert!(!old_dir.join("stale-pane.history.json").exists());

    assert!(delete_view_in(&tmp.path, "th-1", "arch-plan").unwrap());
    assert!(!mmd_path.exists());
    assert!(!tmp
        .path
        .join(sanitize_thread_id("th-1"))
        .join("arch-plan.history.json")
        .exists());
}

#[test]
fn answer_formatting_persistence_and_repeatable_vs_single_shot() {
    let tmp = TempDirGuard::new("answers");
    upsert_view_in(&tmp.path, &valid_all_14_blocks_payload()).unwrap();

    let choice_req = ShowAnswerRequest {
        thread_id: "th-abc".to_string(),
        pane: "full-14-demo".to_string(),
        block_index: 12,
        answer_type: "choice".to_string(),
        label: "Canary".to_string(),
        value: None,
    };
    let res_choice = record_and_deliver_answer_with(&tmp.path, &choice_req, |tid, prompt| {
        assert_eq!(tid, "th-abc");
        assert_eq!(
            prompt,
            "In the full-14-demo view I picked \"Canary\" for: Which rollout?."
        );
        Ok(Some("queued".to_string()))
    })
    .unwrap();
    assert!(res_choice.delivered_to_thread);
    assert_eq!(res_choice.view.blocks[12]["answered"], "Canary");

    let confirm_req = ShowAnswerRequest {
        thread_id: "th-abc".to_string(),
        pane: "full-14-demo".to_string(),
        block_index: 13,
        answer_type: "confirm".to_string(),
        label: "Confirm".to_string(),
        value: Some(json!(true)),
    };
    let (confirm_prompt, after_confirm) = record_answer_in(&tmp.path, &confirm_req).unwrap();
    assert_eq!(
        confirm_prompt,
        "In the full-14-demo view I confirmed: Deploy build #42."
    );
    assert_eq!(after_confirm.blocks[13]["answered"], "Confirm");

    let bp_req = ShowAnswerRequest {
        thread_id: "th-abc".to_string(),
        pane: "full-14-demo".to_string(),
        block_index: 7,
        answer_type: "blueprint".to_string(),
        label: "Build".to_string(),
        value: Some(json!({ "node": "B", "text": "Add retries" })),
    };
    let (bp_prompt, after_bp) = record_answer_in(&tmp.path, &bp_req).unwrap();
    assert_eq!(
        bp_prompt,
        "In the blueprint, about «Build» (box B): Add retries"
    );
    assert!(after_bp.blocks[7].get("answered").is_none());

    let comment_req = ShowAnswerRequest {
        thread_id: "th-abc".to_string(),
        pane: "full-14-demo".to_string(),
        block_index: 10,
        answer_type: "comment".to_string(),
        label: "Comment".to_string(),
        value: Some(json!({ "path": "x.rs", "line": 42, "text": "Use helper" })),
    };
    let comment_prompt = format_answer_text("full-14-demo", &comment_req, None);
    assert_eq!(
        comment_prompt,
        "In the full-14-demo view I commented on x.rs:42: Use helper"
    );
}

#[test]
fn log_command_requires_explicit_approval_and_browser_export_escapes_html() {
    let tmp = TempDirGuard::new("log-export");
    let gate = LogApprovalGate::new();

    upsert_view_in(
        &tmp.path,
        &json!({
            "pane": "ops-check",
            "title": "<script>alert(1)</script> Ops",
            "thread_id": "th-ops",
            "placement": "browser",
            "blocks": [
                { "type": "log", "command": "echo kite_log_ok", "every": 5, "lines": 20 }
            ]
        }),
    )
    .unwrap();

    // Without approval, command MUST NOT execute
    let unapproved = run_log_command_in(
        &tmp.path,
        &ShowLogRunRequest {
            thread_id: "th-ops".to_string(),
            pane: "ops-check".to_string(),
            block_index: 0,
            approve: None,
        },
        &gate,
    )
    .unwrap();
    assert!(!unapproved.approved);
    assert!(unapproved.requires_approval);
    assert!(unapproved.stdout.is_empty());

    // With explicit approval, executes cleanly
    let approved = run_log_command_in(
        &tmp.path,
        &ShowLogRunRequest {
            thread_id: "th-ops".to_string(),
            pane: "ops-check".to_string(),
            block_index: 0,
            approve: Some(true),
        },
        &gate,
    )
    .unwrap();
    assert!(approved.approved);
    assert!(!approved.requires_approval);
    assert!(approved.stdout.contains("kite_log_ok"));

    let exported = export_browser_page_in(&tmp.path, "th-ops", "ops-check").unwrap();
    assert!(exported.file_url.starts_with("file:///"));
    let html = std::fs::read_to_string(&exported.file_path).unwrap();
    assert!(!html.contains("<script>alert(1)</script>"));
    assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
}

#[test]
fn version_history_increments_caps_at_max_and_preserves_snapshots() {
    let tmp = TempDirGuard::new("versions");

    let r1 = upsert_view_in(
        &tmp.path,
        &json!({
            "pane": "metrics",
            "title": "Metrics v1",
            "thread_id": "th-ver",
            "blocks": [
                { "type": "markdown", "text": "First draft" }
            ]
        }),
    )
    .unwrap();
    assert!(!r1.updated);
    assert_eq!(r1.view.version, 1);
    assert_eq!(r1.view.version_count, 1);
    assert!(r1.message.contains("v1"), "msg: {}", r1.message);

    let r2 = upsert_view_in(
        &tmp.path,
        &json!({
            "pane": "metrics",
            "title": "Metrics v2",
            "thread_id": "th-ver",
            "blocks": [
                { "type": "stats", "items": [{ "label": "P95", "value": 42 }] },
                { "type": "chart", "kind": "line", "x": ["A", "B"], "y": [10, 20] },
                { "type": "stats", "items": [{ "label": "QPS", "value": 900 }] }
            ]
        }),
    )
    .unwrap();
    assert!(r2.updated);
    assert_eq!(r2.view.version, 2);
    assert_eq!(r2.view.version_count, 2);
    assert!(r2.message.contains("v2"), "msg: {}", r2.message);

    let r3 = upsert_view_in(
        &tmp.path,
        &json!({
            "pane": "metrics",
            "title": "Metrics v3",
            "thread_id": "th-ver",
            "blocks": [
                {
                    "type": "choice",
                    "question": "Pick tier?",
                    "options": [{ "label": "Pro" }, { "label": "Team" }]
                }
            ]
        }),
    )
    .unwrap();
    assert_eq!(r3.view.version, 3);
    assert_eq!(r3.view.version_count, 3);
    assert!(r3.message.contains("v3"), "msg: {}", r3.message);

    // list_views_in must NOT treat *.history.json as a phantom view
    let views = list_views_in(&tmp.path, "th-ver").unwrap();
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].version, 3);
    assert_eq!(views[0].version_count, 3);

    // list_versions_in returns newest-first summaries
    let summaries = list_versions_in(&tmp.path, "th-ver", "metrics").unwrap();
    assert_eq!(
        summaries.iter().map(|s| s.version).collect::<Vec<_>>(),
        vec![3, 2, 1]
    );
    assert_eq!(summaries[0].title, "Metrics v3");
    assert_eq!(summaries[0].block_count, 1);
    assert_eq!(summaries[0].block_types, vec!["choice"]);
    assert_eq!(summaries[1].title, "Metrics v2");
    assert_eq!(summaries[1].block_count, 3);
    assert_eq!(summaries[1].block_types, vec!["stats", "chart"]);
    assert_eq!(summaries[2].title, "Metrics v1");
    assert_eq!(summaries[2].block_types, vec!["markdown"]);

    // get_version_in returns exact snapshot with version_count populated
    let v1 = get_version_in(&tmp.path, "th-ver", "metrics", 1)
        .unwrap()
        .expect("v1 exists");
    assert_eq!(v1.version, 1);
    assert_eq!(v1.version_count, 3);
    assert_eq!(v1.title, "Metrics v1");
    assert_eq!(v1.blocks[0]["text"], "First draft");

    assert!(get_version_in(&tmp.path, "th-ver", "metrics", 0)
        .unwrap()
        .is_none());
    assert!(get_version_in(&tmp.path, "th-ver", "metrics", 99)
        .unwrap()
        .is_none());

    // record_answer_in also updates matching snapshot in .history.json
    let (_, answered_view) = record_answer_in(
        &tmp.path,
        &ShowAnswerRequest {
            thread_id: "th-ver".to_string(),
            pane: "metrics".to_string(),
            block_index: 0,
            answer_type: "choice".to_string(),
            label: "Pro".to_string(),
            value: None,
        },
    )
    .unwrap();
    assert_eq!(answered_view.blocks[0]["answered"], "Pro");
    let v3_after_answer = get_version_in(&tmp.path, "th-ver", "metrics", 3)
        .unwrap()
        .expect("v3 exists");
    assert_eq!(v3_after_answer.blocks[0]["answered"], "Pro");

    // Upsert up to v12 and verify MAX_VIEW_HISTORY = 10 cap
    for i in 4..=12 {
        let res = upsert_view_in(
            &tmp.path,
            &json!({
                "pane": "metrics",
                "title": format!("Metrics v{i}"),
                "thread_id": "th-ver",
                "blocks": [{ "type": "markdown", "text": format!("Body {i}") }]
            }),
        )
        .unwrap();
        assert_eq!(res.view.version, i);
        assert_eq!(
            res.view.version_count,
            (i as usize).min(MAX_VIEW_HISTORY) as u32
        );
    }

    let capped_summaries = list_versions_in(&tmp.path, "th-ver", "metrics").unwrap();
    assert_eq!(capped_summaries.len(), MAX_VIEW_HISTORY);
    assert_eq!(
        capped_summaries.iter().map(|s| s.version).collect::<Vec<_>>(),
        vec![12, 11, 10, 9, 8, 7, 6, 5, 4, 3]
    );
    assert!(get_version_in(&tmp.path, "th-ver", "metrics", 1)
        .unwrap()
        .is_none());
    assert!(get_version_in(&tmp.path, "th-ver", "metrics", 2)
        .unwrap()
        .is_none());
    let v3_retained = get_version_in(&tmp.path, "th-ver", "metrics", 3)
        .unwrap()
        .expect("v3 retained at cap boundary");
    assert_eq!(v3_retained.version_count, MAX_VIEW_HISTORY as u32);

    assert!(delete_view_in(&tmp.path, "th-ver", "metrics").unwrap());
    assert!(list_versions_in(&tmp.path, "th-ver", "metrics")
        .unwrap()
        .is_empty());
}

#[test]
fn legacy_view_without_history_backfills_on_update_and_lists_single_version() {
    let tmp = TempDirGuard::new("legacy-version");
    let t_dir = tmp.path.join(sanitize_thread_id("th-legacy"));
    std::fs::create_dir_all(&t_dir).unwrap();

    // Legacy JSON written before version/versionCount fields or .history.json existed
    let legacy_json = json!({
        "pane": "legacy-pane",
        "title": "Legacy Title",
        "threadId": "th-legacy",
        "placement": "right",
        "at": 1000,
        "updatedAt": 2000,
        "blocks": [{ "type": "markdown", "text": "Legacy body" }]
    });
    std::fs::write(
        t_dir.join("legacy-pane.json"),
        serde_json::to_string_pretty(&legacy_json).unwrap(),
    )
    .unwrap();

    let current = get_view_in(&tmp.path, "th-legacy", "legacy-pane")
        .unwrap()
        .expect("legacy view loads");
    assert_eq!(current.version, 1);
    assert_eq!(current.version_count, 1);

    let before_summaries = list_versions_in(&tmp.path, "th-legacy", "legacy-pane").unwrap();
    assert_eq!(before_summaries.len(), 1);
    assert_eq!(before_summaries[0].version, 1);
    assert_eq!(before_summaries[0].title, "Legacy Title");

    let v1_direct = get_version_in(&tmp.path, "th-legacy", "legacy-pane", 1)
        .unwrap()
        .expect("v1 fallback loads from current json");
    assert_eq!(v1_direct.title, "Legacy Title");
    assert_eq!(v1_direct.version_count, 1);

    let missing_pane = list_versions_in(&tmp.path, "th-legacy", "does-not-exist").unwrap();
    assert!(missing_pane.is_empty());

    // First upsert backfills v1 into .history.json and creates v2
    let upserted = upsert_view_in(
        &tmp.path,
        &json!({
            "pane": "legacy-pane",
            "title": "Upgraded Title",
            "thread_id": "th-legacy",
            "blocks": [{ "type": "markdown", "text": "New body" }]
        }),
    )
    .unwrap();
    assert!(upserted.updated);
    assert_eq!(upserted.view.version, 2);
    assert_eq!(upserted.view.version_count, 2);

    let after_summaries = list_versions_in(&tmp.path, "th-legacy", "legacy-pane").unwrap();
    assert_eq!(
        after_summaries.iter().map(|s| s.version).collect::<Vec<_>>(),
        vec![2, 1]
    );
    let backfilled_v1 = get_version_in(&tmp.path, "th-legacy", "legacy-pane", 1)
        .unwrap()
        .expect("backfilled v1 exists");
    assert_eq!(backfilled_v1.title, "Legacy Title");
    assert_eq!(backfilled_v1.version_count, 2);
}

#[test]
fn validates_prototype_block_constraints_and_remediation_pointers() {
    use super::validation::MAX_PROTOTYPE_HTML_BYTES;

    let valid_inline = json!({
        "pane": "proto-inline",
        "title": "Inline Prototype",
        "blocks": [{
            "type": "prototype",
            "html": "<!doctype html><html><body><h1>Hello</h1></body></html>",
            "viewport": "Tablet",
            "width": 768,
            "height": 1024,
            "caption": "Tablet preview",
            "variantLabel": "V1",
            "screenId": "scr-1",
            "projectId": "proj-1",
            "source": "generator",
            "allowExternalAssets": false
        }]
    });
    validate_view_input(&valid_inline).expect("valid inline prototype should pass");

    let valid_file = json!({
        "pane": "proto-file",
        "title": "File Prototype",
        "blocks": [{
            "type": "prototype",
            "htmlPath": "/tmp/prototypes/index.HTM",
            "screenshotPath": "/tmp/prototypes/preview.png",
            "screenshotUrl": "https://example.com/preview.png",
            "viewport": "mobile"
        }]
    });
    validate_view_input(&valid_file).expect("valid file prototype should pass");

    let missing_source = json!({
        "pane": "proto-empty",
        "title": "Empty",
        "blocks": [{ "type": "prototype", "caption": "No source" }]
    });
    let err = validate_view_input(&missing_source).unwrap_err();
    assert!(err.starts_with("at /blocks/0:"), "got: {err}");

    let oversized = "a".repeat(MAX_PROTOTYPE_HTML_BYTES + 1);
    let too_big = json!({
        "pane": "proto-big",
        "title": "Big",
        "blocks": [{ "type": "prototype", "html": oversized }]
    });
    let err = validate_view_input(&too_big).unwrap_err();
    assert!(err.starts_with("at /blocks/0/html:"), "got: {err}");

    let bad_ext = json!({
        "pane": "proto-ext",
        "title": "Bad Ext",
        "blocks": [{ "type": "prototype", "htmlPath": "/tmp/prototypes/app.js" }]
    });
    let err = validate_view_input(&bad_ext).unwrap_err();
    assert!(err.starts_with("at /blocks/0/htmlPath:"), "got: {err}");

    let traversal = json!({
        "pane": "proto-trav",
        "title": "Traversal",
        "blocks": [{ "type": "prototype", "path": "/tmp/../etc/index.html" }]
    });
    let err = validate_view_input(&traversal).unwrap_err();
    assert!(err.starts_with("at /blocks/0/path:"), "got: {err}");

    let relative_path = json!({
        "pane": "proto-rel",
        "title": "Relative",
        "blocks": [{ "type": "prototype", "htmlPath": "relative/index.html" }]
    });
    let err = validate_view_input(&relative_path).unwrap_err();
    assert!(err.starts_with("at /blocks/0/htmlPath:"), "got: {err}");

    let bad_viewport = json!({
        "pane": "proto-vp",
        "title": "Viewport",
        "blocks": [{ "type": "prototype", "html": "<p>ok</p>", "viewport": "watch" }]
    });
    let err = validate_view_input(&bad_viewport).unwrap_err();
    assert!(err.starts_with("at /blocks/0/viewport:"), "got: {err}");

    let bad_width = json!({
        "pane": "proto-width",
        "title": "Width",
        "blocks": [{ "type": "prototype", "html": "<p>ok</p>", "width": 50 }]
    });
    let err = validate_view_input(&bad_width).unwrap_err();
    assert!(err.starts_with("at /blocks/0/width:"), "got: {err}");

    let bad_screenshot_url = json!({
        "pane": "proto-ss-url",
        "title": "SS URL",
        "blocks": [{ "type": "prototype", "html": "<p>ok</p>", "screenshotUrl": "ftp://example.com/a.png" }]
    });
    let err = validate_view_input(&bad_screenshot_url).unwrap_err();
    assert!(err.starts_with("at /blocks/0/screenshotUrl:"), "got: {err}");
}

#[test]
fn prototype_answers_are_repeatable_and_format_implement_and_feedback_prompts() {
    let tmp = TempDirGuard::new("prototype-answers");
    upsert_view_in(
        &tmp.path,
        &json!({
            "pane": "landing-proto",
            "title": "Landing Prototype",
            "thread_id": "th-proto",
            "blocks": [{
                "type": "prototype",
                "htmlPath": "/tmp/screens/landing/index.html",
                "screenshotPath": "/tmp/screens/landing/preview.png",
                "screenId": "scr-landing-01",
                "variantLabel": "Hero Split"
            }]
        }),
    )
    .unwrap();

    let (feedback_prompt, view_after_feedback) = record_answer_in(
        &tmp.path,
        &ShowAnswerRequest {
            thread_id: "th-proto".to_string(),
            pane: "landing-proto".to_string(),
            block_index: 0,
            answer_type: "prototype".to_string(),
            label: "Pedir ajuste".to_string(),
            value: Some(json!({
                "action": "feedback",
                "note": "Make the primary CTA higher contrast"
            })),
        },
    )
    .unwrap();
    assert!(
        feedback_prompt.contains("Hero Split")
            && feedback_prompt.contains("Make the primary CTA higher contrast")
            && feedback_prompt.contains("scr-landing-01")
            && feedback_prompt.contains("/tmp/screens/landing/index.html"),
        "got: {feedback_prompt}"
    );
    assert!(
        view_after_feedback.blocks[0].get("answered").is_none(),
        "prototype answers must remain repeatable without locking 'answered'"
    );

    let (implement_prompt, view_after_implement) = record_answer_in(
        &tmp.path,
        &ShowAnswerRequest {
            thread_id: "th-proto".to_string(),
            pane: "landing-proto".to_string(),
            block_index: 0,
            answer_type: "prototype".to_string(),
            label: "Implementar esta vista".to_string(),
            value: Some(json!({
                "action": "implement",
                "note": "Use existing token variables"
            })),
        },
    )
    .unwrap();
    assert!(
        implement_prompt.contains("approved implementing prototype")
            && implement_prompt.contains("Hero Split")
            && implement_prompt.contains("scr-landing-01")
            && implement_prompt.contains("/tmp/screens/landing/preview.png")
            && implement_prompt.contains("Use existing token variables"),
        "got: {implement_prompt}"
    );
    assert!(view_after_implement.blocks[0].get("answered").is_none());
}

#[test]
fn browser_export_renders_prototype_in_sandboxed_escaped_srcdoc_iframe() {
    let tmp = TempDirGuard::new("prototype-export");
    upsert_view_in(
        &tmp.path,
        &json!({
            "pane": "proto-export",
            "title": "Exportable Prototype",
            "thread_id": "th-export",
            "placement": "browser",
            "blocks": [{
                "type": "prototype",
                "html": "<html><body><h1>Hi</h1><script>alert('xss')</script></body></html>",
                "viewport": "desktop",
                "variantLabel": "Clean Card",
                "caption": "Preview <escaped>"
            }]
        }),
    )
    .unwrap();

    let exported = export_browser_page_in(&tmp.path, "th-export", "proto-export").unwrap();
    let html = std::fs::read_to_string(&exported.file_path).unwrap();
    assert!(html.contains(r#"<iframe class="prototype-frame" sandbox="allow-scripts" srcdoc="#));
    assert!(html.contains("&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;"));
    assert!(!html.contains("<script>alert('xss')</script>"));
    assert!(html.contains("Preview &lt;escaped&gt;"));
    assert!(html.contains("Clean Card"));
}
