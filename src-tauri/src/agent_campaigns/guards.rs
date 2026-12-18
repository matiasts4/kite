use super::normalize_campaign_node_id;

/// Returns `true` when `pause_reason` represents a recoverable system pause
/// (`active_hours` window exit or `app_restart` reconciliation) rather than an
/// explicit user pause, quota guard pause, circuit breaker, or approval gate.
pub fn is_system_pause_reason(reason: &str) -> bool {
    let norm = reason.trim().to_ascii_lowercase();
    if norm.is_empty() || norm == "manual" || norm.starts_with("paused by user") {
        return false;
    }
    norm == "active_hours"
        || norm == "app_restart"
        || norm.starts_with("[system:active_hours]")
        || norm.starts_with("[system:app_restart]")
        || norm.starts_with("system:active_hours")
        || norm.starts_with("system:app_restart")
        || norm.contains("outside configured active hours")
        || norm.contains("interrupted by app restart")
}

pub(super) fn check_campaign_automations_enabled() -> Result<(), String> {
    if crate::remote::is_automations_disabled() {
        return Err("Background campaigns are disabled on this host (on-demand mode).".to_string());
    }
    Ok(())
}

pub(super) fn check_campaign_node_automations_allowed(node_id: Option<&str>) -> Result<(), String> {
    if let Some(nid) = normalize_campaign_node_id(node_id) {
        crate::remote::check_node_automations_allowed(&nid)?;
    }
    Ok(())
}

pub(super) fn ensure_estop_inactive(action: &str) -> Result<(), String> {
    if crate::estop::is_estop_active() {
        return Err(format!(
            "Emergency stop (ESTOP) is active; resume before {action} campaigns."
        ));
    }
    Ok(())
}
