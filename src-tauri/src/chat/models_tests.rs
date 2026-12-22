    use super::*;
    use serde_json::{json, Value};

    fn ids(raw: &str) -> Vec<String> {
        parse_opencode_models(raw)
            .iter()
            .filter_map(|model| model.get("id").and_then(|value| value.as_str()))
            .map(str::to_string)
            .collect()
    }

    #[test]
    fn catalog_availability_names_the_three_empty_signals() {
        assert_eq!(classify_catalog_availability(false, None), "missing-binary");
        assert_eq!(classify_catalog_availability(false, Some(true)), "missing-binary");
        assert_eq!(classify_catalog_availability(true, Some(false)), "signed-out");
        assert_eq!(classify_catalog_availability(true, Some(true)), "ready");
        assert_eq!(classify_catalog_availability(true, None), "ready");
    }

    #[test]
    fn providers_without_a_list_command_return_no_invented_models() {
        for provider in ["claude", "gemini", "codex"] {
            let value = provider_models(provider, true);
            let models = value
                .get("models")
                .and_then(|entry| entry.as_array())
                .cloned()
                .unwrap_or_default();
            assert!(
                models.is_empty(),
                "{provider} returned invented models: {models:?}"
            );
        }
    }

    #[test]
    fn parses_provider_model_lines_and_drops_duplicates() {
        let raw = "google/gemini-3.1-pro-preview\n\nnot-a-model\ngoogle/gemini-3.1-pro-preview\nopenai/gpt-5.6-sol\n";
        assert_eq!(
            ids(raw),
            vec![
                "google/gemini-3.1-pro-preview".to_string(),
                "openai/gpt-5.6-sol".to_string()
            ]
        );
    }

    #[test]
    fn rejects_ids_with_whitespace_or_an_invalid_start() {
        let raw = "google/gemini 3\n-/bad\n/model\nok/model-1\n";
        assert_eq!(ids(raw), vec!["ok/model-1".to_string()]);
    }

    #[test]
    fn a_list_without_a_provider_prefix_yields_no_models() {
        assert!(ids("auto\ncomposer\ndefault\n").is_empty());
    }

    #[test]
    fn parses_grok_models_output() {
        let raw = "You are logged in with grok.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.7-build-fast\n  - grok-4.6\n  - grok-4.5\n";
        let parsed: Vec<String> = parse_grok_models(raw)
            .iter()
            .filter_map(|model| model.get("id").and_then(|value| value.as_str()))
            .map(str::to_string)
            .collect();
        assert_eq!(
            parsed,
            vec![
                "grok-4.7".to_string(),
                "grok-4.7-build-fast".to_string(),
                "grok-4.6".to_string(),
                "grok-4.5".to_string()
            ]
        );
    }

    #[test]
    fn parses_grok_models_when_the_default_is_not_in_the_list() {
        let raw = "You logged in with grok.com.\nDefault model: grok-4.6 (not in list below)\nAvailable models:\n";
        let parsed: Vec<String> = parse_grok_models(raw)
            .iter()
            .filter_map(|model| model.get("id").and_then(|value| value.as_str()))
            .map(str::to_string)
            .collect();
        assert_eq!(parsed, vec!["grok-4.6".to_string()]);
    }

    #[test]
    fn parses_grok_catalog_names_effort_and_skips_hidden() {
        let raw = r#"{
            "models": {
                "grok-4.7": {
                    "info": {
                        "name": "Grok 4.7",
                        "description": "Frontier",
                        "hidden": false,
                        "supports_reasoning_effort": true,
                        "reasoning_effort": "high",
                        "reasoning_efforts": [
                            {"id": "xhigh"},
                            {"id": "high"},
                            {"id": "medium"},
                            {"id": "low"}
                        ]
                    }
                },
                "grok-4.5": {
                    "info": {
                        "name": "Grok 4.5",
                        "hidden": false,
                        "supports_reasoning_effort": true,
                        "reasoning_effort": "low",
                        "reasoning_efforts": [{"id": "high"}, {"id": "medium"}, {"id": "low"}]
                    }
                },
                "grok-hidden": {
                    "info": {
                        "name": "Hidden",
                        "hidden": true,
                        "supports_reasoning_effort": true,
                        "reasoning_efforts": [{"id": "low"}, {"id": "high"}]
                    }
                }
            }
        }"#;
        let parsed = parse_grok_catalog_models(raw);
        let ids: Vec<&str> = parsed
            .iter()
            .filter_map(|model| model.get("id").and_then(|value| value.as_str()))
            .collect();
        assert_eq!(ids.len(), 2);
        assert!(ids.contains(&"grok-4.7"));
        assert!(ids.contains(&"grok-4.5"));
        assert!(!ids.contains(&"grok-hidden"));
        let seven = parsed
            .iter()
            .find(|model| model.get("id").and_then(|value| value.as_str()) == Some("grok-4.7"))
            .expect("grok-4.7");
        assert_eq!(seven.get("name").and_then(|value| value.as_str()), Some("Grok 4.7"));
        assert_eq!(seven.get("supportsEffort").and_then(|value| value.as_bool()), Some(true));
        let levels: Vec<&str> = seven
            .get("effortLevels")
            .and_then(|value| value.as_array())
            .unwrap()
            .iter()
            .filter_map(|value| value.as_str())
            .collect();
        assert_eq!(levels, vec!["low", "medium", "high", "xhigh"]);
        assert_eq!(seven.get("defaultEffort").and_then(|value| value.as_str()), Some("high"));
        let five = parsed
            .iter()
            .find(|model| model.get("id").and_then(|value| value.as_str()) == Some("grok-4.5"))
            .expect("grok-4.5");
        let five_levels: Vec<&str> = five
            .get("effortLevels")
            .and_then(|value| value.as_array())
            .unwrap()
            .iter()
            .filter_map(|value| value.as_str())
            .collect();
        assert_eq!(five_levels, vec!["low", "medium", "high"]);
    }

    #[test]
    fn parses_cursor_models_output() {
        let raw = "Available models\n\nauto - Auto (current, default)\ngpt-5.3-codex-low - Codex 5.3 Low\ngpt-5.3-codex - Codex 5.3\n";
        let parsed = parse_cursor_models(raw);
        let ids: Vec<&str> = parsed
            .iter()
            .filter_map(|model| model.get("id").and_then(|value| value.as_str()))
            .collect();
        assert_eq!(ids, vec!["auto", "gpt-5.3-codex-low", "gpt-5.3-codex"]);
        let names: Vec<&str> = parsed
            .iter()
            .filter_map(|model| model.get("name").and_then(|value| value.as_str()))
            .collect();
        assert_eq!(names[1], "Codex 5.3 Low");
    }

    #[test]
    fn parses_opencode_agents_default_and_custom() {
        let agents = provider_agents("opencode");
        assert!(agents.iter().any(|a| a.get("id").and_then(|v| v.as_str()) == Some("build")));
        assert!(agents.iter().any(|a| a.get("id").and_then(|v| v.as_str()) == Some("plan")));
        // If local opencode.json exists, gentle-orchestrator should be present
        if std::path::Path::new(&format!("{}/.config/opencode/opencode.json", std::env::var("USERPROFILE").unwrap_or_default())).is_file() {
            assert!(agents.iter().any(|a| a.get("id").and_then(|v| v.as_str()) == Some("gentle-orchestrator")));
        }
    }

    #[test]
    fn sorts_effort_levels_in_canonical_progression() {
        let mut tiers = vec![
            "high".to_string(),
            "ultra".to_string(),
            "overthinking".to_string(),
            "max".to_string(),
            "minimal".to_string(),
            "low".to_string(),
            "xhigh".to_string(),
            "medium".to_string(),
        ];
        sort_effort_levels(&mut tiers);
        assert_eq!(
            tiers,
            vec!["minimal", "low", "medium", "high", "xhigh", "overthinking", "max", "ultra"]
        );
        assert_eq!(
            clamp_effort_to_levels(
                "overthinking",
                &["low".to_string(), "medium".to_string(), "high".to_string(), "xhigh".to_string()]
            ),
            Some("xhigh".to_string())
        );
        assert_eq!(
            clamp_effort_to_levels(
                "overthinking",
                &["low".to_string(), "medium".to_string(), "high".to_string(), "overthinking".to_string()]
            ),
            Some("overthinking".to_string())
        );
        assert_eq!(
            sanitize_antigravity_cli_effort(Some("gemini-4-neon"), Some("overthinking")),
            Some("xhigh".to_string())
        );
    }

    #[test]
    fn parses_agy_models_merging_effort_suffixes() {
        let raw = "gemini-4-argon-medium\tGemini 4 Argon (Medium)\ngemini-4-argon-high\tGemini 4 Argon (High)\ngemini-4-argon-low\tGemini 4 Argon (Low)\n";
        let parsed = parse_agy_models(raw);
        assert_eq!(parsed.len(), 1);
        let model = &parsed[0];
        assert_eq!(model.get("id").and_then(|v| v.as_str()), Some("gemini-4-argon"));
        assert_eq!(model.get("supportsEffort").and_then(|v| v.as_bool()), Some(true));
        let levels: Vec<&str> = model
            .get("effortLevels")
            .and_then(|v| v.as_array())
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(levels, vec!["low", "medium", "high"]);
        assert_eq!(model.get("defaultEffort").and_then(|v| v.as_str()), Some("medium"));
    }

    #[test]
    fn parses_opencode_models_with_custom_variants_and_names() {
        let config = json!({
            "provider": {
                "google": {
                    "models": {
                        "gemini-3-flash": {
                            "name": "Gemini 3 Flash Custom",
                            "variants": {
                                "high": { "thinkingLevel": "high" },
                                "low": { "thinkingLevel": "low" },
                                "minimal": { "thinkingLevel": "minimal" },
                                "medium": { "thinkingLevel": "medium" }
                            }
                        },
                        "claude-opus-thinking": {
                            "name": "Claude Opus Thinking",
                            "variants": {
                                "low": {},
                                "max": {}
                            }
                        }
                    }
                }
            },
            "model": "google/gemini-3-flash",
            "variant": "high"
        });

        let raw = "google/gemini-3-flash\ngoogle/claude-opus-thinking\n";
        let models = parse_opencode_models_inner(raw, Some(&config));
        assert_eq!(models.len(), 2);

        let flash = &models[0];
        assert_eq!(flash.get("name").and_then(|v| v.as_str()), Some("Gemini 3 Flash Custom"));
        assert_eq!(flash.get("supportsEffort").and_then(|v| v.as_bool()), Some(true));
        let flash_levels: Vec<&str> = flash
            .get("effortLevels")
            .and_then(|v| v.as_array())
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(flash_levels, vec!["minimal", "low", "medium", "high"]);
        assert_eq!(flash.get("defaultEffort").and_then(|v| v.as_str()), Some("high"));

        let opus = &models[1];
        assert_eq!(opus.get("name").and_then(|v| v.as_str()), Some("Claude Opus Thinking"));
        let opus_levels: Vec<&str> = opus
            .get("effortLevels")
            .and_then(|v| v.as_array())
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(opus_levels, vec!["low", "max"]);
    }

    #[test]
    fn parses_agy_models_collapsing_an_ultra_suffix() {
        let raw = "gemini-4-argon-ultra\tGemini 4 Argon (Ultra)\ngemini-4-argon-low\tGemini 4 Argon (Low)\ngemini-4-argon-max\tGemini 4 Argon (Max)\n";
        let parsed = parse_agy_models(raw);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].get("id").and_then(|v| v.as_str()), Some("gemini-4-argon"));
        assert_eq!(parsed[0].get("name").and_then(|v| v.as_str()), Some("Gemini 4 Argon"));
        let levels: Vec<&str> = parsed[0]
            .get("effortLevels")
            .and_then(|v| v.as_array())
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(levels, vec!["low", "max", "ultra"]);
    }

    #[test]
    fn a_single_agy_tier_does_not_advertise_effort() {
        let parsed = parse_agy_models("plain-ultra\tPlain (Ultra)\n");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].get("supportsEffort").and_then(|v| v.as_bool()), Some(false));
        assert!(parsed[0].get("effortLevels").is_none());
    }

    #[test]
    fn parses_agy_models_without_fabricating_effort_for_untiered_orchestrators() {
        let raw = "\
gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)
gemini-4-neon-high\tGemini 4 Neon (High)
gemini-4-neon-medium\tGemini 4 Neon (Medium)
gemini-4-neon-low\tGemini 4 Neon (Low)
gemini-pro-orchestrator-neon\tOrchestrator (Neon)
gemini-pro-orchestrator\tOrchestrator (Carbon)
gemini-pro-orchestrator-argon\tOrchestrator (Argon)
gpt-oss-120b-medium\tGPT-OSS 120B (Medium)
";
        let parsed = parse_agy_models(raw);

        let neon = parsed
            .iter()
            .find(|m| m.get("id").and_then(Value::as_str) == Some("gemini-4-neon"))
            .expect("gemini-4-neon");
        assert_eq!(neon.get("name").and_then(Value::as_str), Some("Gemini 4 Neon"));
        assert_eq!(neon.get("supportsEffort").and_then(Value::as_bool), Some(true));
        let neon_levels: Vec<&str> = neon
            .get("effortLevels")
            .and_then(Value::as_array)
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert_eq!(neon_levels, vec!["low", "medium", "high", "xhigh"]);

        for orch_id in [
            "gemini-pro-orchestrator-neon",
            "gemini-pro-orchestrator",
            "gemini-pro-orchestrator-argon",
        ] {
            let orch = parsed
                .iter()
                .find(|m| m.get("id").and_then(Value::as_str) == Some(orch_id))
                .unwrap_or_else(|| panic!("missing {orch_id}"));
            assert_eq!(
                orch.get("supportsEffort").and_then(Value::as_bool),
                Some(false),
                "{orch_id} must not fabricate supportsEffort=true"
            );
            assert!(
                orch.get("effortLevels").is_none(),
                "{orch_id} must not fabricate effortLevels: {orch}"
            );
            assert!(
                orch.get("defaultEffort").is_none(),
                "{orch_id} must not fabricate defaultEffort: {orch}"
            );
        }

        let oss = parsed
            .iter()
            .find(|m| m.get("id").and_then(Value::as_str) == Some("gpt-oss-120b"))
            .expect("gpt-oss-120b");
        assert_eq!(oss.get("supportsEffort").and_then(Value::as_bool), Some(false));
        assert!(oss.get("effortLevels").is_none());
    }

    #[test]
    fn resolve_model_effort_from_catalog_omits_unsupported_and_clamps_out_of_range_tiers() {
        let models = parse_agy_models(
            "\
gemini-4-neon-high\tGemini 4 Neon (High)
gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)
gemini-4-neon-medium\tGemini 4 Neon (Medium)
gemini-4-neon-low\tGemini 4 Neon (Low)
gemini-4-argon-high\tGemini 4 Argon (High)
gemini-4-argon-medium\tGemini 4 Argon (Medium)
gemini-4-argon-low\tGemini 4 Argon (Low)
gemini-pro-orchestrator-neon\tOrchestrator (Neon)
gpt-oss-120b-medium\tGPT-OSS 120B (Medium)
",
        );

        assert_eq!(
            resolve_model_effort_from_catalog(
                "antigravity",
                &models,
                Some("gemini-pro-orchestrator-neon"),
                Some("high"),
            ),
            None
        );
        assert_eq!(
            resolve_model_effort_from_catalog(
                "antigravity",
                &models,
                Some("gpt-oss-120b"),
                Some("high"),
            ),
            None
        );
        assert_eq!(
            resolve_model_effort_from_catalog(
                "antigravity",
                &models,
                Some("gemini-4-argon"),
                Some("xhigh"),
            )
            .as_deref(),
            Some("high")
        );
        assert_eq!(
            resolve_model_effort_from_catalog(
                "antigravity",
                &models,
                Some("gemini-4-neon"),
                Some("minimal"),
            )
            .as_deref(),
            Some("low")
        );
        assert_eq!(
            resolve_model_effort_from_catalog(
                "antigravity",
                &models,
                Some("gemini-4-neon"),
                Some("xhigh"),
            )
            .as_deref(),
            Some("xhigh")
        );
    }

    #[test]
    fn disk_model_cache_rejects_unversioned_legacy_entries_and_accepts_current_schema() {
        let path = std::env::temp_dir().join(format!(
            "kite-model-cache-schema-{}.json",
            uuid::Uuid::new_v4()
        ));
        let legacy = json!({
            "antigravity|": {
                "cachedAtUnixMs": now_unix_ms(),
                "models": [
                    {
                        "id": "gemini-pro-orchestrator-neon",
                        "supportsEffort": true,
                        "effortLevels": ["minimal", "low", "medium", "high"]
                    }
                ]
            }
        });
        std::fs::write(&path, serde_json::to_vec_pretty(&legacy).unwrap()).unwrap();
        assert!(
            load_provider_models_from_disk_at(&path, "antigravity|").is_none(),
            "legacy unversioned disk cache entry must miss so poisoned effort tiers refresh"
        );

        let clean = parse_agy_models("gemini-pro-orchestrator-neon\tOrchestrator (Neon)\n");
        save_provider_models_to_disk_at(&path, "antigravity|", &clean);
        let loaded = load_provider_models_from_disk_at(&path, "antigravity|")
            .expect("current schema version cache entry must load");
        assert_eq!(loaded.len(), 1);
        assert_eq!(
            loaded[0].get("supportsEffort").and_then(Value::as_bool),
            Some(false)
        );
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn disk_model_cache_promotion_keeps_the_entry_age() {
        let path = std::env::temp_dir().join(format!(
            "kite-model-cache-age-{}.json",
            uuid::Uuid::new_v4()
        ));
        let twenty_minutes_ms: i64 = 20 * 60 * 1000;
        let entry = json!({
            "antigravity|": {
                "schemaVersion": DISK_CACHE_SCHEMA_VERSION,
                "cachedAtUnixMs": now_unix_ms() - twenty_minutes_ms,
                "models": [{ "id": "gemini-4-neon", "name": "Gemini 4 Neon" }]
            }
        });
        std::fs::write(&path, serde_json::to_vec_pretty(&entry).unwrap()).unwrap();

        let (models, age) = load_provider_models_from_disk_with_age_at(&path, "antigravity|")
            .expect("fresh-schema entry inside the disk TTL must load");
        assert_eq!(models.len(), 1);
        assert!(age >= std::time::Duration::from_secs(20 * 60), "age {age:?} must reflect the disk timestamp");
        assert!(
            cached_instant_for_age(age).elapsed() >= MODEL_CACHE_TTL,
            "a 20-minute-old disk entry must be expired for the 15-minute memory TTL"
        );
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn disk_model_cache_stale_loader_preserves_expired_valid_schema_entries() {
        let path = std::env::temp_dir().join(format!(
            "kite-model-cache-stale-{}.json",
            uuid::Uuid::new_v4()
        ));
        let twelve_hours_ms: i64 = 12 * 3600 * 1000;
        let entry = json!({
            "antigravity|": {
                "schemaVersion": DISK_CACHE_SCHEMA_VERSION,
                "cachedAtUnixMs": now_unix_ms() - twelve_hours_ms,
                "models": [{ "id": "gemini-helium", "name": "Gemini Helium" }]
            }
        });
        std::fs::write(&path, serde_json::to_vec_pretty(&entry).unwrap()).unwrap();

        assert!(
            load_provider_models_from_disk_with_age_at(&path, "antigravity|").is_none(),
            "fresh disk loader must still expire past DISK_CACHE_TTL_MS"
        );
        let (stale_models, age) =
            load_provider_models_stale_from_disk_with_age_at(&path, "antigravity|")
                .expect("stale loader must keep valid-schema saved models after restart");
        assert_eq!(stale_models.len(), 1);
        assert!(age >= std::time::Duration::from_secs(12 * 3600));

        let payload = catalog_payload_with_stale("antigravity", &stale_models, true, true);
        assert_eq!(payload.get("cached").and_then(Value::as_bool), Some(true));
        assert_eq!(payload.get("stale").and_then(Value::as_bool), Some(true));
        let fresh_payload = catalog_payload("antigravity", &stale_models, true);
        assert!(fresh_payload.get("stale").is_none());

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn formats_unseen_and_namespaced_model_ids_without_hardcoded_models() {
        assert_eq!(format_model_display_name("gemini-helium"), "Gemini Helium");
        assert_eq!(format_model_display_name("gemini-helium-xhigh"), "Gemini Helium");
        assert_eq!(format_model_display_name("gemini-quantum-9"), "Gemini Quantum 9");
        assert_eq!(format_model_display_name("claude-opus-5-5"), "Claude Opus 5.5");
        assert_eq!(format_model_display_name("claude-haiku-4-5-20251001"), "Claude Haiku 4.5");
        assert_eq!(format_model_display_name("grok-4.7"), "Grok 4.7");
        assert_eq!(format_model_display_name("gpt-oss-120b-medium"), "GPT OSS 120B");
        assert_eq!(format_model_display_name("o3-mini"), "o3 Mini");
        assert_eq!(format_model_display_name("deepseek-r1"), "DeepSeek R1");
        assert_eq!(format_model_display_name("models/gemini-helium"), "Gemini Helium");
        assert_eq!(format_model_display_name("xai/grok-4.7"), "xAI · Grok 4.7");
        assert_eq!(
            format_model_display_name("opencode/deepseek-v4.1-flash-free"),
            "OpenCode · DeepSeek v4.1 Flash Free"
        );
        assert_eq!(
            format_model_display_name("Orchestrator (Neon)"),
            "Orchestrator (Neon)"
        );
        assert_eq!(format_model_display_name("GPT-4o"), "GPT-4o");

        let grok = parse_grok_models("Default model: grok-4.7\n");
        assert_eq!(grok[0].get("name").and_then(Value::as_str), Some("Grok 4.7"));
        let agy = parse_agy_models("gemini-helium-xhigh\ngemini-helium-low\n");
        assert_eq!(agy[0].get("id").and_then(Value::as_str), Some("gemini-helium"));
        assert_eq!(agy[0].get("name").and_then(Value::as_str), Some("Gemini Helium"));
    }

    #[test]
    fn grok_text_list_has_no_invented_effort_until_the_catalog_says_so() {
        let raw = "Available models:\n  * grok-4.7 (default)\n  - grok-4.5\n";
        let mut models = parse_grok_models(raw);
        assert_eq!(models[0].get("supportsEffort").and_then(|v| v.as_bool()), Some(false));

        let catalog = r#"{
            "models": {
                "grok-4.7": {
                    "info": {
                        "supports_reasoning_effort": true,
                        "reasoning_effort": "high",
                        "reasoning_efforts": [
                            {"id": "xhigh"},
                            {"id": "high"},
                            {"id": "medium"},
                            {"id": "low"}
                        ]
                    }
                },
                "grok-4.5": {
                    "info": {
                        "supports_reasoning_effort": true,
                        "reasoning_effort": "low",
                        "reasoning_efforts": [{"id": "minimal"}]
                    }
                }
            }
        }"#;
        let menus = parse_grok_effort_menus(catalog);
        apply_grok_effort_menus(&mut models, &menus);

        assert_eq!(models[0].get("supportsEffort").and_then(|v| v.as_bool()), Some(true));
        let levels: Vec<&str> = models[0]
            .get("effortLevels")
            .and_then(|v| v.as_array())
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(levels, vec!["low", "medium", "high", "xhigh"]);
        assert_eq!(models[0].get("defaultEffort").and_then(|v| v.as_str()), Some("high"));
        assert_eq!(models[1].get("supportsEffort").and_then(|v| v.as_bool()), Some(false));
        assert!(models[1].get("effortLevels").is_none());
    }

    #[test]
    fn opencode_variants_include_ultra_and_a_single_variant_stays_off() {
        let config = json!({
            "provider": {
                "xai": {
                    "models": {
                        "grok-ceiling": {
                            "name": "Grok Ceiling",
                            "variants": { "low": {}, "ultra": {}, "high": {} }
                        },
                        "solo": {
                            "name": "Solo",
                            "variants": { "ultra": {} }
                        }
                    }
                }
            }
        });
        let models = parse_opencode_models_inner("xai/grok-ceiling\nxai/solo\n", Some(&config));
        let ceiling = &models[0];
        let levels: Vec<&str> = ceiling
            .get("effortLevels")
            .and_then(|v| v.as_array())
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(levels, vec!["low", "high", "ultra"]);
        assert_eq!(models[1].get("supportsEffort").and_then(|v| v.as_bool()), Some(false));
    }

    #[test]
    fn canonical_thread_provider_id_maps_common_cli_aliases() {
        assert_eq!(canonical_thread_provider_id("antigravity"), Some("antigravity"));
        assert_eq!(canonical_thread_provider_id("agy"), Some("antigravity"));
        assert_eq!(canonical_thread_provider_id("claude-code"), Some("claude"));
        assert_eq!(canonical_thread_provider_id("open-code"), Some("opencode"));
        assert_eq!(canonical_thread_provider_id("cursor-agent"), Some("cursor"));
        assert_eq!(canonical_thread_provider_id("bogus"), None);
    }

    #[test]
    fn validate_provider_model_with_catalog_rejects_discontinued_or_missing_models() {
        let grok_catalog = json!({
            "provider": "grok",
            "catalogState": "ready",
            "models": [
                { "id": "grok-4.7", "name": "grok-4.7" },
                { "id": "grok-4.7-build-fast", "name": "grok-4.7-build-fast" }
            ]
        });
        assert!(validate_provider_model_with_catalog("grok", "grok-4.7-build-fast", &grok_catalog).is_ok());

        let err = validate_provider_model_with_catalog("grok", "grok-3-mini", &grok_catalog)
            .expect_err("stale grok-3-mini must be rejected when live catalog excludes it");
        assert!(err.contains("grok-3-mini"));
        assert!(err.contains("grok-4.7-build-fast"));

        let missing_catalog = json!({
            "provider": "cursor",
            "catalogState": "missing-binary",
            "models": []
        });
        let missing_err = validate_provider_model_with_catalog("cursor", "auto", &missing_catalog)
            .expect_err("missing-binary provider must fail");
        assert!(missing_err.contains("missing-binary"));

        // Ready provider without a model listing command (e.g. claude) stays flexible
        // for its own family while still rejecting incompatible cross-vendor model IDs.
        let claude_catalog = json!({
            "provider": "claude",
            "catalogState": "ready",
            "models": []
        });
        assert!(validate_provider_model_with_catalog("claude", "claude-sonnet-4-6", &claude_catalog).is_ok());
        assert!(validate_provider_model_with_catalog("claude", "grok-code-fast", &claude_catalog).is_err());
        assert!(model_likely_belongs_to_another_provider("antigravity", "gpt-5-codex"));
        assert!(!model_likely_belongs_to_another_provider("antigravity", "gpt-oss-120b"));
    }

    #[test]
    fn thread_providers_cache_hits_keys_by_settings_and_invalidates_on_writes() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::time::Duration;

        let cache = ThreadProvidersCache::new(Duration::from_secs(60));
        let calls = AtomicUsize::new(0);

        let a = cache.get_or_compute("settings-v1", false, false, || {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            json!({ "call": n })
        });
        let b = cache.get_or_compute("settings-v1", false, false, || {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            json!({ "call": n })
        });
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(a["call"], json!(1));
        assert_eq!(b["call"], json!(1));

        // Settings fingerprint change invalidates hit automatically.
        let c = cache.get_or_compute("settings-v2", false, false, || {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            json!({ "call": n })
        });
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(c["call"], json!(2));

        // Explicit write invalidation clears entry.
        cache.invalidate();
        let d = cache.get_or_compute("settings-v2", false, false, || {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            json!({ "call": n })
        });
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        assert_eq!(d["call"], json!(3));

        // Explicit refresh=true recomputes.
        let e = cache.get_or_compute("settings-v2", true, false, || {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            json!({ "call": n })
        });
        assert_eq!(calls.load(Ordering::SeqCst), 4);
        assert_eq!(e["call"], json!(4));
    }

    #[test]
    fn all_providers_default_to_and_accept_full_access_mode() {
        for provider in crate::chat::models::THREAD_PROVIDERS {
            assert_eq!(default_mode(provider), "fullAccess", "{provider} should default to fullAccess");
            assert!(mode_ok(provider, "fullAccess"), "{provider} should accept fullAccess");
            assert!(mode_ok(provider, "acceptEdits"), "{provider} should accept acceptEdits");
            assert!(mode_ok(provider, "readOnly"), "{provider} should accept readOnly");
        }
    }

    #[test]
    fn chat_provider_descriptor_classifies_all_four_states_and_exposes_23_providers() {
        use crate::chat::models::{build_chat_provider_descriptor_with, list_chat_providers_snapshot, THREAD_PROVIDERS};

        assert_eq!(THREAD_PROVIDERS.len(), 23);
        let snap = list_chat_providers_snapshot();
        let list = snap["providers"].as_array().expect("providers array");
        assert_eq!(list.len(), 23);

        let missing = build_chat_provider_descriptor_with("copilot", false, None, None, None, vec![]);
        assert_eq!(missing["status"], "missing-binary");
        assert_eq!(missing["accountHomeVariable"], "COPILOT_HOME");
        assert_eq!(missing["transportKind"], "acp");

        let too_old = build_chat_provider_descriptor_with(
            "grok",
            true,
            Some("1.0.50"),
            Some(false),
            Some(true),
            vec![],
        );
        assert_eq!(too_old["status"], "too-old");
        assert_eq!(too_old["minVersion"], "1.0.77");
        assert_eq!(too_old["detectedVersion"], "1.0.50");

        let signed_out = build_chat_provider_descriptor_with(
            "codex",
            true,
            Some("0.167.0"),
            Some(true),
            Some(false),
            vec![],
        );
        assert_eq!(signed_out["status"], "signed-out");
        assert_eq!(signed_out["transportKind"], "codex-app-server");
        assert_eq!(signed_out["accountHomeVariable"], "CODEX_HOME");

        let ready = build_chat_provider_descriptor_with(
            "pi",
            true,
            Some("1.5.0"),
            Some(true),
            Some(true),
            vec![],
        );
        assert_eq!(ready["status"], "ready");
        assert_eq!(ready["transportKind"], "pi-rpc");
        assert_eq!(ready["accountHomeVariable"], "PI_CODING_AGENT_DIR");
    }

    #[test]
    fn antigravity_orchestrator_config_formats_parses_and_reads_settings_with_bom() {
        let raw_catalog = "\
gemini-4-neon-low\tGemini 4 Neon (Low)
gemini-4-neon-medium\tGemini 4 Neon (Medium)
gemini-4-neon-high\tGemini 4 Neon (High)
gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)
gemini-4-carbon-medium\tGemini 4 Carbon (Medium)
gemini-4-carbon-high\tGemini 4 Carbon (High)
gemini-4-argon-low\tGemini 4 Argon (Low)
gemini-4-argon-high\tGemini 4 Argon (High)
gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)
gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)
gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)
gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)
claude-opus-5-5-low\tClaude Opus 5.5 (Low)
claude-opus-5-5-high\tClaude Opus 5.5 (High)
claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)
claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)
claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)
gemini-pro-orchestrator-neon\tOrchestrator (Neon)
gemini-pro-orchestrator\tOrchestrator (Carbon)
gemini-pro-orchestrator-argon\tOrchestrator (Argon)
";
        let models = parse_agy_models(raw_catalog);

        // Role serialization formats "<Model Name> (<Tier>)" and clamps unsupported tiers
        assert_eq!(
            format_agy_orchestrator_role("gemini-4-neon", "xhigh", &models).as_deref(),
            Some("Gemini 4 Neon (XHigh)")
        );
        assert_eq!(
            format_agy_orchestrator_role("claude-sonnet-5-5", "xhigh", &models).as_deref(),
            Some("Claude Sonnet 5.5 (High)")
        );
        assert_eq!(
            parse_agy_orchestrator_role("Gemini 4 Neon (XHigh)", &models),
            Some(OrchestratorRoleSelection {
                model_id: "gemini-4-neon".to_string(),
                effort: "xhigh".to_string(),
            })
        );
        assert_eq!(
            parse_agy_orchestrator_role("claude-sonnet-5-5-medium", &models),
            Some(OrchestratorRoleSelection {
                model_id: "claude-sonnet-5-5".to_string(),
                effort: "medium".to_string(),
            })
        );

        let settings_dir = std::env::temp_dir().join(format!(
            "kite-agy-orch-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&settings_dir).unwrap();
        let settings_path = settings_dir.join("settings.json");

        // Missing file fails safely to empty selection
        let missing = read_agy_orchestrator_settings_at(&settings_path, &models);
        assert_eq!(missing, OrchestratorSelection::default());

        // Malformed file fails safely to empty selection
        std::fs::write(&settings_path, "{broken").unwrap();
        assert_eq!(
            read_agy_orchestrator_settings_at(&settings_path, &models),
            OrchestratorSelection::default()
        );

        // BOM + valid orchestrator role settings (plus disallowed role filtered out)
        let bom_json = "\u{FEFF}{\"orchestrator\":{\"planner\":\"Gemini 4 Carbon (High)\",\"executor\":\"Claude Sonnet 5.5 (Medium)\"}}";
        std::fs::write(&settings_path, bom_json).unwrap();
        let loaded = read_agy_orchestrator_settings_at(&settings_path, &models);
        assert_eq!(
            loaded,
            OrchestratorSelection {
                planner: Some(OrchestratorRoleSelection {
                    model_id: "gemini-4-carbon".to_string(),
                    effort: "high".to_string(),
                }),
                executor: Some(OrchestratorRoleSelection {
                    model_id: "claude-sonnet-5-5".to_string(),
                    effort: "medium".to_string(),
                }),
            }
        );

        let serialized = build_agy_orchestrator_settings_json(&loaded, &models).unwrap();
        let reparsed: Value = serde_json::from_str(&serialized).unwrap();
        assert_eq!(reparsed["orchestrator"]["planner"], "Gemini 4 Carbon (High)");
        assert_eq!(reparsed["orchestrator"]["executor"], "Claude Sonnet 5.5 (Medium)");

        let config = antigravity_orchestrator_config_with(&models, &loaded);
        let planner_ids: Vec<&str> = config["planners"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|m| m.get("id").and_then(Value::as_str))
            .collect();
        let executor_ids: Vec<&str> = config["executors"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|m| m.get("id").and_then(Value::as_str))
            .collect();
        assert_eq!(
            planner_ids,
            vec!["gemini-4-neon", "gemini-4-carbon", "gemini-4-argon", "claude-opus-5-5"]
        );
        assert_eq!(
            executor_ids,
            vec!["gemini-4-hydrogen", "gemini-4-neon", "claude-sonnet-5-5"]
        );
        assert_eq!(config["current"]["planner"]["modelId"], "gemini-4-carbon");
        assert_eq!(config["current"]["executor"]["modelId"], "claude-sonnet-5-5");
        assert_eq!(config["defaults"]["planner"]["modelId"], "gemini-4-neon");
        assert_eq!(config["defaults"]["executor"]["modelId"], "gemini-4-hydrogen");

        let _ = std::fs::remove_dir_all(&settings_dir);
    }
