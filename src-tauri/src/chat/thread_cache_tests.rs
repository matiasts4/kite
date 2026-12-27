use super::*;
use crate::chat::threads::{blank_thread, remove_thread, touch};
use crate::chat_commands::load_chat_thread_sync as load_chat_thread;
use serde_json::{json, Value};

struct CleanupThread(String);

impl Drop for CleanupThread {
    fn drop(&mut self) {
        let _ = remove_thread(&self.0);
        invalidate_thread_projection_cache(&self.0);
    }
}

fn push_test_thread(thread: Value) -> CleanupThread {
    let id = thread
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    threads().lock().unwrap().push(thread);
    CleanupThread(id)
}

#[test]
fn tail_first_slicing_and_before_index_pagination_match_full_items() {
    clear_projection_cache_for_tests();
    let tid = format!("tail-slice-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Tail Slice Thread", "claude", None);
    let mut items = Vec::new();
    for i in 0..12 {
        items.push(json!({
            "id": format!("item-{i}"),
            "kind": if i % 4 == 0 { "user" } else { "assistant" },
            "text": format!("msg-{i}"),
            "createdAtUnixMs": 1_000 + i as i64
        }));
    }
    // Last non-internal user turn is at index 8; add a tool diff item at index 9.
    items[9] = json!({
        "id": "item-9",
        "kind": "fileChange",
        "filePath": "src/main.rs",
        "addedLines": 7,
        "removedLines": 2,
        "createdAtUnixMs": 1_009
    });
    thread["items"] = Value::Array(items.clone());
    let _cleanup = push_test_thread(thread);

    // Full load (tailLimit omitted) returns all 12 items verbatim.
    let full = load_chat_thread(Some(json!({ "request": { "threadId": tid } })));
    assert_eq!(full["items"].as_array().map(Vec::len), Some(12));
    assert!(full.get("loadedFromIndex").is_none());

    // Tail load (tailLimit = 0) also returns full thread verbatim.
    let zero_tail = load_chat_thread(Some(json!({
        "request": { "threadId": tid, "tailLimit": 0 }
    })));
    assert_eq!(zero_tail["items"].as_array().map(Vec::len), Some(12));

    // Page backwards in chunks of 5 (first using tailItems alias).
    let p1 = load_chat_thread(Some(json!({
        "request": { "threadId": tid, "tailItems": 5 }
    })));
    assert_eq!(p1["totalItemsCount"], json!(12));
    assert_eq!(p1["totalItems"], json!(12));
    assert_eq!(p1["loadedFromIndex"], json!(7));
    assert_eq!(p1["hasEarlierItems"], json!(true));
    assert_eq!(p1["truncated"], json!(true));
    let summary = p1["changedFilesSummary"].as_array().expect("changedFilesSummary array");
    assert_eq!(summary.len(), 1);
    assert_eq!(summary[0]["path"], json!("src/main.rs"));
    assert_eq!(summary[0]["additions"], json!(7));
    assert_eq!(summary[0]["deletions"], json!(2));

    let p2 = load_chat_thread(Some(json!({
        "request": { "threadId": tid, "tailLimit": 5, "beforeIndex": 7 }
    })));
    assert_eq!(p2["loadedFromIndex"], json!(2));
    assert_eq!(p2["hasEarlierItems"], json!(true));

    let p3 = load_chat_thread(Some(json!({
        "request": { "threadId": tid, "tailLimit": 5, "beforeIndex": 2 }
    })));
    assert_eq!(p3["loadedFromIndex"], json!(0));
    assert_eq!(p3["hasEarlierItems"], json!(false));
    assert_eq!(p3["truncated"], json!(false));

    let mut reassembled = Vec::new();
    reassembled.extend(p3["items"].as_array().unwrap().iter().cloned());
    reassembled.extend(p2["items"].as_array().unwrap().iter().cloned());
    reassembled.extend(p1["items"].as_array().unwrap().iter().cloned());
    assert_eq!(reassembled.len(), 12);
    for (idx, item) in reassembled.iter().enumerate() {
        assert_eq!(item["id"], json!(format!("item-{idx}")));
    }
}

