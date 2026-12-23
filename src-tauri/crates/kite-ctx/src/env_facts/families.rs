//! Six zero-LLM environment fact families, SQLite persistence, forget/unforget, and budget-capped rendering.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::env_facts::lifecycle::{lint_ok, FactLifecycle, FactState};
use crate::env_facts::observe::{
    infer_label_rule, is_sandbox_or_permission_error, CommandIntent, InfraErrorKind, LabelRule,
    ObservedCommand, TaskObservation,
};
use crate::error::Result;
use crate::store::{now_unix_secs, ContextStore};
use crate::tokens::{estimate_tokens, short_hash};

/// Hard cap on rendered environment facts per session.
pub const MAX_FACTS: usize = 4;
/// Hard token cap on rendered environment facts block (~600 bytes).
pub const MAX_TOKENS: usize = 150;
/// Hard byte cap on rendered environment facts block.
pub const MAX_FACT_BYTES: usize = 600;

/// Zero-LLM and proposer environment fact families.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FactFamily {
    FormRepair,
    AbsentTool,
    ArgRepair,
    EnvValue,
    Boundary,
    EmptyProbe,
    Proposed,
}

impl FactFamily {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::FormRepair => "form_repair",
            Self::AbsentTool => "absent_tool",
            Self::ArgRepair => "arg_repair",
            Self::EnvValue => "env_value",
            Self::Boundary => "boundary",
            Self::EmptyProbe => "empty_probe",
            Self::Proposed => "proposed",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "form_repair" => Some(Self::FormRepair),
            "absent_tool" => Some(Self::AbsentTool),
            "arg_repair" => Some(Self::ArgRepair),
            "env_value" => Some(Self::EnvValue),
            "boundary" => Some(Self::Boundary),
            "empty_probe" => Some(Self::EmptyProbe),
            "proposed" => Some(Self::Proposed),
            _ => None,
        }
    }
}

/// Statistics for a candidate working command form in [`FactFamily::FormRepair`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FormStats {
    pub form: String,
    pub worked: u64,
    pub failed: u64,
    pub has_cd: bool,
    pub cd_dir: Option<String>,
    pub env_root: Option<String>,
}

impl FormStats {
    pub fn net_score(&self) -> i64 {
        (self.worked as i64) - (self.failed as i64)
    }

    /// Render this form, wrapping `cd DIR && ...` in a safe subshell `(cd DIR && ...)`.
    pub fn rendered_form(&self) -> String {
        if let Some(ref dir) = self.cd_dir {
            let trimmed = self.form.trim();
            if trimmed.starts_with("(cd ") && trimmed.ends_with(')') {
                trimmed.to_string()
            } else {
                let inner = trimmed
                    .strip_prefix(&format!("cd {dir} && "))
                    .unwrap_or(trimmed);
                format!("(cd {dir} && {inner})")
            }
        } else {
            self.form.clone()
        }
    }
}

/// Family-specific structured parameters serialized in `repo_env_facts.params_json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "family", rename_all = "snake_case")]
pub enum FactParams {
    FormRepair {
        intent: CommandIntent,
        bare_tool: String,
        forms: BTreeMap<String, FormStats>,
    },
    AbsentTool {
        tool: String,
        intent: CommandIntent,
    },
    ArgRepair {
        tool: String,
        rule: LabelRule,
    },
    EnvValue {
        tool: String,
        var_name: String,
    },
    Boundary {
        host_name: String,
    },
    EmptyProbe {
        probe_form: String,
    },
    Proposed {
        claim: String,
        #[serde(default)]
        source_sessions: Vec<String>,
    },
}

impl FactParams {
    pub fn family(&self) -> FactFamily {
        match self {
            Self::FormRepair { .. } => FactFamily::FormRepair,
            Self::AbsentTool { .. } => FactFamily::AbsentTool,
            Self::ArgRepair { .. } => FactFamily::ArgRepair,
            Self::EnvValue { .. } => FactFamily::EnvValue,
            Self::Boundary { .. } => FactFamily::Boundary,
            Self::EmptyProbe { .. } => FactFamily::EmptyProbe,
            Self::Proposed { .. } => FactFamily::Proposed,
        }
    }

