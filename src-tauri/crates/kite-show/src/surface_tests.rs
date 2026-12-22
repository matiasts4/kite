//! Comprehensive unit tests for the unified Inline Interactive Surfaces engine.

use std::path::{Path, PathBuf};

use serde_json::json;

use crate::store::{apply_surface_event_with, get_view_in, upsert_view_in};
use crate::surface::mode::{
    read_agent_ui_mode_with_env_in, write_agent_ui_mode_in, AgentUiMode,
};
use crate::surface::{
    normalize_icon, normalize_surface_spec, parse_code_ref, patch_surface_spec, summarize_surface,
    SurfaceColor, SurfaceEventRequest, SurfaceKind,
};
use crate::types::ShowPlacement;

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "kite-show-surface-{prefix}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self { path: dir }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

#[test]
fn colors_and_icons_normalize_synonyms_and_aliases() {
    assert_eq!(SurfaceColor::parse("orange"), Some(SurfaceColor::Yellow));
    assert_eq!(SurfaceColor::parse("amber"), Some(SurfaceColor::Yellow));
    assert_eq!(SurfaceColor::parse("violet"), Some(SurfaceColor::Purple));
    assert_eq!(SurfaceColor::parse("indigo"), Some(SurfaceColor::Purple));
    assert_eq!(SurfaceColor::parse("cyan"), Some(SurfaceColor::Teal));
    assert_eq!(SurfaceColor::parse("aqua"), Some(SurfaceColor::Teal));
    assert_eq!(SurfaceColor::parse("magenta"), Some(SurfaceColor::Pink));
    assert_eq!(SurfaceColor::parse("rose"), Some(SurfaceColor::Pink));
    assert_eq!(SurfaceColor::parse("grey"), Some(SurfaceColor::Gray));
    assert_eq!(SurfaceColor::parse("slate"), Some(SurfaceColor::Gray));
    assert_eq!(SurfaceColor::parse("neutral"), Some(SurfaceColor::Gray));
    assert_eq!(SurfaceColor::parse("unknown-color"), None);

    assert_eq!(normalize_icon("postgres"), Some("database"));
    assert_eq!(normalize_icon("redis"), Some("zap"));
    assert_eq!(normalize_icon("api"), Some("server"));
    assert_eq!(normalize_icon("k8s"), Some("container"));
    assert_eq!(normalize_icon("llm"), Some("sparkles"));
    assert_eq!(normalize_icon("lambda"), Some("square-function"));
    assert_eq!(normalize_icon("auth"), Some("fingerprint-pattern"));
    assert_eq!(normalize_icon("browser"), Some("globe"));
    assert_eq!(normalize_icon("s3"), Some("archive"));
    assert_eq!(normalize_icon("nonexistent-glyph"), None);
}

#[test]
fn code_ref_parses_shorthand_and_enforces_workspace_confinement() {
    let ws = Path::new("/workspace/app");
    let r1 = parse_code_ref(&json!("src\\lib\\mod.rs:12-24"), Some(ws), "/ref")
        .unwrap()
        .unwrap();
    assert_eq!(r1.path, "src/lib/mod.rs");
    assert_eq!(r1.line, Some(12));
    assert_eq!(r1.end_line, Some(24));

    let r2 = parse_code_ref(
        &json!("file:///workspace/app/src/main.rs:5"),
        Some(ws),
        "/ref",
    )
    .unwrap()
    .unwrap();
    assert_eq!(r2.path, "src/main.rs");
    assert_eq!(r2.line, Some(5));

    // Reject path traversal, UNC, outside workspace, and inverted line ranges
    assert!(parse_code_ref(&json!("../secret.env"), Some(ws), "/ref").is_err());
    assert!(parse_code_ref(&json!("\\\\server\\share\\file.rs"), Some(ws), "/ref").is_err());
    assert!(parse_code_ref(&json!("/etc/passwd"), Some(ws), "/ref").is_err());
    assert!(parse_code_ref(&json!({ "path": "a.rs", "line": 20, "endLine": 10 }), Some(ws), "/ref").is_err());
}

