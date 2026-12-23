//! Read-only diagnostic health checks for the Kite Multi-Host Harness Manager (`kite harness doctor`).

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::Instant;

use crate::harness::adapters::{
    detect_installed_hosts, find_legacy_external_memory_entries, host_has_kite_hooks,
    host_has_kite_memory_mcp,
};
use crate::harness::backup::backups_root_dir;
use crate::harness::rules::compute_host_rule_budget;
use crate::harness::types::{
    BackupManifest, HarnessDoctorCheck, HarnessDoctorReport, HarnessHost, HostRuleBudget,
};
use crate::store::{now_unix_secs, CURRENT_SCHEMA_VERSION};

/// Run 100% read-only diagnostic checks across installed hosts, rule token budgets,
/// legacy external memory split-brain status, lifecycle hooks, memory SQLite integrity,
/// and transactional backup store health.
pub fn run_harness_doctor(
    engine: &crate::ContextEngine,
    home: &Path,
    _workspace: &Path,
) -> HarnessDoctorReport {
    let detected_hosts = detect_installed_hosts(home);
    let empty_overrides = BTreeMap::new();
    let rule_budgets: Vec<HostRuleBudget> = detected_hosts
        .iter()
        .map(|&host| compute_host_rule_budget(host, home, &empty_overrides))
        .collect();

    let kite_home = home.join(".kite");

    let checks = vec![
        check_kite_memory_mcp_wired(&detected_hosts, home),
        check_split_brain_external_memory(&detected_hosts, home),
        check_always_on_rule_budget(&rule_budgets),
        check_hooks_installed(&detected_hosts, home),
        check_memory_db_health(engine),
        check_backup_store_health(&kite_home),
    ];

    let ok = checks.iter().all(|c| c.status != "fail");

    HarnessDoctorReport {
        ok,
        detected_hosts,
        rule_budgets,
        checks,
    }
}

