use super::*;
use crate::chat::threads::remove_thread;

struct CleanupThread(String);

impl Drop for CleanupThread {
    fn drop(&mut self) {
        remove_thread(&self.0);
    }
}

#[test]
fn spawned_child_subagent_thread_is_marked_ephemeral() {
    let spawned = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: None,
        provider: Some("antigravity".to_string()),
        model: Some("gemini-3-flash".to_string()),
        effort: None,
        role: Some("Explorer".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Check ephemeral flag".to_string(),
    })
    .expect("spawn child subagent thread");
    let _cleanup = CleanupThread(spawned.child_thread_id.clone());

    {
        let all = threads().lock().unwrap();
        let child = all
            .iter()
            .find(|t| {
                t.get("id").and_then(Value::as_str) == Some(spawned.child_thread_id.as_str())
            })
            .expect("child thread persisted");
        assert_eq!(
            child.get("startedByAgent").and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(child.get("sideChat").and_then(Value::as_bool), Some(true));
        assert_eq!(child.get("ephemeral").and_then(Value::as_bool), Some(true));
    }
}

#[test]
fn resolve_subagent_daemon_tier_uses_builtin_catalog_and_extended_pack_keywords() {
    for slim_role in [
        "tracker",
        "sentinel",
        "scout",
        "watcher",
        "researcher",
        "architect",
        "analyst",
        "security",
        "perf",
        "docs",
        "browser",
        "android",
        "monitor",
        "narrator",
    ] {
        assert_eq!(
            resolve_subagent_daemon_tier(Some(slim_role), None, false),
            "slim",
            "expected slim daemon tier for {slim_role}"
        );
        assert_eq!(
            resolve_subagent_daemon_tier(Some(slim_role), Some("full"), false),
            "full",
            "explicit full tier must override {slim_role}"
        );
        assert_eq!(
            resolve_subagent_daemon_tier(Some(slim_role), None, true),
            "full",
            "requires_user_plugins must force full tier for {slim_role}"
        );
    }

    for r in ["hunter", "frontend", "backend", "debugger", "refactorer", "tester"] {
        assert_eq!(resolve_subagent_daemon_tier(Some(r), None, false), "slim", "{r}");
        assert_eq!(resolve_subagent_daemon_tier(Some(r), Some("full"), false), "full", "{r}");
        assert_eq!(resolve_subagent_daemon_tier(Some(r), None, true), "full", "{r}");
    }
}

#[test]
fn spawn_child_on_idle_parent_persists_canonical_subagent_item_and_run() {
    let parent_id = format!("voice-idle-parent-{}", uuid::Uuid::new_v4().simple());
    let _parent_cleanup = CleanupThread(parent_id.clone());
    {
        let parent = blank_thread(&parent_id, None, "Voice Parent", "claude", None);
        threads().lock().unwrap().push(parent);
    }

    let spawned = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: Some(parent_id.clone()),
        provider: Some("claude".to_string()),
        model: Some("claude-sonnet-4-6".to_string()),
        effort: None,
        role: Some("Explorer".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Audit auth module from voice mode".to_string(),
    })
    .expect("spawn child subagent on idle voice parent");
    let _child_cleanup = CleanupThread(spawned.child_thread_id.clone());

    let all = threads().lock().unwrap();
    let parent = all
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
        .expect("parent thread persisted");
    let items = parent
        .get("items")
        .and_then(Value::as_array)
        .expect("parent items array");
    let sub_item = items
        .iter()
        .find(|it| {
            it.pointer("/subagentMeta/childThreadId").and_then(Value::as_str)
                == Some(spawned.child_thread_id.as_str())
        })
        .expect("canonical subagent tool item persisted on idle parent");
    assert_eq!(sub_item.get("toolKind").and_then(Value::as_str), Some("subagent"));
    assert_eq!(sub_item.get("toolName").and_then(Value::as_str), Some("dispatch_subagent"));
    assert_eq!(sub_item.get("status").and_then(Value::as_str), Some("running"));

    let runs = parent
        .get("subagentRuns")
        .and_then(Value::as_array)
        .expect("parent subagentRuns array");
    assert!(
        runs.iter().any(|r| {
            r.get("childThreadId").and_then(Value::as_str)
                == Some(spawned.child_thread_id.as_str())
        }),
        "expected matching subagentRun recorded on idle parent"
    );
}

