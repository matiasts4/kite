use crate::chat::models::{canonical_thread_provider_id, model_id_ok};
use crate::dispatch::cli;
use crate::dispatch::types::Family;
use crate::subagent_settings::{check_stack_policy, preferred_lightweight_model, SubagentSettings};
use serde_json::Value;

use super::server::{effective_run_via, lookup_swarm_member_provider, lookup_thread_provider};

const EFFORT_SUFFIXES: &[&str] = &[
    "xhigh", "high", "medium", "low", "minimal", "max", "ultra",
];

/// Extracts an optional trailing effort suffix such as `(XHigh)` or `-xhigh`
/// from a user-supplied model string, returning `(base_model, effort)`.
pub(crate) fn extract_effort_suffix_from_model(raw: &str) -> (String, Option<String>) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (String::new(), None);
    }

    if trimmed.ends_with(')') {
        if let Some(open_idx) = trimmed.rfind('(') {
            let inner = trimmed[open_idx + 1..trimmed.len() - 1]
                .trim()
                .to_ascii_lowercase();
            if EFFORT_SUFFIXES.contains(&inner.as_str()) {
                let base = trimmed[..open_idx]
                    .trim_end_matches(|c: char| c.is_whitespace() || c == '-' || c == '_');
                if !base.is_empty() {
                    return (base.to_string(), Some(inner));
                }
            }
        }
    }

    let lower = trimmed.to_ascii_lowercase();
    for suffix in EFFORT_SUFFIXES {
        let hyphen_suffix = format!("-{suffix}");
        if lower.ends_with(&hyphen_suffix) && trimmed.len() > hyphen_suffix.len() {
            let base = trimmed[..trimmed.len() - hyphen_suffix.len()]
                .trim_end_matches(|c: char| c.is_whitespace() || c == '-' || c == '_');
            if !base.is_empty() {
                return (base.to_string(), Some((*suffix).to_string()));
            }
        }
    }

    (trimmed.to_string(), None)
}

fn normalize_model_tokens(raw: &str) -> Vec<String> {
    let mut tokens: Vec<String> = raw
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .map(|part| part.to_ascii_lowercase())
        .collect();
    if tokens.first().map(String::as_str) == Some("google") {
        if tokens.get(1).map(String::as_str) == Some("gemini") {
            tokens.remove(0);
        } else {
            tokens[0] = "gemini".to_string();
        }
    }
    tokens
}

