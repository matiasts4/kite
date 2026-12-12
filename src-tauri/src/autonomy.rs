//! Unified effective-autonomy resolver, per-workspace routine local commit/merge
//! opt-in policies, protected-branch helpers, and per-gate approval diagnostics.
//!
//! Resolution order (strictly enforced across chat pipeline, agent tool policy,
//! subagent spawn, agent mind writes, and routine settlement):
//! 1. Hard vetoes (never bypassed): ESTOP, explicit tool `deny`, `Protected Shell`
//!    (`TitleBar.tsx`), dangerous commands / sensitive paths (per S3/S6), and
//!    protected branches (`main` / `master`) for autonomous commits/merges.
//! 2. Explicit routine `permissionMode`.
//! 3. Explicit user-selected thread mode (`modeSource == "user"`).
//! 4. Parent thread mode for subagents (up to 3 hops).
//! 5. Agent profile `defaultMode`.
//! 6. Global `defaultAccessMode` (defaults to `"fullAccess"`).
//! 7. Provider capability clamp (reported explicitly, never silent).

use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::chat::turn_pipeline::coalescer::effective_permission_mode;
use crate::persist::{app_state_get, app_state_set_checked};
use crate::subagent_settings::{normalize_access_mode, DEFAULT_GLOBAL_ACCESS_MODE};

pub const WORKSPACE_AUTONOMY_POLICIES_KEY: &str = "autonomy_workspace_policies";

/// Canonical check for protected Git branches that autonomous agents/routines
/// must never commit to or merge into without explicit human override.
pub fn is_protected_git_branch(raw: &str) -> bool {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix("refs/heads/")
        .or_else(|| trimmed.strip_prefix("refs/remotes/origin/"))
        .unwrap_or(trimmed);
    matches!(
        stripped.to_ascii_lowercase().as_str(),
        "main" | "master"
    )
}

/// Normalizes a raw access/permission mode string to one of the canonical values
/// (`"fullAccess"`, `"acceptEdits"`, `"readOnly"`, `"supervised"`).
pub fn canonical_autonomy_mode(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(norm) = normalize_access_mode(trimmed) {
        return Some(norm);
    }
    match trimmed.to_ascii_lowercase().as_str() {
        "supervised" | "default" | "ask" => Some("supervised"),
        "dontask" => Some("fullAccess"),
        _ => None,
    }
}

/// Deciding layer for an autonomy resolution or approval prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutonomyDecisionLayer {
    HardVetoEstop,
    HardVetoToolDeny,
    HardVetoProtectedShell,
    HardVetoSensitivePath,
    HardVetoDangerousCommand,
    HardVetoProtectedBranch,
    RoutinePolicy,
    WorkspacePolicy,
    ThreadExplicitMode,
    ParentThreadMode,
    AgentDefaultMode,
    GlobalDefaultMode,
    ProviderClamp,
    AgentToolPolicyAsk,
    MindWriteReview,
}

impl AutonomyDecisionLayer {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::HardVetoEstop => "hard_veto_estop",
            Self::HardVetoToolDeny => "hard_veto_tool_deny",
            Self::HardVetoProtectedShell => "hard_veto_protected_shell",
            Self::HardVetoSensitivePath => "hard_veto_sensitive_path",
            Self::HardVetoDangerousCommand => "hard_veto_dangerous_command",
            Self::HardVetoProtectedBranch => "hard_veto_protected_branch",
            Self::RoutinePolicy => "routine_policy",
            Self::WorkspacePolicy => "workspace_policy",
            Self::ThreadExplicitMode => "thread_explicit_mode",
            Self::ParentThreadMode => "parent_thread_mode",
            Self::AgentDefaultMode => "agent_default_mode",
            Self::GlobalDefaultMode => "global_default_mode",
            Self::ProviderClamp => "provider_clamp",
            Self::AgentToolPolicyAsk => "agent_tool_policy_ask",
            Self::MindWriteReview => "mind_write_review",
        }
    }

    pub fn display_label(self) -> &'static str {
        match self {
            Self::HardVetoEstop => "hard veto: ESTOP",
            Self::HardVetoToolDeny => "hard veto: tool deny",
            Self::HardVetoProtectedShell => "hard veto: protected shell",
            Self::HardVetoSensitivePath => "hard veto: sensitive path",
            Self::HardVetoDangerousCommand => "hard veto: dangerous command",
            Self::HardVetoProtectedBranch => "hard veto: protected branch",
            Self::RoutinePolicy => "routine policy",
            Self::WorkspacePolicy => "workspace policy",
            Self::ThreadExplicitMode => "thread mode",
            Self::ParentThreadMode => "parent thread mode",
            Self::AgentDefaultMode => "agent mode",
            Self::GlobalDefaultMode => "global access mode",
            Self::ProviderClamp => "provider clamp",
            Self::AgentToolPolicyAsk => "agent tool policy: ask",
            Self::MindWriteReview => "mind write review",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutonomyOutcome {
    Allow,
    Ask,
    Deny,
}

impl AutonomyOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Ask => "ask",
            Self::Deny => "deny",
        }
    }
}

