use super::commands::{
    create_agent_group, delete_agent_group, list_agent_groups_sync, load_agent_group_messages_sync,
    post_agent_group_message, stop_agent_group_cascade, update_agent_group,
};
use super::delivery::{build_group_room_turn_prompt, should_dispatch_group_turn};
use super::mentions::resolve_group_turn_targets;
use super::store::{
    create_agent_group_at, create_agent_group_with_mode_at, delete_agent_group_at,
    group_routing_path, groups_index_path, list_agent_groups_at, load_agent_group_messages_at,
    post_agent_group_message_at, post_agent_group_message_with_origin_at,
    stop_agent_group_cascade_at, update_agent_group_at,
};
use super::types::{
    is_halted_by_cascade_stop, AgentGroupMessage, AgentGroupRoom, AgentGroupRoutingReceipt,
};
use crate::persist::{agents, AgentProfile};
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use uuid::Uuid;

fn test_agent(id: &str, name: &str) -> AgentProfile {
    AgentProfile {
        id: id.to_string(),
        name: name.to_string(),
        engine: "antigravity".to_string(),
        purpose: String::new(),
        brief: String::new(),
        avatar: None,
        created_at_unix_ms: 1_700_000_000_000,
        pinned: false,
        order: 0,
        memory_budget: None,
        reflection_mode: None,
        allow_agent_scheduling: None,
        allow_agent_messaging: None,
        default_mode: None,
        default_plan: None,
        default_model: None,
        default_provider_options: Vec::new(),
        place_display_names: Vec::new(),
        disabled_plugin_ids: Vec::new(),
        proactive_posture: None,
        default_node_id: None,
    }
}

fn test_room(member_agent_ids: Vec<String>, reply_mode: &str) -> AgentGroupRoom {
    AgentGroupRoom {
        id: Uuid::new_v4().to_string(),
        name: "Test Room".to_string(),
        description: String::new(),
        member_agent_ids,
        workspace_id: None,
        reply_mode: reply_mode.to_string(),
        stopped_through_unix_ms: None,
        created_at_unix_ms: 1,
        updated_at_unix_ms: 1,
    }
}

fn temp_root() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kite-agent-groups-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn group_crud_validates_name_and_minimum_two_distinct_known_members() {
    let root = temp_root();
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let a3 = Uuid::new_v4().to_string();
    let agents_list = vec![
        test_agent(&a1, "Orion"),
        test_agent(&a2, "Ship Guard"),
        test_agent(&a3, "Discovery Architect"),
    ];

    let empty_name = create_agent_group_at(
        &root,
        &agents_list,
        "   ",
        "desc",
        vec![a1.clone(), a2.clone()],
        None,
    )
    .expect_err("empty room name must fail");
    assert_eq!(empty_name.code, "group_invalid_name");

    let duplicate_single = create_agent_group_at(
        &root,
        &agents_list,
        "Solo Room",
        "desc",
        vec![a1.clone(), a1.clone()],
        None,
    )
    .expect_err("duplicate single member must fail < 2 check");
    assert_eq!(duplicate_single.code, "group_insufficient_members");

    let unknown_member = create_agent_group_at(
        &root,
        &agents_list,
        "Bad Member Room",
        "desc",
        vec![a1.clone(), Uuid::new_v4().to_string()],
        None,
    )
    .expect_err("unknown agent must fail");
    assert_eq!(unknown_member.code, "group_unknown_member");

    let created = create_agent_group_at(
        &root,
        &agents_list,
        "Release War Room",
        "Coordinate release verification",
        vec![a1.clone(), a2.clone()],
        Some("ws-1".to_string()),
    )
    .expect("valid group should be created");
    assert_eq!(created.name, "Release War Room");
    assert_eq!(created.member_agent_ids, vec![a1.clone(), a2.clone()]);
    assert_eq!(created.reply_mode, "mentions");
    assert!(created.stopped_through_unix_ms.is_none());
    assert!(groups_index_path(&root).exists());

    let listed = list_agent_groups_at(&root, Some("ws-1")).expect("list should succeed");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, created.id);

    let updated = update_agent_group_at(
        &root,
        &agents_list,
        &created.id,
        "Release Council",
        Some("Updated charter"),
        vec![a1.clone(), a2.clone(), a3.clone()],
        None,
    )
    .expect("update should succeed");
    assert_eq!(updated.name, "Release Council");
    assert_eq!(updated.member_agent_ids.len(), 3);

    let deleted = delete_agent_group_at(&root, &created.id).expect("delete should succeed");
    assert_eq!(deleted["deleted"], json!(true));
    assert!(list_agent_groups_at(&root, None).unwrap().is_empty());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn mention_router_matches_direct_quoted_and_slug_mentions_case_insensitively() {
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let outsider = Uuid::new_v4().to_string();
    let agents_list = vec![
        test_agent(&a1, "Orion"),
        test_agent(&a2, "Ship Guard"),
        test_agent(&outsider, "Outsider Bot"),
    ];
    let room = test_room(vec![a1.clone(), a2.clone()], "mentions");

    let (mentioned, routed) = resolve_group_turn_targets(
        &room,
        &agents_list,
        "Hey @orion and @\"Ship Guard\", ignore @outsider-bot and email foo@ship-guard.com",
        "builder",
        "builder",
        0,
    );
    assert_eq!(mentioned, vec![a1.clone(), a2.clone()]);
    assert_eq!(routed, vec![a1.clone(), a2.clone()]);

    let (slug_mentioned, slug_routed) = resolve_group_turn_targets(
        &room,
        &agents_list,
        "Please check @SHIP-GUARD before merge.",
        "builder",
        "builder",
        0,
    );
    assert_eq!(slug_mentioned, vec![a2.clone()]);
    assert_eq!(slug_routed, vec![a2]);
}

