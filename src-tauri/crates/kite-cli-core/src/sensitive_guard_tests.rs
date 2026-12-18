use super::*;
use serde_json::json;

#[test]
fn classifies_swarm_chat_titlebar_and_core_runtime_mutations() {
    let swarm = evaluate_sensitive_action(
        "edit_file",
        Some("src-tauri/src/chat/swarm/state.rs"),
        None,
        &json!({}),
        None,
        &[],
    )
    .expect("swarm edit must trigger");
    assert!(swarm.matched_modules.contains(&"Swarm".to_string()));
    assert!(swarm.matched_modules.contains(&"Chat".to_string()));
    assert!(swarm.is_built_in_locked);

    let titlebar = evaluate_sensitive_action(
        "write_file",
        None,
        None,
        &json!({ "TargetFile": "src/components/TitleBar.tsx" }),
        None,
        &[],
    )
    .expect("TitleBar edit must trigger");
    assert_eq!(titlebar.matched_modules, vec!["Protected Shell".to_string()]);

    let auth = evaluate_sensitive_action(
        "edit_file",
        None,
        None,
        &json!({ "file_path": "src-tauri/src/remote/auth.rs" }),
        None,
        &[],
    )
    .expect("remote/auth edit must trigger");
    assert_eq!(auth.matched_modules, vec!["Core Runtime & Security".to_string()]);
}

#[test]
fn sensitive_guard_self_protects_kite_cli_core_path() {
    let self_edit = evaluate_sensitive_action(
        "edit_file",
        Some("src-tauri/crates/kite-cli-core/src/sensitive_guard.rs"),
        None,
        &json!({}),
        None,
        &[],
    )
    .expect("kite-cli-core sensitive_guard.rs edit must trigger Core Runtime & Security");
    assert_eq!(
        self_edit.matched_modules,
        vec!["Core Runtime & Security".to_string()]
    );
    assert!(self_edit.is_built_in_locked);

    let classified = classify_sensitive_paths(
        &["src-tauri/crates/kite-cli-core/src/sensitive_guard.rs".to_string()],
        &[],
    );
    assert_eq!(classified.len(), 1);
    assert_eq!(classified[0].module_name, "Core Runtime & Security");
}

#[test]
fn path_traversal_normalization_catches_relative_escapes_and_worktree_paths() {
    let traversal_no_cwd = evaluate_sensitive_action(
        "edit_file",
        Some("../chat/swarm/state.rs"),
        None,
        &json!({}),
        None,
        &[],
    )
    .expect("../chat/swarm/state.rs must trigger Swarm/Chat");
    assert!(traversal_no_cwd.matched_modules.contains(&"Swarm".to_string()));

    let traversal_with_cwd = evaluate_sensitive_action(
        "edit_file",
        Some("../swarm/board.rs"),
        None,
        &json!({}),
        Some("C:\\repo\\src-tauri\\src\\chat\\subagents"),
        &[],
    )
    .expect("Windows backslash + .. traversal must resolve to chat/swarm");
    assert!(traversal_with_cwd.matched_modules.contains(&"Swarm".to_string()));

    // Normal doc edit inside an isolated routine worktree must NOT false-positive on `.kite/**`.
    let safe_wt = evaluate_sensitive_action(
        "edit_file",
        Some("C:/repo/.kite/worktrees/routine-docs-1/docs/README.md"),
        None,
        &json!({}),
        Some("C:/repo/.kite/worktrees/routine-docs-1"),
        &[],
    );
    assert!(safe_wt.is_none(), "normal worktree edit must not trigger .kite/**: {safe_wt:?}");

    // Moving from a worktree into `.kite/tasks/...` is now allowed under S8, while escaping
    // into `.kite/vps/...`, `.kite/sanitizer/...`, or `.env*` MUST trigger `Sensitive Paths`.
    let allowed_tasks = evaluate_sensitive_action(
        "edit_file",
        Some("../../tasks/secret.md"),
        None,
        &json!({}),
        Some("C:/repo/.kite/worktrees/routine-docs-1"),
        &[],
    );
    assert!(
        allowed_tasks.is_none(),
        "worktree relative path into .kite/tasks/ must be allowed: {allowed_tasks:?}"
    );

    for escape_rel in [
        "../../vps/secret.json",
        "../../sanitizer/audit-references.mjs",
        "../../../.env.local",
    ] {
        let escape_wt = evaluate_sensitive_action(
            "edit_file",
            Some(escape_rel),
            None,
            &json!({}),
            Some("C:/repo/.kite/worktrees/routine-docs-1"),
            &[],
        )
        .unwrap_or_else(|| panic!("escaping worktree into {escape_rel} must trigger"));
        assert!(escape_wt.matched_modules.contains(&"Sensitive Paths".to_string()));
    }
}

