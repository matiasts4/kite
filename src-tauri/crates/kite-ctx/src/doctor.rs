//! Comprehensive diagnostic health check (`kite ctx doctor`).

use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::audit::audit_host_prompts;
use crate::economy_config::{derive_canonical_repo_key, last_repo_activity, EconomyConfigStore};
use crate::hooks::{apply_agent_setup, resolve_home_dir, AgentTarget};
use crate::snapshot::{build_workspace_snapshot, SnapshotOptions, MAX_SNAPSHOT_BYTES};
use crate::store::now_unix_secs;
use crate::CURRENT_SCHEMA_VERSION;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DoctorCheck {
    pub name: String,
    pub status: String,
    pub latency_ms: u64,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DoctorReport {
    pub ok: bool,
    pub engine_version: String,
    pub checks: Vec<DoctorCheck>,
}

/// Run diagnostic checks against the SQLite store, `SessionStart` snapshot generator,
/// installed agent hooks/skills, Turn-0 prompt audit, `kite` binary reachability,
/// unified project memory diagnostics, and read-only multi-host harness diagnostics.
pub fn run_doctor(engine: &crate::ContextEngine, home: &Path, workspace: &Path) -> DoctorReport {
    let repo_key = derive_canonical_repo_key(workspace);
    let project_key = crate::project_memory::derive_project_key(workspace);
    let mut checks = vec![
        check_sqlite_store(engine),
        check_session_start_snapshot(workspace),
        check_agent_hooks(home, workspace),
        check_prompt_audit(home, workspace),
        check_kite_binary(home),
        check_multi_host_traces_and_economy_schema(engine, home),
        check_fallback_priced_sessions(engine),
        check_tool_prune_quiet_window(engine, &repo_key),
        check_loop_guard_and_overhead(engine, &repo_key),
        check_build_env_hygiene(workspace),
        check_native_exec_and_cache(workspace),
    ];
    checks.extend(check_project_memory_diagnostics(engine, &project_key));
    checks.extend(check_harness_diagnostics(engine, home, workspace));
    let ok = checks.iter().all(|c| c.status != "fail");

    DoctorReport {
        ok,
        engine_version: env!("CARGO_PKG_VERSION").to_string(),
        checks,
    }
}

/// Render a human-readable diagnostic summary for `kite ctx doctor`.
pub fn format_doctor_text(report: &DoctorReport) -> String {
    let overall = if report.ok { "OK" } else { "FAILED" };
    let mut lines = Vec::with_capacity(report.checks.len() + 1);
    lines.push(format!(
        "kite-ctx doctor v{} [{}]",
        report.engine_version, overall
    ));
    for check in &report.checks {
        lines.push(format!(
            "[{}] {} ({} ms): {}",
            check.status.to_ascii_uppercase(),
            check.name,
            check.latency_ms,
            check.detail
        ));
    }
    lines.join("\n")
}

fn check_sqlite_store(engine: &crate::ContextEngine) -> DoctorCheck {
    let started = Instant::now();
    let res: crate::Result<i64> = engine.store().with_conn(|conn| {
        let user_version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        conn.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS _kite_doctor_probe (id INTEGER PRIMARY KEY);
             INSERT OR REPLACE INTO _kite_doctor_probe (id) VALUES (1);",
        )?;
        let probe: i64 =
            conn.query_row("SELECT id FROM _kite_doctor_probe WHERE id = 1", [], |r| {
                r.get(0)
            })?;
        conn.execute_batch("DROP TABLE IF EXISTS _kite_doctor_probe;")?;
        if probe != 1 {
            return Err(crate::CtxError::InvalidInput(
                "sqlite temp probe mismatch".to_string(),
            ));
        }
        Ok(user_version)
    });

    let latency_ms = started.elapsed().as_millis() as u64;
    let fmt_store = |s: &crate::ContextStore| -> String {
        match s.db_path() {
            Some(p) => {
                let sz = std::fs::metadata(p).map(|m| m.len() / 1024).unwrap_or(0);
                format!("{} ({sz} KB)", p.to_string_lossy())
            }
            None => ":memory:".to_string(),
        }
    };
    let db_label = fmt_store(engine.store());
    let mem_same = engine.store().db_path() == engine.memory_store().db_path();
    let label = if mem_same {
        db_label
    } else {
        let mem_ver = engine
            .memory_store()
            .with_conn(|c| Ok(c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?))
            .unwrap_or(0);
        format!("ctx={db_label}, memory={} v{mem_ver}", fmt_store(engine.memory_store()))
    };
    match res {
        Ok(ver) if ver >= CURRENT_SCHEMA_VERSION => DoctorCheck {
            name: "sqlite_store".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: format!("schema v{ver} healthy ({label})"),
        },
        Ok(ver) => DoctorCheck {
            name: "sqlite_store".to_string(),
            status: "warn".to_string(),
            latency_ms,
            detail: format!("schema v{ver} < expected v{CURRENT_SCHEMA_VERSION} ({label})"),
        },
        Err(err) => DoctorCheck {
            name: "sqlite_store".to_string(),
            status: "fail".to_string(),
            latency_ms,
            detail: format!("sqlite check failed ({label}): {err}"),
        },
    }
}