/// The action being evaluated by `resolve_effective_autonomy`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AutonomyAction {
    /// Generic tool or turn execution (used to resolve effective mode and provider clamping).
    GeneralTool,
    /// Agent tool family (`git`, `terminal`, `browser`, `subagents`, etc.) policy check.
    AgentToolFamily {
        family: String,
        policy: String,
    },
    /// Agent mind write (`memory`, `user`, `soul`, `skill`).
    MindWrite {
        target_kind: String,
        memory_write_approval: bool,
        sanitized_clean: bool,
    },
    /// Routine local commit / worktree merge gate.
    RoutineLocalCommitMerge {
        branch: Option<String>,
        commit_policy: String,
    },
    /// Shell or file command subject to sensitive-guard classification.
    CommandExecution {
        is_dangerous: bool,
        touches_protected_shell: bool,
        touches_sensitive_path: bool,
        risky_commands_approved: bool,
    },
}

/// Complete inputs for deterministic autonomy resolution.
#[derive(Debug, Clone, Default)]
pub struct AutonomyContext<'a> {
    pub estop_active: bool,
    pub provider: Option<&'a str>,
    pub routine_mode: Option<&'a str>,
    pub thread_mode: Option<&'a str>,
    /// `"user"` when explicitly selected by the user; `"inherited"` or `None` when inherited.
    pub thread_mode_source: Option<&'a str>,
    pub parent_thread_mode: Option<&'a str>,
    pub agent_default_mode: Option<&'a str>,
    pub global_default_mode: Option<&'a str>,
    /// Explicit per-workspace opt-in (`false` by default for every workspace).
    pub workspace_routine_auto_commit: bool,
}

/// Deterministic output explaining BOTH the effective mode and WHY an action
/// was allowed, asked, or denied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutonomyResolution {
    pub requested_mode: String,
    pub effective_mode: String,
    pub mode_layer: AutonomyDecisionLayer,
    pub provider_clamped: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_clamp_notice: Option<String>,
    pub outcome: AutonomyOutcome,
    pub deciding_layer: AutonomyDecisionLayer,
    pub deciding_label: String,
    pub reason: String,
}