    /// Select the best working form for `FormRepair`: highest net score `(worked - failed)`,
    /// preferring non-`cd` forms when net scores tie.
    pub fn working_form(&self) -> Option<String> {
        let Self::FormRepair { forms, .. } = self else {
            return None;
        };
        forms
            .values()
            .filter(|f| f.worked > 0)
            .max_by(|a, b| {
                a.net_score()
                    .cmp(&b.net_score())
                    .then_with(|| (!a.has_cd).cmp(&(!b.has_cd)))
                    .then_with(|| a.worked.cmp(&b.worked))
                    .then_with(|| b.form.cmp(&a.form))
            })
            .map(FormStats::rendered_form)
    }

    /// Return the environment root (e.g. `.venv`, `uv run`, `poetry run`) if this `FormRepair`
    /// uses one, so multiple tools sharing one root collapse into a single line.
    pub fn env_root(&self) -> Option<String> {
        let Self::FormRepair { forms, .. } = self else {
            return None;
        };
        forms
            .values()
            .filter(|f| f.worked > 0)
            .max_by(|a, b| {
                a.net_score()
                    .cmp(&b.net_score())
                    .then_with(|| (!a.has_cd).cmp(&(!b.has_cd)))
            })
            .and_then(|f| f.env_root.clone())
    }

    /// Render a concise, declarative, anti-advice-safe claim string.
    pub fn render_claim(&self) -> Option<String> {
        let claim = match self {
            Self::FormRepair {
                intent, bare_tool, ..
            } => {
                let best = self.working_form()?;
                format!(
                    "Use `{best}` instead of bare `{bare_tool}` ({})",
                    intent.as_str()
                )
            }
            Self::AbsentTool { tool, .. } => {
                format!("Tool `{tool}` is absent in this environment")
            }
            Self::ArgRepair { tool, rule } => {
                format!("Test labels for `{tool}` {}", rule.describe())
            }
            Self::EnvValue { tool, var_name } => {
                format!("Command `{tool}` requires env var `{var_name}`")
            }
            Self::Boundary { host_name } => {
                format!("Network access to `{host_name}` fails in this environment")
            }
            Self::EmptyProbe { probe_form } => {
                format!("VCS probe `{probe_form}` returns empty output in this repo")
            }
            Self::Proposed { claim, .. } => claim.trim().to_string(),
        };
        if lint_ok(&claim) {
            Some(claim)
        } else {
            None
        }
    }
}

/// Persisted environment fact record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvFactRecord {
    pub repo_key: String,
    pub host: String,
    pub fact_id: String,
    pub layer: String,
    pub family: FactFamily,
    pub lifecycle: FactLifecycle,
    pub params: FactParams,
    pub detector_json: Option<String>,
    pub updated_at: i64,
}

impl EnvFactRecord {
    pub fn claim(&self) -> Option<String> {
        self.params.render_claim()
    }
}

/// Forgotten environment fact entry preventing relearning of dismissed facts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForgottenEnvFact {
    pub repo_key: String,
    pub host: String,
    pub fact_id: String,
    pub layer: String,
    pub claim: String,
    pub record_json: String,
    pub evidence_sessions: Vec<String>,
    pub forgotten_at: i64,
}

/// Rendered fact ready for prompt injection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RenderedFact {
    pub fact_id: String,
    pub family: FactFamily,
    pub claim: String,
}