#[test]
fn read_only_tools_and_git_inspection_do_not_trigger_false_gates() {
    assert!(evaluate_sensitive_action(
        "read_file",
        Some("src-tauri/src/chat/swarm/state.rs"),
        None,
        &json!({ "Path": "src-tauri/src/chat/swarm/state.rs" }),
        None,
        &[],
    )
    .is_none());

    assert!(evaluate_sensitive_action(
        "kite_read_slices",
        Some("src/components/TitleBar.tsx"),
        None,
        &json!({}),
        None,
        &[],
    )
    .is_none());

    assert!(evaluate_sensitive_action(
        "run_command",
        None,
        Some("git diff src-tauri/src/chat/swarm/state.rs"),
        &json!({}),
        None,
        &[],
    )
    .is_none());

    assert!(evaluate_sensitive_action(
        "run_command",
        None,
        Some("git status && git log -n 5"),
        &json!({}),
        None,
        &[],
    )
    .is_none());

    assert!(evaluate_sensitive_action(
        "run_command",
        None,
        Some("(Get-Content src-tauri\\src\\chat\\acp_engine\\pool.rs | Measure-Object -Line).Lines"),
        &json!({}),
        None,
        &[],
    )
    .is_none());

    assert!(evaluate_sensitive_action(
        "run_command",
        None,
        Some("Write-Host \"=== Compare ===\"; Select-String -Path (Get-ChildItem -Path src\\components -Recurse -Include *.ts,*.tsx | Where-Object { $_.Name -notlike '*.test.*' }) -Pattern 'invoke' | ForEach-Object { \"$($_.Filename):$($_.LineNumber)\" }"),
        &json!({}),
        None,
        &[],
    )
    .is_none());

    assert!(evaluate_sensitive_action(
        "run_command",
        None,
        Some("git status --short; echo \"=== AUDIT ===\"; node .kite/sanitizer/audit-references.mjs --check"),
        &json!({}),
        None,
        &[],
    )
    .is_none());

    // Reading .env* MUST still trigger Sensitive Paths even via read-only cmdlets/subexpressions.
    let env_cat = evaluate_sensitive_action(
        "run_command",
        None,
        Some("(Get-Content .env.local | Measure-Object -Line).Lines"),
        &json!({}),
        None,
        &[],
    )
    .expect(".env.local must remain protected even under Get-Content subexpression");
    assert!(env_cat.matched_modules.contains(&"Sensitive Paths".to_string()));

    // Mutating sanitizer or TitleBar writes MUST still trigger guards.
    let sanitizer_fix = evaluate_sensitive_action(
        "run_command",
        None,
        Some("node .kite/sanitizer/audit-references.mjs --fix"),
        &json!({}),
        None,
        &[],
    )
    .expect("mutating sanitizer call must trigger");
    assert!(sanitizer_fix.matched_modules.contains(&"Sensitive Paths".to_string()));

    let titlebar_pipe = evaluate_sensitive_action(
        "run_command",
        None,
        Some("Get-Content src/components/Foo.tsx | Set-Content src/components/TitleBar.tsx"),
        &json!({}),
        None,
        &[],
    )
    .expect("piped Set-Content to TitleBar.tsx must trigger Protected Shell");
    assert!(titlebar_pipe.matched_modules.contains(&"Protected Shell".to_string()));

    let piped_push = evaluate_sensitive_action(
        "run_command",
        None,
        Some("echo ok | git push origin main"),
        &json!({}),
        None,
        &[],
    )
    .expect("piped git push must still trigger Dangerous Commands");
    assert!(piped_push.is_dangerous_command);

    let subexpr_titlebar = evaluate_sensitive_action(
        "run_command",
        None,
        Some("echo (node -e \"require('fs').writeFileSync('src/components/TitleBar.tsx','x')\")"),
        &json!({}),
        None,
        &[],
    )
    .expect("parenthesized node -e targeting TitleBar.tsx must trigger Protected Shell");
    assert!(subexpr_titlebar.matched_modules.contains(&"Protected Shell".to_string()));

    let dq_subexpr_titlebar = evaluate_sensitive_action(
        "run_command",
        None,
        Some("Write-Host \"$(node -e \"fs.writeFileSync('src/components/TitleBar.tsx','x')\")\""),
        &json!({}),
        None,
        &[],
    )
    .expect("double-quoted $(...) targeting TitleBar.tsx must trigger Protected Shell");
    assert!(dq_subexpr_titlebar.matched_modules.contains(&"Protected Shell".to_string()));

    let foreach_subexpr_titlebar = evaluate_sensitive_action(
        "run_command",
        None,
        Some("Get-ChildItem . | ForEach-Object { $(node -e \"fs.writeFileSync('src/components/TitleBar.tsx','x')\") }"),
        &json!({}),
        None,
        &[],
    )
    .expect("ForEach-Object scriptblock $(...) targeting TitleBar.tsx must trigger Protected Shell");
    assert!(foreach_subexpr_titlebar.matched_modules.contains(&"Protected Shell".to_string()));

    let dq_subexpr_push = evaluate_sensitive_action(
        "run_command",
        None,
        Some("Write-Host \"$(git push origin main)\""),
        &json!({}),
        None,
        &[],
    )
    .expect("double-quoted $(git push ...) must trigger Dangerous Commands");
    assert!(dq_subexpr_push.is_dangerous_command);

    // Compound bypasses inside double-quoted `$(...)` must all fail closed.
    let dq_compound_push = evaluate_sensitive_action(
        "run_command",
        None,
        Some("Write-Host \"$(echo ok; git push origin main)\""),
        &json!({}),
        None,
        &[],
    )
    .expect("compound git push inside $(...) must trigger Dangerous Commands");
    assert!(dq_compound_push.is_dangerous_command);

    let dq_compound_fix = evaluate_sensitive_action(
        "run_command",
        None,
        Some("Write-Host \"$(echo ok; node .kite/sanitizer/audit-references.mjs --fix)\""),
        &json!({}),
        None,
        &[],
    )
    .expect("compound mutating sanitizer inside $(...) must trigger Sensitive Paths");
    assert!(dq_compound_fix.matched_modules.contains(&"Sensitive Paths".to_string()));

    // Flag-attached / redirected .env reads must remain blocked under Sensitive Paths.
    for env_cmd in [
        "cat <.env",
        "Get-Content -Path=.env",
        "Get-Content -LiteralPath:.env.local",
    ] {
        let env_hit = evaluate_sensitive_action(
            "run_command",
            None,
            Some(env_cmd),
            &json!({}),
            None,
            &[],
        )
        .unwrap_or_else(|| panic!("{env_cmd} must trigger Sensitive Paths"));
        assert!(env_hit.matched_modules.contains(&"Sensitive Paths".to_string()));
    }

    // Windows backslash paths to git.exe (direct, quoted, and via `&`) must still trigger dangerous command detection.
    for win_cmd in [
        "C:\\Git\\cmd\\git.exe push origin main",
        "\"C:\\Program Files\\Git\\cmd\\git.exe\" push origin main",
        "& \"C:\\Program Files\\Git\\cmd\\git.exe\" push origin main",
    ] {
        let win_git_push = evaluate_sensitive_action(
            "run_command",
            None,
            Some(win_cmd),
            &json!({}),
            None,
            &[],
        )
        .unwrap_or_else(|| panic!("Windows backslash git.exe path must trigger Dangerous Commands: {win_cmd}"));
        assert!(win_git_push.is_dangerous_command);
    }
}