/// Resolves effective autonomy mode and action decision in one canonical place.
pub fn resolve_effective_autonomy(
    ctx: &AutonomyContext<'_>,
    action: &AutonomyAction,
) -> AutonomyResolution {
    // Step 1: Resolve requested mode by strict priority order (layers 2..6).
    let (requested_mode, mode_layer) = resolve_requested_mode(ctx);

    // Step 2: Apply provider capability clamp (layer 7), reporting clamp explicitly.
    let (effective_mode, provider_clamped, provider_clamp_notice) =
        apply_provider_clamp(ctx.provider, requested_mode);

    // Step 3: Hard vetoes (layer 1) — NEVER bypass, regardless of mode.
    if ctx.estop_active {
        return build_resolution(
            requested_mode,
            &effective_mode,
            mode_layer,
            provider_clamped,
            provider_clamp_notice,
            AutonomyOutcome::Deny,
            AutonomyDecisionLayer::HardVetoEstop,
            "Emergency stop (ESTOP) is active; autonomous actions are paused.".to_string(),
        );
    }

    match action {
        AutonomyAction::AgentToolFamily { family, policy } => {
            let norm_policy = policy.trim().to_ascii_lowercase();
            if norm_policy == "deny" {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Deny,
                    AutonomyDecisionLayer::HardVetoToolDeny,
                    format!(
                        "Policy denied: tool family '{family}' is explicitly set to 'deny' for this agent."
                    ),
                );
            }
            if norm_policy == "ask" {
                if effective_mode == "fullAccess" {
                    return build_resolution(
                        requested_mode,
                        &effective_mode,
                        mode_layer,
                        provider_clamped,
                        provider_clamp_notice,
                        AutonomyOutcome::Allow,
                        mode_layer,
                        format!(
                            "Tool family '{family}' ('ask') auto-allowed under effective fullAccess."
                        ),
                    );
                }
                let (layer, reason) = if provider_clamped && requested_mode == "fullAccess" {
                    (
                        AutonomyDecisionLayer::ProviderClamp,
                        provider_clamp_notice.clone().unwrap_or_else(|| {
                            format!(
                                "Provider clamped fullAccess to '{effective_mode}'; tool family '{family}' requires confirmation."
                            )
                        }),
                    )
                } else {
                    (
                        AutonomyDecisionLayer::AgentToolPolicyAsk,
                        format!(
                            "Tool family '{family}' is set to 'ask' (effective mode: '{effective_mode}')."
                        ),
                    )
                };
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    layer,
                    reason,
                );
            }
            build_resolution(
                requested_mode,
                &effective_mode,
                mode_layer,
                provider_clamped,
                provider_clamp_notice,
                AutonomyOutcome::Allow,
                mode_layer,
                format!("Tool family '{family}' is allowed."),
            )
        }
        AutonomyAction::CommandExecution {
            is_dangerous,
            touches_protected_shell,
            touches_sensitive_path,
            risky_commands_approved,
        } => {
            if *touches_protected_shell {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    AutonomyDecisionLayer::HardVetoProtectedShell,
                    "Protected Shell zone (TitleBar.tsx) always requires explicit approval."
                        .to_string(),
                );
            }
            let allow_risky = *risky_commands_approved
                && effective_mode == "fullAccess"
                && ctx.routine_mode.is_none();
            if *is_dangerous && !allow_risky {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    AutonomyDecisionLayer::HardVetoDangerousCommand,
                    "Hard veto: dangerous command requires explicit approval.".to_string(),
                );
            }
            if *touches_sensitive_path && !allow_risky {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    AutonomyDecisionLayer::HardVetoSensitivePath,
                    "Hard veto: sensitive path (.env* / .kite/**) requires explicit approval."
                        .to_string(),
                );
            }
            if effective_mode == "fullAccess" {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Allow,
                    mode_layer,
                    "Allowed under effective fullAccess.".to_string(),
                );
            }
            let (layer, reason) = if provider_clamped && requested_mode == "fullAccess" {
                (
                    AutonomyDecisionLayer::ProviderClamp,
                    provider_clamp_notice.clone().unwrap_or_else(|| {
                        format!(
                            "Provider clamped fullAccess to '{effective_mode}'; confirmation required."
                        )
                    }),
                )
            } else {
                (
                    mode_layer,
                    format!(
                        "Effective access mode is '{effective_mode}' ({}); confirmation required.",
                        mode_layer.display_label()
                    ),
                )
            };
            build_resolution(
                requested_mode,
                &effective_mode,
                mode_layer,
                provider_clamped,
                provider_clamp_notice,
                AutonomyOutcome::Ask,
                layer,
                reason,
            )
        }
        AutonomyAction::MindWrite {
            target_kind,
            memory_write_approval,
            sanitized_clean,
        } => {
            let kind = target_kind.trim().to_ascii_lowercase();
            if matches!(kind.as_str(), "soul" | "skill" | "skills") {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    AutonomyDecisionLayer::MindWriteReview,
                    "SOUL and skill edits stay in the review queue before applying.".to_string(),
                );
            }
            if !*sanitized_clean {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    AutonomyDecisionLayer::HardVetoSensitivePath,
                    "Mind write failed memory hygiene sanitization and requires review."
                        .to_string(),
                );
            }
            if effective_mode == "fullAccess" {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Allow,
                    mode_layer,
                    format!(
                        "Auto-applied low-risk '{kind}' note under fullAccess (undo & audit recorded)."
                    ),
                );
            }
            if *memory_write_approval {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    AutonomyDecisionLayer::MindWriteReview,
                    format!(
                        "memoryWriteApproval is enabled for this agent (effective mode: '{effective_mode}')."
                    ),
                );
            }
            build_resolution(
                requested_mode,
                &effective_mode,
                mode_layer,
                provider_clamped,
                provider_clamp_notice,
                AutonomyOutcome::Allow,
                mode_layer,
                format!("Allowed '{kind}' mind write."),
            )
        }
        AutonomyAction::RoutineLocalCommitMerge {
            branch,
            commit_policy,
        } => {
            match branch.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                None => {
                    return build_resolution(
                        requested_mode,
                        &effective_mode,
                        mode_layer,
                        provider_clamped,
                        provider_clamp_notice,
                        AutonomyOutcome::Ask,
                        AutonomyDecisionLayer::HardVetoProtectedBranch,
                        "Detached HEAD or unknown branch requires confirmation before autonomous local commit or merge."
                            .to_string(),
                    );
                }
                Some(br) if is_protected_git_branch(br) => {
                    return build_resolution(
                        requested_mode,
                        &effective_mode,
                        mode_layer,
                        provider_clamped,
                        provider_clamp_notice,
                        AutonomyOutcome::Ask,
                        AutonomyDecisionLayer::HardVetoProtectedBranch,
                        format!(
                            "Protected branch '{br}' always requires confirmation before local commit or merge."
                        ),
                    );
                }
                Some(_) => {}
            }
            if commit_policy.trim() != "local_only_guarded" {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    AutonomyDecisionLayer::RoutinePolicy,
                    format!(
                        "Routine commit policy is '{}' (requires confirmation).",
                        commit_policy.trim()
                    ),
                );
            }
            if !ctx.workspace_routine_auto_commit {
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    AutonomyDecisionLayer::WorkspacePolicy,
                    "Workspace policy: automatic routine local commit/merge is disabled for this workspace."
                        .to_string(),
                );
            }
            if effective_mode != "fullAccess" {
                let (layer, reason) = if provider_clamped && requested_mode == "fullAccess" {
                    (
                        AutonomyDecisionLayer::ProviderClamp,
                        provider_clamp_notice.clone().unwrap_or_else(|| {
                            format!(
                                "Provider clamped fullAccess to '{effective_mode}'; confirmation required."
                            )
                        }),
                    )
                } else {
                    (
                        mode_layer,
                        format!(
                            "Effective mode '{effective_mode}' requires confirmation before local commit/merge."
                        ),
                    )
                };
                return build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    layer,
                    reason,
                );
            }
            build_resolution(
                requested_mode,
                &effective_mode,
                mode_layer,
                provider_clamped,
                provider_clamp_notice,
                AutonomyOutcome::Allow,
                AutonomyDecisionLayer::WorkspacePolicy,
                "Allowed: workspace opted in to automatic local commit/merge under fullAccess on feature branch."
                    .to_string(),
            )
        }
        AutonomyAction::GeneralTool => {
            if effective_mode == "fullAccess" {
                build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Allow,
                    mode_layer,
                    "Allowed under effective fullAccess.".to_string(),
                )
            } else {
                let (layer, reason) = if provider_clamped && requested_mode == "fullAccess" {
                    (
                        AutonomyDecisionLayer::ProviderClamp,
                        provider_clamp_notice.clone().unwrap_or_else(|| {
                            format!(
                                "Provider clamped fullAccess to '{effective_mode}'; confirmation required."
                            )
                        }),
                    )
                } else {
                    (
                        mode_layer,
                        format!(
                            "Effective access mode is '{effective_mode}' ({}).",
                            mode_layer.display_label()
                        ),
                    )
                };
                build_resolution(
                    requested_mode,
                    &effective_mode,
                    mode_layer,
                    provider_clamped,
                    provider_clamp_notice,
                    AutonomyOutcome::Ask,
                    layer,
                    reason,
                )
            }
        }
    }
}

