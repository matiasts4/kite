use crate::persist::is_argos_primary_agent_id;
use crate::quick_notes::store::{
    is_quick_notes_mod_installed_in, list_quick_notes_at, ListQuickNotesFilter, QuickNoteItem,
    QuickNoteStatus,
};
use std::path::Path;

pub const QUICK_NOTES_PROMPT_MAX_ITEMS: usize = 6;
pub const QUICK_NOTES_PROMPT_MAX_CHARS: usize = 900;

fn note_matches_agent(note: &QuickNoteItem, agent_id: &str, template_id: Option<&str>) -> bool {
    let Some(target) = note
        .target_agent
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return true;
    };

    if target.eq_ignore_ascii_case("any") || target.eq_ignore_ascii_case("auto") {
        return true;
    }
    if target.eq_ignore_ascii_case(agent_id) {
        return true;
    }
    if let Some(tpl) = template_id {
        if target.eq_ignore_ascii_case(tpl) {
            return true;
        }
        if target.eq_ignore_ascii_case("evolution")
            && tpl.eq_ignore_ascii_case("evolution-architect")
        {
            return true;
        }
    }
    if target.eq_ignore_ascii_case("argos") && is_argos_primary_agent_id(agent_id) {
        return true;
    }
    false
}

/// Renders a bounded volatile prompt section listing open/investigating Quick Notes
/// ONLY when the `quick-notes` Mod is installed and relevant notes exist.
pub fn render_quick_notes_prompt_section_at(
    roaming_dir: &Path,
    agent_id: &str,
    template_id: Option<&str>,
    max_items: usize,
    max_chars: usize,
) -> String {
    if max_items == 0 || max_chars < 80 {
        return String::new();
    }
    if !is_quick_notes_mod_installed_in(roaming_dir) {
        return String::new();
    }

    let (all_notes, _) = list_quick_notes_at(
        roaming_dir,
        &ListQuickNotesFilter {
            include_archived: false,
            include_global: true,
            ..Default::default()
        },
    );

    let active: Vec<QuickNoteItem> = all_notes
        .into_iter()
        .filter(|n| {
            matches!(
                n.status,
                QuickNoteStatus::Open | QuickNoteStatus::Investigating
            ) && note_matches_agent(n, agent_id, template_id)
        })
        .take(max_items)
        .collect();

    if active.is_empty() {
        return String::new();
    }

    let mut out = String::from(
        "\n\n## Quick Notes & Ideas Inbox (Builder Capture)\nUse `kite_notes` to inspect, add, or link these builder ideas to Suggestions (`kite_agent_suggest`) or Evolution Campaigns (`kite_campaign`):\n",
    );

    for note in active {
        let ws_tag = note
            .workspace_id
            .as_deref()
            .map(|ws| format!(" [ws:{ws}]"))
            .unwrap_or_default();
        let snippet: String = note
            .text
            .replace('\n', " ")
            .chars()
            .take(110)
            .collect();
        let line = format!(
            "- `{}` [{}]{}: {}\n",
            note.id,
            note.status.as_str(),
            ws_tag,
            snippet
        );
        if out.chars().count() + line.chars().count() > max_chars {
            break;
        }
        out.push_str(&line);
    }

    out
}