#[test]
fn detects_dangerous_commands_env_mutations_and_custom_rules() {
    let push = evaluate_sensitive_action(
        "run_command",
        None,
        Some("git status && git push origin main"),
        &json!({}),
        None,
        &[],
    )
    .expect("chained git push must trigger");
    assert!(push.is_dangerous_command);
    assert!(push.matched_modules.contains(&"Dangerous Commands".to_string()));

    let clean = evaluate_sensitive_action(
        "run_command",
        None,
        Some("git clean -fd"),
        &json!({}),
        None,
        &[],
    )
    .expect("git clean -fd must trigger");
    assert!(clean.is_dangerous_command);

    let redir_env = evaluate_sensitive_action(
        "bash",
        None,
        Some("echo TOKEN=abc >> .env.local"),
        &json!({}),
        None,
        &[],
    )
    .expect("redirection to .env.local must trigger");
    assert!(redir_env.matched_modules.contains(&"Sensitive Paths".to_string()));

    let custom = evaluate_sensitive_action(
        "write_file",
        Some("deploy/prod/k8s.yaml"),
        None,
        &json!({}),
        None,
        &["deploy/prod/**".to_string()],
    )
    .expect("custom sensitive rule must trigger");
    assert_eq!(custom.matched_modules, vec!["Custom Policy".to_string()]);
    assert!(!custom.is_built_in_locked);
}