fn detect_env_root(cmd: &ObservedCommand) -> Option<String> {
    if let Some(ref launcher) = cmd.launcher {
        return Some(launcher.clone());
    }
    let first = cmd.inner_form.split_whitespace().next()?;
    if first.contains('/') {
        if let Some((dir, _)) = first.rsplit_once('/') {
            let trimmed = dir.trim_end_matches("/bin").trim_end_matches("/Scripts");
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn file_set_hash(edited_files: &BTreeSet<String>) -> String {
    if edited_files.is_empty() {
        return "none".to_string();
    }
    let joined = edited_files.iter().cloned().collect::<Vec<_>>().join("|");
    short_hash(&joined)
}

fn make_fact_id(family: FactFamily, discriminator: &str) -> String {
    format!("{}:{}", family.as_str(), short_hash(discriminator))
}

/// Extract zero-LLM environment fact updates (confirmations, contradictions, and firings)
/// from a [`TaskObservation`], updating `facts` in place while respecting `forgotten`.
pub fn apply_observation_to_facts(
    obs: &TaskObservation,
    repo_key: &str,
    host: &str,
    facts: &mut BTreeMap<String, EnvFactRecord>,
    forgotten: &[ForgottenEnvFact],
    injected_ids: &BTreeSet<String>,
    now_ts: i64,
) -> usize {
    let fhash = file_set_hash(&obs.edited_files);
    let mut touched = 0usize;

    // Track per-session observations for each family
    let mut bare_failed_intents: BTreeMap<(CommandIntent, String), Vec<&ObservedCommand>> =
        BTreeMap::new();
    let mut bare_passed_tools: BTreeSet<(CommandIntent, String)> = BTreeSet::new();
    let mut working_forms_by_intent: BTreeMap<(CommandIntent, String), Vec<&ObservedCommand>> =
        BTreeMap::new();

    let mut label_failed: Vec<(&str, &str)> = Vec::new();
    let mut label_passed: Vec<(&str, &str)> = Vec::new();
    let mut env_requested: Vec<(&str, &str)> = Vec::new();
    let mut env_passed: Vec<(&str, Vec<(String, String)>)> = Vec::new();
    let mut bare_passed_no_env: BTreeSet<String> = BTreeSet::new();
    let mut net_failed_hosts: BTreeSet<String> = BTreeSet::new();
    let mut net_ok_hosts: BTreeSet<String> = BTreeSet::new();
    let mut empty_probes: BTreeSet<String> = BTreeSet::new();
    let mut non_empty_probes: BTreeSet<String> = BTreeSet::new();

    for cmd in &obs.commands {
        if cmd.tool_head.is_empty() {
            continue;
        }
        if cmd.is_error {
            if cmd.is_bare {
                bare_failed_intents
                    .entry((cmd.intent, cmd.tool_head.clone()))
                    .or_default()
                    .push(cmd);
            }
            if cmd.label_error {
                for lbl in &cmd.test_labels {
                    label_failed.push((cmd.tool_head.as_str(), lbl.as_str()));
                }
            }
            for var in &cmd.requested_env_vars {
                env_requested.push((cmd.tool_head.as_str(), var.as_str()));
            }
            if cmd.infra_error == Some(InfraErrorKind::NetworkError) {
                for h in &cmd.hosts {
                    net_failed_hosts.insert(h.clone());
                }
            }
        } else {
            if cmd.typed_ok && cmd.is_bare {
                bare_passed_tools.insert((cmd.intent, cmd.tool_head.clone()));
            }
            if cmd.typed_ok {
                bare_passed_no_env.insert(cmd.tool_head.clone());
            }
            if (!cmd.is_bare || cmd.cd_dir.is_some()) && cmd.typed_ok {
                working_forms_by_intent
                    .entry((cmd.intent, cmd.tool_head.clone()))
                    .or_default()
                    .push(cmd);
            }
            for lbl in &cmd.test_labels {
                label_passed.push((cmd.tool_head.as_str(), lbl.as_str()));
            }
            if !cmd.env_prefix.is_empty() {
                env_passed.push((cmd.tool_head.as_str(), cmd.env_prefix.clone()));
            }
            if cmd.intent == CommandIntent::FetchRemote {
                for h in &cmd.hosts {
                    net_ok_hosts.insert(h.clone());
                }
            }
        }

        if cmd.intent == CommandIntent::ProbeVcsRefs {
            if cmd.empty_probe {
                empty_probes.insert(cmd.inner_form.clone());
            } else if !cmd.is_error {
                non_empty_probes.insert(cmd.inner_form.clone());
            }
        }
    }

    // 1. FormRepair & 2. AbsentTool
    for ((intent, tool_head), failed_cmds) in &bare_failed_intents {
        if let Some(working_cmds) = working_forms_by_intent.get(&(*intent, tool_head.clone())) {
            let fact_id = make_fact_id(
                FactFamily::FormRepair,
                &format!("{}:{}", intent.as_str(), tool_head),
            );
            if is_forgotten(forgotten, &fact_id, &obs.session_id) {
                continue;
            }
            let record = facts.entry(fact_id.clone()).or_insert_with(|| EnvFactRecord {
                repo_key: repo_key.to_string(),
                host: host.to_string(),
                fact_id: fact_id.clone(),
                layer: "env".to_string(),
                family: FactFamily::FormRepair,
                lifecycle: FactLifecycle::new(false, false),
                params: FactParams::FormRepair {
                    intent: *intent,
                    bare_tool: tool_head.clone(),
                    forms: BTreeMap::new(),
                },
                detector_json: None,
                updated_at: now_ts,
            });
            if let FactParams::FormRepair { ref mut forms, .. } = record.params {
                for w in working_cmds {
                    let key = w.full_form.clone();
                    let entry = forms.entry(key.clone()).or_insert_with(|| FormStats {
                        form: if w.cd_dir.is_some() {
                            w.inner_form.clone()
                        } else {
                            key
                        },
                        worked: 0,
                        failed: 0,
                        has_cd: w.cd_dir.is_some(),
                        cd_dir: w.cd_dir.clone(),
                        env_root: detect_env_root(w),
                    });
                    entry.worked = entry.worked.saturating_add(1);
                }
            }
            record
                .lifecycle
                .update(true, &obs.session_id, &fhash, now_ts, true);
            record.lifecycle.record_firing(true);
            record.updated_at = now_ts;
            touched += 1;
        } else if failed_cmds.iter().any(|c| c.infra_error == Some(InfraErrorKind::CommandMissing))
            && !obs.commands.iter().any(|c| c.intent == *intent && c.tool_head == *tool_head && (c.infra_error == Some(InfraErrorKind::PermissionDenied) || is_sandbox_or_permission_error(&c.raw)))
            && matches!(intent, CommandIntent::RunTests | CommandIntent::RunBuild | CommandIntent::PackageTool | CommandIntent::RunInterpreter)
            && !bare_passed_tools.contains(&(*intent, tool_head.clone()))
        {
            let fact_id = make_fact_id(
                FactFamily::AbsentTool,
                &format!("{}:{}", intent.as_str(), tool_head),
            );
            if is_forgotten(forgotten, &fact_id, &obs.session_id) {
                continue;
            }
            let record = facts.entry(fact_id.clone()).or_insert_with(|| EnvFactRecord {
                repo_key: repo_key.to_string(),
                host: host.to_string(),
                fact_id: fact_id.clone(),
                layer: "env".to_string(),
                family: FactFamily::AbsentTool,
                lifecycle: FactLifecycle::new(true, false),
                params: FactParams::AbsentTool {
                    tool: tool_head.clone(),
                    intent: *intent,
                },
                detector_json: None,
                updated_at: now_ts,
            });
            record
                .lifecycle
                .update(true, &obs.session_id, &fhash, now_ts, false);
            record.lifecycle.record_firing(true);
            record.updated_at = now_ts;
            touched += 1;
        }
    }

    // Contradictions & injected firings for existing FormRepair / AbsentTool
    let existing_ids: Vec<String> = facts.keys().cloned().collect();
    for fid in existing_ids {
        let Some(rec) = facts.get_mut(&fid) else {
            continue;
        };
        match &rec.params {
            FactParams::FormRepair {
                intent, bare_tool, ..
            } => {
                if bare_passed_tools.contains(&(*intent, bare_tool.clone())) {
                    rec.lifecycle
                        .update(false, &obs.session_id, &fhash, now_ts, true);
                    rec.lifecycle.record_firing(false);
                    rec.updated_at = now_ts;
                    touched += 1;
                } else if injected_ids.contains(&fid)
                    && obs.commands.iter().any(|c| c.intent == *intent)
                {
                    rec.lifecycle.record_firing(true);
                    rec.updated_at = now_ts;
                    touched += 1;
                }
            }
            FactParams::AbsentTool { tool, intent } => {
                if bare_passed_tools.contains(&(*intent, tool.clone())) {
                    rec.lifecycle
                        .update(false, &obs.session_id, &fhash, now_ts, false);
                    rec.lifecycle.record_firing(false);
                    rec.updated_at = now_ts;
                    touched += 1;
                } else if injected_ids.contains(&fid) {
                    rec.lifecycle.record_firing(true);
                    rec.updated_at = now_ts;
                    touched += 1;
                }
            }
            _ => {}
        }
    }

    // 3. ArgRepair
    for (fail_tool, fail_lbl) in &label_failed {
        for (ok_tool, ok_lbl) in &label_passed {
            if fail_tool != ok_tool {
                continue;
            }
            if let Some(rule) = infer_label_rule(fail_lbl, ok_lbl) {
                let fact_id = make_fact_id(
                    FactFamily::ArgRepair,
                    &format!("{fail_tool}:{}", rule.describe()),
                );
                if is_forgotten(forgotten, &fact_id, &obs.session_id) {
                    continue;
                }
                let record = facts.entry(fact_id.clone()).or_insert_with(|| EnvFactRecord {
                    repo_key: repo_key.to_string(),
                    host: host.to_string(),
                    fact_id: fact_id.clone(),
                    layer: "env".to_string(),
                    family: FactFamily::ArgRepair,
                    lifecycle: FactLifecycle::new(false, false),
                    params: FactParams::ArgRepair {
                        tool: (*fail_tool).to_string(),
                        rule: rule.clone(),
                    },
                    detector_json: None,
                    updated_at: now_ts,
                });
                record
                    .lifecycle
                    .update(true, &obs.session_id, &fhash, now_ts, false);
                record.lifecycle.record_firing(true);
                record.updated_at = now_ts;
                touched += 1;
            }
        }
    }

    // 4. EnvValue
    for (req_tool, var_name) in &env_requested {
        let solved = env_passed.iter().any(|(ok_tool, vars)| {
            ok_tool == req_tool && vars.iter().any(|(k, _)| k == var_name)
        });
        if solved {
            let fact_id = make_fact_id(FactFamily::EnvValue, &format!("{req_tool}:{var_name}"));
            if is_forgotten(forgotten, &fact_id, &obs.session_id) {
                continue;
            }
            let record = facts.entry(fact_id.clone()).or_insert_with(|| EnvFactRecord {
                repo_key: repo_key.to_string(),
                host: host.to_string(),
                fact_id: fact_id.clone(),
                layer: "env".to_string(),
                family: FactFamily::EnvValue,
                lifecycle: FactLifecycle::new(false, false),
                params: FactParams::EnvValue {
                    tool: (*req_tool).to_string(),
                    var_name: (*var_name).to_string(),
                },
                detector_json: None,
                updated_at: now_ts,
            });
            record
                .lifecycle
                .update(true, &obs.session_id, &fhash, now_ts, false);
            record.lifecycle.record_firing(true);
            record.updated_at = now_ts;
            touched += 1;
        }
    }
    // Contradiction for EnvValue when tool succeeds without any env prefix
    for rec in facts.values_mut() {
        if let FactParams::EnvValue { ref tool, .. } = rec.params {
            if bare_passed_no_env.contains(tool)
                && !env_passed.iter().any(|(t, _)| t == tool)
            {
                rec.lifecycle
                    .update(false, &obs.session_id, &fhash, now_ts, false);
                rec.lifecycle.record_firing(false);
                rec.updated_at = now_ts;
                touched += 1;
            }
        }
    }

    // 5. Boundary (high_stakes = true)
    for host_name in &net_failed_hosts {
        if net_ok_hosts.contains(host_name) {
            continue;
        }
        let fact_id = make_fact_id(FactFamily::Boundary, host_name);
        if is_forgotten(forgotten, &fact_id, &obs.session_id) {
            continue;
        }
        let record = facts.entry(fact_id.clone()).or_insert_with(|| EnvFactRecord {
            repo_key: repo_key.to_string(),
            host: host.to_string(),
            fact_id: fact_id.clone(),
            layer: "env".to_string(),
            family: FactFamily::Boundary,
            lifecycle: FactLifecycle::new(true, false),
            params: FactParams::Boundary {
                host_name: host_name.clone(),
            },
            detector_json: None,
            updated_at: now_ts,
        });
        record
            .lifecycle
            .update(true, &obs.session_id, &fhash, now_ts, false);
        record.lifecycle.record_firing(true);
        record.updated_at = now_ts;
        touched += 1;
    }
    for rec in facts.values_mut() {
        if let FactParams::Boundary { ref host_name } = rec.params {
            if net_ok_hosts.contains(host_name) {
                rec.lifecycle
                    .update(false, &obs.session_id, &fhash, now_ts, false);
                rec.lifecycle.record_firing(false);
                rec.updated_at = now_ts;
                touched += 1;
            }
        }
    }

    // 6. EmptyProbe (high_stakes = true)
    for probe_form in &empty_probes {
        if non_empty_probes.contains(probe_form) {
            continue;
        }
        let fact_id = make_fact_id(FactFamily::EmptyProbe, probe_form);
        if is_forgotten(forgotten, &fact_id, &obs.session_id) {
            continue;
        }
        let record = facts.entry(fact_id.clone()).or_insert_with(|| EnvFactRecord {
            repo_key: repo_key.to_string(),
            host: host.to_string(),
            fact_id: fact_id.clone(),
            layer: "env".to_string(),
            family: FactFamily::EmptyProbe,
            lifecycle: FactLifecycle::new(true, false),
            params: FactParams::EmptyProbe {
                probe_form: probe_form.clone(),
            },
            detector_json: None,
            updated_at: now_ts,
        });
        record
            .lifecycle
            .update(true, &obs.session_id, &fhash, now_ts, false);
        record.lifecycle.record_firing(true);
        record.updated_at = now_ts;
        touched += 1;
    }
    for rec in facts.values_mut() {
        if let FactParams::EmptyProbe { ref probe_form } = rec.params {
            if non_empty_probes.contains(probe_form) {
                rec.lifecycle
                    .update(false, &obs.session_id, &fhash, now_ts, false);
                rec.lifecycle.record_firing(false);
                rec.updated_at = now_ts;
                touched += 1;
            }
        }
    }

    touched
}

/// Returns `true` if `fact_id` was explicitly forgotten or if `session_id` is already in
/// a forgotten entry's evidence list.
pub fn is_forgotten(forgotten: &[ForgottenEnvFact], fact_id: &str, session_id: &str) -> bool {
    forgotten.iter().any(|f| {
        f.fact_id == fact_id
            || (!session_id.is_empty() && f.evidence_sessions.iter().any(|s| s == session_id))
    })
}

/// Select injectable facts, collapse `FormRepair` entries sharing an environment root,
/// enforce anti-advice lint, and cap output to `max_facts` / `max_tokens` (~600 bytes).
pub fn select_and_render_facts(
    facts: &[EnvFactRecord],
    max_facts: usize,
    max_tokens: usize,
) -> Vec<RenderedFact> {
    let mut eligible: Vec<&EnvFactRecord> = facts
        .iter()
        .filter(|f| f.lifecycle.injectable() && f.claim().is_some())
        .collect();

    eligible.sort_by(|a, b| {
        b.lifecycle
            .score(b.lifecycle.seq_now)
            .partial_cmp(&a.lifecycle.score(a.lifecycle.seq_now))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.lifecycle.fire_num.cmp(&a.lifecycle.fire_num))
            .then_with(|| a.fact_id.cmp(&b.fact_id))
    });

    // Collapse FormRepair facts sharing the same env_root into one concise line
    let mut root_groups: BTreeMap<String, Vec<&EnvFactRecord>> = BTreeMap::new();
    let mut non_grouped: Vec<&EnvFactRecord> = Vec::new();
    for rec in eligible {
        if rec.family == FactFamily::FormRepair {
            if let Some(root) = rec.params.env_root() {
                root_groups.entry(root).or_default().push(rec);
                continue;
            }
        }
        non_grouped.push(rec);
    }

    let mut candidates: Vec<RenderedFact> = Vec::new();
    for (root, group) in root_groups {
        if group.len() == 1 {
            let r = group[0];
            if let Some(claim) = r.claim() {
                candidates.push(RenderedFact {
                    fact_id: r.fact_id.clone(),
                    family: r.family,
                    claim,
                });
            }
        } else {
            let mut tools = Vec::new();
            for r in &group {
                if let FactParams::FormRepair { bare_tool, .. } = &r.params {
                    tools.push(bare_tool.as_str());
                }
            }
            let claim = format!("Use `{root}` environment for `{}`", tools.join("`, `"));
            if lint_ok(&claim) {
                candidates.push(RenderedFact {
                    fact_id: group[0].fact_id.clone(),
                    family: FactFamily::FormRepair,
                    claim,
                });
            }
        }
    }

    for rec in non_grouped {
        if let Some(claim) = rec.claim() {
            candidates.push(RenderedFact {
                fact_id: rec.fact_id.clone(),
                family: rec.family,
                claim,
            });
        }
    }

    let mut selected = Vec::new();
    let mut used_tokens = 0usize;
    let mut used_bytes = 0usize;
    let effective_max_facts = max_facts.min(MAX_FACTS);
    let effective_max_tokens = max_tokens.min(MAX_TOKENS);

    for item in candidates {
        if selected.len() >= effective_max_facts {
            break;
        }
        let line = format!("- {}\n", item.claim);
        let line_tokens = estimate_tokens(&line);
        if used_tokens + line_tokens > effective_max_tokens || used_bytes + line.len() > MAX_FACT_BYTES {
            continue;
        }
        used_tokens += line_tokens;
        used_bytes += line.len();
        selected.push(item);
    }
    selected
}

/// Format selected facts as a compact markdown block.
pub fn render_facts_block(rendered: &[RenderedFact]) -> String {
    if rendered.is_empty() {
        return String::new();
    }
    let mut out = String::from("EnvFacts:\n");
    for item in rendered {
        out.push_str("- ");
        out.push_str(&item.claim);
        out.push('\n');
    }
    out
}

/// Load all persisted [`EnvFactRecord`]s for `(repo_key, host)`.
pub fn load_facts(store: &ContextStore, repo_key: &str, host: &str) -> Result<Vec<EnvFactRecord>> {
    store.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT fact_id, layer, family, state, high_stakes, drift, params_json,
                    confirms_json, contradicts_json, fire_num, fire_den, seq_now,
                    promoted_at, retired_at, detector_json, updated_at
             FROM repo_env_facts
             WHERE repo_key = ?1 AND host = ?2
             ORDER BY updated_at DESC, fact_id ASC",
        )?;
        let mut rows = stmt.query(params![repo_key, host])?;
        let mut out = Vec::new();
        while let Some(r) = rows.next()? {
            let fact_id: String = r.get(0)?;
            let layer: String = r.get(1)?;
            let family_raw: String = r.get(2)?;
            let state_raw: String = r.get(3)?;
            let high_stakes: i64 = r.get(4)?;
            let drift: i64 = r.get(5)?;
            let params_json: String = r.get(6)?;
            let confirms_json: String = r.get(7)?;
            let contradicts_json: String = r.get(8)?;
            let fire_num: i64 = r.get(9)?;
            let fire_den: i64 = r.get(10)?;
            let seq_now: i64 = r.get(11)?;
            let promoted_at: Option<i64> = r.get(12)?;
            let retired_at: Option<i64> = r.get(13)?;
            let detector_json: Option<String> = r.get(14)?;
            let updated_at: i64 = r.get(15)?;

            let Some(family) = FactFamily::parse(&family_raw) else {
                continue;
            };
            let Some(state) = FactState::parse(&state_raw) else {
                continue;
            };
            let params_val: FactParams = serde_json::from_str(&params_json)?;
            let confirms = serde_json::from_str(&confirms_json)?;
            let contradicts = serde_json::from_str(&contradicts_json)?;

            out.push(EnvFactRecord {
                repo_key: repo_key.to_string(),
                host: host.to_string(),
                fact_id,
                layer,
                family,
                lifecycle: FactLifecycle {
                    state,
                    high_stakes: high_stakes != 0,
                    drift: drift != 0,
                    confirms,
                    contradicts,
                    fire_num: fire_num.max(0) as u64,
                    fire_den: fire_den.max(0) as u64,
                    seq_now: seq_now.max(0) as u64,
                    contradict_streak: 0,
                    promoted_at,
                    retired_at,
                },
                params: params_val,
                detector_json,
                updated_at,
            });
        }
        Ok(out)
    })
}

