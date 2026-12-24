use super::spaces_ipc::*;
use crate::hidden_exec::hidden_command;
use crate::persist::threads;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use uuid::Uuid;

struct TempDirGuard(PathBuf);
impl TempDirGuard {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("kite-spaces-ipc-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn init_repo() -> TempDirGuard {
    let dir = TempDirGuard::new();
    let run = |args: &[&str]| {
        let out = hidden_command("git")
            .current_dir(dir.path())
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?} failed");
    };
    run(&["init", "-b", "main"]);
    run(&["config", "user.name", "Test"]);
    run(&["config", "user.email", "test@example.com"]);
    std::fs::write(dir.path().join("README.md"), "base\n").unwrap();
    std::fs::write(dir.path().join("shared.ts"), "export const v = 1;\n").unwrap();
    run(&["add", "."]);
    run(&["commit", "-m", "init"]);
    dir
}

#[test]
fn actionable_space_ipc_lifecycle_warm_begin_diff_land_conflict_and_abort() {
    let repo = init_repo();
    let ws_path = repo.path().to_string_lossy().to_string();

    // 1. Pre-warm 2 slots.
    let warm = warm_workspace_slots_core(Some(json!({
        "workspacePath": ws_path,
        "count": 2
    })))
    .expect("warm");
    assert_eq!(warm["ok"], true);
    assert_eq!(warm["warmedCount"], 2);
    assert_eq!(warm["poolStatus"]["warm"], 2);

    // 2. Begin a solo Space bound to a Chat thread (reuses a warm slot).
    let started = begin_workspace_space_core(Some(json!({
        "workspacePath": ws_path,
        "intent": "Solo refactor",
        "mode": "chat"
    })))
    .expect("begin");
    assert_eq!(started["ok"], true);
    assert_eq!(started["space"]["reusedWarmSlot"], true);
    let tx_id = started["space"]["txId"].as_str().unwrap().to_string();
    let slot_path = PathBuf::from(started["space"]["workspacePath"].as_str().unwrap());
    let tid = started["threadId"].as_str().unwrap().to_string();
    assert_eq!(started["thread"]["workspaceTxId"], tx_id);
    assert_eq!(started["thread"]["workspaceBackend"], "kite_space");

    // 3. Edit inside Space (new untracked file) -> list_workspace_spaces shows dirtyCount=1 & linkedThreadId.
    std::fs::write(slot_path.join("solo_file.ts"), "export const solo = true;\n").unwrap();
    let listed = list_workspace_spaces_core(Some(json!({ "workspacePath": ws_path })));
    assert_eq!(listed["ok"], true);
    let spaces = listed["spaces"].as_array().unwrap();
    assert_eq!(spaces.len(), 1);
    assert_eq!(spaces[0]["txId"], tx_id);
    assert_eq!(spaces[0]["linkedThreadId"], tid);
    assert_eq!(spaces[0]["dirtyCount"], 1);

    // 4. Inspect diff includes both tracked edits and newly created untracked files.
    let diff = inspect_workspace_space_diff_core(Some(json!({
        "workspacePath": ws_path,
        "txId": tx_id,
        "mode": "diff"
    })))
    .expect("inspect diff");
    assert_eq!(diff["ok"], true);
    assert!(diff["inspect"]["content"]
        .as_str()
        .unwrap()
        .contains("solo_file.ts"));
    assert!(diff["inspect"]["content"]
        .as_str()
        .unwrap()
        .contains("export const solo = true;"));

    // 5. Land into working tree -> applies file & recycles slot to warm!
    let landed = land_workspace_space_core(Some(json!({
        "workspacePath": ws_path,
        "txId": tx_id,
        "mode": "apply-working-tree"
    })))
    .expect("land");
    assert_eq!(landed["ok"], true);
    assert_eq!(landed["conflict"], false);
    assert_eq!(landed["landed"]["slotRecycled"], true);
    assert!(repo.path().join("solo_file.ts").is_file());

    // 6. Conflict preserves slot intact, and abort guards dirty edits unless discardDirty=true.
    let started2 = begin_workspace_space_core(Some(json!({
        "workspacePath": ws_path,
        "intent": "Conflicting edit",
        "mode": "space"
    })))
    .expect("begin 2");
    let tx2 = started2["space"]["txId"].as_str().unwrap().to_string();
    let slot2 = PathBuf::from(started2["space"]["workspacePath"].as_str().unwrap());
    std::fs::write(repo.path().join("shared.ts"), "export const v = 99;\n").unwrap();
    std::fs::write(slot2.join("shared.ts"), "export const v = 42;\n").unwrap();

    let conflict = land_workspace_space_core(Some(json!({
        "workspacePath": ws_path,
        "txId": tx2,
        "mode": "apply-working-tree"
    })))
    .expect("conflict returns structured outcome");
    assert_eq!(conflict["ok"], false);
    assert_eq!(conflict["conflict"], true);
    assert!(slot2.join("shared.ts").is_file());

    let dirty_guard = abort_workspace_space_core(Some(json!({
        "workspacePath": ws_path,
        "txId": tx2,
        "discardDirty": false
    })))
    .expect("dirty guard");
    assert_eq!(dirty_guard["ok"], false);
    assert_eq!(dirty_guard["dirtyBlocked"], true);

    let discarded = abort_workspace_space_core(Some(json!({
        "workspacePath": ws_path,
        "txId": tx2,
        "discardDirty": true
    })))
    .expect("explicit discard");
    assert_eq!(discarded["ok"], true);
    assert_eq!(discarded["aborted"]["slotRecycled"], true);
    assert_eq!(discarded["poolStatus"]["warm"], 2);

    if let Ok(mut all) = threads().lock() {
        all.retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    }
}