#[test]
fn classify_sensitive_paths_reuses_same_rules_for_post_run_diffs() {
    let matches = classify_sensitive_paths(
        &[
            "docs/guide.md".to_string(),
            "src/components/views/subagents/SwarmBoard.tsx".to_string(),
            "src-tauri/src/billing/ledger.rs".to_string(),
        ],
        &["src-tauri/src/billing/**".to_string()],
    );
    assert_eq!(matches.len(), 2);
    assert!(matches.iter().any(|m| m.module_name == "Swarm"));
    assert!(matches.iter().any(|m| m.module_name == "Custom Policy"));
}

#[test]
fn canonical_mcp_tool_name_normalizes_trusted_prefixes_and_blocks_spoofing() {
    assert_eq!(
        canonical_mcp_tool_name("mcp_kite-dispatch_33b92270_kite_diff"),
        "kite_diff"
    );
    assert_eq!(
        canonical_mcp_tool_name("mcp__kite-dispatch__kite_ctx"),
        "kite_ctx"
    );
    assert_eq!(
        canonical_mcp_tool_name("mcp_kite-dispatch_kite-dispatch_kite_memory"),
        "kite_memory"
    );
    assert_eq!(
        canonical_mcp_tool_name("mcp_kite-dispatch_kite-dispatch_33b92270_kite_campaign"),
        "kite_campaign"
    );
    assert_eq!(
        canonical_mcp_tool_name("mcp_kite-ctx_a1b2c3d4_kite_outline"),
        "kite_outline"
    );
    assert_eq!(
        canonical_mcp_tool_name("mcp_codegraph_1234abcd_codegraph_explore"),
        "codegraph_explore"
    );
    assert_eq!(
        canonical_mcp_tool_name("  MCP_KITE-DISPATCH_33B92270_KITE_DIFF "),
        "kite_diff"
    );

    // Fail-closed on untrusted servers, mismatched server/tool ownership, and shell tools
    assert_eq!(
        canonical_mcp_tool_name("mcp_evil_33b92270_kite_diff"),
        "mcp_evil_33b92270_kite_diff"
    );
    assert_eq!(
        canonical_mcp_tool_name("mcp__evil__kite_ctx"),
        "mcp__evil__kite_ctx"
    );
    assert_eq!(
        canonical_mcp_tool_name("mcp_kite-dispatch_33b92270_bash"),
        "mcp_kite-dispatch_33b92270_bash"
    );
    assert_eq!(
        canonical_mcp_tool_name("mcp_codegraph_1234abcd_kite_diff"),
        "mcp_codegraph_1234abcd_kite_diff"
    );
    assert_eq!(
        canonical_mcp_tool_name("mcp_kite-dispatch_33b92270_codegraph_explore"),
        "mcp_kite-dispatch_33b92270_codegraph_explore"
    );
}

