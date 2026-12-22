//! Prompt-delivery guards for standalone compaction slash commands (`/compact`, `/compress`).

/// Returns `true` when `prompt` is a standalone `/compact` or `/compress` command
/// (with optional trailing instructions) so instruction envelopes, workspace snapshots,
/// mind-update deltas, rolling history, and active-subagent notices never wrap it.
pub(crate) fn is_bare_compaction_command(prompt: &str) -> bool {
    let trimmed = prompt.trim();
    for cmd in ["/compact", "/compress"] {
        if let Some(rest) = trimmed.strip_prefix(cmd) {
            if rest.is_empty() || rest.starts_with(char::is_whitespace) {
                return true;
            }
        }
    }
    false
}

/// Resolves `(warm_prompt, resumed_prompt, cold_prompt)`, passing standalone compaction
/// commands through verbatim without invoking any instruction/snapshot/history builders.
pub(crate) fn resolve_turn_prompt_deliveries(
    prompt: &str,
    first_session: bool,
    compiled_instructions: Option<&str>,
    build_warm: impl FnOnce() -> String,
    attach_volatile: impl Fn(String) -> String,
    build_cold_base: impl FnOnce() -> String,
) -> (String, String, String) {
    if is_bare_compaction_command(prompt) {
        let raw = prompt.to_string();
        return (raw.clone(), raw.clone(), raw);
    }
    let warm = build_warm();
    let resumed = if first_session {
        let with_vol = attach_volatile(prompt.to_string());
        match compiled_instructions {
            Some(inst) => super::spawn::format_instruction_envelope(inst, &with_vol),
            None => with_vol,
        }
    } else {
        prompt.to_string()
    };
    let cold_base = attach_volatile(build_cold_base());
    let cold = match compiled_instructions {
        Some(inst) => super::spawn::format_instruction_envelope(inst, &cold_base),
        None => cold_base,
    };
    (warm, resumed, cold)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn bare_compaction_command_matches_only_standalone_compact_or_compress() {
        assert!(is_bare_compaction_command("/compact"));
        assert!(is_bare_compaction_command("  /compact  "));
        assert!(is_bare_compaction_command("/compact keep decisions"));
        assert!(is_bare_compaction_command("/compress"));
        assert!(is_bare_compaction_command("/compress focus on auth"));
        assert!(!is_bare_compaction_command("/compacting"));
        assert!(!is_bare_compaction_command("please /compact"));
        assert!(!is_bare_compaction_command("/Compact"));
        assert!(!is_bare_compaction_command(""));
    }

    #[test]
    fn bare_compaction_command_bypasses_all_prompt_wrappers_on_every_start_mode() {
        let wrapper_calls = Cell::new(0usize);
        let (warm, resumed, cold) = resolve_turn_prompt_deliveries(
            "/compact",
            true,
            Some("Agent instructions"),
            || {
                wrapper_calls.set(wrapper_calls.get() + 1);
                "delta\n\n/compact".to_string()
            },
            |body| {
                wrapper_calls.set(wrapper_calls.get() + 1);
                format!("[snapshot]\n\n{body}")
            },
            || {
                wrapper_calls.set(wrapper_calls.get() + 1);
                "history\n\n/compact".to_string()
            },
        );
        assert_eq!(wrapper_calls.get(), 0);
        assert_eq!(warm, "/compact");
        assert_eq!(resumed, "/compact");
        assert_eq!(cold, "/compact");
    }

    #[test]
    fn normal_prompt_still_receives_envelope_snapshot_and_history_wrappers() {
        let (warm, resumed, cold) = resolve_turn_prompt_deliveries(
            "hello",
            true,
            Some("Agent instructions"),
            || "[delta]\n\nhello".to_string(),
            |body| format!("[snapshot]\n\n{body}"),
            || "[history]\n\nhello".to_string(),
        );
        assert_eq!(warm, "[delta]\n\nhello");
        assert!(resumed.contains("Agent instructions"));
        assert!(resumed.contains("[snapshot]\n\nhello"));
        assert!(cold.contains("Agent instructions"));
        assert!(cold.contains("[snapshot]\n\n[history]\n\nhello"));
    }
}