fn check_session_start_snapshot(workspace: &Path) -> DoctorCheck {
    let started = Instant::now();
    let snap = build_workspace_snapshot(workspace, &SnapshotOptions::default());
    let latency_ms = started.elapsed().as_millis() as u64;

    if let Some(reason) = snap.skipped_reason {
        return DoctorCheck {
            name: "session_start_snapshot".to_string(),
            status: "warn".to_string(),
            latency_ms,
            detail: format!("snapshot skipped ({reason})"),
        };
    }

    let mut warnings = Vec::new();
    if snap.elapsed_ms >= 250 {
        warnings.push(format!("slow scan ({} ms >= 250 ms)", snap.elapsed_ms));
    }
    if snap.text.len() > MAX_SNAPSHOT_BYTES {
        warnings.push(format!(
            "oversized snapshot ({} B > {} B)",
            snap.text.len(),
            MAX_SNAPSHOT_BYTES
        ));
    }
    if !snap.oversized_rules.is_empty() {
        let names: Vec<String> = snap
            .oversized_rules
            .iter()
            .map(|r| format!("{} ({} B)", r.path, r.bytes))
            .collect();
        warnings.push(format!("rule file(s) >24 KB cap: {}", names.join(", ")));
    }

    if warnings.is_empty() {
        DoctorCheck {
            name: "session_start_snapshot".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: format!("{} B generated in {} ms", snap.text.len(), snap.elapsed_ms),
        }
    } else {
        DoctorCheck {
            name: "session_start_snapshot".to_string(),
            status: "warn".to_string(),
            latency_ms,
            detail: warnings.join("; "),
        }
    }
}

fn check_agent_hooks(home: &Path, workspace: &Path) -> DoctorCheck {
    let started = Instant::now();
    let res = apply_agent_setup(AgentTarget::All, home, workspace, true);
    let latency_ms = started.elapsed().as_millis() as u64;

    match res {
        Ok(actions) => {
            let mut installed = 0usize;
            let mut would_install = 0usize;
            let mut skipped = 0usize;
            let mut pending_targets = Vec::new();
            for action in &actions {
                match action.status.as_str() {
                    "already_installed" | "installed" => installed += 1,
                    "would_install" => {
                        would_install += 1;
                        pending_targets.push(action.target.clone());
                    }
                    _ => skipped += 1,
                }
            }

            if would_install > 0 {
                DoctorCheck {
                    name: "agent_hooks".to_string(),
                    status: "warn".to_string(),
                    latency_ms,
                    detail: format!(
                        "{installed} installed, {would_install} pending ({}) - run `kite ctx init`",
                        pending_targets.join(", ")
                    ),
                }
            } else if installed == 0 {
                DoctorCheck {
                    name: "agent_hooks".to_string(),
                    status: "warn".to_string(),
                    latency_ms,
                    detail: format!("0 installed, {skipped} skipped (no agent homes detected)"),
                }
            } else {
                DoctorCheck {
                    name: "agent_hooks".to_string(),
                    status: "ok".to_string(),
                    latency_ms,
                    detail: format!("{installed} installed/up-to-date, {skipped} skipped"),
                }
            }
        }
        Err(err) => DoctorCheck {
            name: "agent_hooks".to_string(),
            status: "fail".to_string(),
            latency_ms,
            detail: format!("hook check failed: {err}"),
        },
    }
}

fn check_prompt_audit(home: &Path, workspace: &Path) -> DoctorCheck {
    let started = Instant::now();
    let summary = audit_host_prompts(home, workspace);
    let latency_ms = started.elapsed().as_millis() as u64;

    if summary.wasted_tokens > 0 || summary.oversized_files > 0 {
        let oversized_rule_bytes = summary
            .findings
            .iter()
            .filter(|f| f.kind == "oversized_rule_bytes")
            .count();
        DoctorCheck {
            name: "prompt_audit".to_string(),
            status: "warn".to_string(),
            latency_ms,
            detail: format!(
                "{} file(s), {} wasted tokens, {} oversized file(s) ({} >24 KB rule cap)",
                summary.total_files,
                summary.wasted_tokens,
                summary.oversized_files,
                oversized_rule_bytes
            ),
        }
    } else {
        DoctorCheck {
            name: "prompt_audit".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: format!(
                "{} file(s), {} static tokens, 0 wasted",
                summary.total_files, summary.total_tokens
            ),
        }
    }
}