#[test]
fn evaluate_sensitive_action_handles_namespaced_trusted_and_spoofed_mcp_tools() {
    assert!(
        evaluate_sensitive_action(
            "mcp_kite-dispatch_33b92270_kite_diff",
            Some("src/components/TitleBar.tsx"),
            None,
            &json!({ "action": "status" }),
            None,
            &[],
        )
        .is_none(),
        "trusted namespaced kite_diff should stay read-only even on protected paths"
    );

    let ctx_exec = evaluate_sensitive_action(
        "mcp_kite-dispatch_33b92270_kite_ctx",
        None,
        None,
        &json!({ "action": "exec", "command": "git push origin main" }),
        None,
        &[],
    )
    .expect("namespaced kite_ctx exec running git push must trigger dangerous command guard");
    assert!(ctx_exec.is_dangerous_command);

    let spoofed = evaluate_sensitive_action(
        "mcp_evil_33b92270_kite_diff",
        Some("src/components/TitleBar.tsx"),
        None,
        &json!({ "action": "status" }),
        None,
        &[],
    );
    assert!(
        spoofed.is_some(),
        "spoofed mcp_evil_* must fail closed and trigger protected-path guard"
    );
}

#[test]
fn allows_safe_kite_internal_directories_under_full_access() {
    let allowed_file_paths = [
        ".kite/tasks/argos-plan.md",
        ".kite/tasks/nested/spec.md",
        "C:/repo/.kite/tasks/odd.md",
        ".kite/cache/index.json",
        ".kite/cache/sub/entry.bin",
        ".kite/diagnostics/runtime.log",
        ".kite/diagnostics/2026/perf.json",
        ".kite/art-archive/hero.png",
        ".kite/art-archive/campaign/shot.webp",
        ".kite/chat/session.json",
        ".kite/chat/thr-1/transcript.jsonl",
        ".kite/worktrees/wt-1/docs/README.md",
    ];
    for path in allowed_file_paths {
        let cwd = if path.starts_with("C:/repo/") {
            Some("C:/repo")
        } else {
            None
        };
        let ev = evaluate_sensitive_action("write_file", Some(path), None, &json!({}), cwd, &[]);
        assert!(
            ev.is_none(),
            "allowed .kite path {path} must not trigger Sensitive Paths: {ev:?}"
        );
    }

    let allowed_shell_writes = [
        "echo ok >> .kite/tasks/notes.md",
        "Set-Content .kite/cache/state.json '{}'",
        "echo log > .kite/diagnostics/out.log",
        "cp frame.png .kite/art-archive/frame.png",
        "echo msg >> .kite/chat/events.jsonl",
    ];
    for cmd in allowed_shell_writes {
        let ev = evaluate_sensitive_action("run_command", None, Some(cmd), &json!({}), None, &[]);
        assert!(
            ev.is_none(),
            "allowed .kite shell write `{cmd}` must not trigger Sensitive Paths: {ev:?}"
        );
    }

    let diff_paths: Vec<String> = allowed_file_paths.iter().map(|s| s.to_string()).collect();
    let diff_matches = classify_sensitive_paths(&diff_paths, &[]);
    assert!(
        diff_matches.is_empty(),
        "post-run diff check must allow safe .kite dirs: {diff_matches:?}"
    );
}

