use crate::agent_campaigns::{CampaignQuotaPolicy, CampaignQuotaSnapshot};
use crate::quota::types::{ProviderQuotaStatus, QuotaWindow};

#[derive(Debug, Clone, PartialEq)]
pub enum QuotaDecision {
    Allow,
    Warn {
        delta: f64,
        threshold: f64,
        window_name: Option<String>,
    },
    Pause {
        reason: String,
        delta: f64,
        threshold: f64,
        window_name: Option<String>,
    },
}

pub fn find_weekly_window(status: &ProviderQuotaStatus) -> Option<&QuotaWindow> {
    status.windows.iter().find(|w| {
        let low = w.name.to_ascii_lowercase();
        low.contains("weekly")
            || low.contains("semanal")
            || low.contains("seven_day")
            || low.contains("7d")
            || low.contains("7-day")
    })
}

pub fn provider_id_for_agent(agent_id: &str) -> String {
    let engine = crate::persist::agents()
        .lock()
        .ok()
        .and_then(|list| {
            list.iter()
                .find(|a| a.id == agent_id)
                .map(|a| a.engine.clone())
        })
        .unwrap_or_else(|| "antigravity".to_string());
    crate::agent_playbooks::chat_provider_for_engine(&engine).to_string()
}

pub fn local_hour_at(unix_ms: i64, utc_offset_minutes: i32) -> u8 {
    let offset_ms = (utc_offset_minutes as i64) * 60_000;
    let adjusted_secs = (unix_ms + offset_ms).div_euclid(1000);
    let secs_of_day = adjusted_secs.rem_euclid(86_400);
    (secs_of_day / 3_600) as u8
}

/// Supports both daytime (`9..17`) and overnight (`22..7`) active windows.
pub fn is_within_active_hours(
    unix_ms: i64,
    start_hour: Option<u8>,
    end_hour: Option<u8>,
    utc_offset_minutes: i32,
) -> bool {
    let (Some(start), Some(end)) = (start_hour, end_hour) else {
        return true;
    };
    let start = start % 24;
    let end = end % 24;
    if start == end {
        return true;
    }
    let hour = local_hour_at(unix_ms, utc_offset_minutes);
    if start < end {
        hour >= start && hour < end
    } else {
        hour >= start || hour < end
    }
}