fn check_kite_binary(home: &Path) -> DoctorCheck {
    let started = Instant::now();
    let bin_name = if cfg!(windows) { "kite.exe" } else { "kite" };
    let mut candidates: Vec<PathBuf> = vec![
        home.join("AppData")
            .join("Roaming")
            .join("Kite Code")
            .join("bin")
            .join("kite.exe"),
        home.join(".kite").join("bin").join(bin_name),
    ];

    let is_real_home = home == resolve_home_dir();
    if is_real_home {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            candidates.push(
                PathBuf::from(appdata)
                    .join("Kite Code")
                    .join("bin")
                    .join("kite.exe"),
            );
        }
    }

    for cand in &candidates {
        if cand.is_file() {
            return DoctorCheck {
                name: "kite_binary".to_string(),
                status: "ok".to_string(),
                latency_ms: started.elapsed().as_millis() as u64,
                detail: format!("found at {}", cand.to_string_lossy()),
            };
        }
    }

    if is_real_home {
        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                let p = dir.join(bin_name);
                if p.is_file() {
                    return DoctorCheck {
                        name: "kite_binary".to_string(),
                        status: "ok".to_string(),
                        latency_ms: started.elapsed().as_millis() as u64,
                        detail: format!("found on PATH at {}", p.to_string_lossy()),
                    };
                }
            }
        }
    }

    DoctorCheck {
        name: "kite_binary".to_string(),
        status: "warn".to_string(),
        latency_ms: started.elapsed().as_millis() as u64,
        detail: format!(
            "{bin_name} not found under %APPDATA%\\Kite Code\\bin or PATH"
        ),
    }
}

fn check_multi_host_traces_and_economy_schema(
    engine: &crate::ContextEngine,
    home: &Path,
) -> DoctorCheck {
    let started = Instant::now();
    const V7_TABLES: &[&str] = &[
        "ctx_economy_config",
        "turn_guard_state",
        "repo_envelopes",
        "loop_guard_events",
        "repo_env_facts",
        "forgotten_env_facts",
        "folded_sessions",
        "session_injections",
        "tool_prune_evidence",
        "tool_prune_pending",
        "tool_prune_applied",
        "repo_activity",
    ];

    let missing_res: crate::Result<(Vec<&'static str>, i64, i64)> = engine.store().with_conn(|conn| {
        let mut missing = Vec::new();
        for &tbl in V7_TABLES {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                [tbl],
                |r| r.get(0),
            )?;
            if !exists {
                missing.push(tbl);
            }
        }
        let (folded_cnt, host_cnt): (i64, i64) = if missing.is_empty() {
            conn.query_row(
                "SELECT COUNT(*), COUNT(DISTINCT host) FROM folded_sessions",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?
        } else {
            (0, 0)
        };
        Ok((missing, folded_cnt, host_cnt))
    });

    let detected_hosts = crate::harness::adapters::detect_installed_hosts(home).len();
    let latency_ms = started.elapsed().as_millis() as u64;

    match missing_res {
        Ok((missing, folded_cnt, host_cnt)) if missing.is_empty() => DoctorCheck {
            name: "multi_host_traces_and_economy_schema".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: format!(
                "v7 economy schema ({} tables) healthy; {} folded trace(s) across {} host(s) ({detected_hosts} host home(s) detected)",
                V7_TABLES.len(),
                folded_cnt,
                host_cnt
            ),
        },
        Ok((missing, _, _)) => DoctorCheck {
            name: "multi_host_traces_and_economy_schema".to_string(),
            status: "fail".to_string(),
            latency_ms,
            detail: format!("missing v7 economy table(s): {}", missing.join(", ")),
        },
        Err(err) => DoctorCheck {
            name: "multi_host_traces_and_economy_schema".to_string(),
            status: "fail".to_string(),
            latency_ms,
            detail: format!("economy schema check failed: {err}"),
        },
    }
}

fn check_fallback_priced_sessions(engine: &crate::ContextEngine) -> DoctorCheck {
    let started = Instant::now();
    let res: crate::Result<i64> = engine.store().with_conn(|conn| {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM folded_sessions WHERE priced_by = 'fallback'",
            [],
            |r| r.get(0),
        )?;
        Ok(count)
    });
    let latency_ms = started.elapsed().as_millis() as u64;

    match res {
        Ok(0) => DoctorCheck {
            name: "fallback_priced_sessions".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: "0 fallback-priced folded sessions".to_string(),
        },
        Ok(count) => DoctorCheck {
            name: "fallback_priced_sessions".to_string(),
            status: "warn".to_string(),
            latency_ms,
            detail: format!(
                "{count} folded session(s) used fallback pricing (configure model pricing for exact effective_tokens)"
            ),
        },
        Err(err) => DoctorCheck {
            name: "fallback_priced_sessions".to_string(),
            status: "fail".to_string(),
            latency_ms,
            detail: format!("fallback-priced sessions check failed: {err}"),
        },
    }
}

