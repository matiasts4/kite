//! Purge utility for false-positive `absent_tool` environment facts.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::env_facts::families::FactParams;
use crate::error::Result;
use crate::store::ContextStore;

/// Single purged false-positive `absent_tool` row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PurgedFactItem {
    pub repo_key: String,
    pub host: String,
    pub fact_id: String,
    pub tool: String,
}

/// Summary returned by [`purge_invalid_absent_tool_facts`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PurgeInvalidFactsReport {
    pub checked: usize,
    pub purged: Vec<PurgedFactItem>,
    pub cleared_injections: usize,
}

/// Pure in-process PATH executable lookup (zero shell spawns).
///
/// Checks `PATH` (with `PATHEXT` on Windows), `~/.cargo/bin`, and direct file paths.
pub fn tool_exists_on_path(tool: &str) -> bool {
    let trimmed = tool.trim();
    if trimmed.is_empty() {
        return false;
    }

    let as_path = Path::new(trimmed);
    if as_path.is_absolute() && as_path.is_file() {
        return true;
    }

    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_os) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_os));
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let cargo_bin = PathBuf::from(home).join(".cargo").join("bin");
        if cargo_bin.is_dir() && !dirs.iter().any(|d| d == &cargo_bin) {
            dirs.push(cargo_bin);
        }
    }

    let exts = candidate_extensions(trimmed);
    for dir in dirs {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for ext in &exts {
            let candidate = if ext.is_empty() {
                dir.join(trimmed)
            } else {
                dir.join(format!("{trimmed}{ext}"))
            };
            if candidate.is_file() {
                return true;
            }
        }
    }
    false
}

fn candidate_extensions(tool: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        let mut exts = vec![String::new()];
        let has_ext = Path::new(tool).extension().is_some();
        if !has_ext {
            let raw = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
            for part in raw.split(';') {
                let ext = part.trim();
                if !ext.is_empty() {
                    exts.push(ext.to_ascii_lowercase());
                }
            }
            for fallback in [".exe", ".cmd", ".bat"] {
                if !exts.iter().any(|e| e.eq_ignore_ascii_case(fallback)) {
                    exts.push(fallback.to_string());
                }
            }
        }
        exts
    }
    #[cfg(not(windows))]
    {
        let _ = tool;
        vec![String::new()]
    }
}

/// Remove false-positive `absent_tool` facts whose binaries actually exist on the host PATH.
///
/// Also clears stale `session_injections` rows referencing any purged `fact_id`, while leaving
/// `forgotten_env_facts` and all other fact families untouched.
pub fn purge_invalid_absent_tool_facts(
    store: &ContextStore,
    repo_key: Option<&str>,
    dry_run: bool,
) -> Result<PurgeInvalidFactsReport> {
    purge_invalid_absent_tool_facts_with_resolver(store, repo_key, dry_run, tool_exists_on_path)
}