fn extract_account_id(status: &ProviderQuotaStatus) -> Option<String> {
    for key in ["accountId", "account_id", "accountEmail", "account_email", "email"] {
        if let Some(val) = status.metadata.get(key).and_then(|v| v.as_str()) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

pub fn evaluate_quota_budget(
    policy: &CampaignQuotaPolicy,
    snapshot: &mut CampaignQuotaSnapshot,
    live_status: Option<&ProviderQuotaStatus>,
) -> QuotaDecision {
    let Some(status) = live_status else {
        snapshot.fallback_active = true;
        if policy.fallback_max_slices_per_cycle > 0
            && snapshot.slices_in_cycle >= policy.fallback_max_slices_per_cycle
        {
            return QuotaDecision::Pause {
                reason: format!(
                    "Fallback slice cap reached ({}/{} slices without live quota telemetry).",
                    snapshot.slices_in_cycle, policy.fallback_max_slices_per_cycle
                ),
                delta: snapshot.delta_percent,
                threshold: policy.weekly_pause_percent,
                window_name: snapshot.window_name.clone(),
            };
        }
        return QuotaDecision::Allow;
    };

    let live_account_id = extract_account_id(status);
    let account_changed = snapshot.account_id.is_some()
        && live_account_id.is_some()
        && snapshot.account_id != live_account_id;
    if snapshot.account_id.is_none() && live_account_id.is_some() {
        snapshot.account_id = live_account_id.clone();
    }

    if let Some(weekly) = find_weekly_window(status) {
        let usage = weekly.usage_percent.clamp(0.0, 100.0);
        let remaining = (weekly.remaining_fraction * 100.0).clamp(0.0, 100.0);
        let reset_changed = weekly.resets_at != snapshot.resets_at;

        if snapshot.window_name.as_deref() != Some(weekly.name.as_str())
            || reset_changed
            || account_changed
        {
            snapshot.window_name = Some(weekly.name.clone());
            snapshot.resets_at = weekly.resets_at.clone();
            snapshot.baseline_usage_percent = usage;
            snapshot.warned = false;
            snapshot.slices_in_cycle = 0;
            if live_account_id.is_some() {
                snapshot.account_id = live_account_id.clone();
            }
        }

        snapshot.fallback_active = false;
        snapshot.current_usage_percent = usage;
        snapshot.delta_percent = (usage - snapshot.baseline_usage_percent).max(0.0);

        if weekly.is_exhausted || remaining <= 0.0 {
            return QuotaDecision::Pause {
                reason: format!("Weekly quota window '{}' exhausted (0% remaining).", weekly.name),
                delta: snapshot.delta_percent,
                threshold: policy.weekly_pause_percent,
                window_name: Some(weekly.name.clone()),
            };
        }

        if let Some(floor) = policy.min_weekly_remaining_floor {
            if remaining <= floor {
                return QuotaDecision::Pause {
                    reason: format!(
                        "Weekly remaining quota ({remaining:.1}%) reached minimum floor ({floor:.1}%)."
                    ),
                    delta: snapshot.delta_percent,
                    threshold: policy.weekly_pause_percent,
                    window_name: Some(weekly.name.clone()),
                };
            }
        }

        if snapshot.delta_percent >= policy.weekly_pause_percent {
            return QuotaDecision::Pause {
                reason: format!(
                    "Campaign consumed {:.1}% of '{}' (limit {:.0}%).",
                    snapshot.delta_percent, weekly.name, policy.weekly_pause_percent
                ),
                delta: snapshot.delta_percent,
                threshold: policy.weekly_pause_percent,
                window_name: Some(weekly.name.clone()),
            };
        }

        if !snapshot.warned && snapshot.delta_percent >= policy.weekly_warn_percent {
            snapshot.warned = true;
            return QuotaDecision::Warn {
                delta: snapshot.delta_percent,
                threshold: policy.weekly_warn_percent,
                window_name: Some(weekly.name.clone()),
            };
        }

        return QuotaDecision::Allow;
    }

    // No weekly bucket reported: enforce deterministic 5h exhaustion + slice-cap fallback.
    if account_changed {
        snapshot.baseline_usage_percent = status.primary_usage_percent.clamp(0.0, 100.0);
        snapshot.warned = false;
        snapshot.slices_in_cycle = 0;
        if live_account_id.is_some() {
            snapshot.account_id = live_account_id;
        }
    }
    snapshot.fallback_active = true;
    snapshot.window_name = status
        .windows
        .first()
        .map(|w| w.name.clone())
        .or_else(|| Some("5h / Slice Fallback".to_string()));
    snapshot.current_usage_percent = status.primary_usage_percent.clamp(0.0, 100.0);
    snapshot.delta_percent = (snapshot.current_usage_percent - snapshot.baseline_usage_percent).max(0.0);

    let any_5h_exhausted = status.primary_remaining_percent <= 0.0
        || status
            .windows
            .iter()
            .any(|w| w.is_exhausted || w.remaining_fraction <= 0.0);
    if any_5h_exhausted {
        return QuotaDecision::Pause {
            reason: "Active short-window quota (5h) exhausted under fallback budget guard."
                .to_string(),
            delta: snapshot.delta_percent,
            threshold: policy.weekly_pause_percent,
            window_name: snapshot.window_name.clone(),
        };
    }

    if policy.fallback_max_slices_per_cycle > 0
        && snapshot.slices_in_cycle >= policy.fallback_max_slices_per_cycle
    {
        return QuotaDecision::Pause {
            reason: format!(
                "Fallback cap reached ({}/{} slices without a weekly quota window).",
                snapshot.slices_in_cycle, policy.fallback_max_slices_per_cycle
            ),
            delta: snapshot.delta_percent,
            threshold: policy.weekly_pause_percent,
            window_name: snapshot.window_name.clone(),
        };
    }

    QuotaDecision::Allow
}

/// Evaluates shared hard budgets (tokens, wall time, runs/day) for an unattended campaign
/// using the single canonical `crate::autonomy_guard` engine shared with routines and remote nodes.
pub fn evaluate_campaign_hard_budget(
    policy: &crate::autonomy_guard::HardBudgetPolicy,
    usage: &crate::autonomy_guard::BudgetUsageSnapshot,
    now_ms: i64,
    estimated_next_tokens: u64,
) -> crate::autonomy_guard::BudgetCheckResult {
    crate::autonomy_guard::evaluate_hard_budget(policy, usage, now_ms, estimated_next_tokens)
}

/// Evaluates the shared consecutive-identical-failure circuit breaker for an unattended campaign.
pub fn evaluate_campaign_circuit_breaker(
    state: &mut crate::autonomy_guard::CircuitBreakerState,
    policy: &crate::autonomy_guard::HardBudgetPolicy,
    succeeded: bool,
    error_text: Option<&str>,
) -> crate::autonomy_guard::CircuitBreakerDecision {
    crate::autonomy_guard::evaluate_circuit_breaker(state, policy, succeeded, error_text)
}