fn check_tool_prune_quiet_window(
    engine: &crate::ContextEngine,
    repo_key: &str,
) -> DoctorCheck {
    let started = Instant::now();
    let now = now_unix_secs();
    let quiet_mins = EconomyConfigStore::new(engine.store().clone())
        .resolve(Some(repo_key), None)
        .map(|c| c.tool_prune_quiet_minutes)
        .unwrap_or(60);
    let quiet_secs = (quiet_mins as i64).saturating_mul(60);

    let res: crate::Result<(Vec<(String, String, i64)>, i64)> = engine.store().with_conn(|conn| {
        let mut stmt = conn.prepare("SELECT repo_key, scope_target, proposed_at FROM tool_prune_pending")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let applied: i64 = conn.query_row("SELECT COUNT(*) FROM tool_prune_applied WHERE status = 'applied'", [], |r| r.get(0))?;
        Ok((rows, applied))
    });
    let latency_ms = started.elapsed().as_millis() as u64;
    match res {
        Ok((rows, applied)) if rows.is_empty() => DoctorCheck {
            name: "tool_prune_quiet_window".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: format!("0 pending quiet-window proposals ({applied} applied)"),
        },
        Ok((rows, applied)) => {
            let max_secs = crate::tool_prune::PENDING_MAX_SECS;
            let min_rem = rows.iter().map(|(rk, st, prop)| {
                if now.saturating_sub(*prop) >= max_secs { return 0; }
                let act = last_repo_activity(engine.store(), rk, st).ok().flatten();
                let anchor = act.unwrap_or(*prop);
                quiet_secs.saturating_sub(now.saturating_sub(anchor)).max(0)
            }).min().unwrap_or(0);
            let rem_txt = if min_rem == 0 {
                "0s remaining (ready to settle)".to_string()
            } else {
                format!("~{min_rem}s quiet-window remaining")
            };
            DoctorCheck {
                name: "tool_prune_quiet_window".to_string(),
                status: "warn".to_string(),
                latency_ms,
                detail: format!("{} pending tool-prune proposal(s), {rem_txt} ({applied} applied)", rows.len()),
            }
        }
        Err(err) => DoctorCheck {
            name: "tool_prune_quiet_window".to_string(),
            status: "fail".to_string(),
            latency_ms,
            detail: format!("tool-prune quiet-window check failed: {err}"),
        },
    }
}

fn check_loop_guard_and_overhead(
    engine: &crate::ContextEngine,
    repo_key: &str,
) -> DoctorCheck {
    let started = Instant::now();
    let res: crate::Result<(i64, i64, u64, u64)> = engine.store().with_conn(|conn| {
        let env_count: i64 = conn.query_row("SELECT COUNT(*) FROM repo_envelopes WHERE repo_key = ?1", [repo_key], |r| r.get(0))?;
        let total_envs: i64 = conn.query_row("SELECT COUNT(*) FROM repo_envelopes", [], |r| r.get(0))?;
        let (ov, saved): (i64, i64) = conn.query_row(
            "SELECT COALESCE(SUM(CASE WHEN overhead_kind IS NOT NULL AND overhead_kind != '' THEN raw_tokens ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN raw_tokens > compressed_tokens THEN raw_tokens - compressed_tokens ELSE 0 END), 0)
             FROM ledger_events",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok((env_count, total_envs, ov.max(0) as u64, saved.max(0) as u64))
    });
    let latency_ms = started.elapsed().as_millis() as u64;
    match res {
        Ok((repo_envs, total_envs, overhead_tok, saved_tok)) => {
            let overhead_frac = if saved_tok == 0 { 0.0 } else { overhead_tok as f64 / saved_tok as f64 };
            let overhead_pct = overhead_frac * 100.0;
            let status = if overhead_frac > 0.25 { "warn" } else { "ok" };
            DoctorCheck {
                name: "loop_guard_and_overhead".to_string(),
                status: status.to_string(),
                latency_ms,
                detail: format!("envelopes: {repo_envs} repo / {total_envs} total; mechanism overhead {overhead_pct:.1}% ({overhead_tok} tok)"),
            }
        }
        Err(err) => DoctorCheck {
            name: "loop_guard_and_overhead".to_string(),
            status: "fail".to_string(),
            latency_ms,
            detail: format!("loop-guard/overhead check failed: {err}"),
        },
    }
}

fn check_build_env_hygiene(workspace: &Path) -> DoctorCheck {
    let started = Instant::now();
    let mut warnings: Vec<String> = Vec::new();

    // 1. If `.cargo/config.toml` exists in a git repo, verify it is tracked AND uses only
    //    scalar keys (no `rustflags = [...]` arrays that Cargo concatenates across nested
    //    `.kite/worktrees/*` checkouts, invalidating every crate hash in shared CARGO_TARGET_DIR).
    let cargo_cfg = workspace.join(".cargo").join("config.toml");
    if cargo_cfg.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&cargo_cfg) {
            let has_array_rustflags = raw.lines().any(|line| {
                let trimmed = line.trim();
                !trimmed.starts_with('#')
                    && trimmed.starts_with("rustflags")
                    && trimmed.contains('[')
            });
            if has_array_rustflags {
                warnings.push(
                    ".cargo/config.toml defines array `rustflags = [...]` (Cargo duplicates array keys across nested .kite/worktrees/* and invalidates shared CARGO_TARGET_DIR; use scalar `linker = \"rust-lld\"` only)"
                        .to_string(),
                );
            }
        }
        if workspace.join(".git").exists() {
            let idx_path = workspace.join(".git").join("index");
            let tracked = if idx_path.is_file() {
                std::fs::read(&idx_path).is_ok_and(|b| b.windows(19).any(|w| w == b".cargo/config.toml\0"))
            } else {
                crate::hidden_command("git")
                    .args(["ls-files", "--error-unmatch", ".cargo/config.toml"])
                    .current_dir(workspace)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .is_ok_and(|s| s.success())
            };
            if !tracked {
                warnings.push(".cargo/config.toml is untracked in git (worktrees lose rust-lld and invalidate shared CARGO_TARGET_DIR)".to_string());
            }
        }
    }

    // 2. Inspect linked worktrees under `.kite/worktrees/` for missing node_modules junctions
    //    or leaked local `src-tauri/target` build directories.
    let repo_has_nm = workspace.join("node_modules").is_dir();
    let worktrees_dir = workspace.join(".kite").join("worktrees");
    let mut missing_nm = 0usize;
    let mut leaked_targets = 0usize;
    if let Ok(entries) = std::fs::read_dir(&worktrees_dir) {
        for entry in entries.flatten().take(32) {
            let wt = entry.path();
            if !wt.is_dir() {
                continue;
            }
            if repo_has_nm && wt.join("package.json").is_file() && !wt.join("node_modules").exists() {
                missing_nm += 1;
            }
            if wt.join("src-tauri").join("target").is_dir() {
                leaked_targets += 1;
            }
        }
    }
    if missing_nm > 0 {
        warnings.push(format!(
            "{missing_nm} worktree(s) missing node_modules junction"
        ));
    }
    if leaked_targets > 0 {
        warnings.push(format!(
            "{leaked_targets} worktree(s) contain leaked src-tauri/target dir(s) — run `node scripts/clean-artifacts.mjs`"
        ));
    }

    // 3. Detect stale heavy-check lock files older than 10 minutes.
    let mut stale_locks = 0usize;
    if let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) {
        for entry in entries.flatten().take(256) {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.starts_with("kite-ctx-heavy-") || !name.ends_with(".lock") {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                if let Ok(age) = meta.modified().and_then(|m| m.elapsed().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))) {
                    if age >= std::time::Duration::from_secs(600) {
                        stale_locks += 1;
                    }
                }
            }
        }
    }
    if stale_locks > 0 {
        warnings.push(format!("{stale_locks} stale kite-ctx-heavy lock(s) in temp dir"));
    }

    let latency_ms = started.elapsed().as_millis() as u64;
    if warnings.is_empty() {
        DoctorCheck {
            name: "build_env_hygiene".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: "worktree junctions, cargo config tracking, and heavy-check locks healthy"
                .to_string(),
        }
    } else {
        DoctorCheck {
            name: "build_env_hygiene".to_string(),
            status: "warn".to_string(),
            latency_ms,
            detail: warnings.join("; "),
        }
    }
}