/// Upsert a single [`EnvFactRecord`] into `repo_env_facts`.
pub fn upsert_fact(store: &ContextStore, rec: &EnvFactRecord) -> Result<()> {
    let params_json = serde_json::to_string(&rec.params)?;
    let confirms_json = serde_json::to_string(&rec.lifecycle.confirms)?;
    let contradicts_json = serde_json::to_string(&rec.lifecycle.contradicts)?;
    store.with_conn(|conn| {
        conn.execute(
            "INSERT INTO repo_env_facts (
                repo_key, host, fact_id, layer, family, state, high_stakes, drift,
                params_json, confirms_json, contradicts_json, fire_num, fire_den,
                seq_now, promoted_at, retired_at, detector_json, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT(repo_key, host, fact_id) DO UPDATE SET
                layer = excluded.layer,
                family = excluded.family,
                state = excluded.state,
                high_stakes = excluded.high_stakes,
                drift = excluded.drift,
                params_json = excluded.params_json,
                confirms_json = excluded.confirms_json,
                contradicts_json = excluded.contradicts_json,
                fire_num = excluded.fire_num,
                fire_den = excluded.fire_den,
                seq_now = excluded.seq_now,
                promoted_at = excluded.promoted_at,
                retired_at = excluded.retired_at,
                detector_json = excluded.detector_json,
                updated_at = excluded.updated_at",
            params![
                rec.repo_key,
                rec.host,
                rec.fact_id,
                rec.layer,
                rec.family.as_str(),
                rec.lifecycle.state.as_str(),
                i64::from(rec.lifecycle.high_stakes),
                i64::from(rec.lifecycle.drift),
                params_json,
                confirms_json,
                contradicts_json,
                rec.lifecycle.fire_num as i64,
                rec.lifecycle.fire_den as i64,
                rec.lifecycle.seq_now as i64,
                rec.lifecycle.promoted_at,
                rec.lifecycle.retired_at,
                rec.detector_json,
                rec.updated_at,
            ],
        )?;
        Ok(())
    })
}