#[test]
fn mention_router_ignores_code_blocks_inline_code_blockquotes_quotes_emails_and_file_paths() {
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let agents_list = vec![test_agent(&a1, "Orion"), test_agent(&a2, "Ship Guard")];
    let room = test_room(vec![a1.clone(), a2.clone()], "mentions");

    let body = "\
Here is a fenced block:
```ts
const msg = \"@orion\";
// @ship-guard should be ignored
```
And a tilde fence:
~~~md
@orion inside tilde fence
~~~
Inline code `@orion` and ``@ship-guard`` are ignored.
> @orion inside a blockquote is ignored.
  > @ship-guard indented blockquote ignored.
Double quoted \"@orion\" is ignored.
Emails user@orion.dev and mail@ship-guard.com are ignored.
File paths @src/orion.ts, @./ship-guard.md, @src\\orion\\mod.rs, and @orion.json are ignored.
Actual ping: @ship-guard!";

    let (mentioned, routed) =
        resolve_group_turn_targets(&room, &agents_list, body, "builder", "builder", 0);
    assert_eq!(mentioned, vec![a2.clone()]);
    assert_eq!(routed, vec![a2]);
}

#[test]
fn mention_router_supports_everyone_and_excludes_agent_sender() {
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let a3 = Uuid::new_v4().to_string();
    let agents_list = vec![
        test_agent(&a1, "Orion"),
        test_agent(&a2, "Ship Guard"),
        test_agent(&a3, "Discovery Architect"),
    ];
    let room = test_room(vec![a1.clone(), a2.clone(), a3.clone()], "mentions");

    let (m_builder, r_builder) = resolve_group_turn_targets(
        &room,
        &agents_list,
        "Status check @EVERYONE",
        "builder",
        "builder",
        0,
    );
    assert_eq!(m_builder, vec![a1.clone(), a2.clone(), a3.clone()]);
    assert_eq!(r_builder, vec![a1.clone(), a2.clone(), a3.clone()]);

    let (m_agent, r_agent) = resolve_group_turn_targets(
        &room,
        &agents_list,
        "Syncing @everyone on the patch",
        "agent",
        &a1,
        1,
    );
    assert_eq!(m_agent, vec![a2.clone(), a3.clone()]);
    assert_eq!(r_agent, vec![a2, a3]);
}