fn resolve_requested_mode(ctx: &AutonomyContext<'_>) -> (&'static str, AutonomyDecisionLayer) {
    // Layer 2: Explicit routine permissionMode
    if let Some(rm) = ctx.routine_mode.and_then(canonical_autonomy_mode) {
        return (rm, AutonomyDecisionLayer::RoutinePolicy);
    }

    // Layer 3: Explicit user-selected thread mode (`modeSource == "user"`),
    // or standalone/non-agent thread (`agent_default_mode.is_none()`) carrying a concrete
    // mode (`readOnly`, `acceptEdits`, `fullAccess`) so standalone/child threads never
    // silently escalate above their own mode via parent or global defaults.
    // Agent-backed threads with `modeSource != "user"` skip Layer 3 and follow their live
    // agent `defaultMode` (Finding 2).
    let thread_source_norm = ctx.thread_mode_source.map(str::trim);
    let thread_is_user_explicit =
        thread_source_norm.is_some_and(|s| s.eq_ignore_ascii_case("user"));
    let thread_is_standalone_concrete = ctx.agent_default_mode.is_none()
        && ctx
            .thread_mode
            .and_then(canonical_autonomy_mode)
            .is_some_and(|m| matches!(m, "readOnly" | "acceptEdits" | "fullAccess"));
    if thread_is_user_explicit || thread_is_standalone_concrete {
        if let Some(tm) = ctx.thread_mode.and_then(canonical_autonomy_mode) {
            return (tm, AutonomyDecisionLayer::ThreadExplicitMode);
        }
    }

    // Layer 4: Parent thread mode for subagents (resolved up to 3 hops by caller)
    if let Some(pm) = ctx.parent_thread_mode.and_then(canonical_autonomy_mode) {
        return (pm, AutonomyDecisionLayer::ParentThreadMode);
    }

    // Layer 5: Live agent profile defaultMode
    if let Some(am) = ctx.agent_default_mode.and_then(canonical_autonomy_mode) {
        return (am, AutonomyDecisionLayer::AgentDefaultMode);
    }

    // Layer 6: Global defaultAccessMode (fallback "fullAccess")
    let global = ctx
        .global_default_mode
        .and_then(canonical_autonomy_mode)
        .unwrap_or(DEFAULT_GLOBAL_ACCESS_MODE);
    (global, AutonomyDecisionLayer::GlobalDefaultMode)
}