#[test]
fn projection_cache_hits_invalidates_on_revision_and_caps_lru() {
    clear_projection_cache_for_tests();
    let tid = format!("proj-cache-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Cache Test", "claude", None);
    thread["items"] = json!([{ "id": "u1", "kind": "user", "text": "hello" }]);
    let _cleanup = push_test_thread(thread);

    let first = load_chat_thread_projected(&tid, None, "Chat Thread", None, None);
    let (entries, _) = projection_cache_stats();
    assert_eq!(entries, 1);

    let second = load_chat_thread_projected(&tid, None, "Chat Thread", None, None);
    assert_eq!(first["revision"], second["revision"]);
    assert_eq!(projection_cache_stats().0, 1);

    // Explicit invalidation clears the thread's cached entry.
    invalidate_thread_projection_cache(&tid);
    assert_eq!(projection_cache_stats().0, 0);

    // Re-populate and bump revision via touch(); cache must miss and store new revision.
    let _ = load_chat_thread_projected(&tid, None, "Chat Thread", None, None);
    let old_rev = first["revision"].as_str().unwrap().to_string();
    {
        let mut all = threads().lock().unwrap();
        let stored = all
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
            .unwrap();
        touch(stored);
    }
    let after_bump = load_chat_thread_projected(&tid, None, "Chat Thread", None, None);
    assert_ne!(after_bump["revision"].as_str().unwrap(), old_rev);

    // LRU cap enforcement: inserting > MAX_PROJECTION_ENTRIES evicts oldest entries.
    clear_projection_cache_for_tests();
    {
        let mut cache = projection_cache().lock().unwrap();
        for i in 0..(MAX_PROJECTION_ENTRIES + 8) {
            cache.insert(
                ProjectionKey {
                    thread_id: format!("lru-{i}"),
                    revision: "rev-1".to_string(),
                    session_state: "sleeping".to_string(),
                    is_warm: false,
                    status: "idle".to_string(),
                    tail_limit: None,
                    before_index: None,
                },
                json!({ "id": format!("lru-{i}") }).into(),
            );
        }
    }
    assert_eq!(projection_cache_stats().0, MAX_PROJECTION_ENTRIES);
    clear_projection_cache_for_tests();
}

#[test]
fn single_pass_list_filtered_summaries_matches_expected_filtering() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let top_id = format!("sp-top-{suffix}");
    let arch_parent_id = format!("sp-arch-parent-{suffix}");
    let arch_child_id = format!("sp-arch-child-{suffix}");
    let side_idle_id = format!("sp-side-idle-{suffix}");
    let agent_running_child_id = format!("sp-ag-run-child-{suffix}");
    let agent_id = format!("sp-agent-{suffix}");
    let agent_own_id = format!("sp-agent-own-{suffix}");

    let t_top = blank_thread(&top_id, None, "Top Visible", "claude", None);
    let mut t_arch_parent = blank_thread(&arch_parent_id, None, "Archived Parent", "claude", None);
    t_arch_parent["archivedAtUnixMs"] = json!(123_456);
    let mut t_arch_child = blank_thread(&arch_child_id, None, "Archived Child", "claude", None);
    t_arch_child["parentThreadId"] = json!(arch_parent_id);

    let mut t_side_idle = blank_thread(&side_idle_id, None, "Idle Side", "claude", None);
    t_side_idle["parentThreadId"] = json!(top_id);
    t_side_idle["sideChat"] = json!(true);
    t_side_idle["status"] = json!("idle");

    let mut t_ag_run = blank_thread(&agent_running_child_id, None, "Running Subagent", "claude", None);
    t_ag_run["parentThreadId"] = json!(top_id);
    t_ag_run["startedByAgent"] = json!(true);
    t_ag_run["status"] = json!("running");

    let t_agent_own = blank_thread(&agent_own_id, Some(&agent_id), "Agent Own", "claude", None);

    let _c1 = push_test_thread(t_top);
    let _c2 = push_test_thread(t_arch_parent);
    let _c3 = push_test_thread(t_arch_child);
    let _c4 = push_test_thread(t_side_idle);
    let _c5 = push_test_thread(t_ag_run);
    let _c6 = push_test_thread(t_agent_own);

    let top_res = list_filtered_summaries(SummaryScope::TopLevel, false);
    let top_ids: Vec<&str> = top_res["summaries"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s.get("id").and_then(Value::as_str))
        .collect();
    assert!(top_ids.contains(&top_id.as_str()));
    assert!(top_ids.contains(&agent_running_child_id.as_str()));
    assert!(!top_ids.contains(&arch_parent_id.as_str()));
    assert!(!top_ids.contains(&arch_child_id.as_str()));
    assert!(!top_ids.contains(&side_idle_id.as_str()));
    assert!(!top_ids.contains(&agent_own_id.as_str()));

    let ag_res = list_filtered_summaries(SummaryScope::Agent(&agent_id), true);
    let ag_ids: Vec<&str> = ag_res["summaries"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s.get("id").and_then(Value::as_str))
        .collect();
    assert_eq!(ag_ids, vec![agent_own_id.as_str()]);
}

