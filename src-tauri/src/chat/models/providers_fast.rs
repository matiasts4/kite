use serde_json::{json, Value};

use super::providers::thread_providers_cache;
use super::{
    cached_provider_models, classify_catalog_availability, provider_binary_present,
    provider_signed_in, THREAD_PROVIDERS,
};
use crate::subagent_settings::{SubagentSettings, SubagentStackEntry};

pub fn project_provider_rows_with_settings(
    raw_providers: &[Value],
    settings: &SubagentSettings,
) -> Value {
    let enabled_stack: Vec<&SubagentStackEntry> =
        settings.stack.iter().filter(|e| e.enabled).collect();
    let stack_active = !enabled_stack.is_empty();
    let default_provider = settings
        .default_delegation
        .as_ref()
        .map(|d| d.provider.as_str());

    let rows: Vec<Value> = raw_providers
        .iter()
        .map(|row| {
            let mut obj = row.as_object().cloned().unwrap_or_default();
            let canon = obj
                .get("provider")
                .and_then(Value::as_str)
                .unwrap_or("");
            let stack_models: Vec<String> = enabled_stack
                .iter()
                .filter(|e| e.provider == canon)
                .map(|e| e.model.clone())
                .collect();
            let in_stack = !stack_active || !stack_models.is_empty();
            let is_default_delegation = default_provider == Some(canon);
            obj.insert("inStack".into(), json!(in_stack));
            obj.insert("stackModels".into(), json!(stack_models));
            obj.insert("isDefaultDelegation".into(), json!(is_default_delegation));
            Value::Object(obj)
        })
        .collect();

    json!({
        "providers": rows,
        "stackActive": stack_active,
        "overridePolicy": settings.override_policy.as_str(),
        "defaultDelegation": settings.default_delegation,
    })
}

fn build_fast_provider_row(canon: &str) -> Value {
    let (binary_present, signed_in, state, models) = if cfg!(test) {
        (false, None, "missing-binary", Vec::new())
    } else {
        let binary_present = provider_binary_present(canon);
        let signed_in = provider_signed_in(canon);
        let state = classify_catalog_availability(binary_present, signed_in);
        let models = if state == "ready" {
            cached_provider_models(canon, None)
        } else {
            Vec::new()
        };
        (binary_present, signed_in, state, models)
    };
    let sample_ids: Vec<String> = models
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str).map(str::to_string))
        .take(5)
        .collect();
    let supports_discovery = !matches!(canon, "claude" | "gemini");
    json!({
        "provider": canon,
        "state": state,
        "binaryPresent": binary_present,
        "signedIn": signed_in,
        "supportsModelDiscovery": supports_discovery,
        "modelCount": models.len(),
        "sampleModels": sample_ids,
    })
}

pub fn discover_thread_providers_fast(settings: &SubagentSettings) -> Value {
    let settings_key = serde_json::to_string(settings).unwrap_or_default();
    if let Some(cached) = thread_providers_cache().peek_raw(true, cfg!(test)) {
        if let Some(raw_providers) = cached.get("providers").and_then(Value::as_array) {
            let projected = project_provider_rows_with_settings(raw_providers, settings);
            if !cfg!(test) {
                thread_providers_cache().store(settings_key, projected.clone());
            }
            return projected;
        }
    }

    let raw_rows: Vec<Value> = std::thread::scope(|s| {
        let handles: Vec<_> = THREAD_PROVIDERS
            .iter()
            .map(|&canon| s.spawn(move || build_fast_provider_row(canon)))
            .collect();
        THREAD_PROVIDERS
            .iter()
            .zip(handles)
            .map(|(&canon, handle)| {
                handle
                    .join()
                    .unwrap_or_else(|_| build_fast_provider_row(canon))
            })
            .collect()
    });

    let projected = project_provider_rows_with_settings(&raw_rows, settings);
    if !cfg!(test) {
        thread_providers_cache().store(settings_key, projected.clone());
    }
    projected
}

