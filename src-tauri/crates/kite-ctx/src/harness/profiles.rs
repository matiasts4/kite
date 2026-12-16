//! Coordinated harness + `kite-ctx` economy profile presets (`Economic`, `Balanced`, `DeepAudit`).

use crate::economy_config::{ConfigScope, EconomyConfigStore};
use crate::error::Result;
use crate::harness::types::{HarnessOptions, HarnessProfile, ProfileApplyReport};

/// Return the canonical `ctx_economy_config` key-value preset for a [`HarnessProfile`].
pub fn economy_preset_entries(profile: HarnessProfile) -> &'static [(&'static str, &'static str)] {
    match profile {
        HarnessProfile::Economic => &[
            ("enabled", "true"),
            ("shadow", "false"),
            ("loop_guard", "on"),
            ("loop_guard_level", "aggressive"),
            ("loop_guard_nudges", "1"),
            ("env_facts", "envfacts"),
            ("env_facts_max_facts", "3"),
            ("env_facts_max_tokens", "120"),
            ("tool_prune", "auto"),
            ("fold_mode", "auto"),
            ("output_steering", "true"),
            ("verbosity_level", "1"),
            ("effort_routing", "true"),
            ("reasoning_drop", "true"),
            ("image_rescale", "true"),
            ("image_rescale_max_dim", "1024"),
        ],
        HarnessProfile::Balanced => &[
            ("enabled", "true"),
            ("shadow", "false"),
            ("loop_guard", "on"),
            ("loop_guard_level", "default"),
            ("loop_guard_nudges", "1"),
            ("env_facts", "envfacts"),
            ("env_facts_max_facts", "4"),
            ("env_facts_max_tokens", "150"),
            ("tool_prune", "auto"),
            ("fold_mode", "auto"),
            ("output_steering", "true"),
            ("verbosity_level", "2"),
            ("effort_routing", "true"),
            ("reasoning_drop", "true"),
            ("image_rescale", "true"),
            ("image_rescale_max_dim", "1280"),
        ],
        HarnessProfile::DeepAudit => &[
            ("enabled", "true"),
            ("shadow", "false"),
            ("loop_guard", "on"),
            ("loop_guard_level", "conservative"),
            ("loop_guard_nudges", "2"),
            ("env_facts", "on"),
            ("env_facts_max_facts", "6"),
            ("env_facts_max_tokens", "240"),
            ("tool_prune", "propose"),
            ("fold_mode", "off"),
            ("output_steering", "true"),
            ("verbosity_level", "3"),
            ("effort_routing", "false"),
            ("reasoning_drop", "false"),
            ("image_rescale", "false"),
            ("image_rescale_max_dim", "1600"),
        ],
    }
}

/// Apply a coordinated [`HarnessProfile`] to `ctx_economy_config` (globally or scoped to `repo_key`)
/// and return both the resolved [`crate::economy_config::EconomyConfig`] and aligned [`HarnessOptions`].
pub fn apply_harness_profile(
    engine: &crate::ContextEngine,
    profile: HarnessProfile,
    repo_key: Option<&str>,
) -> Result<ProfileApplyReport> {
    let normalized_repo = repo_key
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let scope = match normalized_repo {
        Some(rk) => ConfigScope::Repo(rk.to_string()),
        None => ConfigScope::Global,
    };

    let cfg_store = EconomyConfigStore::new(engine.store().clone());
    let entries = economy_preset_entries(profile);
    let mut updated_keys = Vec::with_capacity(entries.len());

    for &(key, val) in entries {
        cfg_store.set_key(&scope, key, val)?;
        updated_keys.push((key.to_string(), val.to_string()));
    }

    let resolved_config = cfg_store.resolve(normalized_repo, None)?;
    let recommended_options = HarnessOptions {
        profile,
        include_permission_guardrails: matches!(profile, HarnessProfile::DeepAudit),
        ..HarnessOptions::default()
    };

    Ok(ProfileApplyReport {
        profile,
        scope: scope.scope_key().to_string(),
        updated_keys,
        resolved_config,
        recommended_options,
    })
}