fn catalog_entry_id(entry: &Value) -> Option<&str> {
    entry
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn catalog_entry_fields(entry: &Value) -> [&str; 3] {
    [
        entry.get("id").and_then(Value::as_str).unwrap_or(""),
        entry.get("label").and_then(Value::as_str).unwrap_or(""),
        entry.get("name").and_then(Value::as_str).unwrap_or(""),
    ]
}

/// Normalizes a requested model name or display alias against a provider's live catalog,
/// returning `(canonical_id, optional_extracted_effort)` when matched.
pub(crate) fn normalize_and_match_catalog_model(
    provider: &str,
    requested_model: &str,
    catalog_models: &[Value],
) -> Option<(String, Option<String>)> {
    let trimmed = requested_model.trim();
    if trimmed.is_empty() || catalog_models.is_empty() {
        return None;
    }

    // 1. Exact ID match (case-insensitive) takes precedence over suffix stripping.
    for entry in catalog_models {
        if let Some(id) = catalog_entry_id(entry) {
            if id.eq_ignore_ascii_case(trimmed) {
                return Some((id.to_string(), None));
            }
        }
    }

    // 2. Strip optional `provider/` prefix (e.g. `antigravity/gemini-4-neon`).
    let stripped = if let Some((prefix, rest)) = trimmed.split_once('/') {
        let prefix = prefix.trim();
        let rest = rest.trim();
        if !rest.is_empty()
            && (prefix.eq_ignore_ascii_case(provider.trim())
                || canonical_thread_provider_id(prefix).is_some())
        {
            rest
        } else {
            trimmed
        }
    } else {
        trimmed
    };

    for entry in catalog_models {
        if let Some(id) = catalog_entry_id(entry) {
            if id.eq_ignore_ascii_case(stripped) {
                return Some((id.to_string(), None));
            }
        }
    }

    // 3. Extract optional effort suffix and check exact ID again.
    let (base, extracted_effort) = extract_effort_suffix_from_model(stripped);
    for entry in catalog_models {
        if let Some(id) = catalog_entry_id(entry) {
            if id.eq_ignore_ascii_case(&base) {
                return Some((id.to_string(), extracted_effort));
            }
        }
    }

    // 4. Normalized token equality against id, label, or name.
    let base_tokens = normalize_model_tokens(&base);
    if base_tokens.is_empty() {
        return None;
    }

    for entry in catalog_models {
        let Some(id) = catalog_entry_id(entry) else {
            continue;
        };
        if catalog_entry_fields(entry)
            .iter()
            .any(|field| !field.trim().is_empty() && normalize_model_tokens(field) == base_tokens)
        {
            return Some((id.to_string(), extracted_effort));
        }
    }

    // 5. Unique unambiguous token-subset match.
    let subset_matches: Vec<&str> = catalog_models
        .iter()
        .filter_map(|entry| {
            let id = catalog_entry_id(entry)?;
            let matched = catalog_entry_fields(entry).iter().any(|field| {
                let field_tokens = normalize_model_tokens(field);
                !field_tokens.is_empty()
                    && base_tokens.iter().all(|tok| field_tokens.contains(tok))
            });
            matched.then_some(id)
        })
        .collect();

    if subset_matches.len() == 1 {
        return Some((subset_matches[0].to_string(), extracted_effort));
    }

    None
}

fn validate_target<FV, FM>(
    explicit_provider: Option<&str>,
    effective_provider: Option<&str>,
    model: Option<&str>,
    validate_conn: &FV,
    validate_model: &FM,
) -> Result<(), String>
where
    FV: Fn(&str) -> Result<(), String>,
    FM: Fn(&str, &str) -> Result<(), String>,
{
    if let Some(p) = explicit_provider {
        validate_conn(p)?;
    }
    if let Some(m) = model {
        if let Some(p) = effective_provider {
            validate_model(p, m)?;
        } else if !model_id_ok(m) {
            return Err(format!("Invalid model id `{m}`."));
        }
    }
    Ok(())
}

fn pick_fallback_candidate<FV, FP, FM>(
    from: &str,
    role: Option<&str>,
    settings: &SubagentSettings,
    override_stack: bool,
    validate_conn: &FV,
    fetch_catalog: &FP,
    validate_model: &FM,
) -> Option<(String, Option<String>, Option<String>)>
where
    FV: Fn(&str) -> Result<(), String>,
    FP: Fn(&str) -> Vec<Value>,
    FM: Fn(&str, &str) -> Result<(), String>,
{
    let mut candidates: Vec<(String, Option<String>, Option<String>)> = Vec::new();

    // (1) Role / default delegation from Settings -> Subagents
    let (def_p, def_m, def_e) = settings.resolve_role_selection_defaults(role, None, None, None);
    if let Some(p) = def_p.filter(|s| !s.trim().is_empty()) {
        candidates.push((p, def_m, def_e));
    }

    // (2) Enabled entries in Settings -> Subagents stack
    for entry in settings.stack.iter().filter(|e| e.enabled) {
        let p = entry.provider.trim();
        let m = entry.model.trim();
        if !p.is_empty() {
            candidates.push((
                p.to_string(),
                (!m.is_empty()).then(|| m.to_string()),
                entry.effort.clone(),
            ));
        }
    }

    // (3) Parent thread provider with preferred lightweight model
    if let Some(parent_p) = lookup_thread_provider(from).filter(|s| !s.trim().is_empty()) {
        let catalog_ids: Vec<String> = fetch_catalog(&parent_p)
            .iter()
            .filter_map(catalog_entry_id)
            .map(str::to_string)
            .collect();
        let light_m = preferred_lightweight_model(&parent_p, &catalog_ids, None);
        candidates.push((parent_p, light_m, None));
    }

    for (cand_p, cand_m, cand_e) in candidates {
        if check_stack_policy(
            settings,
            Some(cand_p.as_str()),
            cand_m.as_deref(),
            override_stack,
        )
        .is_err()
        {
            continue;
        }
        if validate_conn(&cand_p).is_err() {
            continue;
        }
        if let Some(ref m) = cand_m {
            if validate_model(&cand_p, m).is_err() {
                continue;
            }
        }
        return Some((cand_p, cand_m, cand_e));
    }

    None
}

/// Normalizes model aliases against live provider catalogs, validates connections and models,
/// and falls back gracefully to configured Subagent defaults when an explicit target is unavailable.
pub(crate) fn resolve_live_command_models_or_fallback_with<FV, FP, FM>(
    request: &Value,
    command: &cli::Command,
    settings: &SubagentSettings,
    validate_conn: FV,
    fetch_catalog: FP,
    validate_model: FM,
) -> Result<(cli::Command, Option<String>), String>
where
    FV: Fn(&str) -> Result<(), String>,
    FP: Fn(&str) -> Vec<Value>,
    FM: Fn(&str, &str) -> Result<(), String>,
{
    let from = request.get("from").and_then(Value::as_str).unwrap_or("");
    match command.clone() {
        cli::Command::Run {
            via,
            explicit_via,
            mut engine,
            mut provider,
            mut model,
            mut effort,
            workspace,
            cwd,
            host,
            override_stack,
            name,
            explicit_name,
            parent,
            outlive,
            role,
            explicit_role,
            titles,
            file,
            task,
            tasks,
            count,
            wait,
            timeout_ms,
            hidden,
            pane,
            mut program,
            words,
        } => {
            if effective_run_via(request, via, explicit_via) != Family::Thread {
                return Ok((command.clone(), None));
            }
            let mut explicit_provider = provider.clone().or_else(|| engine.clone());
            if let Some(ref word) = program {
                if !explicit_role && explicit_provider.is_none() {
                    if let Some(canon) = cli::canonical_thread_provider(word) {
                        explicit_provider = Some(canon.to_string());
                    }
                }
            }
            let effective_provider = explicit_provider
                .clone()
                .or_else(|| lookup_thread_provider(from));

            // Step 1: Normalize catalog alias before policy check so human aliases for in-stack models pass cleanly.
            if let (Some(req_model), Some(eff_prov)) = (model.as_deref(), effective_provider.as_deref()) {
                let catalog = fetch_catalog(eff_prov);
                if let Some((canon_id, extracted_effort)) =
                    normalize_and_match_catalog_model(eff_prov, req_model, &catalog)
                {
                    model = Some(canon_id);
                    if effort.is_none() {
                        effort = extracted_effort;
                    }
                }
            }

            // Step 2: Strictly enforce stack/override policy against normalized target.
            check_stack_policy(
                settings,
                effective_provider.as_deref(),
                model.as_deref(),
                override_stack,
            )?;

            let had_explicit = explicit_provider.is_some() || model.is_some();
            let mut notice = None;

            if let Err(original_err) = validate_target(
                explicit_provider.as_deref(),
                effective_provider.as_deref(),
                model.as_deref(),
                &validate_conn,
                &validate_model,
            ) {
                if !had_explicit {
                    return Err(original_err);
                }
                let Some((fb_p, fb_m, fb_e)) = pick_fallback_candidate(
                    from,
                    role.as_deref(),
                    settings,
                    override_stack,
                    &validate_conn,
                    &fetch_catalog,
                    &validate_model,
                ) else {
                    return Err(original_err);
                };

                let target_desc = match &fb_m {
                    Some(m) => format!("{fb_p}/{m}"),
                    None => fb_p.clone(),
                };
                let msg = format!(
                    "Subagent target unavailable ({original_err}); fell back to `{target_desc}`."
                );
                crate::chat::utils::chat_log(&msg);
                notice = Some(msg);
                provider = Some(fb_p);
                model = fb_m;
                effort = fb_e;
                engine = None;
                if !explicit_role
                    && program
                        .as_deref()
                        .and_then(cli::canonical_thread_provider)
                        .is_some()
                {
                    program = None;
                }
            }

            Ok((
                cli::Command::Run {
                    via,
                    explicit_via,
                    engine,
                    provider,
                    model,
                    effort,
                    workspace,
                    cwd,
                    host,
                    override_stack,
                    name,
                    explicit_name,
                    parent,
                    outlive,
                    role,
                    explicit_role,
                    titles,
                    file,
                    task,
                    tasks,
                    count,
                    wait,
                    timeout_ms,
                    hidden,
                    pane,
                    program,
                    words,
                },
                notice,
            ))
        }
        cli::Command::Swarm(cli::SwarmCommand::Add {
            name,
            mut provider,
            mut model,
            mut effort,
            workspace,
            channels,
            fork,
            role,
            title,
            override_stack,
            brief,
            count,
            tasks,
            system_role,
        }) => {
            let effective_provider = provider.clone().or_else(|| lookup_thread_provider(from));
            if let (Some(req_model), Some(eff_prov)) = (model.as_deref(), effective_provider.as_deref()) {
                let catalog = fetch_catalog(eff_prov);
                if let Some((canon_id, extracted_effort)) =
                    normalize_and_match_catalog_model(eff_prov, req_model, &catalog)
                {
                    model = Some(canon_id);
                    if effort.is_none() {
                        effort = extracted_effort;
                    }
                }
            }

            check_stack_policy(
                settings,
                effective_provider.as_deref(),
                model.as_deref(),
                override_stack,
            )?;

            let had_explicit = provider.is_some() || model.is_some();
            let mut notice = None;

            if let Err(original_err) = validate_target(
                provider.as_deref(),
                effective_provider.as_deref(),
                model.as_deref(),
                &validate_conn,
                &validate_model,
            ) {
                if !had_explicit {
                    return Err(original_err);
                }
                let Some((fb_p, fb_m, fb_e)) = pick_fallback_candidate(
                    from,
                    role.as_deref(),
                    settings,
                    override_stack,
                    &validate_conn,
                    &fetch_catalog,
                    &validate_model,
                ) else {
                    return Err(original_err);
                };

                let target_desc = match &fb_m {
                    Some(m) => format!("{fb_p}/{m}"),
                    None => fb_p.clone(),
                };
                let msg = format!(
                    "Swarm member target unavailable ({original_err}); fell back to `{target_desc}`."
                );
                crate::chat::utils::chat_log(&msg);
                notice = Some(msg);
                provider = Some(fb_p);
                model = fb_m;
                effort = fb_e;
            }

            Ok((
                cli::Command::Swarm(cli::SwarmCommand::Add {
                    name,
                    provider,
                    model,
                    effort,
                    workspace,
                    channels,
                    fork,
                    role,
                    title,
                    override_stack,
                    brief,
                    count,
                    tasks,
                    system_role,
                }),
                notice,
            ))
        }
        cli::Command::Swarm(cli::SwarmCommand::Model {
            name,
            provider,
            mut model,
            mut effort,
            override_stack,
        }) => {
            let effective_provider = provider
                .clone()
                .or_else(|| lookup_swarm_member_provider(from, &name))
                .or_else(|| lookup_thread_provider(from));
            if let Some(eff_prov) = effective_provider.as_deref() {
                let catalog = fetch_catalog(eff_prov);
                if let Some((canon_id, extracted_effort)) =
                    normalize_and_match_catalog_model(eff_prov, &model, &catalog)
                {
                    model = canon_id;
                    if effort.is_none() {
                        effort = extracted_effort;
                    }
                }
            }

            check_stack_policy(
                settings,
                effective_provider.as_deref(),
                Some(model.as_str()),
                override_stack,
            )?;

            validate_target(
                provider.as_deref(),
                effective_provider.as_deref(),
                Some(model.as_str()),
                &validate_conn,
                &validate_model,
            )?;

            Ok((
                cli::Command::Swarm(cli::SwarmCommand::Model {
                    name,
                    provider,
                    model,
                    effort,
                    override_stack,
                }),
                None,
            ))
        }
        other => Ok((other, None)),
    }
}

/// Live wrapper using `crate::chat::models` for provider connection, catalog, and model checks.
pub(crate) fn resolve_live_command_models_or_fallback(
    request: &Value,
    command: &cli::Command,
    settings: &SubagentSettings,
) -> Result<(cli::Command, Option<String>), String> {
    resolve_live_command_models_or_fallback_with(
        request,
        command,
        settings,
        crate::chat::models::validate_provider_connection,
        |provider| {
            crate::chat::models::provider_models(provider, false)
                .get("models")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
        },
        crate::chat::models::validate_provider_model_selection,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::subagent_settings::{DefaultDelegation, OverridePolicy, SubagentStackEntry};
    use serde_json::json;

    fn sample_catalog() -> Vec<Value> {
        vec![
            json!({ "id": "gemini-4-neon", "label": "Gemini 4 Neon", "name": "Gemini 4 Neon" }),
            json!({ "id": "gemini-4-hydrogen", "label": "Gemini 4 Hydrogen" }),
            json!({ "id": "grok-4.7-build-fast", "label": "Grok 4.7 Build Fast" }),
        ]
    }

    fn base_run_cmd(
        provider: Option<&str>,
        model: Option<&str>,
        override_stack: bool,
    ) -> cli::Command {
        cli::Command::Run {
            via: Family::Thread,
            explicit_via: true,
            engine: None,
            provider: provider.map(str::to_string),
            model: model.map(str::to_string),
            effort: None,
            workspace: None,
            cwd: None,
            host: None,
            override_stack,
            name: None,
            explicit_name: false,
            parent: None,
            outlive: false,
            role: Some("Fast Executor".to_string()),
            explicit_role: true,
            titles: Vec::new(),
            file: None,
            task: Some("Do work".to_string()),
            tasks: Vec::new(),
            count: None,
            wait: false,
            timeout_ms: None,
            hidden: false,
            pane: false,
            program: None,
            words: Vec::new(),
        }
    }

    fn settings_with(policy: OverridePolicy) -> SubagentSettings {
        SubagentSettings {
            stack: vec![SubagentStackEntry {
                provider: "antigravity".to_string(),
                model: "gemini-4-hydrogen".to_string(),
                effort: Some("medium".to_string()),
                enabled: true,
            }],
            default_delegation: Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-4-hydrogen".to_string(),
                effort: Some("medium".to_string()),
            }),
            lightweight_delegation: None,
            browser_delegation: None,
            override_policy: policy,
            default_access_mode: None,
            default_orchestrator: None,
        }
    }

    #[test]
    fn extracts_effort_suffixes_and_normalizes_catalog_aliases() {
        assert_eq!(
            extract_effort_suffix_from_model("Gemini 4 Neon (XHigh)"),
            ("Gemini 4 Neon".to_string(), Some("xhigh".to_string()))
        );
        assert_eq!(
            extract_effort_suffix_from_model("gemini-4-neon-high"),
            ("gemini-4-neon".to_string(), Some("high".to_string()))
        );

        let catalog = sample_catalog();
        assert_eq!(
            normalize_and_match_catalog_model("antigravity", "Google 4 Neon", &catalog),
            Some(("gemini-4-neon".to_string(), None))
        );
        assert_eq!(
            normalize_and_match_catalog_model("antigravity", "Gemini 4 Neon (XHigh)", &catalog),
            Some(("gemini-4-neon".to_string(), Some("xhigh".to_string())))
        );
        assert_eq!(
            normalize_and_match_catalog_model(
                "antigravity",
                "antigravity/gemini-4-hydrogen",
                &catalog
            ),
            Some(("gemini-4-hydrogen".to_string(), None))
        );
    }

    #[test]
    fn falls_back_gracefully_when_explicit_model_unavailable_under_allow_and_ask_override() {
        for policy in [OverridePolicy::Allow, OverridePolicy::Ask] {
            let settings = settings_with(policy);
            let cmd = base_run_cmd(
                Some("antigravity"),
                Some("nonexistent-model-xyz"),
                policy == OverridePolicy::Ask,
            );
            let (resolved, notice) = resolve_live_command_models_or_fallback_with(
                &json!({}),
                &cmd,
                &settings,
                |_| Ok(()),
                |_| sample_catalog(),
                |_, m| {
                    if m == "gemini-4-hydrogen" {
                        Ok(())
                    } else {
                        Err(format!("Unknown model `{m}`"))
                    }
                },
            )
            .expect("should fall back to default stack model");

            assert!(notice.is_some());
            match resolved {
                cli::Command::Run {
                    provider,
                    model,
                    effort,
                    ..
                } => {
                    assert_eq!(provider.as_deref(), Some("antigravity"));
                    assert_eq!(model.as_deref(), Some("gemini-4-hydrogen"));
                    assert_eq!(effort.as_deref(), Some("medium"));
                }
                _ => panic!("expected Run command"),
            }
        }
    }

    #[test]
    fn falls_back_when_explicit_provider_disconnected() {
        let settings = settings_with(OverridePolicy::Allow);
        let cmd = base_run_cmd(Some("grok"), Some("grok-4.7-build-fast"), false);
        let (resolved, notice) = resolve_live_command_models_or_fallback_with(
            &json!({}),
            &cmd,
            &settings,
            |p| {
                if p == "antigravity" {
                    Ok(())
                } else {
                    Err(format!("Provider `{p}` is not connected"))
                }
            },
            |_| sample_catalog(),
            |_, _| Ok(()),
        )
        .expect("should fall back to connected default provider");

        assert!(notice.is_some());
        match resolved {
            cli::Command::Run {
                provider, model, ..
            } => {
                assert_eq!(provider.as_deref(), Some("antigravity"));
                assert_eq!(model.as_deref(), Some("gemini-4-hydrogen"));
            }
            _ => panic!("expected Run command"),
        }
    }

    #[test]
    fn preserves_strict_and_ask_policy_rejections() {
        let strict_settings = settings_with(OverridePolicy::Strict);
        let strict_cmd = base_run_cmd(Some("grok"), Some("grok-4.7-build-fast"), true);
        let err = resolve_live_command_models_or_fallback_with(
            &json!({}),
            &strict_cmd,
            &strict_settings,
            |_| Ok(()),
            |_| sample_catalog(),
            |_, _| Ok(()),
        )
        .expect_err("strict policy must reject out-of-stack even with override_stack");
        assert!(err.contains("strict") || err.contains("stack"));

        let ask_settings = settings_with(OverridePolicy::Ask);
        let ask_cmd = base_run_cmd(Some("grok"), Some("grok-4.7-build-fast"), false);
        let err = resolve_live_command_models_or_fallback_with(
            &json!({}),
            &ask_cmd,
            &ask_settings,
            |_| Ok(()),
            |_| sample_catalog(),
            |_, _| Ok(()),
        )
        .expect_err("ask policy without override_stack must reject out-of-stack");
        assert!(err.contains("override") || err.contains("stack"));
    }

    #[test]
    fn returns_clean_error_when_no_fallback_candidate_is_valid() {
        let settings = settings_with(OverridePolicy::Allow);
        let cmd = base_run_cmd(Some("grok"), Some("grok-4.7-build-fast"), false);
        let err = resolve_live_command_models_or_fallback_with(
            &json!({}),
            &cmd,
            &settings,
            |p| Err(format!("Provider `{p}` offline")),
            |_| Vec::new(),
            |_, _| Ok(()),
        )
        .expect_err("should fail cleanly when all providers are offline");
        assert!(err.contains("grok"));
    }

    #[test]
    fn normalizes_in_stack_alias_before_strict_policy_check() {
        let strict_settings = settings_with(OverridePolicy::Strict);
        let alias_cmd = base_run_cmd(Some("antigravity"), Some("Gemini 4 Hydrogen (High)"), false);
        let (resolved, notice) = resolve_live_command_models_or_fallback_with(
            &json!({}),
            &alias_cmd,
            &strict_settings,
            |_| Ok(()),
            |_| sample_catalog(),
            |_, m| {
                if m == "gemini-4-hydrogen" {
                    Ok(())
                } else {
                    Err(format!("Unknown model `{m}`"))
                }
            },
        )
        .expect("in-stack catalog alias should normalize and pass Strict policy");

        assert!(notice.is_none());
        match resolved {
            cli::Command::Run {
                provider,
                model,
                effort,
                ..
            } => {
                assert_eq!(provider.as_deref(), Some("antigravity"));
                assert_eq!(model.as_deref(), Some("gemini-4-hydrogen"));
                assert_eq!(effort.as_deref(), Some("high"));
            }
            _ => panic!("expected Run command"),
        }
    }
}