#[test]
fn mention_router_respects_reply_modes_mentions_all_and_lead() {
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let a3 = Uuid::new_v4().to_string();
    let agents_list = vec![
        test_agent(&a1, "Orion"),
        test_agent(&a2, "Ship Guard"),
        test_agent(&a3, "Discovery Architect"),
    ];

    // Default `mentions` mode: builder without @mention does not route anyone.
    let room_mentions = test_room(vec![a1.clone(), a2.clone(), a3.clone()], "mentions");
    let (m0, r0) = resolve_group_turn_targets(
        &room_mentions,
        &agents_list,
        "Just leaving a note.",
        "builder",
        "builder",
        0,
    );
    assert!(m0.is_empty());
    assert!(r0.is_empty());

    // `all` mode: builder without @mention broadcasts to all members.
    let room_all = test_room(vec![a1.clone(), a2.clone(), a3.clone()], "all");
    let (m1, r1) = resolve_group_turn_targets(
        &room_all,
        &agents_list,
        "Status check everyone",
        "builder",
        "builder",
        0,
    );
    assert!(m1.is_empty());
    assert_eq!(r1, vec![a1.clone(), a2.clone(), a3.clone()]);

    // `lead` mode: builder without @mention routes only to the first member.
    let room_lead = test_room(vec![a1.clone(), a2.clone(), a3.clone()], "lead");
    let (m_lead, r_lead) = resolve_group_turn_targets(
        &room_lead,
        &agents_list,
        "Please triage this.",
        "builder",
        "builder",
        0,
    );
    assert!(m_lead.is_empty());
    assert_eq!(r_lead, vec![a1.clone()]);

    // Agent without mentions never broadcasts even in `all` mode.
    let (m2, r2) = resolve_group_turn_targets(
        &room_all,
        &agents_list,
        "I finished scanning the diff.",
        "agent",
        &a1,
        1,
    );
    assert!(m2.is_empty());
    assert!(r2.is_empty());

    // Agent mentioning self and another member excludes self from routed list.
    let (m3, r3) = resolve_group_turn_targets(
        &room_mentions,
        &agents_list,
        "@Orion handing off to @ship-guard",
        "agent",
        &a1,
        1,
    );
    assert_eq!(m3, vec![a1, a2.clone()]);
    assert_eq!(r3, vec![a2]);
}

#[test]
fn mention_router_enforces_loop_guard_at_turn_depth_three() {
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let agents_list = vec![test_agent(&a1, "Orion"), test_agent(&a2, "Ship Guard")];
    let room = test_room(vec![a1.clone(), a2.clone()], "mentions");

    let (m_depth_2, r_depth_2) = resolve_group_turn_targets(
        &room,
        &agents_list,
        "@ship-guard please verify",
        "agent",
        &a1,
        2,
    );
    assert_eq!(m_depth_2, vec![a2.clone()]);
    assert_eq!(r_depth_2, vec![a2.clone()]);

    let (m_depth_3, r_depth_3) = resolve_group_turn_targets(
        &room,
        &agents_list,
        "@ship-guard ping again",
        "agent",
        &a1,
        3,
    );
    assert_eq!(m_depth_3, vec![a2]);
    assert!(r_depth_3.is_empty());
}

#[test]
fn cascade_stop_halts_downstream_agent_handoffs_and_records_receipt() {
    let root = temp_root();
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let agents_list = vec![test_agent(&a1, "Orion"), test_agent(&a2, "Ship Guard")];

    let room = create_agent_group_with_mode_at(
        &root,
        &agents_list,
        "Stop Test Room",
        "Verify cascade stop",
        vec![a1.clone(), a2.clone()],
        None,
        Some("mentions"),
    )
    .unwrap();

    let stop_watermark = 1_750_000_000_000;
    let stopped =
        stop_agent_group_cascade_at(&root, &room.id, Some(stop_watermark)).expect("stop succeeds");
    assert_eq!(stopped.stopped_through_unix_ms, Some(stop_watermark));
    assert!(is_halted_by_cascade_stop(&stopped, 1, stop_watermark));
    assert!(is_halted_by_cascade_stop(&stopped, 1, stop_watermark - 500));
    assert!(!is_halted_by_cascade_stop(&stopped, 1, stop_watermark + 1));
    assert!(!is_halted_by_cascade_stop(&stopped, 0, stop_watermark - 500));

    // Pending agent handoff originating before or at watermark must be halted.
    let halted_post = post_agent_group_message_with_origin_at(
        &root,
        &agents_list,
        &room.id,
        "@ship-guard continuing old chain",
        "agent",
        Some(&a1),
        None,
        Vec::new(),
        1,
        Some(stop_watermark - 10),
    )
    .unwrap();
    assert!(halted_post.routed_agent_ids.is_empty());

    // Newer agent handoff originating after watermark proceeds normally.
    let resumed_post = post_agent_group_message_with_origin_at(
        &root,
        &agents_list,
        &room.id,
        "@ship-guard new chain after stop",
        "agent",
        Some(&a1),
        None,
        Vec::new(),
        1,
        Some(stop_watermark + 50),
    )
    .unwrap();
    assert_eq!(resumed_post.routed_agent_ids, vec![a2.clone()]);

    let receipt_raw = fs::read_to_string(group_routing_path(&root, &room.id)).unwrap();
    let receipts: Vec<AgentGroupRoutingReceipt> = serde_json::from_str(&receipt_raw).unwrap();
    assert_eq!(receipts.len(), 2);
    assert!(receipts[0].halted_by_stop);
    assert!(receipts[0].routed_agent_ids.is_empty());
    assert!(!receipts[1].halted_by_stop);
    assert_eq!(receipts[1].routed_agent_ids, vec![a2]);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn legacy_room_json_deserializes_with_default_reply_mode_and_no_stop() {
    let legacy_json = r#"{
        "id": "legacy-room-1",
        "name": "Legacy",
        "description": "Old schema",
        "memberAgentIds": ["a1", "a2"],
        "workspaceId": null,
        "createdAtUnixMs": 100,
        "updatedAtUnixMs": 200
    }"#;
    let room: AgentGroupRoom = serde_json::from_str(legacy_json).expect("legacy room parses");
    assert_eq!(room.reply_mode, "mentions");
    assert!(room.stopped_through_unix_ms.is_none());
}

