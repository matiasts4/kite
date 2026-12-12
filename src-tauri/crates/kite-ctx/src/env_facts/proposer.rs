//! Opt-in Stage-2 environment fact proposer with compact path-relativized digests,
//! host-executable Detector DSL, deduplication, and secret/injection guardrails.

use std::collections::BTreeSet;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::env_facts::families::{
    is_forgotten, EnvFactRecord, FactFamily, FactParams, ForgottenEnvFact,
};
use crate::env_facts::lifecycle::{lint_ok, FactLifecycle};
use crate::env_facts::observe::{
    normalize_path_str, CommandIntent, InfraErrorKind, ObservedCommand, TaskObservation,
};
use crate::error::{CtxError, Result};
use crate::memory_guard::scan_and_sanitize_memory_text;
use crate::project_memory::redact_sensitive_memory_text;
use crate::tokens::short_hash;

/// Run Stage-2 proposer every `k` folded sessions.
pub const PROPOSE_CADENCE: usize = 3;
/// Number of recent session digests included in a proposer window.
pub const PROPOSE_WINDOW: usize = 8;
/// Maximum new candidate facts accepted per proposer tick.
pub const MAX_CANDIDATES_PER_TICK: usize = 4;
/// Minimum distinct source sessions a proposed fact must cite.
pub const MIN_CITE: usize = 2;

/// Allowed host-executable predicates in the [`DetectorSpec`] DSL.
pub const PREDICATES: &[&str] = &[
    "command_failed",
    "command_succeeded",
    "intent_matches",
    "infra_error_is",
    "has_edited_files",
];

/// Compact, path-relativized command digest (never raw transcripts or full outputs).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DigestCommand {
    pub form: String,
    pub intent: CommandIntent,
    pub is_error: bool,
    pub infra_error: Option<InfraErrorKind>,
}

/// Compact per-session summary for [`ProposerView`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionDigest {
    pub session_id: String,
    pub edited_files: Vec<String>,
    pub commands: Vec<DigestCommand>,
}

/// Path-relativized compact digest passed to [`ProposerBackend`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposerView {
    pub repo_key: String,
    pub host: String,
    pub sessions: Vec<SessionDigest>,
    pub active_claims: Vec<String>,
}

/// Host-executable detector specification authored by the Stage-2 proposer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DetectorSpec {
    pub scope_intent: Option<CommandIntent>,
    pub scope_regex: Option<String>,
    pub confirm_predicate: String,
    pub confirm_regex: Option<String>,
    pub contradict_predicate: String,
    pub contradict_regex: Option<String>,
    pub fired_predicate: String,
    pub fired_regex: Option<String>,
}

/// Compiled form of [`DetectorSpec`] ready for host-side evaluation.
#[derive(Debug, Clone)]
pub struct CompiledDetector {
    pub spec: DetectorSpec,
    scope_re: Option<Regex>,
    confirm_re: Option<Regex>,
    contradict_re: Option<Regex>,
    fired_re: Option<Regex>,
}

impl CompiledDetector {
    pub fn compile(spec: DetectorSpec) -> Result<Self> {
        for pred in [
            spec.confirm_predicate.as_str(),
            spec.contradict_predicate.as_str(),
            spec.fired_predicate.as_str(),
        ] {
            if !PREDICATES.contains(&pred) {
                return Err(CtxError::InvalidInput(format!(
                    "unsupported detector predicate '{pred}'"
                )));
            }
        }
        let compile_opt = |opt: &Option<String>| -> Result<Option<Regex>> {
            match opt {
                Some(pat) if !pat.trim().is_empty() => Regex::new(pat)
                    .map(Some)
                    .map_err(|e| CtxError::InvalidInput(format!("invalid detector regex: {e}"))),
                _ => Ok(None),
            }
        };
        Ok(Self {
            scope_re: compile_opt(&spec.scope_regex)?,
            confirm_re: compile_opt(&spec.confirm_regex)?,
            contradict_re: compile_opt(&spec.contradict_regex)?,
            fired_re: compile_opt(&spec.fired_regex)?,
            spec,
        })
    }

    pub fn matches_scope(&self, obs: &TaskObservation) -> bool {
        obs.commands.iter().any(|c| {
            let intent_ok = self.spec.scope_intent.is_none_or(|i| c.intent == i);
            let re_ok = self
                .scope_re
                .as_ref()
                .is_none_or(|re| re.is_match(&c.full_form) || re.is_match(&c.inner_form));
            intent_ok && re_ok
        })
    }

    pub fn matches_confirm(&self, obs: &TaskObservation) -> bool {
        eval_predicate(
            &self.spec.confirm_predicate,
            self.confirm_re.as_ref(),
            obs,
        )
    }

    pub fn matches_contradict(&self, obs: &TaskObservation) -> bool {
        eval_predicate(
            &self.spec.contradict_predicate,
            self.contradict_re.as_ref(),
            obs,
        )
    }

    pub fn matches_fired(&self, obs: &TaskObservation) -> bool {
        eval_predicate(&self.spec.fired_predicate, self.fired_re.as_ref(), obs)
    }
}

fn cmd_matches_re(cmd: &ObservedCommand, re: Option<&Regex>) -> bool {
    re.is_none_or(|r| r.is_match(&cmd.full_form) || r.is_match(&cmd.inner_form))
}