#[test]
fn diagram_normalize_patch_cascade_and_summary() {
    let spec = normalize_surface_spec(
        SurfaceKind::Diagram,
        &json!({
            "groups": [{ "id": "core", "label": "Core", "color": "indigo" }],
            "nodes": [
                { "id": "api", "label": "API", "kind": "service", "group": "core", "icon": "api", "color": "amber" },
                { "id": "db", "label": "Postgres", "kind": "database", "icon": "postgres" }
            ],
            "edges": [
                { "from": "api", "to": "db", "label": "queries", "style": "data" },
                { "from": "api", "to": "db", "label": "writes", "style": "sync" }
            ]
        }),
        None,
    )
    .unwrap();

    assert_eq!(spec["direction"], "LR");
    assert_eq!(spec["groups"][0]["color"], "purple");
    assert_eq!(spec["nodes"][0]["color"], "yellow");
    assert_eq!(spec["nodes"][0]["icon"], "server");
    assert_eq!(spec["edges"][0]["id"], "api->db");
    assert_eq!(spec["edges"][1]["id"], "api->db#2");

    // Patch: clear group via remove.groups, clear node description with null, remove node cascades edges
    let patched = patch_surface_spec(
        SurfaceKind::Diagram,
        &spec,
        &json!({
            "nodes": [{ "id": "cache", "label": "Redis", "kind": "cache", "icon": "redis" }],
            "edges": [{ "from": "api", "to": "cache", "style": "async" }],
            "remove": { "groups": ["core"], "nodes": ["db"] }
        }),
        None,
    )
    .unwrap();
    assert_eq!(patched["groups"].as_array().unwrap().len(), 0);
    assert!(patched["nodes"][0].get("group").is_none());
    assert_eq!(patched["edges"].as_array().unwrap().len(), 1);
    assert_eq!(patched["edges"][0]["to"], "cache");

    let summary = summarize_surface(SurfaceKind::Diagram, "arch", "System", 2, &patched);
    assert!(summary.contains("2 node(s)"));
    assert!(summary.contains("1 edge(s)"));
}

#[test]
fn diagram_supports_compact_node_and_edge_shorthands() {
    let spec = normalize_surface_spec(
        SurfaceKind::Diagram,
        &json!({
            "direction": "LR",
            "nodes": [
                "gw: API Gateway",
                "worker",
                "db[database]: Postgres Primary"
            ],
            "edges": [
                "gw->worker: Dispatch",
                "worker-->db: Async write",
                "gw==>db: Bulk read"
            ]
        }),
        None,
    )
    .unwrap();

    assert_eq!(spec["nodes"][0]["id"], "gw");
    assert_eq!(spec["nodes"][0]["label"], "API Gateway");
    assert_eq!(spec["nodes"][0]["kind"], "service");
    assert_eq!(spec["nodes"][1]["id"], "worker");
    assert_eq!(spec["nodes"][1]["label"], "worker");
    assert_eq!(spec["nodes"][2]["id"], "db");
    assert_eq!(spec["nodes"][2]["label"], "Postgres Primary");
    assert_eq!(spec["nodes"][2]["kind"], "database");

    assert_eq!(spec["edges"][0]["from"], "gw");
    assert_eq!(spec["edges"][0]["to"], "worker");
    assert_eq!(spec["edges"][0]["label"], "Dispatch");
    assert_eq!(spec["edges"][0]["style"], "sync");
    assert_eq!(spec["edges"][1]["style"], "async");
    assert_eq!(spec["edges"][1]["label"], "Async write");
    assert_eq!(spec["edges"][2]["style"], "data");
    assert_eq!(spec["edges"][2]["label"], "Bulk read");

    // Patching with shorthands works seamlessly too
    let patched = patch_surface_spec(
        SurfaceKind::Diagram,
        &spec,
        &json!({
            "nodes": ["cache[cache]: Redis Hot"],
            "edges": ["worker->cache: Lookup: hot-->cold"]
        }),
        None,
    )
    .unwrap();
    assert_eq!(patched["nodes"].as_array().unwrap().len(), 4);
    assert_eq!(patched["nodes"][3]["kind"], "cache");
    assert_eq!(patched["edges"][3]["style"], "sync");
    assert_eq!(patched["edges"][3]["label"], "Lookup: hot-->cold");

    // Unknown node in shorthand edge is rejected cleanly
    let err = normalize_surface_spec(
        SurfaceKind::Diagram,
        &json!({
            "nodes": ["gw: Gateway"],
            "edges": ["gw->missing: Fail"]
        }),
        None,
    )
    .unwrap_err();
    assert!(err.contains("unknown node 'missing'"), "got: {err}");

    // Invalid arrow or invalid kind in shorthand is rejected
    assert!(normalize_surface_spec(
        SurfaceKind::Diagram,
        &json!({ "nodes": ["gw: Gateway"], "edges": ["gw-bad-edge"] }),
        None,
    )
    .is_err());
    assert!(normalize_surface_spec(
        SurfaceKind::Diagram,
        &json!({ "nodes": ["x[bogus]: Bad"] }),
        None,
    )
    .is_err());
}