pub fn reproject_cached_thread_providers_with_settings(settings: &SubagentSettings) -> Value {
    if let Some(cached) = thread_providers_cache().peek_raw(false, cfg!(test)) {
        if let Some(raw_providers) = cached.get("providers").and_then(Value::as_array) {
            let projected = project_provider_rows_with_settings(raw_providers, settings);
            let settings_key = serde_json::to_string(settings).unwrap_or_default();
            if !cfg!(test) {
                thread_providers_cache().store(settings_key, projected.clone());
            }
            return projected;
        }
    }
    discover_thread_providers_fast(settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::models::providers::ThreadProvidersCache;
    use crate::subagent_settings::{DefaultDelegation, OverridePolicy};
    use std::time::Duration;

    fn sample_raw_rows() -> Vec<Value> {
        vec![
            json!({
                "provider": "grok",
                "state": "ready",
                "binaryPresent": true,
                "signedIn": true,
                "supportsModelDiscovery": true,
                "modelCount": 2,
                "sampleModels": ["grok-4.7-build-fast", "grok-4"],
                "inStack": true,
                "stackModels": [],
                "isDefaultDelegation": false,
            }),
            json!({
                "provider": "antigravity",
                "state": "ready",
                "binaryPresent": true,
                "signedIn": true,
                "supportsModelDiscovery": true,
                "modelCount": 1,
                "sampleModels": ["gemini-3-flash"],
                "inStack": true,
                "stackModels": [],
                "isDefaultDelegation": false,
            }),
            json!({
                "provider": "claude",
                "state": "missing-binary",
                "binaryPresent": false,
                "signedIn": null,
                "supportsModelDiscovery": false,
                "modelCount": 0,
                "sampleModels": [],
                "inStack": true,
                "stackModels": [],
                "isDefaultDelegation": false,
            }),
        ]
    }

    #[test]
    fn project_provider_rows_recomputes_stack_and_default_badges() {
        let raw = sample_raw_rows();
        let settings = SubagentSettings {
            stack: vec![
                SubagentStackEntry {
                    provider: "grok".into(),
                    model: "grok-4.7-build-fast".into(),
                    effort: Some("low".into()),
                    enabled: true,
                },
                SubagentStackEntry {
                    provider: "claude".into(),
                    model: "claude-sonnet-4-6".into(),
                    effort: None,
                    enabled: false,
                },
            ],
            default_delegation: Some(DefaultDelegation {
                provider: "grok".into(),
                model: "grok-4.7-build-fast".into(),
                effort: Some("low".into()),
            }),
            lightweight_delegation: None,
            default_orchestrator: None,
            browser_delegation: None,
            override_policy: OverridePolicy::Strict,
            default_access_mode: None,
        };

        let projected = project_provider_rows_with_settings(&raw, &settings);
        assert_eq!(projected["stackActive"], json!(true));
        assert_eq!(projected["overridePolicy"], json!("strict"));
        assert_eq!(projected["defaultDelegation"]["provider"], json!("grok"));

        let rows = projected["providers"].as_array().unwrap();
        assert_eq!(rows[0]["provider"], json!("grok"));
        assert_eq!(rows[0]["inStack"], json!(true));
        assert_eq!(rows[0]["stackModels"], json!(["grok-4.7-build-fast"]));
        assert_eq!(rows[0]["isDefaultDelegation"], json!(true));

        assert_eq!(rows[1]["provider"], json!("antigravity"));
        assert_eq!(rows[1]["inStack"], json!(false));
        assert_eq!(rows[1]["stackModels"], json!([]));
        assert_eq!(rows[1]["isDefaultDelegation"], json!(false));

        // Disabled stack entry does not mark claude as inStack.
        assert_eq!(rows[2]["provider"], json!("claude"));
        assert_eq!(rows[2]["inStack"], json!(false));
        assert_eq!(rows[2]["stackModels"], json!([]));
    }

    #[test]
    fn project_provider_rows_with_empty_stack_marks_all_in_stack() {
        let raw = sample_raw_rows();
        let settings = SubagentSettings::default();
        let projected = project_provider_rows_with_settings(&raw, &settings);
        assert_eq!(projected["stackActive"], json!(false));
        assert_eq!(projected["overridePolicy"], json!("ask"));
        for row in projected["providers"].as_array().unwrap() {
            assert_eq!(row["inStack"], json!(true));
            assert_eq!(row["stackModels"], json!([]));
            assert_eq!(row["isDefaultDelegation"], json!(false));
        }
    }

    #[test]
    fn reproject_cached_thread_providers_returns_all_providers_with_settings() {
        let settings = SubagentSettings {
            stack: vec![SubagentStackEntry {
                provider: "codex".into(),
                model: "gpt-5.4".into(),
                effort: None,
                enabled: true,
            }],
            default_delegation: Some(DefaultDelegation {
                provider: "codex".into(),
                model: "gpt-5.4".into(),
                effort: None,
            }),
            override_policy: OverridePolicy::Allow,
            ..SubagentSettings::default()
        };

        let result = reproject_cached_thread_providers_with_settings(&settings);
        assert_eq!(result["stackActive"], json!(true));
        assert_eq!(result["overridePolicy"], json!("allow"));
        let rows = result["providers"].as_array().unwrap();
        assert_eq!(rows.len(), THREAD_PROVIDERS.len());
        let codex = rows.iter().find(|r| r["provider"] == "codex").unwrap();
        assert_eq!(codex["inStack"], json!(true));
        assert_eq!(codex["stackModels"], json!(["gpt-5.4"]));
        assert_eq!(codex["isDefaultDelegation"], json!(true));
    }

    #[test]
    fn thread_providers_cache_peek_raw_and_store_roundtrip() {
        let cache = ThreadProvidersCache::new(Duration::from_secs(60));
        assert!(cache.peek_raw(true, false).is_none());

        let initial = project_provider_rows_with_settings(
            &sample_raw_rows(),
            &SubagentSettings::default(),
        );
        cache.store("initial".into(), initial);

        let cached = cache.peek_raw(true, false).expect("cached value");
        let raw = cached["providers"].as_array().unwrap();
        let updated_settings = SubagentSettings {
            stack: vec![SubagentStackEntry {
                provider: "antigravity".into(),
                model: "gemini-3-flash".into(),
                effort: None,
                enabled: true,
            }],
            ..SubagentSettings::default()
        };
        let reprojected = project_provider_rows_with_settings(raw, &updated_settings);
        cache.store("updated".into(), reprojected.clone());

        let fetched = cache.peek_raw(false, false).unwrap();
        assert_eq!(fetched["stackActive"], json!(true));
        let agy = fetched["providers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["provider"] == "antigravity")
            .unwrap();
        assert_eq!(agy["inStack"], json!(true));
        assert_eq!(agy["stackModels"], json!(["gemini-3-flash"]));
    }
}