fn eval_predicate(pred: &str, re: Option<&Regex>, obs: &TaskObservation) -> bool {
    match pred {
        "command_failed" => obs
            .commands
            .iter()
            .any(|c| c.is_error && cmd_matches_re(c, re)),
        "command_succeeded" => obs
            .commands
            .iter()
            .any(|c| !c.is_error && cmd_matches_re(c, re)),
        "intent_matches" => obs.commands.iter().any(|c| cmd_matches_re(c, re)),
        "infra_error_is" => obs
            .commands
            .iter()
            .any(|c| c.infra_error.is_some() && cmd_matches_re(c, re)),
        "has_edited_files" => !obs.edited_files.is_empty(),
        _ => false,
    }
}

/// Candidate returned by a [`ProposerBackend`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposedCandidate {
    pub claim: String,
    pub source_sessions: Vec<String>,
    pub detector: DetectorSpec,
}

/// Response returned by a [`ProposerBackend`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposerResponse {
    pub candidates: Vec<ProposedCandidate>,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

/// Pluggable backend for Stage-2 environment fact proposing (zero hardcoded network calls).
pub trait ProposerBackend {
    fn propose(&self, view: &ProposerView) -> Result<ProposerResponse>;
}

/// Default no-op proposer backend used in zero-LLM mode and offline tests.
pub struct NoopProposerBackend;

impl ProposerBackend for NoopProposerBackend {
    fn propose(&self, _view: &ProposerView) -> Result<ProposerResponse> {
        Ok(ProposerResponse::default())
    }
}

fn relativize_path(path: &str, repo_root: Option<&str>) -> String {
    let norm = normalize_path_str(path);
    if let Some(root) = repo_root {
        let root_norm = normalize_path_str(root).trim_end_matches('/').to_string();
        if !root_norm.is_empty() {
            if let Some(stripped) = norm.strip_prefix(&format!("{root_norm}/")) {
                return stripped.to_string();
            }
        }
    }
    norm
}

/// Build a compact, path-relativized [`ProposerView`] without raw transcripts.
pub fn build_proposer_view(
    repo_key: &str,
    host: &str,
    observations: &[TaskObservation],
    active_facts: &[EnvFactRecord],
) -> ProposerView {
    let active_claims = active_facts
        .iter()
        .filter_map(|f| f.claim())
        .collect::<Vec<_>>();

    let start = observations.len().saturating_sub(PROPOSE_WINDOW);
    let sessions = observations[start..]
        .iter()
        .map(|obs| {
            let root = obs.repo_root.as_deref();
            let edited_files = obs
                .edited_files
                .iter()
                .map(|p| relativize_path(p, root))
                .collect();
            let commands = obs
                .commands
                .iter()
                .map(|c| DigestCommand {
                    form: relativize_path(&c.full_form, root),
                    intent: c.intent,
                    is_error: c.is_error,
                    infra_error: c.infra_error,
                })
                .collect();
            SessionDigest {
                session_id: obs.session_id.clone(),
                edited_files,
                commands,
            }
        })
        .collect();

    ProposerView {
        repo_key: repo_key.to_string(),
        host: host.to_string(),
        sessions,
        active_claims,
    }
}

/// Validate, deduplicate, redact, and sanitize proposed candidates into [`EnvFactRecord`]s.
pub fn accept_proposed_candidates(
    repo_key: &str,
    host: &str,
    candidates: Vec<ProposedCandidate>,
    existing_facts: &[EnvFactRecord],
    forgotten: &[ForgottenEnvFact],
    now_ts: i64,
) -> Vec<EnvFactRecord> {
    let active_claims_norm: BTreeSet<String> = existing_facts
        .iter()
        .filter_map(|f| f.claim())
        .map(|c| c.trim().to_ascii_lowercase())
        .collect();
    let forgotten_claims_norm: BTreeSet<String> = forgotten
        .iter()
        .map(|f| f.claim.trim().to_ascii_lowercase())
        .collect();

    let mut accepted = Vec::new();
    for cand in candidates {
        if accepted.len() >= MAX_CANDIDATES_PER_TICK {
            break;
        }
        let distinct_sessions: BTreeSet<String> = cand
            .source_sessions
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if distinct_sessions.len() < MIN_CITE {
            continue;
        }

        // Redact secrets and scan/sanitize for prompt-injection or fence tags
        let redacted = redact_sensitive_memory_text(&cand.claim);
        let security = scan_and_sanitize_memory_text(&redacted);
        if security.blocked {
            continue;
        }
        let clean_claim = security.sanitized_text.trim().to_string();
        if !lint_ok(&clean_claim) {
            continue;
        }

        let norm_claim = clean_claim.to_ascii_lowercase();
        if active_claims_norm.contains(&norm_claim) || forgotten_claims_norm.contains(&norm_claim) {
            continue;
        }

        let fact_id = format!("proposed:{}", short_hash(&norm_claim));
        if distinct_sessions
            .iter()
            .all(|sid| is_forgotten(forgotten, &fact_id, sid))
        {
            continue;
        }
        if existing_facts.iter().any(|f| f.fact_id == fact_id) {
            continue;
        }

        if CompiledDetector::compile(cand.detector.clone()).is_err() {
            continue;
        }
        let detector_json = match serde_json::to_string(&cand.detector) {
            Ok(j) => Some(j),
            Err(_) => continue,
        };

        let mut lifecycle = FactLifecycle::new(false, false);
        for sid in &distinct_sessions {
            lifecycle.update(true, sid, "proposed", now_ts, false);
            lifecycle.record_firing(true);
        }

        accepted.push(EnvFactRecord {
            repo_key: repo_key.to_string(),
            host: host.to_string(),
            fact_id,
            layer: "proposer".to_string(),
            family: FactFamily::Proposed,
            lifecycle,
            params: FactParams::Proposed {
                claim: clean_claim,
                source_sessions: distinct_sessions.into_iter().collect(),
            },
            detector_json,
            updated_at: now_ts,
        });
    }
    accepted
}
