use crate::agent_campaigns::{CampaignSlice, EvolutionCampaign};

pub(super) fn select_next_focus_index_with_slices(
    campaign: &EvolutionCampaign,
    slices: &[CampaignSlice],
) -> Option<usize> {
    let mut best: Option<(i32, usize)> = None;
    for (idx, f) in campaign.focuses.iter().enumerate() {
        if f.status == "solid" || f.status == "paused" {
            continue;
        }
        let awaiting_count = slices
            .iter()
            .filter(|s| s.focus_id == f.id && s.status == "awaiting_approval")
            .count() as u32;
        if campaign.dry_run && awaiting_count >= 1 {
            continue;
        }
        if f.completed_slices + awaiting_count >= f.target_slices_max {
            continue;
        }
        match best {
            None => best = Some((f.priority, idx)),
            Some((p, _)) if f.priority < p => best = Some((f.priority, idx)),
            _ => {}
        }
    }
    best.map(|(_, idx)| idx)
}

pub(super) fn sanitize_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 28 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "focus".to_string()
    } else {
        trimmed
    }
}