fn check_native_exec_and_cache(workspace: &Path) -> DoctorCheck {
    let started = Instant::now();
    let fs_name = kite_exec::detect_volume_fs(workspace).unwrap_or_else(|| "unknown".to_string());
    let cache = crate::workspace_cache::global();

    let probe_started = Instant::now();
    let st = cache.stats();
    let mut probe_hit_us: Option<u128> = None;
    if let Ok(entries) = std::fs::read_dir(workspace) {
        for entry in entries.flatten().take(16) {
            let path = entry.path();
            if path.is_file() && entry.metadata().is_ok_and(|m| m.len() <= 64 * 1024) {
                let probe_cache =
                    crate::workspace_cache::WorkspaceCache::with_capacity(true, 128 * 1024);
                if probe_cache.read_file_cached(&path).is_ok() {
                    let t_hit = Instant::now();
                    let _ = probe_cache.read_file_cached(&path);
                    probe_hit_us = Some(t_hit.elapsed().as_micros());
                }
                break;
            }
        }
    }
    let probe_us = probe_hit_us.unwrap_or_else(|| probe_started.elapsed().as_micros());
    let latency_ms = started.elapsed().as_millis() as u64;

    let ram_kb = st.content_bytes / 1024;
    let max_mb = st.max_content_bytes / (1024 * 1024);
    let daemon_part = if crate::daemon::is_daemon_disabled() {
        "daemon=disabled".to_string()
    } else {
        let ep = crate::daemon::resolve_endpoint();
        let t_ping = Instant::now();
        let to = std::time::Duration::from_millis(50);
        match crate::daemon::ping(&ep, to) {
            Ok(r) if r.ok => format!("daemon=running({}ms, watched={})", t_ping.elapsed().as_millis(), crate::daemon::status(&ep, to).map(|s| s.watched_roots).unwrap_or(0)),
            _ => "daemon=stopped".to_string(),
        }
    };
    let (h_hits, h_misses, sf_coalesced) = if crate::daemon::is_daemon_disabled() {
        let hs = crate::hermetic::global_hermetic_cache().stats();
        let sf = crate::singleflight::global_singleflight_hub().combined_stats();
        (hs.hits, hs.misses, sf.total_coalesced_followers)
    } else {
        crate::daemon::speculative_ext::probe_exec_telemetry(
            &crate::daemon::resolve_endpoint(),
            std::time::Duration::from_millis(50),
        )
    };
    let snap_kb = workspace.canonicalize().ok().and_then(|c| std::fs::metadata(kite_graph::default_graph_cache_path(&c)).ok()).map(|m| m.len() / 1024);
    let pool_n = crate::graph_pool::global_graph_pool().pool_stats().len();
    let graph_part = match snap_kb { Some(kb) => format!("graph=cached({kb} KB, pool={pool_n})"), None => format!("graph=unbuilt(pool={pool_n})") };
    let cold_comp = crate::free_ride::global_ttl_clock().stats().cold_boundary_compactions;
    let detail = format!(
        "fs={fs_name}, ram_cache={}, watched_roots={}, trees={} (hits={} misses={}), files={} ({ram_kb} KB/{max_mb} MB, hits={} misses={}), probe={probe_us}us, {daemon_part}, {graph_part}, hermetic={h_hits}/{h_misses}, sf={sf_coalesced}, kv_plane=ready(swarm_kv+free_ride+wire_proxy, cold_comp={cold_comp})",
        if st.enabled { "enabled" } else { "disabled" }, st.watched_roots, st.cached_trees, st.tree_hits, st.tree_misses, st.cached_files, st.content_hits, st.content_misses,
    );

    DoctorCheck {
        name: "native_exec_and_cache".to_string(),
        status: "ok".to_string(),
        latency_ms,
        detail,
    }
}