#[test]
fn background_repair_deduplicates_inflight_thread_ids() {
    let tid = format!("dedup-repair-{}", uuid::Uuid::new_v4().simple());
    {
        let mut set = inflight_repairs().lock().unwrap();
        assert!(set.insert(tid.clone()));
    }
    // Scheduling while already in-flight must be a no-op (no panic, set stays intact).
    schedule_background_thread_repair(&tid, Some("rev-1".to_string()), 0);
    {
        let mut set = inflight_repairs().lock().unwrap();
        assert!(set.contains(&tid));
        set.remove(&tid);
    }
}

#[test]
fn tail_slice_preserves_last_turn_at_unix_ms_when_user_message_is_sliced_off() {
    let mut items = vec![json!({
        "id": "u-turn-start",
        "kind": "user",
        "text": "Start long turn",
        "createdAtUnixMs": 9_999_000
    })];
    for i in 0..8 {
        items.push(json!({
            "id": format!("tool-{i}"),
            "kind": "tool",
            "text": "step",
            "createdAtUnixMs": 9_999_100 + i
        }));
    }
    let thread = json!({
        "id": "long-turn-thread",
        "status": "running",
        "items": items
    });
    let sliced = apply_tail_slice(thread, Some(4), None);
    assert_eq!(sliced["items"].as_array().map(Vec::len), Some(4));
    assert_eq!(sliced["lastTurnAtUnixMs"], json!(9_999_000));
}

#[test]
fn launch_choices_need_configure_skips_unchanged_hydrated_thread() {
    let tid = format!("noop-launch-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Noop Launch", "claude", None);
    thread["mode"] = json!("acceptEdits");
    thread["modeSource"] = json!("user");
    thread["model"] = json!("claude-sonnet-4");
    thread["effort"] = json!("medium");
    thread["orchestrator"] = Value::Null;
    let _cleanup = push_test_thread(thread);

    let same_patch = json!({
        "provider": "claude",
        "mode": "acceptEdits",
        "model": "claude-sonnet-4",
        "effort": "medium"
    });
    assert!(!launch_choices_need_configure(
        &tid,
        same_patch.as_object().unwrap()
    ));

    let changed_model = json!({
        "provider": "claude",
        "mode": "acceptEdits",
        "model": "claude-opus-4",
        "effort": "medium"
    });
    assert!(launch_choices_need_configure(
        &tid,
        changed_model.as_object().unwrap()
    ));
}