fn apply_provider_clamp(
    provider: Option<&str>,
    requested_mode: &'static str,
) -> (String, bool, Option<String>) {
    let Some(prov) = provider.map(str::trim).filter(|s| !s.is_empty()) else {
        return (requested_mode.to_string(), false, None);
    };
    // `readOnly` is already stricter than supervised; never treat it as a provider clamp.
    if requested_mode == "readOnly" {
        return ("readOnly".to_string(), false, None);
    }
    let eff = effective_permission_mode(prov, requested_mode);
    let eff_str = eff.effective.as_str().to_string();
    if eff.clamped {
        let notice = format!(
            "Provider '{prov}' does not support '{requested_mode}'; clamped to '{eff_str}'."
        );
        (eff_str, true, Some(notice))
    } else {
        (eff_str, false, None)
    }
}

#[allow(clippy::too_many_arguments)]
fn build_resolution(
    requested_mode: &str,
    effective_mode: &str,
    mode_layer: AutonomyDecisionLayer,
    provider_clamped: bool,
    provider_clamp_notice: Option<String>,
    outcome: AutonomyOutcome,
    deciding_layer: AutonomyDecisionLayer,
    reason: String,
) -> AutonomyResolution {
    AutonomyResolution {
        requested_mode: requested_mode.to_string(),
        effective_mode: effective_mode.to_string(),
        mode_layer,
        provider_clamped,
        provider_clamp_notice,
        outcome,
        deciding_layer,
        deciding_label: deciding_layer.display_label().to_string(),
        reason,
    }
}

// ---------------------------------------------------------------------------
// Per-workspace routine auto-local commit/merge policy (host-local SQLite)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceAutonomyPolicy {
    #[serde(default)]
    pub allow_routine_auto_local_commit_merge: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceAutonomyPolicyStore {
    #[serde(default)]
    pub workspaces: BTreeMap<String, WorkspaceAutonomyPolicy>,
}

pub fn parse_workspace_autonomy_policies_json(raw: &str) -> WorkspaceAutonomyPolicyStore {
    serde_json::from_str::<WorkspaceAutonomyPolicyStore>(raw).unwrap_or_default()
}

pub fn load_workspace_autonomy_policies() -> WorkspaceAutonomyPolicyStore {
    if cfg!(test) || !crate::persist::stores_initialized() {
        return WorkspaceAutonomyPolicyStore::default();
    }
    app_state_get(WORKSPACE_AUTONOMY_POLICIES_KEY)
        .map(|raw| parse_workspace_autonomy_policies_json(&raw))
        .unwrap_or_default()
}

pub fn save_workspace_autonomy_policies(
    store: &WorkspaceAutonomyPolicyStore,
) -> Result<WorkspaceAutonomyPolicyStore, String> {
    let mut cleaned = WorkspaceAutonomyPolicyStore::default();
    for (ws_id, policy) in &store.workspaces {
        let trimmed = ws_id.trim();
        if !trimmed.is_empty() && policy.allow_routine_auto_local_commit_merge {
            cleaned.workspaces.insert(
                trimmed.to_string(),
                WorkspaceAutonomyPolicy {
                    allow_routine_auto_local_commit_merge: true,
                },
            );
        }
    }
    let encoded = serde_json::to_string(&cleaned)
        .map_err(|e| format!("Failed to serialize workspace autonomy policies: {e}"))?;
    app_state_set_checked(WORKSPACE_AUTONOMY_POLICIES_KEY, &encoded)
        .map_err(|e| format!("Failed to save workspace autonomy policies: {e}"))?;
    Ok(cleaned)
}

/// Returns `true` ONLY when `workspace_id` explicitly opted in to automatic
/// routine local commit/merge on non-protected branches. Safe default: `false`.
pub fn is_workspace_routine_auto_commit_enabled(workspace_id: Option<&str>) -> bool {
    let Some(ws_id) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let store = load_workspace_autonomy_policies();
    store
        .workspaces
        .get(ws_id)
        .is_some_and(|p| p.allow_routine_auto_local_commit_merge)
}