fn check_project_memory_diagnostics(
    engine: &crate::ContextEngine,
    project_key: &str,
) -> Vec<DoctorCheck> {
    let started = Instant::now();
    match engine.project_memory().diagnose_memory(Some(project_key)) {
        Ok(report) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            let error_details: Vec<String> = report
                .checks
                .iter()
                .filter(|c| c.status == "error")
                .map(|c| format!("{}: {}", c.name, c.detail))
                .collect();

            let fts_check = if !error_details.is_empty() {
                DoctorCheck {
                    name: "memory_fts_parity".to_string(),
                    status: "fail".to_string(),
                    latency_ms,
                    detail: error_details.join("; "),
                }
            } else {
                DoctorCheck {
                    name: "memory_fts_parity".to_string(),
                    status: "ok".to_string(),
                    latency_ms,
                    detail: format!(
                        "schema v{}, observations={}/{} fts5, prompts={}/{} fts5 (node={})",
                        report.schema_version,
                        report.observation_count,
                        report.fts_observation_count,
                        report.prompt_count,
                        report.fts_prompt_count,
                        report.node_id
                    ),
                }
            };

            let review_status = if report.pending_judgment_count > 0
                || report.overdue_review_count > 0
                || report.sync_cursor_lag > 0
            {
                "warn"
            } else {
                "ok"
            };
            let judgments_check = DoctorCheck {
                name: "memory_judgments_and_reviews".to_string(),
                status: review_status.to_string(),
                latency_ms,
                detail: format!(
                    "{} pending judgment(s), {} overdue review(s), sync lag {} seq",
                    report.pending_judgment_count,
                    report.overdue_review_count,
                    report.sync_cursor_lag
                ),
            };

            vec![fts_check, judgments_check]
        }
        Err(err) => vec![DoctorCheck {
            name: "memory_fts_parity".to_string(),
            status: "fail".to_string(),
            latency_ms: started.elapsed().as_millis() as u64,
            detail: format!("project memory diagnostics failed: {err}"),
        }],
    }
}