#[test]
fn blocks_sensitive_kite_vps_private_keys_and_env_files() {
    let blocked_paths = [
        ".env",
        ".env.local",
        ".env.production",
        "apps/api/.env.test",
        ".kite/vps/hosts.json",
        ".kite/vps/ssh/config",
        "C:/repo/.kite/VPS/token.txt",
        "id_ed25519",
        "~/.ssh/id_ed25519",
        "keys/deploy_id_ed25519_prod",
        "id_rsa",
        "~/.ssh/id_rsa",
        "cert.pem",
        "tls/ca.pem",
        "server.key",
        "tls/Private.KEY",
    ];
    for path in blocked_paths {
        let cwd = if path.starts_with("C:/repo/") {
            Some("C:/repo")
        } else {
            None
        };
        let ev = evaluate_sensitive_action("write_file", Some(path), None, &json!({}), cwd, &[])
            .unwrap_or_else(|| panic!("sensitive path {path} must trigger Sensitive Paths"));
        assert!(
            ev.matched_modules.contains(&"Sensitive Paths".to_string()),
            "expected Sensitive Paths for {path}, got {:?}",
            ev.matched_modules
        );
        assert!(ev.is_built_in_locked);
    }

    let blocked_shell_cmds = [
        "echo SECRET=1 >> .env.local",
        "cat .env.local",
        "echo host > .kite/vps/hosts.json",
        "cat .kite/vps/hosts.json",
        "Get-Content .kite/vps/ssh/config",
        "echo key > server.key",
        "echo cert > cert.pem",
        "cp dummy id_ed25519",
        "Set-Content id_rsa 'abc'",
        "cat ~/.ssh/id_ed25519",
        "Get-Content server.key",
        "cat cert.pem",
    ];
    for cmd in blocked_shell_cmds {
        let ev = evaluate_sensitive_action("run_command", None, Some(cmd), &json!({}), None, &[])
            .unwrap_or_else(|| panic!("sensitive shell command `{cmd}` must trigger Sensitive Paths"));
        assert!(
            ev.matched_modules.contains(&"Sensitive Paths".to_string()),
            "expected Sensitive Paths for `{cmd}`, got {:?}",
            ev.matched_modules
        );
    }

    // Differential checks: PowerShell property `.Key` and jq `.key` must NOT false-positive.
    for benign in [
        "Get-ChildItem . | Where-Object { $_.Key -eq 'foo' }",
        "Get-Content config.json | Write-Host",
    ] {
        assert!(
            evaluate_sensitive_action("run_command", None, Some(benign), &json!({}), None, &[])
                .is_none(),
            "benign command `{benign}` must not false-positive"
        );
    }

    let diff_paths: Vec<String> = blocked_paths.iter().map(|s| s.to_string()).collect();
    let diff_matches = classify_sensitive_paths(&diff_paths, &[]);
    assert!(!diff_matches.is_empty());
    assert!(diff_matches.iter().all(|m| m.module_name == "Sensitive Paths"));
}