#[test]
fn project_started_turn_response_strips_subagent_items_and_honors_tail_limit() {
    let items: Vec<Value> = (0..12)
        .map(|i| json!({
            "id": format!("it-{i}"),
            "kind": if i == 0 { "user" } else { "assistant" },
            "text": format!("body-{i}"),
            "createdAtUnixMs": 5_000 + i
        }))
        .collect();
    let response = json!({
        "schemaVersion": 1,
        "runId": "run-1",
        "thread": {
            "id": "th-start",
            "status": "running",
            "items": items,
            "subagentRuns": [{
                "subagentId": "sub-1",
                "childThreadId": "child-th-1",
                "status": "completed",
                "items": [{ "id": "huge-1", "kind": "tool", "text": "x".repeat(4096) }]
            }]
        }
    });

    let sliced = project_started_turn_response(
        response.clone(),
        Some(&json!({ "tailLimit": 5 })),
    );
    assert_eq!(sliced["thread"]["items"].as_array().map(Vec::len), Some(5));
    assert_eq!(sliced["thread"]["totalItemsCount"], json!(12));
    assert_eq!(sliced["thread"]["hasEarlierItems"], json!(true));
    assert_eq!(sliced["thread"]["lastTurnAtUnixMs"], json!(5_000));
    assert!(
        sliced["thread"]["subagentRuns"][0]
            .get("items")
            .and_then(Value::as_array)
            .is_none_or(Vec::is_empty),
        "external child-backed subagent items must be stripped by IPC projection"
    );

    // Without tailLimit, full items remain intact (backward compatible) while subagent items stay projected.
    let full = project_started_turn_response(response, None);
    assert_eq!(full["thread"]["items"].as_array().map(Vec::len), Some(12));
    assert!(
        full["thread"]["subagentRuns"][0]
            .get("items")
            .and_then(Value::as_array)
            .is_none_or(Vec::is_empty)
    );
}

#[test]
fn initial_tail_load_widens_up_to_three_x_limit_to_include_two_user_turns_on_heavy_tool_threads() {
    clear_projection_cache_for_tests();
    let tid = format!("heavy-tail-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Heavy Tool Thread", "antigravity", None);
    let mut items = Vec::new();
    // Turn 1 at index 0..40 (will stay outside the widened tail).
    items.push(json!({ "id": "u-0", "kind": "user", "text": "oldest", "createdAtUnixMs": 1_000 }));
    for i in 1..40 {
        items.push(json!({ "id": format!("t0-{i}"), "kind": "tool", "text": "step", "createdAtUnixMs": 1_000 + i }));
    }
    // Turn 2 at index 40..130 (90 items).
    items.push(json!({ "id": "u-1", "kind": "user", "text": "previous turn", "createdAtUnixMs": 2_000 }));
    for i in 1..90 {
        items.push(json!({ "id": format!("t1-{i}"), "kind": "tool", "text": "step", "createdAtUnixMs": 2_000 + i }));
    }
    // Turn 3 at index 130..250 (120 items -> fits zero user turns inside a strict 60-item tail).
    items.push(json!({ "id": "u-2", "kind": "user", "text": "latest turn", "createdAtUnixMs": 3_000 }));
    for i in 1..120 {
        items.push(json!({ "id": format!("t2-{i}"), "kind": "tool", "text": "step", "createdAtUnixMs": 3_000 + i }));
    }
    items.push(json!({ "id": "a-2", "kind": "assistant", "text": "done", "createdAtUnixMs": 4_000 }));
    thread["items"] = Value::Array(items);
    let _cleanup = push_test_thread(thread);

    // tailLimit = 80 (>= 32) on initial load widens backwards up to 240 items to include both u-2 and u-1.
    let opened = load_chat_thread_projected(&tid, None, "Heavy Tool Thread", Some(80), None);
    let opened_items = opened["items"].as_array().expect("items array");
    let user_ids: Vec<&str> = opened_items
        .iter()
        .filter(|it| it.get("kind").and_then(Value::as_str) == Some("user"))
        .filter_map(|it| it.get("id").and_then(Value::as_str))
        .collect();
    assert_eq!(user_ids, vec!["u-1", "u-2"]);
    assert_eq!(opened["loadedFromIndex"], json!(40));
    assert_eq!(opened["hasEarlierItems"], json!(true));

    // Explicit backward paging (`before_index: Some(40)`) does NOT widen past `tail_limit`.
    let earlier = load_chat_thread_projected(&tid, None, "Heavy Tool Thread", Some(32), Some(40));
    assert_eq!(earlier["items"].as_array().map(Vec::len), Some(32));
    assert_eq!(earlier["loadedFromIndex"], json!(8));

    // Ceiling check: even if user turns are absent for 400 items, widening stops at `3 * limit`.
    let capped_items: Vec<Value> = (0..400)
        .map(|i| json!({ "id": format!("tool-only-{i}"), "kind": "tool", "text": "step" }))
        .collect();
    let capped = apply_tail_slice_with_min_turns(
        json!({ "id": "capped", "items": capped_items }),
        Some(50),
        None,
        2,
    );
    assert_eq!(capped["items"].as_array().map(Vec::len), Some(150));
    assert_eq!(capped["loadedFromIndex"], json!(250));
}