#[test]
fn sequence_erd_state_and_timeline_cover_all_canvas_kinds() {
    // Sequence: auto-derived participants, 1-based fragment refs, reorder via `at`
    let seq = normalize_surface_spec(
        SurfaceKind::Sequence,
        &json!({
            "messages": [
                { "id": "m1", "from": "client", "to": "api", "label": "POST /login" },
                { "id": "m2", "from": "api", "to": "api", "label": "verify" }
            ],
            "fragments": [{ "kind": "opt", "label": "MFA", "from": 1, "to": 2 }]
        }),
        None,
    )
    .unwrap();
    assert_eq!(seq["participants"].as_array().unwrap().len(), 2);
    assert_eq!(seq["messages"][1]["kind"], "self");
    assert_eq!(seq["fragments"][0]["from"], "m1");
    let seq_p = patch_surface_spec(
        SurfaceKind::Sequence,
        &seq,
        &json!({ "messages": [{ "id": "m2", "at": 1 }] }),
        None,
    )
    .unwrap();
    assert_eq!(seq_p["messages"][0]["id"], "m2");

    // ERD: auto FK relation + cardinality inference + remove.columns
    let erd = normalize_surface_spec(
        SurfaceKind::Erd,
        &json!({
            "tables": [
                { "id": "users", "columns": [{ "name": "id", "type": "uuid", "pk": true }] },
                { "id": "orders", "columns": [
                    { "name": "id", "pk": true },
                    { "name": "user_id", "fk": "users.id" }
                ]}
            ]
        }),
        None,
    )
    .unwrap();
    assert_eq!(erd["relations"].as_array().unwrap().len(), 1);
    assert_eq!(erd["relations"][0]["cardinality"], "n-1");
    let erd_p = patch_surface_spec(
        SurfaceKind::Erd,
        &erd,
        &json!({ "remove": { "columns": ["orders.user_id"] } }),
        None,
    )
    .unwrap();
    assert_eq!(erd_p["relations"].as_array().unwrap().len(), 0);

    // State: composite groups, transitions, current state
    let st = normalize_surface_spec(
        SurfaceKind::State,
        &json!({
            "groups": [{ "id": "active", "label": "Active" }],
            "states": [
                { "id": "idle", "kind": "initial" },
                { "id": "running", "group": "active" },
                { "id": "done", "kind": "final" }
            ],
            "transitions": [{ "from": "idle", "to": "running", "event": "start" }],
            "current": "running"
        }),
        None,
    )
    .unwrap();
    assert_eq!(st["current"], "running");

    // Timeline: progress 0..1 scaling, critical path, cycle rejection, >1825d span rejection
    let tl = normalize_surface_spec(
        SurfaceKind::Timeline,
        &json!({
            "tasks": [
                { "id": "t1", "label": "Design", "start": "2026-01-01", "duration": 5, "progress": 0.5 },
                { "id": "t2", "label": "Build", "start": "2026-01-06", "end": "2026-01-15", "dependsOn": ["t1"] }
            ]
        }),
        None,
    )
    .unwrap();
    assert_eq!(tl["tasks"][0]["progress"], 50);
    let tl_sum = summarize_surface(SurfaceKind::Timeline, "plan", "Roadmap", 1, &tl);
    assert!(tl_sum.contains("Critical path"));
    assert!(tl_sum.contains("t1 -> t2"));

    let cycle_err = normalize_surface_spec(
        SurfaceKind::Timeline,
        &json!({
            "tasks": [
                { "id": "a", "label": "A", "start": "2026-01-01", "dependsOn": ["b"] },
                { "id": "b", "label": "B", "start": "2026-01-02", "dependsOn": ["a"] }
            ]
        }),
        None,
    )
    .unwrap_err();
    assert!(cycle_err.contains("cycle"));
    assert!(cycle_err.contains("a -> b -> a"));

    let span_err = normalize_surface_spec(
        SurfaceKind::Timeline,
        &json!({
            "tasks": [
                { "id": "a", "label": "A", "start": "2020-01-01", "end": "2026-06-01" }
            ]
        }),
        None,
    )
    .unwrap_err();
    assert!(span_err.contains("1825"));
}