fn check_harness_diagnostics(
    engine: &crate::ContextEngine,
    home: &Path,
    workspace: &Path,
) -> Vec<DoctorCheck> {
    let report = crate::harness::run_harness_doctor(engine, home, workspace);
    let mut out = Vec::new();
    for (src_name, dst_name) in [
        ("split_brain_external_memory", "harness_split_brain_memory"),
        ("always_on_rule_budget", "harness_always_on_rule_budget"),
        ("backup_store_health", "harness_backup_store"),
    ] {
        if let Some(c) = report.checks.iter().find(|c| c.name == src_name) {
            let norm_status = match c.status.as_str() {
                "error" => "fail",
                other => other,
            };
            out.push(DoctorCheck {
                name: dst_name.to_string(),
                status: norm_status.to_string(),
                latency_ms: c.latency_ms,
                detail: c.detail.clone(),
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hooks::{apply_agent_setup, AgentTarget};
    use crate::ContextEngine;

    #[test]
    fn doctor_passes_on_healthy_isolated_environment() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(home.join(".gemini").join("antigravity")).unwrap();
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("AGENTS.md"), "# Workspace rules\n").unwrap();

        apply_agent_setup(AgentTarget::All, &home, &ws, false).unwrap();

        let bin_dir = home.join("AppData").join("Roaming").join("Kite Code").join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        std::fs::write(bin_dir.join("kite.exe"), b"stub").unwrap();

        let db_path = tmp.path().join("ctx.db");
        let engine = ContextEngine::open(&db_path).unwrap();

        let report = run_doctor(&engine, &home, &ws);
        assert!(report.ok);
        assert_eq!(report.checks.len(), 16);

        let by_name = |name: &str| report.checks.iter().find(|c| c.name == name).unwrap_or_else(|| panic!("missing check {name}"));

        assert_eq!(by_name("sqlite_store").status, "ok");
        assert_eq!(by_name("session_start_snapshot").status, "ok");
        assert_eq!(by_name("agent_hooks").status, "ok");
        assert_eq!(by_name("prompt_audit").status, "ok");
        assert_eq!(by_name("kite_binary").status, "ok");
        assert_eq!(by_name("multi_host_traces_and_economy_schema").status, "ok");
        assert_eq!(by_name("fallback_priced_sessions").status, "ok");
        assert_eq!(by_name("tool_prune_quiet_window").status, "ok");
        assert_eq!(by_name("loop_guard_and_overhead").status, "ok");
        assert_eq!(by_name("build_env_hygiene").status, "ok");
        assert_eq!(by_name("native_exec_and_cache").status, "ok");
        assert_eq!(by_name("memory_fts_parity").status, "ok");
        assert_eq!(by_name("memory_judgments_and_reviews").status, "ok");
        assert_eq!(by_name("harness_split_brain_memory").status, "ok");
        assert_eq!(by_name("harness_always_on_rule_budget").status, "ok");
        assert_eq!(by_name("harness_backup_store").status, "ok");

        let rendered = format_doctor_text(&report);
        assert!(rendered.contains("sqlite_store"));
        assert!(rendered.contains("session_start_snapshot"));
        assert!(rendered.contains("agent_hooks"));
        assert!(rendered.contains("prompt_audit"));
        assert!(rendered.contains("kite_binary"));
        assert!(rendered.contains("native_exec_and_cache"));
    }

    #[test]
    fn doctor_warns_on_oversized_rule_file_and_uninstalled_hooks() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("AGENTS.md"), "x".repeat(25_000)).unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let report = run_doctor(&engine, &home, &ws);
        assert!(report.ok);

        let snap = report.checks.iter().find(|c| c.name == "session_start_snapshot").unwrap();
        assert_eq!(snap.status, "warn");
        assert!(snap.detail.contains("24 KB"));
        let audit = report.checks.iter().find(|c| c.name == "prompt_audit").unwrap();
        assert_eq!(audit.status, "warn");
        assert!(audit.detail.contains("24 KB"));
        let hooks = report.checks.iter().find(|c| c.name == "agent_hooks").unwrap();
        assert_eq!(hooks.status, "warn");
        assert!(hooks.detail.contains("pending"));
        let bin = report.checks.iter().find(|c| c.name == "kite_binary").unwrap();
        assert_eq!(bin.status, "warn");
    }

    #[test]
    fn doctor_warns_on_fallback_pricing_and_pending_tool_prune() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&ws).unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let repo_key = derive_canonical_repo_key(&ws);
        let now = now_unix_secs();

        engine
            .store()
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO folded_sessions (
                        session_id, host, repo_key, transcript_path, status, imported,
                        prompts, effective_tokens, priced_by, optimizer_tokens, folded_at
                     ) VALUES ('s-fb', 'codex', ?1, NULL, 'folded', 0, 2, 100.0, 'fallback', 0, ?2)",
                    rusqlite::params![repo_key, now],
                )?;
                conn.execute(
                    "INSERT INTO tool_prune_pending (
                        repo_key, scope_target, role, items_json, target_root, proposed_at, refused_reason, updated_at
                     ) VALUES (?1, 'kite-dispatch', 'default', '[{\"tool_name\":\"x\",\"unused_sessions\":2,\"unused_prompts\":10,\"live_unused_sessions\":2,\"live_unused_prompts\":10,\"high_risk\":false,\"auto_eligible\":true}]', '.', ?2, NULL, ?2)",
                    rusqlite::params![repo_key, now],
                )?;
                Ok(())
            })
            .unwrap();

        let report = run_doctor(&engine, &home, &ws);
        assert!(report.ok);

        let fb = report.checks.iter().find(|c| c.name == "fallback_priced_sessions").unwrap();
        assert_eq!(fb.status, "warn");
        assert!(fb.detail.contains("1 folded session(s)"));
        let tp = report.checks.iter().find(|c| c.name == "tool_prune_quiet_window").unwrap();
        assert_eq!(tp.status, "warn");
        assert!(tp.detail.contains("1 pending tool-prune proposal(s)"));
    }

    #[test]
    fn doctor_warns_on_leaked_worktree_target_and_missing_node_modules() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(ws.join("node_modules")).unwrap();
        let wt = ws.join(".kite").join("worktrees").join("subagent-leak");
        std::fs::create_dir_all(wt.join("src-tauri").join("target")).unwrap();
        std::fs::write(wt.join("package.json"), r#"{"name":"kite"}"#).unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let report = run_doctor(&engine, &home, &ws);
        let hygiene = report.checks.iter().find(|c| c.name == "build_env_hygiene").unwrap();
        assert_eq!(hygiene.status, "warn");
        assert!(hygiene.detail.contains("1 worktree(s) missing node_modules"));
        assert!(hygiene.detail.contains("1 worktree(s) contain leaked src-tauri/target"));
        std::fs::create_dir_all(ws.join(".cargo")).unwrap();
        std::fs::write(ws.join(".cargo").join("config.toml"), "[target.x86_64-pc-windows-msvc]\nlinker = \"rust-lld\"\nrustflags = [\"-C\", \"linker-flavor=lld-link\"]\n").unwrap();
        let report2 = run_doctor(&engine, &home, &ws);
        let hygiene2 = report2.checks.iter().find(|c| c.name == "build_env_hygiene").unwrap();
        assert_eq!(hygiene2.status, "warn");
        assert!(hygiene2.detail.contains("array `rustflags = [...]`"));
    }

    #[test]
    fn doctor_surfaces_memory_judgments_split_brain_external_mcp_and_rule_budget_warnings() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("doctor-ws");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(&ws).unwrap();

        // Seed a legacy external memory MCP entry (split-brain) and an oversized always_on rule (>24 KiB, <=40 KiB).
        std::fs::write(
            home.join(".claude.json"),
            r#"{"mcpServers":{"external-memory":{"command":"mcp-memory","args":["serve"]}}}"#,
        )
        .unwrap();
        std::fs::write(home.join(".claude").join("CLAUDE.md"), "r".repeat(26_000)).unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let project_key = crate::project_memory::derive_project_key(&ws);

        // Seed two overlapping observations so a proposed pending judgment is created.
        engine
            .project_memory()
            .save_observation(crate::project_memory::SaveObservationInput {
                project_key: project_key.clone(),
                scope: "project".to_string(),
                obs_type: "decision".to_string(),
                topic_key: None,
                title: "SQLite WAL mode configuration".to_string(),
                content: "Configure SQLite WAL journal mode and busy timeout for store.".to_string(),
                source_kind: "manual".to_string(),
                source_ref: String::new(),
                source_agent: None,
                session_id: None,
                pinned: false,
                status: None,
            })
            .unwrap();
        engine
            .project_memory()
            .save_observation(crate::project_memory::SaveObservationInput {
                project_key,
                scope: "project".to_string(),
                obs_type: "decision".to_string(),
                topic_key: None,
                title: "SQLite WAL timeout tuning".to_string(),
                content: "Tune SQLite WAL journal mode busy timeout to 5000ms.".to_string(),
                source_kind: "manual".to_string(),
                source_ref: String::new(),
                source_agent: None,
                session_id: None,
                pinned: false,
                status: None,
            })
            .unwrap();

        let report = run_doctor(&engine, &home, &ws);
        assert!(report.ok, "warnings alone must not fail doctor: {:?}", report.checks);

        let by_name = |name: &str| report.checks.iter().find(|c| c.name == name).unwrap_or_else(|| panic!("missing check {name}"));

        assert_eq!(by_name("memory_fts_parity").status, "ok");
        assert_eq!(by_name("memory_judgments_and_reviews").status, "warn");
        assert!(by_name("memory_judgments_and_reviews").detail.contains("1 pending judgment(s)"));
        assert_eq!(by_name("harness_split_brain_memory").status, "warn");
        assert!(by_name("harness_split_brain_memory").detail.contains("claude:external-memory"));
        assert_eq!(by_name("harness_always_on_rule_budget").status, "warn");
        assert!(by_name("harness_always_on_rule_budget").detail.contains("24 KiB"));
    }

    #[test]
    fn doctor_reports_native_exec_and_cache_profile() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("probe_sample.rs"), "pub fn ok() -> bool { true }\n").unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let report = run_doctor(&engine, &home, &ws);
        let check = report
            .checks
            .iter()
            .find(|c| c.name == "native_exec_and_cache")
            .expect("native_exec_and_cache check must be present");

        assert_eq!(check.status, "ok");
        assert!(check.detail.contains("fs="), "{}", check.detail);
        assert!(check.detail.contains("ram_cache="), "{}", check.detail);
        assert!(check.detail.contains("watched_roots="), "{}", check.detail);
        assert!(check.detail.contains("probe="), "{}", check.detail);
        assert!(check.detail.contains("us"), "{}", check.detail);
        #[cfg(windows)]
        assert!(
            check.detail.contains("fs=NTFS") || check.detail.contains("fs=ReFS") || check.detail.contains("fs=FAT"),
            "expected Windows volume fs name: {}",
            check.detail
        );

        let rendered = format_doctor_text(&report);
        assert!(rendered.contains("native_exec_and_cache"), "{rendered}");
        assert!(rendered.contains("probe="), "{rendered}");
    }
}