#[test]
fn post_message_persists_history_and_isolated_routing_receipt() {
    let root = temp_root();
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let agents_list = vec![test_agent(&a1, "Orion"), test_agent(&a2, "Ship Guard")];

    let room = create_agent_group_at(
        &root,
        &agents_list,
        "Deploy Sync",
        "Ship check",
        vec![a1.clone(), a2.clone()],
        None,
    )
    .unwrap();

    let post1 = post_agent_group_message_at(
        &root,
        &agents_list,
        &room.id,
        "Kick off @ship-guard",
        "builder",
        None,
        None,
        Vec::new(),
        0,
    )
    .unwrap();
    assert_eq!(post1.message.mentioned_agent_ids, vec![a2.clone()]);
    assert_eq!(post1.routed_agent_ids, vec![a2.clone()]);
    assert_eq!(post1.message.audience, vec![a2.clone()]);

    // Depth 3 halts routing even with explicit replyAudience or @mention.
    let post2 = post_agent_group_message_at(
        &root,
        &agents_list,
        &room.id,
        "@Orion final note",
        "agent",
        Some(&a2),
        None,
        vec![a1.clone()],
        3,
    )
    .unwrap();
    assert!(post2.routed_agent_ids.is_empty());

    let loaded = load_agent_group_messages_at(&root, &room.id).unwrap();
    assert_eq!(loaded.len(), 2);
    assert_eq!(loaded[0].body, "Kick off @ship-guard");
    assert_eq!(loaded[1].turn_depth, 3);

    let receipt_raw = fs::read_to_string(group_routing_path(&root, &room.id)).unwrap();
    let receipts: Vec<AgentGroupRoutingReceipt> = serde_json::from_str(&receipt_raw).unwrap();
    assert_eq!(receipts.len(), 2);
    assert!(!receipts[0].halted_by_loop_guard);
    assert!(receipts[1].halted_by_loop_guard);
    assert!(receipts[1].routed_agent_ids.is_empty());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn tauri_commands_roundtrip_group_lifecycle() {
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    {
        let mut list = agents().lock().unwrap();
        list.push(test_agent(&a1, "Cmd Alpha"));
        list.push(test_agent(&a2, "Cmd Beta"));
    }

    let created = create_agent_group(json!({
        "request": {
            "name": "Cmd Group",
            "description": "Command test",
            "memberAgentIds": [a1.clone(), a2.clone()]
        }
    }))
    .expect("create_agent_group command should succeed");

    let listed = list_agent_groups_sync(None).expect("list_agent_groups should succeed");
    assert!(listed.iter().any(|r| r.id == created.id));

    let posted = post_agent_group_message(json!({
        "request": {
            "groupId": created.id,
            "body": "Hello @cmd-beta"
        }
    }))
    .expect("post_agent_group_message should succeed");
    assert_eq!(posted.routed_agent_ids, vec![a2.clone()]);

    let messages = load_agent_group_messages_sync(json!({
        "request": { "groupId": created.id }
    }))
    .expect("load_agent_group_messages should succeed");
    assert_eq!(messages.len(), 1);

    let updated = update_agent_group(json!({
        "request": {
            "groupId": created.id,
            "name": "Cmd Group Updated",
            "memberAgentIds": [a1.clone(), a2.clone()],
            "replyMode": "lead"
        }
    }))
    .expect("update_agent_group should succeed");
    assert_eq!(updated.name, "Cmd Group Updated");
    assert_eq!(updated.reply_mode, "lead");

    let stopped = stop_agent_group_cascade(Some(json!({
        "request": { "groupId": created.id }
    })))
    .expect("stop_agent_group_cascade should succeed");
    assert_eq!(stopped["stopped"], json!(true));
    assert!(stopped["stoppedThroughUnixMs"].is_i64());

    let deleted = delete_agent_group(json!({
        "request": { "groupId": created.id }
    }))
    .expect("delete_agent_group should succeed");
    assert_eq!(deleted["deleted"], json!(true));

    agents()
        .lock()
        .unwrap()
        .retain(|a| a.id != a1 && a.id != a2);
}

#[test]
fn build_group_room_turn_prompt_includes_roster_last_12_messages_and_depth_guidance() {
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let mut p1 = test_agent(&a1, "Orion");
    p1.engine = "antigravity".to_string();
    let mut p2 = test_agent(&a2, "Ship Guard");
    p2.engine = "claude-code".to_string();
    let members = vec![p1.clone(), p2.clone()];

    let mut room = test_room(vec![a1.clone(), a2.clone()], "mentions");
    room.name = "Release Council".to_string();
    room.description = "Coordinate final ship checks".to_string();

    let messages: Vec<AgentGroupMessage> = (1..=15)
        .map(|idx| AgentGroupMessage {
            id: format!("m-{idx}"),
            group_id: room.id.clone(),
            sender_kind: "builder".to_string(),
            sender_id: "builder".to_string(),
            sender_name: "Builder".to_string(),
            body: format!("message-{idx:02}"),
            mentioned_agent_ids: Vec::new(),
            audience: Vec::new(),
            turn_depth: 0,
            created_at_unix_ms: idx as i64,
        })
        .collect();

    let prompt = build_group_room_turn_prompt(&room, &p2, &members, &messages, 3);
    assert!(prompt.contains("Group Room: Release Council"));
    assert!(prompt.contains("Room Charter: Coordinate final ship checks"));
    assert!(prompt.contains("- Orion [antigravity] (@Orion)"));
    assert!(prompt.contains("- Ship Guard (you) [claude-code] (@\"Ship Guard\")"));
    assert!(!prompt.contains("message-01"));
    assert!(!prompt.contains("message-03"));
    assert!(prompt.contains("message-04"));
    assert!(prompt.contains("message-15"));
    assert!(prompt.contains("Respond concisely as Ship Guard"));
    assert!(prompt.contains("Group turn depth: 3/3"));
    assert!(prompt.contains("final automatic hop"));
}

#[test]
fn should_dispatch_group_turn_respects_opt_out_and_max_depth() {
    let _estop_guard = crate::estop::EstopTestGuard::acquire();
    let _ = crate::estop::resume_estop_inner();
    let routed = vec![Uuid::new_v4().to_string()];
    assert!(should_dispatch_group_turn(&routed, 0, true));
    assert!(should_dispatch_group_turn(&routed, 2, true));
    assert!(!should_dispatch_group_turn(&routed, 3, true));
    assert!(!should_dispatch_group_turn(&routed, 0, false));
    assert!(!should_dispatch_group_turn(&[], 0, true));
}

#[test]
fn should_dispatch_group_turn_blocks_when_estop_active() {
    let _estop_guard = crate::estop::EstopTestGuard::acquire();
    let routed = vec![Uuid::new_v4().to_string()];

    let _ = crate::estop::resume_estop_inner();
    assert!(should_dispatch_group_turn(&routed, 0, true));

    let _ = crate::estop::activate_estop_inner(
        Some("Emergency pause".to_string()),
        Some("test".to_string()),
    );
    assert!(!should_dispatch_group_turn(&routed, 0, true));

    let _ = crate::estop::resume_estop_inner();
    assert!(should_dispatch_group_turn(&routed, 0, true));
}

#[test]
fn post_agent_group_message_dispatch_false_persists_without_spawning() {
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    {
        let mut list = agents().lock().unwrap();
        list.push(test_agent(&a1, "Opt Alpha"));
        list.push(test_agent(&a2, "Opt Beta"));
    }

    let created = create_agent_group(json!({
        "request": {
            "name": "Opt Out Group",
            "description": "Verify dispatch: false",
            "memberAgentIds": [a1.clone(), a2.clone()]
        }
    }))
    .expect("create_agent_group should succeed");

    let posted = post_agent_group_message(json!({
        "request": {
            "groupId": created.id,
            "body": "Ping @opt-beta",
            "dispatch": false
        }
    }))
    .expect("post with dispatch=false should succeed");
    assert_eq!(posted.routed_agent_ids, vec![a2.clone()]);
    assert_eq!(posted.message.body, "Ping @opt-beta");

    let _ = delete_agent_group(json!({
        "request": { "groupId": created.id }
    }));
    agents()
        .lock()
        .unwrap()
        .retain(|a| a.id != a1 && a.id != a2);
}
