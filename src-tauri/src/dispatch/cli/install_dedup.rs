//! Antigravity `GEMINI.md` duplicate dispatch-rule stripping helper & tests.

use super::{strip_managed_marker_blocks, write_if_changed};

pub(super) fn strip_managed_rule_block_from_file(path: &std::path::Path) {
    const START_MARKER: &str = "<!-- kite-dispatch:start -->";
    const END_MARKER: &str = "<!-- kite-dispatch:end -->";
    if !path.is_file() {
        return;
    }
    let Ok(existing) = std::fs::read_to_string(path) else {
        return;
    };
    if !existing.contains(START_MARKER) && !existing.contains(END_MARKER) {
        return;
    }
    let cleaned = strip_managed_marker_blocks(&existing, START_MARKER, END_MARKER);
    let updated = if cleaned.trim().is_empty() {
        String::new()
    } else {
        format!("{}\n", cleaned.trim_end())
    };
    write_if_changed(path, &updated);
}

#[cfg(test)]
mod tests {
    use super::super::install_dispatch_integrations_at;

    #[test]
    fn install_dispatch_integrations_deduplicates_gemini_md_and_preserves_user_content() {
        let home = std::env::temp_dir().join(format!(
            "kite-dispatch-gemini-dedup-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::remove_dir_all(&home);
        let gemini_dir = home.join(".gemini");
        std::fs::create_dir_all(&gemini_dir).unwrap();
        let gemini_md = gemini_dir.join("GEMINI.md");
        std::fs::write(
            &gemini_md,
            "# My Custom Rules\n\nKeep this section.\n\n<!-- kite-dispatch:start -->\nold duplicate block\n<!-- kite-dispatch:end -->\n\n## Tail Note\nStay intact.\n",
        )
        .unwrap();

        install_dispatch_integrations_at(
            &home,
            "<!-- kite-dispatch:start -->\ncanonical plugin rules\n<!-- kite-dispatch:end -->",
        );

        let plugin_rules = std::fs::read_to_string(
            gemini_dir
                .join("config")
                .join("plugins")
                .join("kite-dispatch")
                .join("rules")
                .join("AGENTS.md"),
        )
        .unwrap();
        assert!(plugin_rules.contains("canonical plugin rules"));

        let cleaned_gemini_md = std::fs::read_to_string(&gemini_md).unwrap();
        assert!(cleaned_gemini_md.contains("# My Custom Rules"));
        assert!(cleaned_gemini_md.contains("Keep this section."));
        assert!(cleaned_gemini_md.contains("## Tail Note"));
        assert!(cleaned_gemini_md.contains("Stay intact."));
        assert!(!cleaned_gemini_md.contains("kite-dispatch:start"));
        assert!(!cleaned_gemini_md.contains("kite-dispatch:end"));
        assert!(!cleaned_gemini_md.contains("old duplicate block"));

        let _ = std::fs::remove_dir_all(&home);
    }
}
