use crate::subagent_settings::{normalize_settings, SubagentSettings};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SubagentSyncOutcome {
    NoChange,
    PreserveLocal { warning: Option<String> },
    Apply { settings: SubagentSettings, warning: Option<String> },
}

pub fn is_unconfigured(settings: &SubagentSettings) -> bool {
    settings.stack.is_empty()
        && settings.default_delegation.is_none()
        && settings.default_orchestrator.is_none()
        && settings.browser_delegation.is_none()
}

pub fn resolve_subagent_settings_sync(
    local: &SubagentSettings,
    incoming: &SubagentSettings,
    replace_mode: bool,
    keep_local: bool,
) -> Result<SubagentSyncOutcome, String> {
    if keep_local {
        return Ok(SubagentSyncOutcome::PreserveLocal { warning: None });
    }
    if incoming == local {
        return Ok(SubagentSyncOutcome::NoChange);
    }

    if !replace_mode {
        if is_unconfigured(incoming) && !is_unconfigured(local) {
            if incoming.default_access_mode.is_some() && local.default_access_mode.is_none() {
                let mut merged = local.clone();
                merged.default_access_mode = incoming.default_access_mode.clone();
                let normalized = normalize_settings(merged)?;
                return Ok(SubagentSyncOutcome::Apply {
                    settings: normalized,
                    warning: Some(
                        "Preserved local subagentSettings stack/defaults while merging incoming access mode."
                            .into(),
                    ),
                });
            }
            return Ok(SubagentSyncOutcome::PreserveLocal {
                warning: Some(
                    "Preserved local subagentSettings (incoming remote config had an empty stack/defaults)."
                        .into(),
                ),
            });
        }

        if incoming.stack.is_empty() && !local.stack.is_empty() {
            let merged = SubagentSettings {
                stack: local.stack.clone(),
                default_delegation: local.default_delegation.clone(),
                lightweight_delegation: incoming
                    .lightweight_delegation
                    .clone()
                    .or_else(|| local.lightweight_delegation.clone()),
                default_orchestrator: incoming
                    .default_orchestrator
                    .clone()
                    .or_else(|| local.default_orchestrator.clone()),
                browser_delegation: incoming
                    .browser_delegation
                    .clone()
                    .or_else(|| local.browser_delegation.clone()),
                override_policy: incoming.override_policy,
                default_access_mode: incoming
                    .default_access_mode
                    .clone()
                    .or_else(|| local.default_access_mode.clone()),
            };
            let normalized = normalize_settings(merged)?;
            return Ok(SubagentSyncOutcome::Apply {
                settings: normalized,
                warning: Some(
                    "Preserved local subagentSettings stack while merging incoming remote settings."
                        .into(),
                ),
            });
        }
    }

    let normalized = normalize_settings(incoming.clone())?;
    Ok(SubagentSyncOutcome::Apply {
        settings: normalized,
        warning: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::subagent_settings::{DefaultDelegation, OverridePolicy, SubagentStackEntry};

    fn populated_local() -> SubagentSettings {
        SubagentSettings {
            stack: vec![SubagentStackEntry {
                provider: "grok".into(),
                model: "grok-4.7-build-fast".into(),
                effort: Some("low".into()),
                enabled: true,
            }],
            default_delegation: Some(DefaultDelegation {
                provider: "grok".into(),
                model: "grok-4.7-build-fast".into(),
                effort: Some("low".into()),
            }),
            lightweight_delegation: None,
            default_orchestrator: Some(DefaultDelegation {
                provider: "antigravity".into(),
                model: "gemini-3-flash".into(),
                effort: None,
            }),
            browser_delegation: Some(DefaultDelegation {
                provider: "codex".into(),
                model: "gpt-5.4".into(),
                effort: None,
            }),
            override_policy: OverridePolicy::Ask,
            default_access_mode: None,
        }
    }

    #[test]
    fn empty_remote_preserves_populated_local_with_warning() {
        let local = populated_local();
        let incoming = SubagentSettings::default();
        let outcome = resolve_subagent_settings_sync(&local, &incoming, false, false).unwrap();
        match outcome {
            SubagentSyncOutcome::PreserveLocal { warning } => {
                assert!(warning.is_some());
            }
            other => panic!("expected PreserveLocal, got {other:?}"),
        }
    }

    #[test]
    fn empty_remote_with_access_mode_merges_only_access_mode_when_local_missing() {
        let local = populated_local();
        let incoming = SubagentSettings {
            default_access_mode: Some("acceptEdits".into()),
            ..SubagentSettings::default()
        };
        let outcome = resolve_subagent_settings_sync(&local, &incoming, false, false).unwrap();
        match outcome {
            SubagentSyncOutcome::Apply { settings, warning } => {
                assert!(warning.is_some());
                assert_eq!(settings.stack, local.stack);
                assert_eq!(settings.default_delegation, local.default_delegation);
                assert_eq!(settings.default_orchestrator, local.default_orchestrator);
                assert_eq!(settings.browser_delegation, local.browser_delegation);
                assert_eq!(settings.override_policy, local.override_policy);
                assert_eq!(settings.default_access_mode.as_deref(), Some("acceptEdits"));
            }
            other => panic!("expected Apply, got {other:?}"),
        }
    }

    #[test]
    fn populated_remote_applies_over_empty_local() {
        let local = SubagentSettings::default();
        let incoming = populated_local();
        let outcome = resolve_subagent_settings_sync(&local, &incoming, false, false).unwrap();
        match outcome {
            SubagentSyncOutcome::Apply { settings, warning } => {
                assert!(warning.is_none());
                assert_eq!(settings, incoming);
            }
            other => panic!("expected Apply, got {other:?}"),
        }
    }

    #[test]
    fn keep_local_true_preserves_without_warning() {
        let local = populated_local();
        let incoming = SubagentSettings::default();
        let outcome = resolve_subagent_settings_sync(&local, &incoming, true, true).unwrap();
        assert_eq!(outcome, SubagentSyncOutcome::PreserveLocal { warning: None });
    }

    #[test]
    fn replace_mode_true_applies_empty_incoming_over_populated_local() {
        let local = populated_local();
        let incoming = SubagentSettings::default();
        let outcome = resolve_subagent_settings_sync(&local, &incoming, true, false).unwrap();
        match outcome {
            SubagentSyncOutcome::Apply { settings, warning } => {
                assert!(warning.is_none());
                assert_eq!(settings, incoming);
            }
            other => panic!("expected Apply, got {other:?}"),
        }
    }

    #[test]
    fn partial_remote_with_empty_stack_preserves_local_stack_and_defaults() {
        let local = populated_local();
        let incoming = SubagentSettings {
            stack: Vec::new(),
            default_delegation: None,
            lightweight_delegation: None,
            default_orchestrator: Some(DefaultDelegation {
                provider: "claude".into(),
                model: "claude-sonnet-4-6".into(),
                effort: None,
            }),
            browser_delegation: None,
            override_policy: OverridePolicy::Strict,
            default_access_mode: Some("readOnly".into()),
        };
        let outcome = resolve_subagent_settings_sync(&local, &incoming, false, false).unwrap();
        match outcome {
            SubagentSyncOutcome::Apply { settings, warning } => {
                assert!(warning.is_some());
                assert_eq!(settings.stack, local.stack);
                assert_eq!(settings.default_delegation, local.default_delegation);
                assert_eq!(settings.default_orchestrator, incoming.default_orchestrator);
                assert_eq!(settings.browser_delegation, local.browser_delegation);
                assert_eq!(settings.override_policy, OverridePolicy::Strict);
                assert_eq!(settings.default_access_mode.as_deref(), Some("readOnly"));
            }
            other => panic!("expected Apply, got {other:?}"),
        }
    }

    #[test]
    fn identical_settings_returns_no_change() {
        let local = populated_local();
        let outcome = resolve_subagent_settings_sync(&local, &local, false, false).unwrap();
        assert_eq!(outcome, SubagentSyncOutcome::NoChange);
    }
}