pub fn is_workspace_routine_auto_commit_enabled_in_store(
    store: &WorkspaceAutonomyPolicyStore,
    workspace_id: Option<&str>,
) -> bool {
    let Some(ws_id) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    store
        .workspaces
        .get(ws_id)
        .is_some_and(|p| p.allow_routine_auto_local_commit_merge)
}

#[tauri::command]
pub fn get_workspace_autonomy_policies() -> WorkspaceAutonomyPolicyStore {
    load_workspace_autonomy_policies()
}

#[tauri::command]
pub fn set_workspace_routine_auto_commit(
    workspace_id: String,
    enabled: bool,
) -> Result<WorkspaceAutonomyPolicyStore, String> {
    let trimmed = workspace_id.trim();
    if trimmed.is_empty() {
        return Err("workspaceId cannot be empty.".to_string());
    }
    let mut store = load_workspace_autonomy_policies();
    if enabled {
        store.workspaces.insert(
            trimmed.to_string(),
            WorkspaceAutonomyPolicy {
                allow_routine_auto_local_commit_merge: true,
            },
        );
    } else {
        store.workspaces.remove(trimmed);
    }
    save_workspace_autonomy_policies(&store)
}

// ---------------------------------------------------------------------------
// Per-gate approval diagnostics counters
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutonomyGateDiagnostics {
    pub asks_by_layer: BTreeMap<String, u64>,
    pub denies_by_layer: BTreeMap<String, u64>,
    pub allows_by_layer: BTreeMap<String, u64>,
    pub provider_clamps_by_provider: BTreeMap<String, u64>,
}

fn diagnostics_store() -> &'static Mutex<AutonomyGateDiagnostics> {
    static STORE: OnceLock<Mutex<AutonomyGateDiagnostics>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(AutonomyGateDiagnostics::default()))
}

pub fn record_autonomy_gate_event(
    resolution: &AutonomyResolution,
    provider: Option<&str>,
) {
    let Ok(mut guard) = diagnostics_store().lock() else {
        return;
    };
    let key = resolution.deciding_layer.as_str().to_string();
    match resolution.outcome {
        AutonomyOutcome::Ask => {
            *guard.asks_by_layer.entry(key).or_insert(0) += 1;
        }
        AutonomyOutcome::Deny => {
            *guard.denies_by_layer.entry(key).or_insert(0) += 1;
        }
        AutonomyOutcome::Allow => {
            *guard.allows_by_layer.entry(key).or_insert(0) += 1;
        }
    }
    if resolution.provider_clamped {
        let prov = provider
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("unknown")
            .to_ascii_lowercase();
        *guard.provider_clamps_by_provider.entry(prov).or_insert(0) += 1;
    }
}