/// Format a human-readable diagnostic summary for `kite harness doctor`.
pub fn format_harness_doctor_text(report: &HarnessDoctorReport) -> String {
    let overall = if report.ok { "OK" } else { "FAILED" };
    let mut lines = Vec::with_capacity(report.checks.len() + 2);
    lines.push(format!(
        "kite harness doctor [{}] ({} host(s) detected)",
        overall,
        report.detected_hosts.len()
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

fn check_kite_memory_mcp_wired(hosts: &[HarnessHost], home: &Path) -> HarnessDoctorCheck {
    let started = Instant::now();
    if hosts.is_empty() {
        return HarnessDoctorCheck {
            name: "kite_memory_mcp_wired".to_string(),
            status: "warn".to_string(),
            latency_ms: started.elapsed().as_millis() as u64,
            detail: "no coding-agent host directories detected under home".to_string(),
        };
    }

    let mut wired = Vec::new();
    let mut missing = Vec::new();
    for &host in hosts {
        if host_has_kite_memory_mcp(host, home) {
            wired.push(host.display_name());
        } else {
            missing.push(host.display_name());
        }
    }

    let latency_ms = started.elapsed().as_millis() as u64;
    if missing.is_empty() {
        HarnessDoctorCheck {
            name: "kite_memory_mcp_wired".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: format!(
                "kite-memory MCP wired on all {} detected host(s) ({})",
                wired.len(),
                wired.join(", ")
            ),
        }
    } else {
        HarnessDoctorCheck {
            name: "kite_memory_mcp_wired".to_string(),
            status: "warn".to_string(),
            latency_ms,
            detail: format!(
                "wired on {}/{} host(s); missing kite-memory MCP on: {}",
                wired.len(),
                hosts.len(),
                missing.join(", ")
            ),
        }
    }
}

fn check_split_brain_external_memory(hosts: &[HarnessHost], home: &Path) -> HarnessDoctorCheck {
    let started = Instant::now();
    let mut duplicates = Vec::new();

    for &host in hosts {
        for (_path, key) in find_legacy_external_memory_entries(host, home) {
            duplicates.push(format!("{}:{key}", host.as_str()));
        }
    }

    let latency_ms = started.elapsed().as_millis() as u64;
    if duplicates.is_empty() {
        HarnessDoctorCheck {
            name: "split_brain_external_memory".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: "no duplicate legacy external memory MCP entries detected".to_string(),
        }
    } else {
        HarnessDoctorCheck {
            name: "split_brain_external_memory".to_string(),
            status: "warn".to_string(),
            latency_ms,
            detail: format!(
                "{} legacy external memory MCP entry(ies) active ({}) — run `kite harness migrate-memory` for reversible cutover",
                duplicates.len(),
                duplicates.join(", ")
            ),
        }
    }
}

fn check_always_on_rule_budget(budgets: &[HostRuleBudget]) -> HarnessDoctorCheck {
    let started = Instant::now();
    let over: Vec<String> = budgets
        .iter()
        .filter(|b| b.over_budget)
        .map(|b| format!("{} ({} B)", b.host.display_name(), b.total_bytes))
        .collect();
    let warned: Vec<String> = budgets
        .iter()
        .filter(|b| b.warning && !b.over_budget)
        .map(|b| format!("{} ({} B)", b.host.display_name(), b.total_bytes))
        .collect();

    let latency_ms = started.elapsed().as_millis() as u64;
    if !over.is_empty() {
        HarnessDoctorCheck {
            name: "always_on_rule_budget".to_string(),
            status: "fail".to_string(),
            latency_ms,
            detail: format!("over 40 KiB truncation budget: {}", over.join(", ")),
        }
    } else if !warned.is_empty() {
        HarnessDoctorCheck {
            name: "always_on_rule_budget".to_string(),
            status: "warn".to_string(),
            latency_ms,
            detail: format!("above 24 KiB warning cap: {}", warned.join(", ")),
        }
    } else {
        let max_bytes = budgets.iter().map(|b| b.total_bytes).max().unwrap_or(0);
        HarnessDoctorCheck {
            name: "always_on_rule_budget".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: format!(
                "{} host(s) within budget (peak {} B <= 24576 B)",
                budgets.len(),
                max_bytes
            ),
        }
    }
}

fn check_hooks_installed(hosts: &[HarnessHost], home: &Path) -> HarnessDoctorCheck {
    let started = Instant::now();
    if hosts.is_empty() {
        return HarnessDoctorCheck {
            name: "hooks_installed".to_string(),
            status: "warn".to_string(),
            latency_ms: started.elapsed().as_millis() as u64,
            detail: "no coding-agent host directories detected under home".to_string(),
        };
    }

    let mut installed = 0usize;
    let mut missing = Vec::new();
    for &host in hosts {
        if host_has_kite_hooks(host, home) {
            installed += 1;
        } else {
            missing.push(host.display_name());
        }
    }

    let latency_ms = started.elapsed().as_millis() as u64;
    if missing.is_empty() {
        HarnessDoctorCheck {
            name: "hooks_installed".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: format!(
                "fail-open lifecycle hooks installed on all {installed} detected host(s)"
            ),
        }
    } else {
        HarnessDoctorCheck {
            name: "hooks_installed".to_string(),
            status: "warn".to_string(),
            latency_ms,
            detail: format!(
                "hooks installed on {installed}/{} host(s); missing on: {}",
                hosts.len(),
                missing.join(", ")
            ),
        }
    }
}

fn check_memory_db_health(engine: &crate::ContextEngine) -> HarnessDoctorCheck {
    let started = Instant::now();
    const REQUIRED_TABLES: &[&str] = &[
        "pm_observations",
        "pm_observations_fts",
        "pm_relations",
        "pm_sessions",
    ];
    let now = now_unix_secs();

    let res: crate::Result<(i64, Vec<&'static str>, i64, i64, i64)> =
        engine.memory_store().with_conn(|conn| {
            let schema_ver: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            let mut missing = Vec::new();
            for &tbl in REQUIRED_TABLES {
                let exists: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                    [tbl],
                    |r| r.get(0),
                )?;
                if !exists {
                    missing.push(tbl);
                }
            }
            if !missing.is_empty() {
                return Ok((schema_ver, missing, 0, 0, 0));
            }

            let active_obs: i64 = conn.query_row(
                "SELECT COUNT(*) FROM pm_observations
                 WHERE deleted_at IS NULL
                   AND status NOT IN ('superseded', 'parked')",
                [],
                |r| r.get(0),
            )?;
            let review_due: i64 = conn.query_row(
                "SELECT COUNT(*) FROM pm_observations
                 WHERE deleted_at IS NULL
                   AND (status = 'needs_review'
                        OR (status = 'active' AND review_after IS NOT NULL AND review_after <= ?1))",
                [now],
                |r| r.get(0),
            )?;
            let pending_judgments: i64 = conn.query_row(
                "SELECT COUNT(*)
                 FROM pm_relations r
                 JOIN pm_observations s ON s.id = r.source_id AND s.deleted_at IS NULL
                 JOIN pm_observations t ON t.id = r.target_id AND t.deleted_at IS NULL
                 WHERE r.judgment_status = 'proposed'",
                [],
                |r| r.get(0),
            )?;
            Ok((schema_ver, missing, active_obs, review_due, pending_judgments))
        });

    let latency_ms = started.elapsed().as_millis() as u64;
    match res {
        Ok((ver, missing, active_obs, review_due, pending_judgments)) => {
            if !missing.is_empty() {
                return HarnessDoctorCheck {
                    name: "memory_db_health".to_string(),
                    status: "fail".to_string(),
                    latency_ms,
                    detail: format!("missing core memory table(s): {}", missing.join(", ")),
                };
            }
            if ver < CURRENT_SCHEMA_VERSION || review_due > 0 || pending_judgments > 0 {
                HarnessDoctorCheck {
                    name: "memory_db_health".to_string(),
                    status: "warn".to_string(),
                    latency_ms,
                    detail: format!(
                        "schema v{ver}, {active_obs} active observation(s), {review_due} due for review, {pending_judgments} pending judgment(s)"
                    ),
                }
            } else {
                HarnessDoctorCheck {
                    name: "memory_db_health".to_string(),
                    status: "ok".to_string(),
                    latency_ms,
                    detail: format!(
                        "schema v{ver} healthy ({active_obs} active observation(s), 0 pending judgments, 0 review due)"
                    ),
                }
            }
        }
        Err(err) => HarnessDoctorCheck {
            name: "memory_db_health".to_string(),
            status: "fail".to_string(),
            latency_ms,
            detail: format!("memory DB inspection failed: {err}"),
        },
    }
}

fn check_backup_store_health(kite_home: &Path) -> HarnessDoctorCheck {
    let started = Instant::now();
    let root = backups_root_dir(kite_home);
    if !root.exists() {
        return HarnessDoctorCheck {
            name: "backup_store_health".to_string(),
            status: "ok".to_string(),
            latency_ms: started.elapsed().as_millis() as u64,
            detail: "backup store ready (0 backups created yet)".to_string(),
        };
    }

    let entries = match fs::read_dir(&root) {
        Ok(rd) => rd,
        Err(err) => {
            return HarnessDoctorCheck {
                name: "backup_store_health".to_string(),
                status: "fail".to_string(),
                latency_ms: started.elapsed().as_millis() as u64,
                detail: format!("cannot read backup directory '{}': {err}", root.display()),
            };
        }
    };

    let mut valid_backups = 0usize;
    let mut errors = Vec::new();

    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let manifest_path = dir.join("manifest.json");
        let raw = match fs::read_to_string(&manifest_path) {
            Ok(s) => s,
            Err(err) => {
                errors.push(format!("{} missing manifest.json ({err})", dir.display()));
                continue;
            }
        };
        let manifest: BackupManifest = match serde_json::from_str(&raw) {
            Ok(m) => m,
            Err(err) => {
                errors.push(format!("{} invalid manifest.json ({err})", dir.display()));
                continue;
            }
        };
        let mut all_artifacts_present = true;
        for file in &manifest.files {
            if file.existed {
                match file.backup_file.as_deref() {
                    Some(rel) if dir.join(rel).is_file() => {}
                    Some(rel) => {
                        errors.push(format!(
                            "backup {} missing artifact '{}'",
                            manifest.backup_id, rel
                        ));
                        all_artifacts_present = false;
                    }
                    None => {
                        errors.push(format!(
                            "backup {} entry {} missing backup_file path",
                            manifest.backup_id, file.index
                        ));
                        all_artifacts_present = false;
                    }
                }
            }
        }
        if all_artifacts_present {
            valid_backups += 1;
        }
    }

    let latency_ms = started.elapsed().as_millis() as u64;
    if errors.is_empty() {
        HarnessDoctorCheck {
            name: "backup_store_health".to_string(),
            status: "ok".to_string(),
            latency_ms,
            detail: format!("{valid_backups} valid transactional backup(s) verified"),
        }
    } else {
        HarnessDoctorCheck {
            name: "backup_store_health".to_string(),
            status: "fail".to_string(),
            latency_ms,
            detail: format!(
                "{} backup integrity issue(s): {}",
                errors.len(),
                errors.join("; ")
            ),
        }
    }
}
