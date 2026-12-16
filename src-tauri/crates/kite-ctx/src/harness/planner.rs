//! Read-only declarative planner (`plan_harness`) with compact diffs and per-host rule budgets.

use std::collections::BTreeSet;
use std::path::Path;

use crate::error::Result;
use crate::harness::adapters::{
    build_host_desired_files, detect_installed_hosts, index_planned_overrides,
};
use crate::harness::rules::compute_host_rule_budget;
use crate::harness::types::{
    HarnessHost, HarnessOptions, HarnessPlan, HarnessPlanAction, PlanActionKind,
};
use crate::skill_ledger::compute_compact_diff;

/// Build a 100% read-only declarative plan comparing desired harness state against disk.
///
/// Emits `Create | Update | Disable | Skip` actions with compact diff previews and
/// computes projected `always_on` rule budgets for every target host.
pub fn plan_harness(home: &Path, options: &HarnessOptions) -> Result<HarnessPlan> {
    let detected_hosts = detect_installed_hosts(home);
    let target_hosts = resolve_target_hosts(&detected_hosts, &options.hosts);

    let mut all_desired = Vec::new();
    for &host in &target_hosts {
        let host_plans = build_host_desired_files(host, home, options)?;
        all_desired.extend(host_plans);
    }

    let planned_overrides = index_planned_overrides(&all_desired);

    let mut actions = Vec::with_capacity(all_desired.len());
    let mut create_count = 0usize;
    let mut update_count = 0usize;
    let mut disable_count = 0usize;
    let mut skip_count = 0usize;

    for desired in all_desired {
        let exists = desired.path.is_file();
        let current_content = if exists {
            std::fs::read_to_string(&desired.path).unwrap_or_default()
        } else {
            String::new()
        };
        let current_bytes = current_content.len();

        let (kind, desired_bytes, diff_preview) = match (&desired.desired_content, exists) {
            (None, true) => {
                disable_count += 1;
                let (_summary, preview) = compute_compact_diff(&current_content, "");
                (PlanActionKind::Disable, 0, non_empty_diff(preview))
            }
            (None, false) => {
                skip_count += 1;
                (PlanActionKind::Skip, 0, None)
            }
            (Some(next), false) => {
                create_count += 1;
                let (_summary, preview) = compute_compact_diff("", next);
                (PlanActionKind::Create, next.len(), non_empty_diff(preview))
            }
            (Some(next), true) if normalize_newlines(&current_content) == normalize_newlines(next) => {
                skip_count += 1;
                (PlanActionKind::Skip, next.len(), None)
            }
            (Some(next), true) => {
                let action_kind = if desired.force_disable_kind {
                    disable_count += 1;
                    PlanActionKind::Disable
                } else {
                    update_count += 1;
                    PlanActionKind::Update
                };
                let (_summary, preview) = compute_compact_diff(&current_content, next);
                (action_kind, next.len(), non_empty_diff(preview))
            }
        };

        actions.push(HarnessPlanAction {
            host: desired.host,
            component: desired.component,
            kind,
            path: desired.path.to_string_lossy().into_owned(),
            summary: desired.summary,
            diff_preview,
            current_bytes,
            desired_bytes,
            desired_content: if kind == PlanActionKind::Skip {
                None
            } else {
                desired.desired_content
            },
        });
    }

    let mut rule_budgets = Vec::with_capacity(target_hosts.len());
    let mut warnings = Vec::new();

    if target_hosts.is_empty() {
        warnings.push(
            "no coding-agent host directories detected under home; specify explicit hosts to scaffold new configs"
                .to_string(),
        );
    }

    for &host in &target_hosts {
        let budget = compute_host_rule_budget(host, home, &planned_overrides);
        if budget.over_budget {
            warnings.push(format!(
                "{} always_on rule surface exceeds {} B budget ({} B across {} file(s))",
                host.display_name(),
                budget.over_budget_threshold_bytes,
                budget.total_bytes,
                budget.files.len()
            ));
        } else if budget.warning {
            warnings.push(format!(
                "{} always_on rule surface exceeds {} B warning cap ({} B across {} file(s))",
                host.display_name(),
                budget.warning_threshold_bytes,
                budget.total_bytes,
                budget.files.len()
            ));
        }
        rule_budgets.push(budget);
    }

    let has_changes = create_count + update_count + disable_count > 0;

    Ok(HarnessPlan {
        detected_hosts,
        target_hosts,
        profile: options.profile,
        replace_external_memory: options.replace_external_memory,
        actions,
        rule_budgets,
        create_count,
        update_count,
        disable_count,
        skip_count,
        has_changes,
        warnings,
    })
}

fn resolve_target_hosts(
    detected: &[HarnessHost],
    requested: &[HarnessHost],
) -> Vec<HarnessHost> {
    if requested.is_empty() {
        return detected.to_vec();
    }
    let set: BTreeSet<HarnessHost> = requested.iter().copied().collect();
    HarnessHost::all()
        .iter()
        .copied()
        .filter(|h| set.contains(h))
        .collect()
}

fn normalize_newlines(raw: &str) -> String {
    raw.replace("\r\n", "\n")
}

fn non_empty_diff(diff: String) -> Option<String> {
    if diff.trim().is_empty() {
        None
    } else {
        Some(diff)
    }
}
