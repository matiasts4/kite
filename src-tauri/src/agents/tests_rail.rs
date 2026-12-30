use super::*;
use serde_json::{json, Value};

    #[test]
    fn list_agent_rail_activity_counts_idle_unread_and_excludes_archived_or_child_threads() {
        crate::persist::initial_state();
        let created = create_agent(Some(json!({
            "name": "Rail Unread Tester",
            "engine": "antigravity",
            "brief": "Tests unread dot counting"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let t_unread_1 = format!("t-rail-u1-{}", Uuid::new_v4().simple());
        let t_unread_2 = format!("t-rail-u2-{}", Uuid::new_v4().simple());
        let t_archived = format!("t-rail-arch-{}", Uuid::new_v4().simple());
        let t_child = format!("t-rail-child-{}", Uuid::new_v4().simple());
        let t_running = format!("t-rail-run-{}", Uuid::new_v4().simple());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": t_unread_1,
                "profileId": aid,
                "title": "Routine: Morning Sync",
                "status": "idle",
                "unread": true,
                "items": []
            }));
            list.push(json!({
                "id": t_unread_2,
                "profileId": aid,
                "title": "Direct Chat",
                "status": "idle",
                "unread": true,
                "items": []
            }));
            list.push(json!({
                "id": t_archived,
                "profileId": aid,
                "title": "Routine: Archived Quiet",
                "status": "idle",
                "unread": true,
                "archivedAtUnixMs": 1_700_000_000_000i64,
                "items": []
            }));
            list.push(json!({
                "id": t_child,
                "profileId": aid,
                "title": "Side Chat",
                "status": "idle",
                "unread": true,
                "sideChat": true,
                "items": []
            }));
            list.push(json!({
                "id": t_running,
                "profileId": aid,
                "title": "Active Run",
                "status": "running",
                "unread": true,
                "items": []
            }));
        }

        let rows = list_agent_rail_activity_sync(None);
        let row = rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");
        assert_eq!(row["unreadCount"], json!(2));

        threads().lock().unwrap().retain(|t| {
            t.get("profileId").and_then(Value::as_str) != Some(aid.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn list_agent_rail_activity_surfaces_active_waiting_and_unread_conversations_without_cap_4() {
        crate::persist::initial_state();
        let created = create_agent(Some(json!({
            "name": "Rail Conversations Tester",
            "engine": "antigravity",
            "brief": "Tests childRuns conversation projection"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let t_wait_apr = format!("t-conv-apr-{}", Uuid::new_v4().simple());
        let t_wait_inp = format!("t-conv-inp-{}", Uuid::new_v4().simple());
        let t_run_1 = format!("t-conv-run1-{}", Uuid::new_v4().simple());
        let t_run_2 = format!("t-conv-run2-{}", Uuid::new_v4().simple());
        let t_unread_1 = format!("t-conv-unr1-{}", Uuid::new_v4().simple());
        let t_unread_2 = format!("t-conv-unr2-{}", Uuid::new_v4().simple());
        let t_idle_read = format!("t-conv-idle-{}", Uuid::new_v4().simple());
        let t_child_sub = format!("t-conv-sub-{}", Uuid::new_v4().simple());
        let t_arch = format!("t-conv-arch-{}", Uuid::new_v4().simple());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": t_unread_2,
                "profileId": aid,
                "title": "Unread Two",
                "status": "idle",
                "unread": true,
                "createdAtUnixMs": 500,
                "updatedAtUnixMs": 900,
                "items": []
            }));
            list.push(json!({
                "id": t_run_2,
                "profileId": aid,
                "title": "Running Two",
                "status": "running",
                "createdAtUnixMs": 400,
                "updatedAtUnixMs": 800,
                "items": []
            }));
            list.push(json!({
                "id": t_wait_apr,
                "profileId": aid,
                "title": "Needs Approval Chat",
                "status": "waiting",
                "pendingApproval": { "requestId": "req-1", "toolName": "shell" },
                "createdAtUnixMs": 200,
                "updatedAtUnixMs": 700,
                "items": []
            }));
            list.push(json!({
                "id": t_wait_inp,
                "profileId": aid,
                "title": "Needs Input Chat",
                "status": "idle",
                "pendingUserInput": { "requestId": "inp-1", "questions": [] },
                "createdAtUnixMs": 250,
                "updatedAtUnixMs": 750,
                "items": []
            }));
            list.push(json!({
                "id": t_run_1,
                "profileId": aid,
                "title": "Running One",
                "status": "running",
                "createdAtUnixMs": 100,
                "updatedAtUnixMs": 1000,
                "items": []
            }));
            list.push(json!({
                "id": t_unread_1,
                "profileId": aid,
                "title": "Routine: Unread One",
                "routineId": "rt-1",
                "status": "idle",
                "unread": true,
                "createdAtUnixMs": 300,
                "updatedAtUnixMs": 600,
                "items": []
            }));
            list.push(json!({
                "id": t_idle_read,
                "profileId": aid,
                "title": "Settled Read Chat",
                "status": "idle",
                "unread": false,
                "createdAtUnixMs": 50,
                "updatedAtUnixMs": 50,
                "items": []
            }));
            list.push(json!({
                "id": t_child_sub,
                "profileId": aid,
                "parentThreadId": t_run_1,
                "startedByAgent": true,
                "title": "Nested Subagent",
                "status": "running",
                "unread": true,
                "createdAtUnixMs": 10,
                "items": []
            }));
            list.push(json!({
                "id": t_arch,
                "profileId": aid,
                "title": "Archived Unread",
                "status": "idle",
                "unread": true,
                "archivedAtUnixMs": 1_700_000_000_000i64,
                "items": []
            }));
            list.push(json!({
                "id": format!("{aid}-campaign-stage"),
                "profileId": aid,
                "title": "Campaign Scout",
                "campaignId": "camp-rail-1",
                "campaignStage": "scout",
                "status": "running",
                "unread": true,
                "createdAtUnixMs": 11,
                "items": []
            }));
        }

        let rows = list_agent_rail_activity_sync(Some(json!({ "conversationsLimit": 10 })));
        let row = rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");

        assert_eq!(row["needsYou"], json!(true));
        assert_eq!(row["totalConversationCount"], json!(7));
        let child_runs = row["childRuns"].as_array().expect("childRuns array");
        assert_eq!(child_runs.len(), 7, "should return all 7 non-child conversations when limit=10: {child_runs:?}");

        let ids: Vec<&str> = child_runs
            .iter()
            .filter_map(|c| c.get("threadId").and_then(Value::as_str))
            .collect();
        assert_eq!(
            ids,
            vec![
                t_wait_apr.as_str(),
                t_wait_inp.as_str(),
                t_run_1.as_str(),
                t_run_2.as_str(),
                t_unread_1.as_str(),
                t_unread_2.as_str(),
                t_idle_read.as_str(),
            ]
        );
        assert_eq!(child_runs[0]["attention"], json!("approval"));
        assert_eq!(child_runs[1]["attention"], json!("input"));
        assert_eq!(child_runs[2]["status"], json!("running"));
        assert_eq!(child_runs[4]["status"], json!("unread"));
        assert_eq!(child_runs[4]["routineId"], json!("rt-1"));
        assert_eq!(row["unreadCount"], json!(2));
        assert_eq!(child_runs[6]["status"], json!("idle"));
        assert_eq!(child_runs[6]["attention"], json!("idle"));

        threads().lock().unwrap().retain(|t| {
            t.get("profileId").and_then(Value::as_str) != Some(aid.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn list_agent_rail_activity_retains_pinned_conversations_after_read_without_inflating_counts() {
        crate::persist::initial_state();
        let created = create_agent(Some(json!({
            "name": "Pinned Conversations Tester",
            "engine": "antigravity",
            "brief": "Tests pinned conversation persistence in childRuns"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let t_wait = format!("t-pin-wait-{}", Uuid::new_v4().simple());
        let t_run = format!("t-pin-run-{}", Uuid::new_v4().simple());
        let t_pinned_unread = format!("t-pin-unr-{}", Uuid::new_v4().simple());
        let t_pinned_read = format!("t-pin-read-{}", Uuid::new_v4().simple());
        let t_unpinned_unread = format!("t-unpin-unr-{}", Uuid::new_v4().simple());
        let t_unpinned_read = format!("t-unpin-read-{}", Uuid::new_v4().simple());
        let t_pinned_child = format!("t-pin-child-{}", Uuid::new_v4().simple());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": t_unpinned_unread,
                "profileId": aid,
                "title": "Unpinned Unread",
                "status": "idle",
                "unread": true,
                "pinned": false,
                "createdAtUnixMs": 100,
                "items": []
            }));
            list.push(json!({
                "id": t_pinned_read,
                "profileId": aid,
                "title": "Pinned Settled Read",
                "status": "idle",
                "unread": false,
                "pinned": true,
                "createdAtUnixMs": 200,
                "items": []
            }));
            list.push(json!({
                "id": t_pinned_unread,
                "profileId": aid,
                "title": "Pinned Unread",
                "status": "idle",
                "unread": true,
                "pinned": true,
                "createdAtUnixMs": 300,
                "items": []
            }));
            list.push(json!({
                "id": t_run,
                "profileId": aid,
                "title": "Running Chat",
                "status": "running",
                "pinned": false,
                "createdAtUnixMs": 400,
                "items": []
            }));
            list.push(json!({
                "id": t_wait,
                "profileId": aid,
                "title": "Waiting Chat",
                "status": "waiting",
                "pinned": false,
                "createdAtUnixMs": 500,
                "items": []
            }));
            list.push(json!({
                "id": t_unpinned_read,
                "profileId": aid,
                "title": "Unpinned Read",
                "status": "idle",
                "unread": false,
                "pinned": false,
                "createdAtUnixMs": 50,
                "items": []
            }));
            list.push(json!({
                "id": t_pinned_child,
                "profileId": aid,
                "parentThreadId": t_run,
                "startedByAgent": true,
                "title": "Pinned Subagent Child",
                "status": "idle",
                "unread": false,
                "pinned": true,
                "createdAtUnixMs": 25,
                "items": []
            }));
        }

        let rows = list_agent_rail_activity_sync(Some(json!({ "conversationsLimit": 10 })));
        let row = rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");

        assert_eq!(row["runningCount"], json!(1));
        assert_eq!(row["unreadCount"], json!(2));
        assert_eq!(row["needsYou"], json!(true));
        assert_eq!(row["totalConversationCount"], json!(6));

        let child_runs = row["childRuns"].as_array().expect("childRuns array");
        let ids: Vec<&str> = child_runs
            .iter()
            .filter_map(|c| c.get("threadId").and_then(Value::as_str))
            .collect();
        assert_eq!(
            ids,
            vec![
                t_wait.as_str(),
                t_run.as_str(),
                t_pinned_unread.as_str(),
                t_pinned_read.as_str(),
                t_unpinned_unread.as_str(),
                t_unpinned_read.as_str(),
            ]
        );
        assert_eq!(child_runs[0]["pinned"], json!(false));
        assert_eq!(child_runs[2]["status"], json!("unread"));
        assert_eq!(child_runs[2]["pinned"], json!(true));
        assert_eq!(child_runs[3]["status"], json!("pinned"));
        assert_eq!(child_runs[3]["attention"], json!("pinned"));
        assert_eq!(child_runs[3]["pinned"], json!(true));
        assert_eq!(child_runs[3]["unread"], json!(false));
        assert_eq!(child_runs[5]["status"], json!("idle"));

        // Unpinning the settled read conversation drops it to tier 5 idle and pushes it out of the default top 3.
        let unpinned = crate::chat::threads::set_pinned(&t_pinned_read, false);
        assert_eq!(unpinned["pinned"], json!(false));
        let rows_after_unpin = list_agent_rail_activity_sync(None);
        let row_after_unpin = rows_after_unpin
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");
        let ids_after_unpin: Vec<&str> = row_after_unpin["childRuns"]
            .as_array()
            .expect("childRuns array")
            .iter()
            .filter_map(|c| c.get("threadId").and_then(Value::as_str))
            .collect();
        assert_eq!(ids_after_unpin.len(), DEFAULT_RAIL_CONVERSATIONS_LIMIT);
        assert!(!ids_after_unpin.contains(&t_pinned_read.as_str()));

        threads().lock().unwrap().retain(|t| {
            t.get("profileId").and_then(Value::as_str) != Some(aid.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn create_agent_defaults_to_full_access_and_syncs_routines_and_global_apply() {
        let created = create_agent(Some(json!({
            "name": "Default Full Access Agent",
            "engine": "antigravity",
            "brief": "Checks defaultMode and routine sync"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["defaultMode"], "fullAccess");

        let rid = format!("r-sync-{}", Uuid::new_v4().simple());
        {
            let mut rlist = crate::persist::routines().lock().unwrap();
            rlist.push(json!({
                "id": rid,
                "agentId": aid,
                "name": "Sync Check Routine",
                "prompt": "Check repo",
                "routineMode": "look_around",
                "permissionMode": "fullAccess",
                "enabled": false
            }));
        }

        // Updating agent to readOnly syncs its routine to readOnly too.
        let ro_updated = update_agent_profile(Some(json!({
            "agentId": aid,
            "defaultMode": "readOnly"
        })));
        assert_eq!(ro_updated["defaultMode"], "readOnly");
        {
            let rlist = crate::persist::routines().lock().unwrap();
            let r = rlist.iter().find(|r| r["id"] == rid).unwrap();
            assert_eq!(r["permissionMode"], "readOnly");
        }

        // Passing explicit null ("Automatic") resets defaultMode to None and propagates global fullAccess.
        let reset = update_agent_profile(Some(json!({
            "agentId": aid,
            "defaultMode": Value::Null
        })));
        assert_eq!(reset["defaultMode"], Value::Null);
        {
            let rlist = crate::persist::routines().lock().unwrap();
            let r = rlist.iter().find(|r| r["id"] == rid).unwrap();
            assert_eq!(r["permissionMode"], "fullAccess");
        }

        // apply_global_access_mode_to_existing applies across agents, routines, and idle threads.
        let idle_tid = format!("thr-global-{}", Uuid::new_v4().simple());
        {
            let mut tlist = threads().lock().unwrap();
            tlist.push(json!({
                "id": idle_tid,
                "profileId": aid,
                "mode": "readOnly",
                "status": "idle"
            }));
        }
        let (ag_cnt, rt_cnt, th_cnt) = apply_global_access_mode_to_existing("fullAccess");
        assert!(ag_cnt >= 1);
        assert!(th_cnt >= 1);
        let _ = rt_cnt;
        assert_eq!(agent_profile_json(&aid)["defaultMode"], "fullAccess");
        {
            let tlist = threads().lock().unwrap();
            let t = tlist.iter().find(|t| t["id"] == idle_tid).unwrap();
            assert_eq!(t["mode"], "fullAccess");
        }

        threads().lock().unwrap().retain(|t| t["id"] != idle_tid);
        crate::persist::routines().lock().unwrap().retain(|r| r["id"] != rid);
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn create_agent_with_only_memory_write_approval_persists_autonomy_config() {
        let created = create_agent(Some(json!({
            "name": "Memory Guard Agent",
            "engine": "antigravity",
            "brief": "Checks memoryWriteApproval alone",
            "memoryWriteApproval": true,
            "templateId": "ship-guard",
            "templateVersion": 2,
            "reconciledContractVersion": 2
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["memoryWriteApproval"], json!(true));
        assert_eq!(created["templateId"], json!("ship-guard"));
        assert_eq!(created["templateVersion"], json!(2));
        assert_eq!(created["reconciledContractVersion"], json!(2));

        let loaded_cfg = load_agent_autonomy_config(&aid);
        assert_eq!(loaded_cfg.memory_write_approval, Some(true));
        let loaded_json = agent_profile_json(&aid);
        assert_eq!(loaded_json["memoryWriteApproval"], json!(true));
        assert_eq!(loaded_json["templateId"], json!("ship-guard"));

        let updated = update_agent_profile(Some(json!({
            "agentId": aid,
            "templateVersion": 3
        })));
        assert_eq!(updated["templateId"], json!("ship-guard"));
        assert_eq!(updated["templateVersion"], json!(3));

        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn export_agent_bundle_at_reads_nested_skill_md_and_provenance() {
        let created = create_agent(Some(json!({
            "name": "Nested Skill Exporter",
            "engine": "claude-code",
            "brief": "Exports nested and flat skills",
            "memoryWriteApproval": true,
            "templateId": "discovery-architect",
            "templateVersion": 2
        })));
        let aid = created["id"].as_str().unwrap().to_string();

        let temp_root = std::env::temp_dir().join(format!("kite-bundle-export-{}", Uuid::new_v4()));
        let skills_dir = temp_root.join(&aid).join("skills");
        std::fs::create_dir_all(skills_dir.join("nested-skill")).unwrap();
        let nested_src = "---\nname: Nested Skill\ndescription: Read from SKILL.md\n---\nUse SKILL.md.\n";
        let flat_src = "---\nname: Flat Skill\ndescription: Read from flat file\n---\nUse flat file.\n";
        std::fs::write(skills_dir.join("nested-skill").join("SKILL.md"), nested_src).unwrap();
        std::fs::write(skills_dir.join("flat-skill.md"), flat_src).unwrap();

        let bundle = export_agent_bundle_at(&temp_root, &aid).unwrap();
        assert_eq!(bundle["agent"]["memoryWriteApproval"], json!(true));
        assert_eq!(bundle["agent"]["templateId"], json!("discovery-architect"));
        assert_eq!(bundle["agent"]["templateVersion"], json!(2));

        let skills = bundle["skills"].as_array().unwrap();
        let nested_entry = skills.iter().find(|s| s["id"] == "nested-skill").unwrap();
        let flat_entry = skills.iter().find(|s| s["id"] == "flat-skill").unwrap();
        assert_eq!(nested_entry["source"].as_str(), Some(nested_src));
        assert_eq!(flat_entry["source"].as_str(), Some(flat_src));

        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(&temp_root);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn resolve_agent_authorized_roots_and_default_workspace_match_canonical_paths() {
        let suffix = Uuid::new_v4().simple().to_string();
        let ws_id = format!("ws-canon-{suffix}");
        let ws_dir = std::env::temp_dir().join(format!("kite-canon-ws-{suffix}"));
        std::fs::create_dir_all(&ws_dir).unwrap();
        let forward_path = plain_display_path(&ws_dir).replace('\\', "/");

        {
            let mut wss = crate::persist::workspaces().lock().unwrap();
            wss.push(crate::persist::Workspace {
                id: ws_id.clone(),
                display_name: format!("Canon Repo {suffix}"),
                created_at_unix_ms: 1,
                last_opened_at_unix_ms: 1,
                pinned: false,
                available: true,
            });
            crate::persist::paths()
                .lock()
                .unwrap()
                .insert(ws_id.clone(), plain_display_path(&ws_dir));
        }

        let created = create_agent(Some(json!({
            "name": "Path Canonical Agent",
            "engine": "claude-code",
            "brief": "Resolves paths cleanly",
            "placeDisplayNames": [forward_path]
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let agent = agents()
            .lock()
            .unwrap()
            .iter()
            .find(|a| a.id == aid)
            .cloned()
            .unwrap();

        assert_eq!(
            resolve_agent_default_workspace_id(None, &agent),
            Some(ws_id.clone())
        );
        let roots = resolve_agent_authorized_roots(Some(&aid), None);
        let expected_canon = normalize_lexical_path(&ws_dir.canonicalize().unwrap_or(ws_dir.clone()));
        assert!(
            roots.contains(&expected_canon),
            "expected {expected_canon:?} in {roots:?}"
        );

        agents().lock().unwrap().retain(|a| a.id != aid);
        crate::persist::workspaces().lock().unwrap().retain(|w| w.id != ws_id);
        crate::persist::paths().lock().unwrap().remove(&ws_id);
        let _ = std::fs::remove_dir_all(&ws_dir);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn list_agent_rail_activity_keeps_unread_dot_and_quiet_running_count_during_auto_compaction() {
        use crate::chat::runtime::context_pipeline::{begin_compaction_run, on_turn_settled};
        use crate::chat::runtime::state::{live_turns, TurnRun};
        use crate::chat::runtime::thread_compaction_ipc::CompactionTrigger;

        crate::persist::initial_state();
        let created = create_agent(Some(json!({
            "name": "Rail Compact Unread Tester",
            "engine": "antigravity",
            "brief": "Keeps unread green dot visible while auto-compacting"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let tid = format!("t-rail-compact-{}", Uuid::new_v4().simple());
        let rid = format!("run-rail-compact-{}", Uuid::new_v4().simple());
        let thread_doc = json!({
            "id": tid,
            "profileId": aid,
            "title": "Auto-compacting unread chat",
            "status": "running",
            "unread": true,
            "items": []
        });

        {
            threads().lock().unwrap().push(thread_doc.clone());
            let mut live = live_turns().lock().unwrap();
            live.by_thread.insert(tid.clone(), rid.clone());
            live.runs.insert(
                rid.clone(),
                TurnRun {
                    revision: "rev-cmp".into(),
                    assistant_id: "a-cmp".into(),
                    assistant_text: String::new(),
                    events: Vec::new(),
                    next_sequence: 0,
                    delivered_through: 0,
                    started_at_ms: 1_700_000_000_000,
                    finished_at_ms: None,
                    closing: false,
                    finished: false,
                    child: None,
                    stdin: None,
                    routine_id: None,
                    file_baselines: std::collections::HashMap::new(),
                },
            );
        }
        let _divider = begin_compaction_run(&tid, &rid, CompactionTrigger::Auto, &thread_doc);

        let rows = list_agent_rail_activity_sync(None);
        let row = rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");

        assert_eq!(
            row["runningCount"],
            json!(0),
            "background compaction must not mark the agent as running"
        );
        assert_eq!(
            row["unreadCount"],
            json!(1),
            "unread agent thread undergoing auto-compaction must preserve unreadCount for the green dot"
        );
        let child = row["childRuns"]
            .as_array()
            .and_then(|arr| arr.iter().find(|c| c["id"] == tid))
            .expect("compacting unread thread must appear in childRuns");
        assert_eq!(child["status"], json!("unread"));
        assert_eq!(child["attention"], json!("unread"));
        assert_eq!(child["unread"], json!(true));

        let _ = on_turn_settled(&tid, &rid, true, None);
        {
            let mut live = live_turns().lock().unwrap();
            live.by_thread.remove(&tid);
            live.runs.remove(&rid);
        }
        threads()
            .lock()
            .unwrap()
            .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn agent_bundle_round_trips_soul_and_routines_and_keeps_legacy_compat() {
        let created = create_agent(Some(json!({
            "name": "Growth Studio Roundtrip",
            "engine": "antigravity",
            "brief": "Scouts trending repos and manages bilingual Reels.",
            "proactivePosture": "proactive",
            "allowAgentScheduling": true
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let mind_root = crate::agent_mind::agents_root();

        let soul_text = "# Identity\nProactive Growth Producer.\nAlways ask before spending ElevenLabs credits or publishing live.\n";
        crate::agent_mind::home::write_agent_soul_at(&mind_root, &aid, soul_text, None).unwrap();

        let routine_id = format!("rt-bundle-{}", Uuid::new_v4());
        {
            let mut routines = crate::persist::routines().lock().unwrap();
            routines.push(json!({
                "id": routine_id,
                "agentId": aid,
                "name": "Trending Repo Radar (Every 3h)",
                "prompt": "Run radar with strict dedup and return HEARTBEAT_OK when quiet.",
                "cadence": { "kind": "cron", "expr": "0 */3 * * *" },
                "triggerType": "cron",
                "routineMode": "look_around",
                "missedRunPolicy": "skip",
                "precheckCommand": Value::Null,
                "precheckExpect": "zero",
                "permissionMode": "fullAccess",
                "enabled": true,
                "outputActions": ["notify_desktop"]
            }));
        }

        let bundle = export_agent_bundle_at(&mind_root, &aid).unwrap();
        assert!(
            bundle["soul"]
                .as_str()
                .unwrap_or("")
                .contains("Proactive Growth Producer"),
            "export_agent_bundle_at should export sanitized SOUL.md content"
        );
        let exported_routines = bundle["routineTemplates"].as_array().unwrap();
        assert_eq!(exported_routines.len(), 1);
        assert_eq!(exported_routines[0]["routineMode"], json!("look_around"));
        assert_eq!(exported_routines[0]["enabled"], json!(true));
        assert_eq!(exported_routines[0]["cadence"]["expr"], json!("0 */3 * * *"));

        let imported = import_agent_bundle(Some(json!({ "bundle": bundle }))).unwrap();
        let imported_id = imported["agent"]["id"].as_str().unwrap().to_string();
        assert_eq!(imported["soulImported"], json!(true));
        assert_eq!(imported["importedRoutineCount"], json!(1));

        let imported_soul =
            std::fs::read_to_string(crate::agent_mind::home::soul_path(&mind_root, &imported_id))
                .expect("imported SOUL.md must exist");
        assert!(imported_soul.contains("Proactive Growth Producer"));

        let imported_routines: Vec<Value> = crate::persist::routines()
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.get("agentId").and_then(Value::as_str) == Some(imported_id.as_str()))
            .cloned()
            .collect();
        assert_eq!(imported_routines.len(), 1);
        assert_eq!(imported_routines[0]["name"], json!("Trending Repo Radar (Every 3h)"));
        assert_eq!(imported_routines[0]["routineMode"], json!("look_around"));
        assert_eq!(imported_routines[0]["enabled"], json!(true));
        assert!(
            imported_routines[0]["nextRunAtUnixMs"].as_i64().is_some(),
            "enabled cron routine should compute nextRunAtUnixMs on import"
        );

        // Legacy v1 bundle without soul or routineTemplates must still import cleanly
        let legacy_bundle = json!({
            "schema": "kite-agent/v1",
            "bundleVersion": 1,
            "agent": {
                "name": "Legacy Importer Check",
                "engine": "antigravity",
                "brief": "Minimal legacy bundle"
            },
            "skills": [],
            "knowledgePacks": []
        });
        let legacy_res = import_agent_bundle(Some(json!({ "bundle": legacy_bundle }))).unwrap();
        let legacy_id = legacy_res["agent"]["id"].as_str().unwrap().to_string();
        assert_eq!(legacy_res["imported"], json!(true));
        assert_eq!(legacy_res["soulImported"], json!(false));
        assert_eq!(legacy_res["importedRoutineCount"], json!(0));

        // Cleanup
        crate::persist::routines().lock().unwrap().retain(|r| {
            let r_aid = r.get("agentId").and_then(Value::as_str);
            r_aid != Some(aid.as_str()) && r_aid != Some(imported_id.as_str())
        });
        agents()
            .lock()
            .unwrap()
            .retain(|a| a.id != aid && a.id != imported_id && a.id != legacy_id);
        let _ = std::fs::remove_dir_all(mind_root.join(&aid));
        let _ = std::fs::remove_dir_all(mind_root.join(&imported_id));
        let _ = std::fs::remove_dir_all(mind_root.join(&legacy_id));
    }