/// Testable variant of [`purge_invalid_absent_tool_facts`] with an injectable binary resolver.
pub fn purge_invalid_absent_tool_facts_with_resolver<F>(
    store: &ContextStore,
    repo_key: Option<&str>,
    dry_run: bool,
    resolver: F,
) -> Result<PurgeInvalidFactsReport>
where
    F: Fn(&str) -> bool,
{
    let mut report = PurgeInvalidFactsReport::default();

    let rows: Vec<(String, String, String, String)> = store.with_conn(|conn| {
        let mut out = Vec::new();
        if let Some(rk) = repo_key {
            let mut stmt = conn.prepare(
                "SELECT repo_key, host, fact_id, params_json
                 FROM repo_env_facts
                 WHERE family = 'absent_tool' AND repo_key = ?1
                 ORDER BY repo_key ASC, host ASC, fact_id ASC",
            )?;
            let mut q = stmt.query(params![rk])?;
            while let Some(r) = q.next()? {
                out.push((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?));
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT repo_key, host, fact_id, params_json
                 FROM repo_env_facts
                 WHERE family = 'absent_tool'
                 ORDER BY repo_key ASC, host ASC, fact_id ASC",
            )?;
            let mut q = stmt.query([])?;
            while let Some(r) = q.next()? {
                out.push((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?));
            }
        }
        Ok(out)
    })?;

    let mut purged_ids: BTreeSet<String> = BTreeSet::new();
    let mut affected_scopes: BTreeSet<(String, String)> = BTreeSet::new();

    for (rk, host, fact_id, params_json) in rows {
        let Ok(FactParams::AbsentTool { tool, .. }) = serde_json::from_str::<FactParams>(&params_json)
        else {
            continue;
        };
        report.checked += 1;
        if resolver(&tool) {
            purged_ids.insert(fact_id.clone());
            affected_scopes.insert((rk.clone(), host.clone()));
            report.purged.push(PurgedFactItem {
                repo_key: rk,
                host,
                fact_id,
                tool,
            });
        }
    }

    if dry_run || report.purged.is_empty() {
        return Ok(report);
    }

    store.with_conn(|conn| {
        let tx = conn.transaction()?;
        for item in &report.purged {
            tx.execute(
                "DELETE FROM repo_env_facts
                 WHERE repo_key = ?1 AND host = ?2 AND fact_id = ?3",
                params![item.repo_key, item.host, item.fact_id],
            )?;
        }

        let mut cleared = 0usize;
        for (rk, host) in &affected_scopes {
            let inj_rows: Vec<(String, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT session_id, injected_ids_json
                     FROM session_injections
                     WHERE repo_key = ?1 AND host = ?2",
                )?;
                let mut q = stmt.query(params![rk, host])?;
                let mut out = Vec::new();
                while let Some(r) = q.next()? {
                    out.push((r.get(0)?, r.get(1)?));
                }
                out
            };
            for (session_id, ids_json) in inj_rows {
                let Ok(ids) = serde_json::from_str::<Vec<String>>(&ids_json) else {
                    continue;
                };
                if ids.iter().any(|id| purged_ids.contains(id)) {
                    cleared += tx.execute(
                        "DELETE FROM session_injections
                         WHERE session_id = ?1 AND host = ?2",
                        params![session_id, host],
                    )?;
                }
            }
        }
        tx.commit()?;
        report.cleared_injections = cleared;
        Ok(())
    })?;

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env_facts::families::FactFamily;
    use crate::env_facts::fold::EnvFactsStore;
    use crate::env_facts::observe::{classify_infra_error, is_sandbox_or_permission_error, InfraErrorKind};
    use crate::store::now_unix_secs;
    use crate::trace::{AgentHost, CanonicalToolKind, NormalizedToolCall, SessionTrace};
    use std::collections::BTreeMap;

    fn shell_call(cmd: &str, out: &str, exit_code: i32) -> NormalizedToolCall {
        NormalizedToolCall {
            name: "run_command".to_string(),
            canonical_kind: CanonicalToolKind::Shell,
            args_summary: String::new(),
            command: Some(cmd.to_string()),
            file_paths: Vec::new(),
            output_text: Some(out.to_string()),
            exit_code: Some(exit_code),
            is_error: exit_code != 0,
            cwd: Some("/repo".to_string()),
        }
    }

    fn make_trace(session_id: &str, calls: Vec<NormalizedToolCall>) -> SessionTrace {
        SessionTrace {
            session_id: session_id.to_string(),
            host: AgentHost::Claude,
            repo_root: Some(PathBuf::from("/repo")),
            model: Some("claude-sonnet".to_string()),
            prompts: 2,
            tool_calls: calls,
            cwds: vec!["/repo".to_string()],
            tool_catalog: BTreeMap::new(),
            usage: None,
        }
    }

    #[test]
    fn windows_sandbox_and_permission_errors_never_classify_as_command_missing() {
        let cargo_os5 = "error: failed to create directory `C:\\repo\\target`: Access is denied. (os error 5)";
        assert!(is_sandbox_or_permission_error(cargo_os5));
        assert_eq!(classify_infra_error(cargo_os5, Some(101)), Some(InfraErrorKind::PermissionDenied));
        assert_eq!(classify_infra_error(cargo_os5, Some(127)), Some(InfraErrorKind::PermissionDenied));

        let lnk_kernel32 = "LINK : fatal error LNK1181: cannot open input file 'kernel32.lib'";
        assert!(is_sandbox_or_permission_error(lnk_kernel32));
        assert_eq!(classify_infra_error(lnk_kernel32, Some(1181)), Some(InfraErrorKind::PermissionDenied));

        let node_eperm = "EPERM: operation not permitted, mkdir 'C:\\repo\\node_modules\\.tmp'";
        assert!(is_sandbox_or_permission_error(node_eperm));
        assert_eq!(classify_infra_error(node_eperm, Some(1)), Some(InfraErrorKind::PermissionDenied));

        let eperm_plus_enoent = "EPERM: operation not permitted, ENOENT: no such file or directory";
        assert_eq!(classify_infra_error(eperm_plus_enoent, Some(127)), Some(InfraErrorKind::PermissionDenied));
    }

    #[test]
    fn plain_enoent_file_open_is_script_missing_not_command_missing() {
        let err = "Error: ENOENT: no such file or directory, open 'foo.json'";
        assert!(!is_sandbox_or_permission_error(err));
        assert_eq!(classify_infra_error(err, Some(1)), Some(InfraErrorKind::ScriptMissing));

        let spawn_enoent = "Error: spawn mytool ENOENT";
        assert_eq!(classify_infra_error(spawn_enoent, None), Some(InfraErrorKind::CommandMissing));
    }

    #[test]
    fn sandbox_failures_do_not_learn_absent_tool_while_true_missing_tool_does() {
        let store = ContextStore::open_in_memory().unwrap();
        let ef = EnvFactsStore::new(store);
        let repo_key = "kite-s2";

        for i in 1..=4 {
            let trace = make_trace(
                &format!("s2-{i}"),
                vec![
                    shell_call("cargo check", "Access is denied. (os error 5)", 127),
                    shell_call("node script.js", "EPERM: operation not permitted, mkdir 'x'", 1),
                    shell_call("python app.py", "ENOENT: no such file or directory, open 'foo.json'", 1),
                    shell_call(
                        "pytest",
                        "pytest: command not found",
                        127,
                    ),
                ],
            );
            ef.fold_trace(&trace, repo_key, false, None).unwrap();
        }

        let facts = ef.list_facts(repo_key, "claude").unwrap();
        let absent: Vec<&str> = facts
            .iter()
            .filter(|f| f.family == FactFamily::AbsentTool)
            .filter_map(|f| match &f.params {
                FactParams::AbsentTool { tool, .. } => Some(tool.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(absent, vec!["pytest"]);
    }

    #[test]
    fn purge_invalid_absent_tool_facts_clears_stale_injections_and_preserves_forgotten() {
        let store = ContextStore::open_in_memory().unwrap();
        let ef = EnvFactsStore::new(store.clone());
        let repo_key = "kite-purge";

        for i in 1..=4 {
            let trace = make_trace(
                &format!("p-{i}"),
                vec![
                    shell_call("cargo check", "cargo: command not found", 127),
                    shell_call("pytest", "pytest: command not found", 127),
                ],
            );
            ef.fold_trace(&trace, repo_key, false, None).unwrap();
        }

        let facts = ef.list_facts(repo_key, "claude").unwrap();
        let cargo_fact = facts
            .iter()
            .find(|f| matches!(&f.params, FactParams::AbsentTool { tool, .. } if tool == "cargo"))
            .unwrap();
        let missing_fact = facts
            .iter()
            .find(|f| matches!(&f.params, FactParams::AbsentTool { tool, .. } if tool == "pytest"))
            .unwrap();

        // Seed a session_injections row referencing cargo_fact and a forgotten_env_facts row.
        let now = now_unix_secs();
        store
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO session_injections (
                        session_id, host, repo_key, injected_ids_json, rendered_block, created_at
                     ) VALUES ('inj-1', 'claude', ?1, ?2, 'EnvFacts:\n- cargo\n', ?3)",
                    params![repo_key, serde_json::to_string(&vec![&cargo_fact.fact_id]).unwrap(), now],
                )?;
                conn.execute(
                    "INSERT INTO forgotten_env_facts (
                        repo_key, host, fact_id, layer, claim, record_json, evidence_json, forgotten_at
                     ) VALUES (?1, 'claude', 'keep-forgotten', 'env', 'claim', '{}', '[]', ?2)",
                    params![repo_key, now],
                )?;
                Ok(())
            })
            .unwrap();

        let resolver = |tool: &str| tool == "cargo";

        // Dry run must not mutate DB.
        let dry = purge_invalid_absent_tool_facts_with_resolver(&store, Some(repo_key), true, resolver).unwrap();
        assert_eq!(dry.checked, 2);
        assert_eq!(dry.purged.len(), 1);
        assert_eq!(dry.purged[0].tool, "cargo");
        assert_eq!(dry.cleared_injections, 0);
        assert_eq!(ef.list_facts(repo_key, "claude").unwrap().len(), 2);

        // Live run deletes cargo fact & stale injection, preserves missing_only_tool & forgotten row.
        let live = purge_invalid_absent_tool_facts_with_resolver(&store, Some(repo_key), false, resolver).unwrap();
        assert_eq!(live.checked, 2);
        assert_eq!(live.purged.len(), 1);
        assert_eq!(live.purged[0].fact_id, cargo_fact.fact_id);
        assert_eq!(live.cleared_injections, 1);

        let remaining = ef.list_facts(repo_key, "claude").unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].fact_id, missing_fact.fact_id);

        let (inj_count, forg_count): (i64, i64) = store
            .with_conn(|conn| {
                let a = conn.query_row("SELECT COUNT(*) FROM session_injections", [], |r| r.get(0))?;
                let b = conn.query_row("SELECT COUNT(*) FROM forgotten_env_facts", [], |r| r.get(0))?;
                Ok((a, b))
            })
            .unwrap();
        assert_eq!(inj_count, 0);
        assert_eq!(forg_count, 1);
    }
}
