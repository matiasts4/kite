use super::*;
use serde_json::json;
use std::path::Path;

static TEST_LOCK: Mutex<()> = Mutex::new(());

fn with_temp_config(test: impl FnOnce(&Path)) {
    let _lock = TEST_LOCK.lock().unwrap();
    let dir = std::env::temp_dir().join(format!("kite-studio-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    *TEST_CONFIG_DIR.lock().unwrap() = Some(dir.clone());
    struct Clear(PathBuf);
    impl Drop for Clear {
        fn drop(&mut self) {
            *TEST_CONFIG_DIR.lock().unwrap() = None;
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _clear = Clear(dir.clone());
    test(&dir);
}

#[test]
fn older_layout_revision_does_not_replace_stored_layout() {
    let stored = json!({"revision": 4});
    assert!(incoming_layout_revision_accepted(None, &json!({"revision": 0})));
    assert!(!incoming_layout_revision_accepted(Some(&stored), &json!({"revision": 3})));
    assert!(incoming_layout_revision_accepted(Some(&stored), &json!({"revision": 4})));
    assert!(incoming_layout_revision_accepted(Some(&stored), &json!({"revision": 5})));
    assert!(!incoming_layout_revision_accepted(Some(&stored), &json!({})));

    with_temp_config(|_dir| {
        let workspace_id = "a1111111-1111-4111-8111-111111111199";
        let newer = json!({
            "schemaVersion": 2,
            "workspaceId": workspace_id,
            "revision": 2,
            "tabs": [{"id": "new"}],
            "activeTabId": null,
            "fullscreenLeafId": null
        });
        save_workspace_layout_sync(json!({ "layout": newer }));
        let older = json!({
            "schemaVersion": 2,
            "workspaceId": workspace_id,
            "revision": 1,
            "tabs": [{"id": "old"}],
            "activeTabId": null,
            "fullscreenLeafId": null
        });
        save_workspace_layout_sync(json!({ "layout": older }));
        let loaded = load_workspace_layout_sync(json!({ "workspaceId": workspace_id }));
        assert_eq!(loaded["layout"]["revision"], 2);
        assert_eq!(loaded["layout"]["tabs"][0]["id"], "new");
    });
}

#[test]
fn kite_layout_round_trip_without_tauri() {
    with_temp_config(|dir| {
        let workspace_id = "a1111111-1111-4111-8111-111111111111";
        let layout = json!({
            "schemaVersion": 2,
            "workspaceId": workspace_id,
            "tabs": [{ "id": "tab-1", "title": "Terminal" }],
            "activeTabId": "tab-1",
            "fullscreenLeafId": null
        });
        let saved = save_workspace_layout_sync(json!({ "request": { "layout": layout } }));
        assert!(saved.is_null());

        let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("layouts.json")).unwrap()).unwrap();
        assert_eq!(on_disk[workspace_id]["tabs"][0]["title"], "Terminal");

        let loaded = load_workspace_layout_sync(json!({ "workspaceId": workspace_id }));
        assert_eq!(loaded["layout"]["schemaVersion"], 2);
        assert_eq!(loaded["layout"]["workspaceId"], workspace_id);
        assert_eq!(loaded["layout"]["tabs"], layout["tabs"]);
        assert_eq!(loaded["layout"]["activeTabId"], "tab-1");
        assert!(loaded["layout"]["fullscreenLeafId"].is_null());
        assert_eq!(loaded["recoveryNotices"], json!([]));
        assert_eq!(loaded["readOnly"], false);

        let again = load_workspace_layout_sync(json!({ "request": { "workspaceId": workspace_id } }));
        assert_eq!(loaded, again);

        let missing_id = "b2222222-2222-4222-8222-222222222222";
        let missing = load_workspace_layout_sync(json!({ "workspaceId": missing_id }));
        assert_eq!(missing["layout"], empty_layout(missing_id));
        assert_eq!(missing["recoveryNotices"], json!([]));
        assert_eq!(missing["readOnly"], false);
    });
}

#[test]
fn kite_ssh_enrollment_records_endpoint() {
    with_temp_config(|dir| {
        let rejected = [
            json!({ "host": "", "username": "alice", "folder": "/work", "port": 22 }),
            json!({ "host": "   ", "username": "alice", "folder": "/work", "port": 22 }),
            json!({ "host": "example.com", "username": "", "folder": "/work", "port": 22 }),
            json!({ "host": "example.com", "username": "alice", "folder": "", "port": 22 }),
            json!({ "host": "example.com", "username": "alice", "folder": "   ", "port": 22 }),
            json!({ "host": "example.com", "username": "alice", "folder": "/work", "port": 0 }),
            json!({ "host": "example.com", "username": "alice", "folder": "/work", "port": 65536 }),
            json!({ "host": "example.com", "username": "alice", "folder": "/work", "port": -1 }),
        ];
        for request in rejected {
            assert!(connect_ssh_workspace_sync(Some(request)).is_null());
        }
        assert!(!dir.join("ssh-workspaces.json").exists());

        let created = connect_ssh_workspace_sync(Some(json!({
            "request": {
                "host": "example.com",
                "username": "alice",
                "folder": "/work/app",
                "port": 22,
                "chooseKey": false
            }
        })));
        assert_eq!(created["displayName"], "alice@example.com");
        assert_eq!(created["pinned"], false);
        assert_eq!(created["available"], false);
        assert!(created.get("host").is_none());
        assert!(created.get("folder").is_none());
        let created_at = created["createdAtUnixMs"].as_i64().unwrap();
        let now = now_unix_ms();
        assert!((now - created_at).abs() < 10_000);
        assert_ne!(created["displayName"], "SSH Workspace");

        let id = created["id"].as_str().unwrap();
        let on_disk: Value = serde_json::from_str(
            &std::fs::read_to_string(dir.join("ssh-workspaces.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(on_disk[id]["host"], "example.com");
        assert_eq!(on_disk[id]["username"], "alice");
        assert_eq!(on_disk[id]["port"], 22);
        assert_eq!(on_disk[id]["folder"], "/work/app");

        let reconnected = reconnect_ssh_workspace_sync(Some(json!({ "workspaceId": id })));
        assert_eq!(reconnected, created);
        assert!(reconnect_ssh_workspace_sync(Some(json!({
            "workspaceId": "c3333333-3333-4333-8333-333333333333"
        })))
        .is_null());
        assert!(reconnect_ssh_workspace_sync(None).is_null());
    });
}

#[test]
fn kite_agent_resume_lifecycle() {
    with_temp_config(|_dir| {
        STARTUP_PROMPT_DISMISSED.store(false, std::sync::atomic::Ordering::SeqCst);
        let workspace_id = "d4444444-4444-4444-8444-444444444444";
        let pane_id = "e5555555-5555-4555-8555-555555555555";
        let initial_session_id = "f6666666-6666-4666-8666-666666666666";

        let layout = json!({
            "schemaVersion": 2,
            "workspaceId": workspace_id,
            "tabs": [{
                "id": "tab-1",
                "title": "Agent Tab",
                "root": {
                    "type": "leaf",
                    "id": pane_id,
                    "occupant": {
                        "kind": "terminal",
                        "sessionId": initial_session_id,
                        "title": "Claude Assistant",
                        "engine": "claude"
                    }
                }
            }],
            "activeTabId": "tab-1",
            "fullscreenLeafId": null
        });
        save_workspace_layout_sync(json!({ "request": { "layout": layout } }));

        // By default alwaysResume is true so startup resumes automatically without modal
        let prefs_default = agent_resume_preferences_get(None);
        assert_eq!(prefs_default["alwaysResume"], true);
        let prompt_auto = resume_prompt_get(None);
        assert_eq!(prompt_auto["status"], "quiet");

        // When user opts out of alwaysResume, prompt becomes pending on startup
        agent_resume_preferences_set(Some(json!({ "alwaysResume": false })));
        let prefs_before = agent_resume_preferences_get(None);
        assert_eq!(prefs_before["alwaysResume"], false);

        let prompt = resume_prompt_get(None);
        assert_eq!(prompt["schemaVersion"], 1);
        assert_eq!(prompt["status"], "pending");
        assert_eq!(prompt["total"], 1);
        assert_eq!(prompt["agents"][0]["paneId"], pane_id);
        assert_eq!(prompt["agents"][0]["engine"], "claude");

        // Preferences get & set
        agent_resume_preferences_set(Some(json!({ "alwaysResume": true })));
        let prefs_after = agent_resume_preferences_get(None);
        assert_eq!(prefs_after["alwaysResume"], true);
        agent_resume_preferences_set(Some(json!({ "alwaysResume": false })));

        // History starts empty
        let history_before = agent_pane_history_sync(Some(json!({
            "workspaceId": workspace_id,
            "paneId": pane_id,
            "engine": "claude"
        })));
        assert_eq!(history_before["schemaVersion"], 1);
        assert_eq!(history_before["conversations"].as_array().unwrap().len(), 0);

        // Answer with resumeAll dismisses prompt
        let answered = resume_prompt_answer(Some(json!({
            "choice": "resumeAll",
            "alwaysResume": false
        })));
        assert_eq!(answered["status"], "quiet");
        let prompt_after = resume_prompt_get(None);
        assert_eq!(prompt_after["status"], "quiet");

        // Choice "fresh" archives current key and creates a fresh conversation
        let choice_fresh = agent_pane_resume_choice(Some(json!({
            "workspaceId": workspace_id,
            "paneId": pane_id,
            "engine": "claude",
            "choice": { "kind": "fresh" }
        })));
        assert_eq!(choice_fresh["changed"], true);

        // History now has the initial conversation archived
        let history_after = agent_pane_history_sync(Some(json!({
            "workspaceId": workspace_id,
            "paneId": pane_id,
            "engine": "claude"
        })));
        let convs = history_after["conversations"].as_array().unwrap();
        assert_eq!(convs.len(), 1);
        assert_eq!(convs[0]["key"], initial_session_id);

        // Can resume the previous conversation
        let choice_previous = agent_pane_resume_choice(Some(json!({
            "workspaceId": workspace_id,
            "paneId": pane_id,
            "engine": "claude",
            "choice": { "kind": "previous", "key": initial_session_id }
        })));
        assert_eq!(choice_previous["changed"], true);
    });
}

#[test]
fn add_workspace_by_path_registers_folder_and_adopts_matching_unassigned_threads() {
    let unique = Uuid::new_v4().simple().to_string();
    let root_tmp = std::env::temp_dir().join(format!("kite-adopt-ws-{unique}"));
    let mobile_dir = root_tmp.join("kite-mobile");
    let mobile_sub = mobile_dir.join("src");
    let sibling_dir = root_tmp.join("kite-mobile-extra");
    std::fs::create_dir_all(&mobile_sub).unwrap();
    std::fs::create_dir_all(&sibling_dir).unwrap();

    // Nonexistent path returns Null cleanly.
    assert!(add_workspace_by_path_sync(Some(json!({
        "path": root_tmp.join("does-not-exist").to_string_lossy().to_string()
    })))
    .is_null());

    let t_root = format!("adopt-root-{unique}");
    let t_sub = format!("adopt-sub-{unique}");
    let t_child = format!("adopt-child-{unique}");
    let t_sibling = format!("adopt-sibling-{unique}");
    {
        let mut list = crate::persist::threads().lock().unwrap();
        let mut root_th = crate::chat::threads::blank_thread(&t_root, None, "Mobile Root", "antigravity", None);
        root_th["workingDirectory"] = json!(mobile_dir.to_string_lossy().to_string());
        list.push(root_th);

        let mut sub_th = crate::chat::threads::blank_thread(&t_sub, None, "Mobile Sub", "antigravity", None);
        sub_th["workingDirectory"] = json!(mobile_sub.to_string_lossy().to_string());
        list.push(sub_th);

        let mut child_th = crate::chat::threads::blank_thread(&t_child, None, "tracker", "antigravity", None);
        child_th["parentThreadId"] = json!(t_root.clone());
        list.push(child_th);

        let mut sib_th = crate::chat::threads::blank_thread(&t_sibling, None, "Sibling Repo", "antigravity", None);
        sib_th["workingDirectory"] = json!(sibling_dir.to_string_lossy().to_string());
        list.push(sib_th);
    }

    let created = add_workspace_by_path_sync(Some(json!({
        "path": mobile_dir.to_string_lossy().to_string()
    })));
    let ws_id = created["id"]
        .as_str()
        .expect("add_workspace_by_path must return registered workspace")
        .to_string();
    assert_eq!(created["displayName"], json!("kite-mobile"));

    {
        let list = crate::persist::threads().lock().unwrap();
        let root_after = list.iter().find(|t| t["id"] == t_root).unwrap();
        assert_eq!(root_after["workspaceId"], json!(ws_id));
        assert!(root_after["workingDirectory"].is_null(), "exact root match clears workingDirectory");

        let sub_after = list.iter().find(|t| t["id"] == t_sub).unwrap();
        assert_eq!(sub_after["workspaceId"], json!(ws_id));
        assert_eq!(
            sub_after["workingDirectory"],
            json!(mobile_sub.to_string_lossy().to_string()),
            "strict subdir match preserves workingDirectory"
        );

        let child_after = list.iter().find(|t| t["id"] == t_child).unwrap();
        assert_eq!(child_after["workspaceId"], json!(ws_id), "unassigned child of adopted thread is adopted");

        let sib_after = list.iter().find(|t| t["id"] == t_sibling).unwrap();
        assert!(sib_after["workspaceId"].is_null(), "sibling prefix path must never be false-adopted");
    }

    // Cleanup
    for tid in [t_root, t_sub, t_child, t_sibling] {
        crate::chat::threads::remove_thread(&tid);
    }
    crate::persist::workspaces().lock().unwrap().retain(|w| w.id != ws_id);
    crate::persist::paths().lock().unwrap().remove(&ws_id);
    let _ = std::fs::remove_dir_all(&root_tmp);
}

#[test]
fn file_ops_confinement_blocks_unc_prefix_traversal_and_executables() {
    let unique = Uuid::new_v4().simple().to_string();
    let ws_dir = std::env::temp_dir().join(format!("kite-file-ops-{unique}"));
    std::fs::create_dir_all(&ws_dir).unwrap();
    let readme = ws_dir.join("README.md");
    let script = ws_dir.join("evil.bat");
    std::fs::write(&readme, "# ok\n").unwrap();
    std::fs::write(&script, "@echo off\n").unwrap();

    let ws_id = format!("ws-fileops-{unique}");
    crate::persist::paths()
        .lock()
        .unwrap()
        .insert(ws_id.clone(), ws_dir.to_string_lossy().into_owned());

    // UNC paths must be rejected.
    assert!(
        file_ops::resolve_confined_workspace_target("\\\\attacker\\share\\x.txt", "", "", false)
            .is_err()
    );
    assert!(
        file_ops::resolve_confined_workspace_target("//attacker/share/x.txt", "", "", false)
            .is_err()
    );

    // Prefix / drive-letter / parent traversal in relativePath must be rejected.
    assert!(
        file_ops::resolve_confined_workspace_target("", &ws_id, "D:\\evil.bat", false).is_err()
    );
    assert!(
        file_ops::resolve_confined_workspace_target("", &ws_id, "../outside.txt", false).is_err()
    );

    // Normal workspace file resolves for both reveal (false) and open (true).
    assert!(file_ops::resolve_confined_workspace_target("", &ws_id, "README.md", false).is_ok());
    assert!(file_ops::resolve_confined_workspace_target("", &ws_id, "README.md", true).is_ok());

    // Executable file allowed for reveal (false) but blocked for open_file_default (true).
    assert!(file_ops::resolve_confined_workspace_target("", &ws_id, "evil.bat", false).is_ok());
    assert!(file_ops::resolve_confined_workspace_target("", &ws_id, "evil.bat", true).is_err());

    // Nested bare filename, folder trailing slash, and sibling workspace resolution.
    let sub_dir = ws_dir.join("nested").join("deep");
    std::fs::create_dir_all(&sub_dir).unwrap();
    let nested_file = sub_dir.join("unique_reveal_target.txt");
    std::fs::write(&nested_file, "ok\n").unwrap();
    assert!(
        file_ops::resolve_confined_workspace_target("", &ws_id, "unique_reveal_target.txt", false)
            .is_ok()
    );
    assert!(
        file_ops::resolve_confined_workspace_target("", &ws_id, "nested/deep/", false).is_ok()
    );
    assert!(
        file_ops::resolve_confined_workspace_target("", "ws-other-missing", "nested/deep/", false)
            .is_ok()
    );

    #[cfg(windows)]
    {
        assert_eq!(
            file_ops::strip_windows_verbatim_prefix(std::path::Path::new(r"\\?\C:\Users\dev\a.txt")),
            std::path::PathBuf::from(r"C:\Users\dev\a.txt")
        );
        assert_eq!(
            file_ops::strip_windows_verbatim_prefix(std::path::Path::new(r"\\?\UNC\srv\share\a.txt")),
            std::path::PathBuf::from(r"\\srv\share\a.txt")
        );
    }

    crate::persist::paths().lock().unwrap().remove(&ws_id);
    let _ = std::fs::remove_dir_all(&ws_dir);
}

#[test]
fn reveal_target_allows_external_local_paths_while_keeping_confinement() {
    let unique = Uuid::new_v4().simple().to_string();
    let ws_dir = std::env::temp_dir().join(format!("kite-reveal-ext-{unique}"));
    std::fs::create_dir_all(&ws_dir).unwrap();
    let readme = ws_dir.join("README.md");
    std::fs::write(&readme, "# ok\n").unwrap();

    let ws_id = format!("ws-reveal-ext-{unique}");
    crate::persist::paths()
        .lock()
        .unwrap()
        .insert(ws_id.clone(), ws_dir.to_string_lossy().into_owned());

    // Pick a real existing local file guaranteed to live outside temp_dir(),
    // roaming_app_dir(), and registered workspaces.
    #[cfg(windows)]
    let external_file = {
        let root = std::env::var_os("SystemRoot").expect("SystemRoot env var");
        std::path::PathBuf::from(root)
            .join("System32")
            .join("drivers")
            .join("etc")
            .join("hosts")
    };
    #[cfg(not(windows))]
    let external_file = std::path::PathBuf::from("/etc/hosts");
    assert!(external_file.is_file(), "expected external test file to exist: {external_file:?}");
    let external_str = external_file.to_string_lossy().into_owned();
    let external_dir_str = external_file
        .parent()
        .expect("external parent dir")
        .to_string_lossy()
        .into_owned();

    // Confined operations (open_file_default, start_local_html_preview) MUST stay blocked.
    assert_eq!(
        file_ops::resolve_confined_workspace_target(&external_str, &ws_id, "", false).unwrap_err(),
        "Access denied: path is outside allowed workspace roots."
    );
    assert_eq!(
        file_ops::resolve_confined_workspace_target(&external_str, &ws_id, "", true).unwrap_err(),
        "Access denied: path is outside allowed workspace roots."
    );

    // Reveal MUST allow existing non-UNC local files and directories outside workspaces.
    assert!(
        file_ops::resolve_reveal_target(&external_str, &ws_id, "").is_ok(),
        "expected external local file to be revealable"
    );
    assert!(
        file_ops::resolve_reveal_target(&external_dir_str, &ws_id, "").is_ok(),
        "expected external local folder to be revealable"
    );

    // UNC / device paths, control chars, traversal, and drive-letter relative paths stay blocked.
    assert!(
        file_ops::resolve_reveal_target("\\\\attacker\\share\\x.txt", &ws_id, "").is_err()
    );
    assert!(
        file_ops::resolve_reveal_target("//attacker/share/x.txt", &ws_id, "").is_err()
    );
    assert!(
        file_ops::resolve_reveal_target("\\\\.\\pipe\\test", &ws_id, "").is_err()
    );
    assert!(
        file_ops::resolve_reveal_target("C:\\bad\npath.txt", &ws_id, "").is_err()
    );
    assert!(
        file_ops::resolve_reveal_target("", &ws_id, "../outside.txt").is_err()
    );
    assert!(
        file_ops::resolve_reveal_target("", &ws_id, "D:\\evil.bat").is_err()
    );

    // Nonexistent external path reports missing file cleanly.
    let missing = external_file
        .parent()
        .unwrap()
        .join(format!("kite-missing-{unique}.apk"))
        .to_string_lossy()
        .into_owned();
    assert_eq!(
        file_ops::resolve_reveal_target(&missing, &ws_id, "").unwrap_err(),
        "The file or folder does not exist on disk."
    );

    // Workspace-relative path continues to resolve.
    assert!(file_ops::resolve_reveal_target("", &ws_id, "README.md").is_ok());

    crate::persist::paths().lock().unwrap().remove(&ws_id);
    let _ = std::fs::remove_dir_all(&ws_dir);
}