#[test]
fn table_form_checklist_kanban_chart_review_html_normalize_and_patch() {
    // Table
    let tbl = normalize_surface_spec(
        SurfaceKind::Table,
        &json!({
            "columns": [{ "key": "name", "label": "Name" }, { "key": "score", "type": "number" }],
            "rows": [{ "id": "r1", "cells": { "name": "Alpha", "score": 95 } }],
            "selection": ["r1"]
        }),
        None,
    )
    .unwrap();
    assert_eq!(tbl["selectable"], true);
    assert_eq!(tbl["editable"], false);

    // Form: patch reopens submitted unless patch.submitted == true
    let frm = normalize_surface_spec(
        SurfaceKind::Form,
        &json!({
            "fields": [{ "id": "env", "type": "select", "label": "Env", "options": ["dev", "prod"], "default": "dev" }],
            "submitted": true
        }),
        None,
    )
    .unwrap();
    assert_eq!(frm["submitted"], true);
    let frm_p = patch_surface_spec(
        SurfaceKind::Form,
        &frm,
        &json!({ "values": { "env": "prod" } }),
        None,
    )
    .unwrap();
    assert_eq!(frm_p["submitted"], false);

    // Checklist: run: true -> idle, 1-level nesting ok, 2nd level rejected
    let chk = normalize_surface_spec(
        SurfaceKind::Checklist,
        &json!({
            "run": true,
            "items": [{ "id": "s1", "label": "Step 1", "items": [{ "id": "s1a", "label": "Sub 1" }] }]
        }),
        None,
    )
    .unwrap();
    assert_eq!(chk["run"], "idle");
    assert!(normalize_surface_spec(
        SurfaceKind::Checklist,
        &json!({
            "items": [{ "id": "a", "label": "A", "items": [{ "id": "b", "label": "B", "items": [{ "id": "c", "label": "C" }] }] }]
        }),
        None
    )
    .is_err());

    // Kanban
    let kb = normalize_surface_spec(
        SurfaceKind::Kanban,
        &json!({
            "columns": [{ "id": "todo", "label": "Todo" }, { "id": "doing", "label": "Doing", "starts": true, "limit": 2 }],
            "cards": [{ "id": "c1", "title": "Fix bug", "column": "todo", "tags": ["p0"] }]
        }),
        None,
    )
    .unwrap();
    let kb_p = patch_surface_spec(
        SurfaceKind::Kanban,
        &kb,
        &json!({ "cards": [{ "id": "c1", "column": "doing", "agentId": "thread-42" }] }),
        None,
    )
    .unwrap();
    assert_eq!(kb_p["cards"][0]["agentId"], "thread-42");

    // Chart: rejects negative values for pie/donut
    assert!(normalize_surface_spec(
        SurfaceKind::Chart,
        &json!({
            "type": "pie",
            "labels": ["A", "B"],
            "series": [{ "name": "S", "values": [10, -5] }]
        }),
        None
    )
    .is_err());
    let scatter = normalize_surface_spec(
        SurfaceKind::Chart,
        &json!({
            "type": "scatter",
            "series": [{ "name": "Latency", "points": [{ "x": 1, "y": 2.5 }] }]
        }),
        None,
    )
    .unwrap();
    assert_eq!(scatter["type"], "scatter");

    // Review: Myers diff from before/after + patch applied
    let rev = normalize_surface_spec(
        SurfaceKind::Review,
        &json!({
            "summary": "Refactor auth",
            "files": [{
                "path": "src/auth.rs",
                "before": "line1\nline2\nold_line\nline4\nline5",
                "after": "line1\nline2\nnew_line\nline4\nline5"
            }]
        }),
        None,
    )
    .unwrap();
    let hunk_id = rev["files"][0]["hunks"][0]["id"].as_str().unwrap().to_string();
    let rev_p = patch_surface_spec(
        SurfaceKind::Review,
        &rev,
        &json!({ "applied": [hunk_id] }),
        None,
    )
    .unwrap();
    assert_eq!(rev_p["files"][0]["hunks"][0]["applied"], true);

    // HTML: height clamp, 1-level data merge, strict CSP validation, 512 KiB limit
    let html = normalize_surface_spec(
        SurfaceKind::Html,
        &json!({
            "html": "<div>Hello</div>",
            "height": 50,
            "data": { "a": 1, "b": 2 },
            "csp": { "connectDomains": ["https://api.example.com", "http://localhost:3000"] }
        }),
        None,
    )
    .unwrap();
    assert_eq!(html["height"], 120);
    let html_p = patch_surface_spec(
        SurfaceKind::Html,
        &html,
        &json!({ "data": { "b": null, "c": 3 } }),
        None,
    )
    .unwrap();
    assert_eq!(html_p["data"], json!({ "a": 1, "c": 3 }));

    // Reject wildcard TLD & oversized HTML
    assert!(normalize_surface_spec(
        SurfaceKind::Html,
        &json!({ "html": "<p>x</p>", "csp": { "connectDomains": ["https://*.com"] } }),
        None
    )
    .is_err());
    let big = "a".repeat(512 * 1024 + 1);
    assert!(normalize_surface_spec(SurfaceKind::Html, &json!({ "html": big }), None).is_err());
}