#[test]
fn subagent_without_explicit_mode_inherits_parent_full_access_up_to_3_hops_and_stamps_mode_source() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let created = crate::agents::create_agent(Some(json!({
        "name": format!("Restrictive Agent {suffix}"),
        "engine": "antigravity",
        "brief": "Agent whose defaultMode is readOnly",
        "defaultMode": "readOnly"
    })));
    let aid = created["id"].as_str().unwrap().to_string();

    let root_id = format!("thr-spawn-root-{suffix}");
    let hop1_id = format!("thr-spawn-hop1-{suffix}");
    let hop2_id = format!("thr-spawn-hop2-{suffix}");
    let _c0 = CleanupThread(root_id.clone());
    let _c1 = CleanupThread(hop1_id.clone());
    let _c2 = CleanupThread(hop2_id.clone());

    {
        let mut root = blank_thread(&root_id, Some(&aid), "Root", "claude", None);
        root["mode"] = json!("fullAccess");
        root["modeSource"] = json!("user");

        let mut hop1 = blank_thread(&hop1_id, Some(&aid), "Hop1", "claude", None);
        hop1["parentThreadId"] = json!(root_id);
        hop1["mode"] = json!("acceptEdits");
        hop1["modeSource"] = json!("inherited");

        let mut hop2 = blank_thread(&hop2_id, Some(&aid), "Hop2", "claude", None);
        hop2["parentThreadId"] = json!(hop1_id);
        hop2["mode"] = json!("acceptEdits");
        hop2["modeSource"] = json!("inherited");

        let mut all = threads().lock().unwrap();
        all.push(root);
        all.push(hop1);
        all.push(hop2);
    }

    let spawned_inherited = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: Some(hop2_id.clone()),
        provider: Some("claude".to_string()),
        model: Some("claude-sonnet-4-6".to_string()),
        effort: None,
        role: Some("Explorer".to_string()),
        title: None,
        agent_id: Some(aid.clone()),
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Inherit fullAccess across 3 hops".to_string(),
    })
    .expect("spawn inherited child");
    let _c3 = CleanupThread(spawned_inherited.child_thread_id.clone());

    let spawned_explicit = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: Some(hop2_id.clone()),
        provider: Some("claude".to_string()),
        model: Some("claude-sonnet-4-6".to_string()),
        effort: None,
        role: Some("Explorer".to_string()),
        title: None,
        agent_id: Some(aid.clone()),
        mode: Some("acceptEdits".to_string()),
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Explicit mode child".to_string(),
    })
    .expect("spawn explicit child");
    let _c4 = CleanupThread(spawned_explicit.child_thread_id.clone());

    {
        let all = threads().lock().unwrap();
        let child_inh = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(spawned_inherited.child_thread_id.as_str()))
            .unwrap();
        assert_eq!(child_inh["mode"], json!("fullAccess"));
        assert_eq!(child_inh["modeSource"], json!("inherited"));

        let child_exp = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(spawned_explicit.child_thread_id.as_str()))
            .unwrap();
        assert_eq!(child_exp["mode"], json!("acceptEdits"));
        assert_eq!(child_exp["modeSource"], json!("user"));
    }

    crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
    let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
}

#[test]
fn spawn_child_resolves_explicit_and_derived_mission_titles_preserving_role_slug() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let parent_id = format!("thr-title-parent-{suffix}");
    let _p_clean = CleanupThread(parent_id.clone());
    {
        let parent = blank_thread(&parent_id, None, "Title Parent", "antigravity", None);
        threads().lock().unwrap().push(parent);
    }

    let explicit = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: Some(parent_id.clone()),
        provider: Some("antigravity".to_string()),
        model: None,
        effort: None,
        role: Some("hunter".to_string()),
        title: Some("Fix draft tab spinner".to_string()),
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Investigate why draft tabs stay loading".to_string(),
    })
    .expect("spawn explicit title child");
    let _c1 = CleanupThread(explicit.child_thread_id.clone());

    let derived = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: Some(parent_id.clone()),
        provider: Some("antigravity".to_string()),
        model: None,
        effort: None,
        role: Some("sentinel".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Audit IPC handler permissions and schemas".to_string(),
    })
    .expect("spawn derived title child");
    let _c2 = CleanupThread(derived.child_thread_id.clone());

    let all = threads().lock().unwrap();
    let c1 = all
        .iter()
        .find(|t| t["id"].as_str() == Some(explicit.child_thread_id.as_str()))
        .unwrap();
    assert_eq!(c1["subagentRole"], json!("hunter"));
    assert_eq!(c1["subagentTitle"], json!("Fix draft tab spinner"));
    assert_eq!(c1["title"], json!("Fix draft tab spinner"));

    let c2 = all
        .iter()
        .find(|t| t["id"].as_str() == Some(derived.child_thread_id.as_str()))
        .unwrap();
    assert_eq!(c2["subagentRole"], json!("sentinel"));
    assert_eq!(
        c2["subagentTitle"],
        json!("Audit IPC handler permissions and schemas")
    );
    assert_eq!(
        c2["title"],
        json!("Audit IPC handler permissions and schemas")
    );

    let parent = all
        .iter()
        .find(|t| t["id"].as_str() == Some(parent_id.as_str()))
        .unwrap();
    let runs = parent["subagentRuns"].as_array().unwrap();
    let r1 = runs
        .iter()
        .find(|r| r["childThreadId"].as_str() == Some(explicit.child_thread_id.as_str()))
        .unwrap();
    assert_eq!(r1["role"], json!("hunter"));
    assert_eq!(r1["title"], json!("Fix draft tab spinner"));

    let r2 = runs
        .iter()
        .find(|r| r["childThreadId"].as_str() == Some(derived.child_thread_id.as_str()))
        .unwrap();
    assert_eq!(r2["role"], json!("sentinel"));
    assert_eq!(
        r2["title"],
        json!("Audit IPC handler permissions and schemas")
    );
}