pub fn snapshot_autonomy_gate_diagnostics() -> AutonomyGateDiagnostics {
    diagnostics_store()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

#[cfg(test)]
pub fn reset_autonomy_gate_diagnostics_for_test() {
    if let Ok(mut g) = diagnostics_store().lock() {
        *g = AutonomyGateDiagnostics::default();
    }
}

#[tauri::command]
pub fn get_autonomy_gate_diagnostics() -> Value {
    json!(snapshot_autonomy_gate_diagnostics())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hard_vetoes_never_bypass_under_full_access() {
        let ctx = AutonomyContext {
            estop_active: true,
            agent_default_mode: Some("fullAccess"),
            global_default_mode: Some("fullAccess"),
            ..Default::default()
        };
        let res = resolve_effective_autonomy(&ctx, &AutonomyAction::GeneralTool);
        assert_eq!(res.outcome, AutonomyOutcome::Deny);
        assert_eq!(res.deciding_layer, AutonomyDecisionLayer::HardVetoEstop);

        let normal_ctx = AutonomyContext {
            agent_default_mode: Some("fullAccess"),
            global_default_mode: Some("fullAccess"),
            workspace_routine_auto_commit: true,
            ..Default::default()
        };

        // Explicit tool deny
        let deny_res = resolve_effective_autonomy(
            &normal_ctx,
            &AutonomyAction::AgentToolFamily {
                family: "browser".to_string(),
                policy: "deny".to_string(),
            },
        );
        assert_eq!(deny_res.outcome, AutonomyOutcome::Deny);
        assert_eq!(deny_res.deciding_layer, AutonomyDecisionLayer::HardVetoToolDeny);

        // Protected shell (TitleBar.tsx) never bypasses even if riskyCommandsApproved is true
        let shell_res = resolve_effective_autonomy(
            &normal_ctx,
            &AutonomyAction::CommandExecution {
                is_dangerous: false,
                touches_protected_shell: true,
                touches_sensitive_path: true,
                risky_commands_approved: true,
            },
        );
        assert_eq!(shell_res.outcome, AutonomyOutcome::Ask);
        assert_eq!(
            shell_res.deciding_layer,
            AutonomyDecisionLayer::HardVetoProtectedShell
        );

        // Protected branch (main / master) never auto-commits even when workspace opted in
        for branch in ["main", "master", "refs/heads/main", "MAIN"] {
            let br_res = resolve_effective_autonomy(
                &normal_ctx,
                &AutonomyAction::RoutineLocalCommitMerge {
                    branch: Some(branch.to_string()),
                    commit_policy: "local_only_guarded".to_string(),
                },
            );
            assert_eq!(br_res.outcome, AutonomyOutcome::Ask);
            assert_eq!(
                br_res.deciding_layer,
                AutonomyDecisionLayer::HardVetoProtectedBranch
            );
        }
    }

    #[test]
    fn full_access_resolves_ask_tool_family_to_allow_matching_prompt_contract() {
        let ctx = AutonomyContext {
            provider: Some("antigravity"),
            agent_default_mode: Some("fullAccess"),
            ..Default::default()
        };
        let res = resolve_effective_autonomy(
            &ctx,
            &AutonomyAction::AgentToolFamily {
                family: "terminal".to_string(),
                policy: "ask".to_string(),
            },
        );
        assert_eq!(res.outcome, AutonomyOutcome::Allow);
        assert_eq!(res.effective_mode, "fullAccess");
    }

    #[test]
    fn inherited_stale_thread_mode_follows_live_agent_mode_while_user_explicit_wins() {
        // Stale inherited thread saved as acceptEdits must follow live agent fullAccess
        let inherited = AutonomyContext {
            thread_mode: Some("acceptEdits"),
            thread_mode_source: Some("inherited"),
            agent_default_mode: Some("fullAccess"),
            ..Default::default()
        };
        let res = resolve_effective_autonomy(&inherited, &AutonomyAction::GeneralTool);
        assert_eq!(res.effective_mode, "fullAccess");
        assert_eq!(res.mode_layer, AutonomyDecisionLayer::AgentDefaultMode);
        assert_eq!(res.outcome, AutonomyOutcome::Allow);

        // User-selected thread mode must be respected
        let user_set = AutonomyContext {
            thread_mode: Some("readOnly"),
            thread_mode_source: Some("user"),
            agent_default_mode: Some("fullAccess"),
            ..Default::default()
        };
        let res_user = resolve_effective_autonomy(&user_set, &AutonomyAction::GeneralTool);
        assert_eq!(res_user.effective_mode, "readOnly");
        assert_eq!(res_user.mode_layer, AutonomyDecisionLayer::ThreadExplicitMode);
        assert_eq!(res_user.outcome, AutonomyOutcome::Ask);
    }

    #[test]
    fn provider_clamp_on_fx_is_reported_explicitly_never_silent() {
        let ctx = AutonomyContext {
            provider: Some("fx"),
            agent_default_mode: Some("fullAccess"),
            ..Default::default()
        };
        let res = resolve_effective_autonomy(
            &ctx,
            &AutonomyAction::AgentToolFamily {
                family: "git".to_string(),
                policy: "ask".to_string(),
            },
        );
        assert_eq!(res.requested_mode, "fullAccess");
        assert_eq!(res.effective_mode, "supervised");
        assert!(res.provider_clamped);
        assert!(res.provider_clamp_notice.as_deref().unwrap_or("").contains("fx"));
        assert_eq!(res.outcome, AutonomyOutcome::Ask);
        assert_eq!(res.deciding_layer, AutonomyDecisionLayer::ProviderClamp);
    }

    #[test]
    fn routine_auto_commit_respects_per_workspace_opt_in_and_feature_branch() {
        // Default workspace (not opted in) stays gated
        let default_ws = AutonomyContext {
            agent_default_mode: Some("fullAccess"),
            workspace_routine_auto_commit: false,
            ..Default::default()
        };
        let res_off = resolve_effective_autonomy(
            &default_ws,
            &AutonomyAction::RoutineLocalCommitMerge {
                branch: Some("feat/remote-hardening".to_string()),
                commit_policy: "local_only_guarded".to_string(),
            },
        );
        assert_eq!(res_off.outcome, AutonomyOutcome::Ask);
        assert_eq!(res_off.deciding_layer, AutonomyDecisionLayer::WorkspacePolicy);

        // Opted-in workspace on feature branch under fullAccess auto-proceeds
        let opted_in_ws = AutonomyContext {
            agent_default_mode: Some("fullAccess"),
            workspace_routine_auto_commit: true,
            ..Default::default()
        };
        let res_on = resolve_effective_autonomy(
            &opted_in_ws,
            &AutonomyAction::RoutineLocalCommitMerge {
                branch: Some("feat/remote-hardening".to_string()),
                commit_policy: "local_only_guarded".to_string(),
            },
        );
        assert_eq!(res_on.outcome, AutonomyOutcome::Allow);
        assert_eq!(res_on.deciding_layer, AutonomyDecisionLayer::WorkspacePolicy);
    }

    #[test]
    fn low_risk_mind_writes_auto_apply_under_full_access_while_soul_and_skills_stay_gated() {
        let ctx = AutonomyContext {
            agent_default_mode: Some("fullAccess"),
            ..Default::default()
        };
        let mem_res = resolve_effective_autonomy(
            &ctx,
            &AutonomyAction::MindWrite {
                target_kind: "memory".to_string(),
                memory_write_approval: true,
                sanitized_clean: true,
            },
        );
        assert_eq!(mem_res.outcome, AutonomyOutcome::Allow);

        let soul_res = resolve_effective_autonomy(
            &ctx,
            &AutonomyAction::MindWrite {
                target_kind: "soul".to_string(),
                memory_write_approval: false,
                sanitized_clean: true,
            },
        );
        assert_eq!(soul_res.outcome, AutonomyOutcome::Ask);
        assert_eq!(soul_res.deciding_layer, AutonomyDecisionLayer::MindWriteReview);

        let skill_res = resolve_effective_autonomy(
            &ctx,
            &AutonomyAction::MindWrite {
                target_kind: "skill".to_string(),
                memory_write_approval: false,
                sanitized_clean: true,
            },
        );
        assert_eq!(skill_res.outcome, AutonomyOutcome::Ask);
        assert_eq!(skill_res.deciding_layer, AutonomyDecisionLayer::MindWriteReview);
    }

    #[test]
    fn workspace_policy_store_defaults_false_and_roundtrips() {
        let mut store = WorkspaceAutonomyPolicyStore::default();
        assert!(!is_workspace_routine_auto_commit_enabled_in_store(
            &store,
            Some("ws-client-app")
        ));
        store.workspaces.insert(
            "ws-trusted-repo".to_string(),
            WorkspaceAutonomyPolicy {
                allow_routine_auto_local_commit_merge: true,
            },
        );
        let raw = serde_json::to_string(&store).unwrap();
        let parsed = parse_workspace_autonomy_policies_json(&raw);
        assert!(is_workspace_routine_auto_commit_enabled_in_store(
            &parsed,
            Some("ws-trusted-repo")
        ));
        assert!(!is_workspace_routine_auto_commit_enabled_in_store(
            &parsed,
            Some("ws-client-app")
        ));
    }

    #[test]
    fn detached_head_and_routine_risky_opt_in_fail_closed() {
        let opted_in = AutonomyContext {
            agent_default_mode: Some("fullAccess"),
            workspace_routine_auto_commit: true,
            ..Default::default()
        };
        let detached = resolve_effective_autonomy(
            &opted_in,
            &AutonomyAction::RoutineLocalCommitMerge {
                branch: None,
                commit_policy: "local_only_guarded".to_string(),
            },
        );
        assert_eq!(detached.outcome, AutonomyOutcome::Ask);
        assert_eq!(
            detached.deciding_layer,
            AutonomyDecisionLayer::HardVetoProtectedBranch
        );

        let routine_ctx = AutonomyContext {
            routine_mode: Some("fullAccess"),
            ..Default::default()
        };
        let routine_risky = resolve_effective_autonomy(
            &routine_ctx,
            &AutonomyAction::CommandExecution {
                is_dangerous: true,
                touches_protected_shell: false,
                touches_sensitive_path: false,
                risky_commands_approved: true,
            },
        );
        assert_eq!(routine_risky.outcome, AutonomyOutcome::Ask);
        assert_eq!(
            routine_risky.deciding_layer,
            AutonomyDecisionLayer::HardVetoDangerousCommand
        );

        // Standalone untagged readOnly child thread must not escalate to parent fullAccess
        let ro_child = AutonomyContext {
            thread_mode: Some("readOnly"),
            thread_mode_source: None,
            parent_thread_mode: Some("fullAccess"),
            agent_default_mode: None,
            global_default_mode: Some("fullAccess"),
            ..Default::default()
        };
        let ro_res = resolve_effective_autonomy(&ro_child, &AutonomyAction::GeneralTool);
        assert_eq!(ro_res.effective_mode, "readOnly");
        assert_eq!(ro_res.outcome, AutonomyOutcome::Ask);
    }
}