#[test]
fn tail_slice_emits_earlier_turn_index_for_sliced_human_turns_and_omits_on_full_load() {
    clear_projection_cache_for_tests();
    let tid = format!("earlier-turn-idx-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Earlier Turn Index", "antigravity", None);
    thread["items"] = json!([
        { "id": "u1", "kind": "user", "text": "First real question", "createdAtUnixMs": 1_762_900_010_000i64 },
        { "id": "a1-proto", "kind": "assistant", "text": "{\"type\":\"step-finish\",\"tokens\":{\"input\":5}}" },
        { "id": "a1", "kind": "assistant", "text": "First real answer." },
        { "id": "u-internal", "kind": "user", "text": "[Swarm Coordinator Wakeup — worker done]", "internalDispatch": true },
        { "id": "a1-after", "kind": "assistant", "text": "Follow-up synthesis." },
        { "id": "u-compact", "kind": "user", "text": "/compact", "internalCompaction": true },
        { "id": "u2", "kind": "user", "text": "", "attachments": [{ "resourceId": "r1", "displayName": "spec.png" }], "createdAtUnixMs": 1_762_900_020_000i64 },
        { "id": "t2", "kind": "tool", "title": "Read src/app.tsx", "text": "" },
        { "id": "u3-boundary", "kind": "user", "text": "Boundary prompt before cut", "createdAtUnixMs": 1_762_900_030_000i64 },
        { "id": "t3-1", "kind": "tool", "title": "Search repo", "text": "" },
        { "id": "a3", "kind": "assistant", "text": "Boundary answer inside loaded tail." },
        { "id": "u4-in-tail", "kind": "user", "text": "Latest prompt in tail", "createdAtUnixMs": 1_762_900_040_000i64 },
        { "id": "a4", "kind": "assistant", "text": "Latest answer." }
    ]);
    let _cleanup = push_test_thread(thread);

    // Slice tail of 4 items (indices 9..13: t3-1, a3, u4-in-tail, a4).
    // Human turns before start=9 are: u1 (0), u2 (6), u3-boundary (8).
    // u-internal and u-compact must be excluded; u4-in-tail is inside loaded tail so excluded from earlierTurnIndex.
    let sliced = load_chat_thread(Some(json!({
        "request": { "threadId": tid, "tailLimit": 4 }
    })));
    assert_eq!(sliced["loadedFromIndex"], json!(9));
    assert_eq!(sliced["hasEarlierItems"], json!(true));

    let earlier = sliced["earlierTurnIndex"]
        .as_array()
        .expect("earlierTurnIndex should be present on tail-sliced thread");
    assert_eq!(earlier.len(), 3);

    assert_eq!(earlier[0]["userItemId"], json!("u1"));
    assert_eq!(earlier[0]["promptText"], json!("First real question"));
    assert_eq!(
        earlier[0]["assistantPreview"],
        json!("First real answer. Follow-up synthesis.")
    );
    assert_eq!(earlier[0]["createdAtUnixMs"], json!(1_762_900_010_000i64));

    assert_eq!(earlier[1]["userItemId"], json!("u2"));
    assert_eq!(earlier[1]["promptText"], json!(""));
    assert_eq!(earlier[1]["hasAttachments"], json!(true));
    assert_eq!(earlier[1]["hasWorkItems"], json!(true));
    assert_eq!(earlier[1]["workPreview"], json!("Read src/app.tsx"));
    assert!(earlier[1].get("assistantPreview").is_none());

    // Boundary turn u3-boundary is before start=9 while its assistant reply a3 is at index 10 (>= start)
    assert_eq!(earlier[2]["userItemId"], json!("u3-boundary"));
    assert_eq!(earlier[2]["promptText"], json!("Boundary prompt before cut"));
    assert_eq!(
        earlier[2]["assistantPreview"],
        json!("Boundary answer inside loaded tail.")
    );

    // Full load (tailLimit omitted) must omit earlierTurnIndex completely.
    let full = load_chat_thread(Some(json!({ "request": { "threadId": tid } })));
    assert!(full.get("earlierTurnIndex").is_none());
}