#[test]
fn agent_ui_mode_persists_atomically_and_honors_env_override() {
    let tmp = TempDir::new("mode");
    assert_eq!(
        read_agent_ui_mode_with_env_in(&tmp.path, None),
        AgentUiMode::Proactive
    );
    write_agent_ui_mode_in(&tmp.path, AgentUiMode::WhenAsked).unwrap();
    assert_eq!(
        read_agent_ui_mode_with_env_in(&tmp.path, None),
        AgentUiMode::WhenAsked
    );
    assert_eq!(
        read_agent_ui_mode_with_env_in(&tmp.path, Some("off")),
        AgentUiMode::Off
    );
    write_agent_ui_mode_in(&tmp.path, AgentUiMode::Off).unwrap();
    assert_eq!(
        read_agent_ui_mode_with_env_in(&tmp.path, None),
        AgentUiMode::Off
    );
}

#[test]
fn unified_lifecycle_optimistic_conflict_and_legacy_inline_default() {
    let tmp = TempDir::new("lifecycle");

    // 1. Auto-generated id ui-1, default placement Inline
    let created = upsert_view_in(
        &tmp.path,
        &json!({
            "action": "show",
            "thread_id": "t1",
            "kind": "diagram",
            "title": "Arch",
            "spec": { "nodes": [{ "id": "a", "label": "A" }] }
        }),
    )
    .unwrap();
    assert_eq!(created.view.pane, "ui-1");
    assert_eq!(created.view.placement, ShowPlacement::Inline);
    assert_eq!(created.view.version, 1);
    assert_eq!(created.surface_kind, Some(SurfaceKind::Diagram));
    assert!(!created.closed);

    // 2. Patch update increments version to 2
    let updated = upsert_view_in(
        &tmp.path,
        &json!({
            "action": "update",
            "thread_id": "t1",
            "id": "ui-1",
            "patch": { "nodes": [{ "id": "b", "label": "B" }] }
        }),
    )
    .unwrap();
    assert_eq!(updated.view.version, 2);

    // 3. Stale base_version = 1 returns optimistic conflict without mutating disk
    let conflict = apply_surface_event_with(
        &tmp.path,
        &SurfaceEventRequest {
            thread_id: "t1".to_string(),
            pane: "ui-1".to_string(),
            op: "edit".to_string(),
            base_version: Some(1),
            spec: Some(json!({ "nodes": [{ "id": "stale", "label": "Stale" }] })),
            summary: vec!["Renamed node".to_string()],
            changes: None,
            note: None,
            payload: None,
        },
        |_tid, _prompt| Ok(None),
    )
    .unwrap();
    assert!(!conflict.ok);
    assert_eq!(conflict.conflict, Some(true));
    assert_eq!(conflict.current_version, 2);
    let still_v2 = get_view_in(&tmp.path, "t1", "ui-1").unwrap().unwrap();
    assert_eq!(still_v2.version, 2);

    // 4. Matching base_version = 2 succeeds, bumps to v3, records event, delivers prompt
    let mut delivered_prompt = String::new();
    let ok_ev = apply_surface_event_with(
        &tmp.path,
        &SurfaceEventRequest {
            thread_id: "t1".to_string(),
            pane: "ui-1".to_string(),
            op: "edit".to_string(),
            base_version: Some(2),
            spec: Some(json!({ "nodes": [{ "id": "a", "label": "A2" }, { "id": "b", "label": "B" }] })),
            summary: vec!["Renamed A to A2".to_string()],
            changes: Some(json!([{ "op": "rename", "id": "a" }])),
            note: Some("Please align backend".to_string()),
            payload: None,
        },
        |_tid, prompt| {
            delivered_prompt = prompt.to_string();
            Ok(None)
        },
    )
    .unwrap();
    assert!(ok_ev.ok);
    assert_eq!(ok_ev.current_version, 3);
    assert!(ok_ev.delivered_to_thread);
    assert!(delivered_prompt.contains("Renamed A to A2"));
    assert!(delivered_prompt.contains("Please align backend"));
    assert_eq!(ok_ev.view.unwrap().events.len(), 1);

    // 5. Close surface & verify subsequent update fails
    let closed = upsert_view_in(
        &tmp.path,
        &json!({ "action": "close", "thread_id": "t1", "id": "ui-1" }),
    )
    .unwrap();
    assert!(closed.closed);
    assert!(closed.message.starts_with("Closed diagram \"Arch\" (ui-1)."));
    assert!(upsert_view_in(
        &tmp.path,
        &json!({ "action": "update", "thread_id": "t1", "id": "ui-1", "title": "X" }),
    )
    .is_err());

    // 6. Legacy blocks[] payload remains 100% compatible and defaults to Inline placement
    let legacy = upsert_view_in(
        &tmp.path,
        &json!({
            "pane": "legacy-kpi",
            "title": "Metrics",
            "thread_id": "t1",
            "blocks": [{ "type": "markdown", "text": "All systems nominal." }]
        }),
    )
    .unwrap();
    assert_eq!(legacy.view.placement, ShowPlacement::Inline);
    assert_eq!(legacy.view.blocks.len(), 1);
    assert!(legacy.surface_kind.is_none());
}