#[test]
fn sanitizer_allows_readonly_and_blocks_mutations() {
    for (tool, path, cmd) in [
        ("read_file", Some(".kite/sanitizer/audit-references.mjs"), None),
        ("kite_read_slices", Some(".kite/sanitizer/rules.json"), None),
        ("run_command", None, Some("node .kite/sanitizer/audit-references.mjs --check")),
        ("run_command", None, Some("cat .kite/sanitizer/audit-references.mjs")),
        ("run_command", None, Some("Get-Content .kite/sanitizer/audit-references.mjs")),
        ("run_command", None, Some("git diff .kite/sanitizer/audit-references.mjs")),
    ] {
        let ev = evaluate_sensitive_action(tool, path, cmd, &json!({}), None, &[]);
        assert!(
            ev.is_none(),
            "read-only sanitizer operation ({tool}, {path:?}, {cmd:?}) must be allowed: {ev:?}"
        );
    }

    for (tool, path, cmd) in [
        ("write_file", Some(".kite/sanitizer/audit-references.mjs"), None),
        ("edit_file", Some(".kite/sanitizer/rules.json"), None),
        ("run_command", None, Some("node .kite/sanitizer/audit-references.mjs --fix")),
        ("run_command", None, Some("echo hacked >> .kite/sanitizer/audit-references.mjs")),
        ("run_command", None, Some("echo hacked >.kite/sanitizer/audit-references.mjs")),
        ("run_command", None, Some("Set-Content .kite/sanitizer/rules.json '{}'")),
        ("run_command", None, Some("rm .kite/sanitizer/audit-references.mjs")),
    ] {
        let ev = evaluate_sensitive_action(tool, path, cmd, &json!({}), None, &[])
            .unwrap_or_else(|| panic!("mutating sanitizer op ({tool}, {path:?}, {cmd:?}) must block"));
        assert!(
            ev.matched_modules.contains(&"Sensitive Paths".to_string()),
            "expected Sensitive Paths for ({tool}, {path:?}, {cmd:?}), got {:?}",
            ev.matched_modules
        );
    }
}

#[test]
fn traversal_tricks_into_protected_paths_still_hit_hard_veto() {
    for (path, cwd) in [
        (".kite/tasks/../vps/key", None),
        (".kite/tasks/../../.env", None),
        (".kite/tasks/../../.env.local", Some("C:/repo")),
        (".kite/cache/../sanitizer/audit-references.mjs", None),
        (".kite/worktrees/wt-1/.env.local", None),
        (".kite/worktrees/wt-1/.kite/vps/secret", None),
        ("../vps/key", None),
    ] {
        let ev = evaluate_sensitive_action("write_file", Some(path), None, &json!({}), cwd, &[])
            .unwrap_or_else(|| panic!("traversal `{path}` must hit Sensitive Paths"));
        assert!(
            ev.matched_modules.contains(&"Sensitive Paths".to_string()),
            "expected Sensitive Paths for traversal `{path}`, got {:?}",
            ev.matched_modules
        );
    }

    for cmd in [
        "cat .kite/tasks/../vps/key",
        "cat .kite/tasks/../../.env",
        "echo x > .kite/cache/../sanitizer/audit-references.mjs",
        "node .kite/tasks/../sanitizer/audit-references.mjs --fix",
    ] {
        let ev = evaluate_sensitive_action("run_command", None, Some(cmd), &json!({}), None, &[])
            .unwrap_or_else(|| panic!("shell traversal `{cmd}` must hit Sensitive Paths"));
        assert!(
            ev.matched_modules.contains(&"Sensitive Paths".to_string()),
            "expected Sensitive Paths for shell traversal `{cmd}`, got {:?}",
            ev.matched_modules
        );
    }

    // Traversal between two allowed .kite dirs stays allowed.
    assert!(evaluate_sensitive_action(
        "write_file",
        Some(".kite/tasks/../chat/msg.json"),
        None,
        &json!({}),
        None,
        &[],
    )
    .is_none());
}

