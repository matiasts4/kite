//! Swarm-aware thread title unwrapping, healing, and coordinator title promotion.

use std::borrow::Cow;

use serde_json::{json, Value};

use crate::chat::threads::archived_at_ms;
use crate::chat::title_gen::{
    bump_revision_preserving_timestamp, emit_title_updated_event,
    is_background_title_excluded_thread, sanitize_llm_title,
};
use crate::persist::{is_thread_stub, threads};

#[cfg(test)]
#[path = "title_swarm_tests.rs"]
mod tests;

const LEGACY_SWARM_HEADER: &str = "[kite cross-provider swarm mode]";

fn strip_slash_swarm_cmd(trimmed: &str) -> Option<&str> {
    let lower = trimmed.to_ascii_lowercase();
    for cmd in ["/kite-swarm", "/swarm"] {
        if let Some(rest_lower) = lower.strip_prefix(cmd) {
            if rest_lower.is_empty()
                || rest_lower
                    .chars()
                    .next()
                    .is_some_and(|ch| ch.is_whitespace())
            {
                return Some(trimmed[cmd.len()..].trim_start());
            }
        }
    }
    None
}

fn unwrap_legacy_swarm_envelope(trimmed: &str) -> Option<&str> {
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with(LEGACY_SWARM_HEADER) {
        return None;
    }
    for marker in ["user goal:", "user request:"] {
        if let Some(pos) = lower.find(marker) {
            let after = trimmed[pos + marker.len()..].trim();
            if !after.is_empty() {
                return Some(after);
            }
        }
    }
    trimmed
        .split_once('\n')
        .map(|(_, rest)| rest.trim())
        .filter(|s| !s.is_empty())
}

/// Strips leading `/kite-swarm`, `/swarm`, and legacy `[Kite Cross-Provider Swarm Mode]`
/// framing before heuristic title extraction so thread titles never start with raw commands.
pub(crate) fn unwrap_swarm_command_prefix(raw: &str) -> Cow<'_, str> {
    let trimmed = raw.trim();
    if let Some(body) = unwrap_legacy_swarm_envelope(trimmed) {
        return Cow::Borrowed(body);
    }
    if let Some(rest) = strip_slash_swarm_cmd(trimmed) {
        return Cow::Borrowed(rest);
    }
    Cow::Borrowed(raw)
}

/// Returns true when a persisted thread title still starts with a raw Swarm slash command
/// or legacy Swarm playbook header.
pub(crate) fn is_swarm_command_title(title: &str) -> bool {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return false;
    }
    strip_slash_swarm_cmd(trimmed).is_some()
        || trimmed
            .to_ascii_lowercase()
            .starts_with(LEGACY_SWARM_HEADER)
}

fn sanitize_swarm_title(raw: &str) -> Option<String> {
    let clean = sanitize_llm_title(raw)?;
    if clean.eq_ignore_ascii_case("swarm") || is_swarm_command_title(&clean) {
        return None;
    }
    Some(clean)
}

/// Returns a clean non-placeholder title from a thread's `swarmState.title`, if present.
pub(crate) fn swarm_title_from_thread(thread: &Value) -> Option<String> {
    let raw = thread
        .get("swarmState")
        .and_then(|s| s.get("title"))
        .and_then(Value::as_str)?;
    sanitize_swarm_title(raw)
}

/// Promotes a coordinator's `SwarmCommand::Title` onto its parent thread whenever the thread
/// still holds a placeholder, provisional, generated, or earlier swarm title. Marks the origin
/// as `"swarm"` with `titleAutoAttempted: true` so subsequent turns and provider title events
/// never clobber it, never overwrites manual (`"user"`), semantic (`"llm"`), provider (`"provider"`),
/// routine, or campaign titles, and preserves `updatedAtUnixMs` so sidebar ordering stays stable.
pub(crate) fn apply_swarm_title_if_eligible(thread_id: &str, raw_title: &str) -> bool {
    if thread_id.trim().is_empty() {
        return false;
    }
    let Some(clean) = sanitize_swarm_title(raw_title) else {
        return false;
    };

    let updated = {
        let mut items = threads().lock().unwrap();
        let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return false;
        };

        if archived_at_ms(thread).is_some()
            || is_thread_stub(thread)
            || is_background_title_excluded_thread(thread)
        {
            return false;
        }
        let origin = thread
            .get("titleOrigin")
            .and_then(Value::as_str)
            .unwrap_or("");
        if matches!(origin, "user" | "llm" | "provider" | "routine" | "campaign") {
            return false;
        }
        let current_title = thread.get("title").and_then(Value::as_str).unwrap_or("");
        if current_title == clean && origin == "swarm" {
            return false;
        }

        thread["title"] = json!(clean);
        thread["titleOrigin"] = json!("swarm");
        thread["titleAutoAttempted"] = json!(true);
        let updated_at = bump_revision_preserving_timestamp(thread);
        crate::chat::thread_index::index_thread(thread);
        updated_at
    };

    crate::persist::persist_thread_async(thread_id);
    emit_title_updated_event(thread_id, &clean, "swarm", updated);
    true
}