/// Load forgotten facts for `(repo_key, host)`.
pub fn load_forgotten(
    store: &ContextStore,
    repo_key: &str,
    host: &str,
) -> Result<Vec<ForgottenEnvFact>> {
    store.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT fact_id, layer, claim, record_json, evidence_json, forgotten_at
             FROM forgotten_env_facts
             WHERE repo_key = ?1 AND host = ?2
             ORDER BY forgotten_at DESC",
        )?;
        let mut rows = stmt.query(params![repo_key, host])?;
        let mut out = Vec::new();
        while let Some(r) = rows.next()? {
            let evidence_raw: Option<String> = r.get(4)?;
            let evidence_sessions = match evidence_raw {
                Some(ref raw) => serde_json::from_str(raw).unwrap_or_default(),
                None => Vec::new(),
            };
            out.push(ForgottenEnvFact {
                repo_key: repo_key.to_string(),
                host: host.to_string(),
                fact_id: r.get(0)?,
                layer: r.get(1)?,
                claim: r.get(2)?,
                record_json: r.get(3)?,
                evidence_sessions,
                forgotten_at: r.get(5)?,
            });
        }
        Ok(out)
    })
}

/// Move facts matching `ids` from `repo_env_facts` to `forgotten_env_facts`, recording
/// their exact serialized record and evidence session IDs to prevent relearning.
pub fn forget_facts(
    store: &ContextStore,
    repo_key: &str,
    host: &str,
    ids: &[String],
) -> Result<usize> {
    if ids.is_empty() {
        return Ok(0);
    }
    let all = load_facts(store, repo_key, host)?;
    let id_set: BTreeSet<&str> = ids.iter().map(String::as_str).collect();
    let now = now_unix_secs();
    let mut forgotten_count = 0usize;

    store.with_conn(|conn| {
        for rec in all {
            if !id_set.contains(rec.fact_id.as_str()) {
                continue;
            }
            let claim = rec.claim().unwrap_or_default();
            let record_json = serde_json::to_string(&rec)?;
            let evidence_json = serde_json::to_string(&rec.lifecycle.evidence_session_ids())?;
            conn.execute(
                "INSERT INTO forgotten_env_facts (
                    repo_key, host, fact_id, layer, claim, record_json, evidence_json, forgotten_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(repo_key, host, fact_id) DO UPDATE SET
                    layer = excluded.layer,
                    claim = excluded.claim,
                    record_json = excluded.record_json,
                    evidence_json = excluded.evidence_json,
                    forgotten_at = excluded.forgotten_at",
                params![
                    repo_key,
                    host,
                    rec.fact_id,
                    rec.layer,
                    claim,
                    record_json,
                    evidence_json,
                    now
                ],
            )?;
            conn.execute(
                "DELETE FROM repo_env_facts WHERE repo_key = ?1 AND host = ?2 AND fact_id = ?3",
                params![repo_key, host, rec.fact_id],
            )?;
            forgotten_count += 1;
        }
        Ok(forgotten_count)
    })
}

/// Restore forgotten facts matching `ids` from `forgotten_env_facts` back into `repo_env_facts`.
pub fn unforget_facts(
    store: &ContextStore,
    repo_key: &str,
    host: &str,
    ids: &[String],
) -> Result<usize> {
    if ids.is_empty() {
        return Ok(0);
    }
    let forgotten = load_forgotten(store, repo_key, host)?;
    let id_set: BTreeSet<&str> = ids.iter().map(String::as_str).collect();
    let mut restored = 0usize;

    for item in forgotten {
        if !id_set.contains(item.fact_id.as_str()) {
            continue;
        }
        if let Ok(mut rec) = serde_json::from_str::<EnvFactRecord>(&item.record_json) {
            rec.updated_at = now_unix_secs();
            upsert_fact(store, &rec)?;
            store.with_conn(|conn| {
                conn.execute(
                    "DELETE FROM forgotten_env_facts WHERE repo_key = ?1 AND host = ?2 AND fact_id = ?3",
                    params![repo_key, host, item.fact_id],
                )?;
                Ok(())
            })?;
            restored += 1;
        }
    }
    Ok(restored)
}