#[test]
fn tail_slice_computes_accumulated_changed_files_and_prefix_only_earlier_summary() {
    clear_projection_cache_for_tests();
    let tid = format!("accum-diff-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Accumulated Changed Files", "antigravity", None);
    thread["items"] = json!([
        { "id": "u1", "kind": "user", "text": "Turn 1", "createdAtUnixMs": 1_000 },
        { "id": "e1", "kind": "tool", "toolKind": "edit", "filePath": "src/a.ts", "addedLines": 10, "removedLines": 2, "createdAtUnixMs": 1_010 },
        { "id": "e2", "kind": "tool", "toolKind": "edit", "filePath": "src/shared.ts", "addedLines": 3, "removedLines": 1, "createdAtUnixMs": 1_020 },
        { "id": "a1", "kind": "assistant", "text": "Done 1", "createdAtUnixMs": 1_030 },
        { "id": "u2", "kind": "user", "text": "Turn 2", "createdAtUnixMs": 2_000 },
        { "id": "e3", "kind": "tool", "toolKind": "edit", "filePath": "src/shared.ts", "addedLines": 4, "removedLines": 0, "createdAtUnixMs": 2_010 },
        { "id": "e4", "kind": "tool", "toolKind": "edit", "filePath": "src/b.ts", "addedLines": 5, "removedLines": 1, "createdAtUnixMs": 2_020 },
        { "id": "a2", "kind": "assistant", "text": "Done 2", "createdAtUnixMs": 2_030 }
    ]);
    thread["subagentRuns"] = json!([
        {
            "subagentId": "sub-1",
            "status": "completed",
            "changedFilesSummary": {
                "filesCount": 2,
                "addedLines": 7,
                "removedLines": 2,
                "paths": ["src/sub.ts", "src/a.ts"],
                "files": [
                    { "path": "src/sub.ts", "additions": 6, "deletions": 2 },
                    { "path": "src/a.ts", "additions": 1, "deletions": 0 }
                ]
            }
        }
    ]);
    let _cleanup = push_test_thread(thread);

    // Slice last 4 items (indices 4..8: u2, e3, e4, a2); prefix is indices 0..4 (u1, e1, e2, a1).
    let sliced = load_chat_thread(Some(json!({
        "request": { "threadId": tid, "tailLimit": 4 }
    })));
    assert_eq!(sliced["loadedFromIndex"], json!(4));
    assert_eq!(sliced["hasEarlierItems"], json!(true));

    // changedFilesSummary must accumulate ALL turns + subagentRuns across the entire conversation.
    let total_summary = sliced["changedFilesSummary"]
        .as_array()
        .expect("changedFilesSummary array");
    assert_eq!(
        total_summary,
        &vec![
            json!({ "path": "src/a.ts", "additions": 11, "deletions": 2 }),
            json!({ "path": "src/shared.ts", "additions": 7, "deletions": 1 }),
            json!({ "path": "src/b.ts", "additions": 5, "deletions": 1 }),
            json!({ "path": "src/sub.ts", "additions": 6, "deletions": 2 }),
        ]
    );

    // earlierChangedFilesSummary must cover ONLY sliced-off prefix items (0..4) with zero tail/subagent overlap.
    let earlier_summary = sliced["earlierChangedFilesSummary"]
        .as_array()
        .expect("earlierChangedFilesSummary array");
    assert_eq!(
        earlier_summary,
        &vec![
            json!({ "path": "src/a.ts", "additions": 10, "deletions": 2 }),
            json!({ "path": "src/shared.ts", "additions": 3, "deletions": 1 }),
        ]
    );

    // Full load omits earlierChangedFilesSummary.
    let full = load_chat_thread(Some(json!({ "request": { "threadId": tid } })));
    assert!(full.get("earlierChangedFilesSummary").is_none());
}