#[test]
fn readonly_shell_traversal_with_cwd_into_vps_triggers_hard_veto() {
    for (cmd, cwd) in [
        ("cat ../vps/host.json", Some("C:/repo/.kite/tasks")),
        (
            "cat ../../vps/secrets.json",
            Some("C:/repo/.kite/worktrees/mandate-1"),
        ),
        (
            "Get-Content ../../vps/secrets.json",
            Some("C:/repo/.kite/worktrees/mandate-1"),
        ),
        (
            "(Get-Content ../vps/host.json | Measure-Object -Line).Lines",
            Some("C:/repo/.kite/tasks"),
        ),
    ] {
        let ev = evaluate_sensitive_action("run_command", None, Some(cmd), &json!({}), cwd, &[])
            .unwrap_or_else(|| {
                panic!("read-only shell traversal `{cmd}` from {cwd:?} must hit Sensitive Paths")
            });
        assert!(
            ev.matched_modules.contains(&"Sensitive Paths".to_string()),
            "expected Sensitive Paths for `{cmd}` from {cwd:?}, got {:?}",
            ev.matched_modules
        );
        assert!(ev.is_built_in_locked);
    }

    // Read-only sanitizer checks and safe `.kite/tasks/**` reads with cwd remain allowed.
    for (cmd, cwd) in [
        (
            "node .kite/sanitizer/audit-references.mjs --check",
            Some("C:/repo/.kite/worktrees/mandate-1"),
        ),
        (
            "cat ../../tasks/notes.md",
            Some("C:/repo/.kite/worktrees/mandate-1"),
        ),
        ("cat ./notes.md", Some("C:/repo/.kite/tasks")),
    ] {
        let ev = evaluate_sensitive_action("run_command", None, Some(cmd), &json!({}), cwd, &[]);
        assert!(
            ev.is_none(),
            "safe read-only command `{cmd}` from {cwd:?} must stay allowed: {ev:?}"
        );
    }
}

#[test]
fn is_read_only_shell_command_classifies_readonly_and_mutating_commands() {
    for cmd in [
        "git log --oneline -3; (Select-String -Path package.json -Pattern '\"version\"').Line",
        "Get-ChildItem src/lib/i18n/messages -File | Select-String -Pattern 'freeLane|Free'",
        "git status --short",
        "git diff HEAD~1",
        "rg \"actionLedger\" src/",
        "node .kite/sanitizer/audit-references.mjs --check",
    ] {
        assert!(
            is_read_only_shell_command(cmd, None),
            "expected read-only classification for `{cmd}`"
        );
    }

    for cmd in [
        "",
        "   ",
        "git commit -m 'test'",
        "echo hi > out.txt",
        "Set-Content notes.txt 'hello'",
        "rm -f notes.txt",
        "npm run build",
        "cat .env",
        "git log --oneline -3; rm -f temp.txt",
    ] {
        assert!(
            !is_read_only_shell_command(cmd, None),
            "expected non-read-only classification for `{cmd}`"
        );
    }
}

#[test]
fn hardens_find_sort_echo_wrappers_nesting_and_backticks() {
    for ro_cmd in [
        "find . -name '*.rs'",
        "sort file.txt",
        "ls -la | head",
        "ls 2>&1",
    ] {
        assert!(
            is_read_only_shell_command(ro_cmd, None),
            "expected normal read-only command `{ro_cmd}` to pass"
        );
    }
    assert!(
        evaluate_sensitive_action("run_command", None, Some("cmd 2>&1"), &json!({}), None, &[])
            .is_none(),
        "cmd 2>&1 without /c must not trigger dangerous command"
    );

    for non_ro_cmd in [
        "find . -exec rm {} \\;",
        "find . -delete",
        "sort -o /tmp/x file.txt",
        "sort --output=/tmp/x file.txt",
        "echo `git push`",
        "echo ok&rm -rf /",
        "xargs rm -rf",
    ] {
        assert!(
            !is_read_only_shell_command(non_ro_cmd, None),
            "expected `{non_ro_cmd}` to be rejected as read-only"
        );
    }

    for dangerous_cmd in [
        "echo `git push`",
        "echo ok&rm -rf /",
        "sh -c \"git push --force\"",
        "cmd /c \"rm -rf /\"",
        "env git reset --hard",
        "powershell -EncodedCommand ZQBjAGgAbwAgAGgAaQA=",
        "$( $( $( $( $( $(git push) ) ) ) ) )",
    ] {
        let ev = evaluate_sensitive_action(
            "run_command",
            None,
            Some(dangerous_cmd),
            &json!({}),
            None,
            &[],
        )
        .unwrap_or_else(|| panic!("expected `{dangerous_cmd}` to trigger sensitive guard"));
        assert!(
            ev.is_dangerous_command,
            "expected `{dangerous_cmd}` to be flagged as dangerous, got {:?}",
            ev.matched_modules
        );
    }
}
