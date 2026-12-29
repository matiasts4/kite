use super::*;

#[test]
fn test_query_operator_agent_unsupported_engine() {
    let payload = json!({
        "engine": "unknown_ai_engine",
        "prompt": "ping"
    });
    let res = query_operator_agent_direct(payload.clone());

    assert_eq!(res["success"], false);
    assert!(res["error"].as_str().unwrap().contains("no soportado"));

    let async_res = tauri::async_runtime::block_on(query_operator_agent(payload));
    assert_eq!(async_res["success"], false);
    assert!(async_res["error"]
        .as_str()
        .unwrap()
        .contains("no soportado"));
}

#[test]
fn test_shared_http_client_reuses_same_instance() {
    let c1 = shared_http_client().expect("pooled client") as *const reqwest::Client;
    let c2 = shared_http_client().expect("pooled client") as *const reqwest::Client;
    assert_eq!(c1, c2);
}

#[test]
fn test_redact_secrets_preserves_token_counts_and_redacts_api_tokens() {
    let input = json!({
        "tokenCounts": { "prompt": 210, "completion": 42, "cache": 120 },
        "firstTokenMs": 310,
        "apiToken": "secret-token-value",
        "token": "raw-auth-token",
        "nested": { "password": "pw", "input_tokens": 99 }
    });
    let out = redact_secrets_native(input);
    assert_eq!(out["tokenCounts"]["prompt"], 210);
    assert_eq!(out["firstTokenMs"], 310);
    assert_eq!(out["apiToken"], "[REDACTED_SECRET]");
    assert_eq!(out["token"], "[REDACTED_SECRET]");
    assert_eq!(out["nested"]["password"], "[REDACTED_SECRET]");
    assert_eq!(out["nested"]["input_tokens"], 99);
}

#[test]
fn test_drain_complete_utf8_handles_split_spanish_multibyte_chars() {
    // "ñ" is [0xC3, 0xB1]
    let mut buf = vec![b'h', b'o', b'l', b'a', b' ', 0xC3];
    let first = drain_complete_utf8(&mut buf);
    assert_eq!(first, "hola ");
    assert_eq!(buf, vec![0xC3]);
    buf.push(0xB1);
    let second = drain_complete_utf8(&mut buf);
    assert_eq!(second, "ñ");
    assert!(buf.is_empty());
}

#[test]
fn test_cancel_operator_http_stream_signals_registered_sender() {
    let (tx, mut rx) = tokio::sync::oneshot::channel::<()>();
    {
        let mut reg = stream_cancel_registry().lock().unwrap();
        reg.insert("req-test-cancel".to_string(), tx);
    }
    assert!(cancel_operator_http_stream_direct("req-test-cancel"));
    assert!(!cancel_operator_http_stream_direct("req-test-cancel"));
    assert!(rx.try_recv().is_ok());
}

#[test]
fn test_safe_workspace_memory_slug_blocks_traversal() {
    let s1 = safe_workspace_memory_slug("../../etc/passwd");
    assert!(!s1.contains(".."));
    assert!(!s1.contains('/'));
    assert!(!s1.contains('\\'));
    let s2 = safe_workspace_memory_slug("ws-alpha");
    let s3 = safe_workspace_memory_slug("ws-beta");
    assert_ne!(s2, s3);
}

#[tokio::test]
async fn test_proxy_operator_http_bytes_missing_url_returns_error() {
    let res = proxy_operator_http_bytes(json!({ "method": "POST" })).await;
    assert_eq!(res["success"], Value::Bool(false));
    assert!(res["error"]
        .as_str()
        .unwrap_or_default()
        .contains("Missing 'url' parameter"));
}

#[test]
fn test_prepare_operator_http_request_accepts_explicit_elevenlabs_header() {
    let prepared = prepare_operator_http_request(&json!({
        "url": "http://127.0.0.1:41999/v1/text-to-speech/voice/stream",
        "method": "POST",
        "credentialProvider": "elevenlabs",
        "headers": {
            "xi-api-key": "test-xi-key"
        },
        "body": "{\"text\":\"hola\"}"
    }));
    assert!(prepared.is_ok());
}

#[test]
fn test_prepare_operator_http_request_blocks_vault_exfil_to_untrusted_origin() {
    let evil_opencode = prepare_operator_http_request_with_resolvers(
        &json!({
            "url": "https://evil.example/steal",
            "method": "POST",
            "credentialProvider": "opencode"
        }),
        || Some(("opencode-secret-token".to_string(), "test".to_string())),
        || None,
    );
    assert!(evil_opencode.is_err());

    let evil_elevenlabs = prepare_operator_http_request_with_resolvers(
        &json!({
            "url": "https://evil.example/steal",
            "method": "POST",
            "credentialProvider": "elevenlabs"
        }),
        || None,
        || Some("elevenlabs-secret-key".to_string()),
    );
    assert!(evil_elevenlabs.is_err());

    let spoofed_subdomain = prepare_operator_http_request_with_resolvers(
        &json!({
            "url": "https://api.elevenlabs.io.evil.example/v1/tts",
            "method": "POST",
            "credentialProvider": "elevenlabs"
        }),
        || None,
        || Some("elevenlabs-secret-key".to_string()),
    );
    assert!(spoofed_subdomain.is_err());
}

#[test]
fn test_prepare_operator_http_request_rejects_metadata_and_ssrf_targets() {
    let imds = prepare_operator_http_request(&json!({
        "url": "http://169.254.169.254/latest/meta-data",
        "method": "GET"
    }));
    assert!(imds.is_err());

    let private_ip = prepare_operator_http_request(&json!({
        "url": "https://10.0.0.1/internal",
        "method": "GET"
    }));
    assert!(private_ip.is_err());

    let plaintext_remote = prepare_operator_http_request(&json!({
        "url": "http://example.com/api",
        "method": "GET"
    }));
    assert!(plaintext_remote.is_err());

    let local_ollama = prepare_operator_http_request(&json!({
        "url": "http://localhost:11434/api/chat",
        "method": "POST"
    }));
    assert!(local_ollama.is_ok());
}

#[test]
fn test_prepare_operator_http_request_injects_vault_credentials_for_official_origins() {
    let eleven_prepared = prepare_operator_http_request_with_resolvers(
        &json!({
            "url": "https://api.elevenlabs.io/v1/text-to-speech/voice/stream",
            "method": "POST",
            "credentialProvider": "elevenlabs"
        }),
        || None,
        || Some("elevenlabs-secret-key".to_string()),
    )
    .expect("official elevenlabs endpoint should succeed");
    let eleven_req = eleven_prepared.builder.build().expect("build request");
    assert_eq!(
        eleven_req
            .headers()
            .get("xi-api-key")
            .and_then(|v| v.to_str().ok()),
        Some("elevenlabs-secret-key")
    );

    let opencode_prepared = prepare_operator_http_request_with_resolvers(
        &json!({
            "url": crate::quota::OPENCODE_GO_CHAT_ENDPOINT,
            "method": "POST",
            "credentialProvider": "opencode"
        }),
        || Some(("opencode-secret-token".to_string(), "test".to_string())),
        || None,
    )
    .expect("official opencode endpoint should succeed");
    assert!(opencode_prepared.is_opencode_go_endpoint);
    assert!(opencode_prepared.opencode_go_authenticated);
    let opencode_req = opencode_prepared.builder.build().expect("build request");
    assert_eq!(
        opencode_req
            .headers()
            .get("authorization")
            .and_then(|v| v.to_str().ok()),
        Some("Bearer opencode-secret-token")
    );
}

#[tokio::test]
#[ignore]
async fn argos_live_canary_vault_probe() {
    let vault_map = crate::credentials::read_real_roaming_vault_read_only();
    let settings_raw = vault_map
        .get("operator_settings_json")
        .cloned()
        .or_else(|| crate::credentials::get_vault_credential("operator_settings_json"));
    let settings: Value = settings_raw
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_else(|| json!({}));

    let voice_id = settings
        .get("elevenlabsVoiceId")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("21m00Tcm4TlvDq8ikWAM");
    let configured_model = settings
        .get("elevenlabsModel")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("eleven_v4_turbo");
    let active_provider = settings
        .get("activeProvider")
        .and_then(|v| v.as_str())
        .unwrap_or("antigravity");
    let agy_model = settings
        .get("antigravityModel")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("gemini-4-hydrogen");

    let api_key = vault_map
        .get("elevenlabs")
        .cloned()
        .or_else(|| crate::credentials::get_vault_credential("elevenlabs"))
        .or_else(|| std::env::var("ELEVENLABS_API_KEY").ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    let mut eleven_report = json!({
        "ok": false,
        "configured": !api_key.is_empty(),
        "requestedModel": configured_model,
        "voiceId": voice_id,
    });

    if api_key.is_empty() {
        eleven_report["error"] = Value::String("Missing ElevenLabs API key in vault or ELEVENLABS_API_KEY".into());
    } else if let Ok(client) = shared_http_client() {
        let url = format!(
            "https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/stream?output_format=mp3_44100_128"
        );
        let mut used_model = configured_model.to_string();
        let start = Instant::now();
        let mut resp_opt = client
            .post(&url)
            .timeout(Duration::from_secs(20))
            .header("Content-Type", "application/json")
            .header("xi-api-key", &api_key)
            .json(&json!({
                "text": "Prueba silenciosa de voz.",
                "model_id": used_model,
                "voice_settings": { "stability": 0.5, "similarity_boost": 0.8, "speed": 1.0 }
            }))
            .send()
            .await;

        if let Ok(ref resp) = resp_opt {
            let code = resp.status().as_u16();
            if matches!(code, 400 | 404 | 422 | 500..=599) && used_model != "eleven_flash_v2_5" {
                used_model = "eleven_flash_v2_5".to_string();
                resp_opt = client
                    .post(&url)
                    .timeout(Duration::from_secs(20))
                    .header("Content-Type", "application/json")
                    .header("xi-api-key", &api_key)
                    .json(&json!({
                        "text": "Prueba silenciosa de voz.",
                        "model_id": used_model,
                        "voice_settings": { "stability": 0.5, "similarity_boost": 0.8, "speed": 1.0 }
                    }))
                    .send()
                    .await;
            }
        }

        let latency_ms = start.elapsed().as_millis() as u64;
        match resp_opt {
            Ok(resp) => {
                let status = resp.status().as_u16();
                let ct = resp
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                let body_bytes = resp.bytes().await.unwrap_or_default();
                let ok = (200..300).contains(&status) && body_bytes.len() > 256;
                eleven_report = json!({
                    "ok": ok,
                    "configured": true,
                    "status": status,
                    "requestedModel": configured_model,
                    "usedModel": used_model,
                    "contentType": ct,
                    "byteLength": body_bytes.len(),
                    "latencyMs": latency_ms,
                    "error": if ok { Value::Null } else { Value::String(String::from_utf8_lossy(&body_bytes).chars().take(200).collect()) }
                });
            }
            Err(e) => {
                eleven_report["latencyMs"] = Value::Number(latency_ms.into());
                eleven_report["error"] = Value::String(format!("Request error: {e}"));
            }
        }
    }

    let planner_report = {
        let agy_cmd = settings
            .get("antigravityCommand")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("agy");
        let bin_opt = crate::chat::utils::resolve_agy_bin()
            .or_else(|| resolve_bin(agy_cmd, &[]));
        if let Some(bin) = bin_opt {
            let cli_version = hidden_exec::run(&bin, &["--version"], Duration::from_secs(10))
                .ok()
                .filter(|o| o.success())
                .map(|o| o.stdout_lossy().trim().to_string())
                .unwrap_or_default();

            let prewarm_start = Instant::now();
            let prewarm_ok = warm_agy::prewarm_warm_antigravity_session(&bin, Some(agy_model))
                .unwrap_or(false);
            let turn_start = Instant::now();
            let turn_res = warm_agy::run_warm_antigravity_turn(
                &bin,
                Some(agy_model),
                "Responde UNICAMENTE en JSON valido de una sola linea sin markdown ni backticks: {\"reply\":\"Canario Argos listo.\",\"actions\":[]}",
                Duration::from_secs(30),
            );
            let plan_ms = turn_start.elapsed().as_millis() as u64;
            let total_ms = prewarm_start.elapsed().as_millis() as u64;
            warm_agy::shutdown_warm_operator_sessions();

            match turn_res {
                Ok(raw) => {
                    let trimmed = raw.trim();
                    let json_slice = trimmed
                        .find('{')
                        .and_then(|s| trimmed.rfind('}').map(|e| &trimmed[s..=e]))
                        .unwrap_or(trimmed);
                    let parsed = serde_json::from_str::<Value>(json_slice).ok();
                    let valid_json_actions = parsed
                        .as_ref()
                        .map(|v| {
                            v.get("reply").and_then(|r| r.as_str()).is_some()
                                && v.get("actions").and_then(|a| a.as_array()).is_some()
                        })
                        .unwrap_or(false);
                    json!({
                        "ok": valid_json_actions,
                        "provider": "antigravity",
                        "configuredProvider": active_provider,
                        "model": agy_model,
                        "cliVersion": cli_version,
                        "prewarmed": prewarm_ok,
                        "validJsonActions": valid_json_actions,
                        "latencyMs": plan_ms,
                        "totalMs": total_ms,
                        "error": if valid_json_actions { Value::Null } else { Value::String(format!("Invalid JSON action output: {}", trimmed.chars().take(160).collect::<String>())) }
                    })
                }
                Err(err) => json!({
                    "ok": false,
                    "provider": "antigravity",
                    "configuredProvider": active_provider,
                    "model": agy_model,
                    "cliVersion": cli_version,
                    "prewarmed": prewarm_ok,
                    "validJsonActions": false,
                    "latencyMs": plan_ms,
                    "error": err.message,
                }),
            }
        } else {
            json!({
                "ok": false,
                "provider": active_provider,
                "error": format!("Antigravity CLI ({agy_cmd}) not found"),
            })
        }
    };

    let stt_key = vault_map
        .get("grok_transcription")
        .or_else(|| vault_map.get("grok"))
        .cloned()
        .or_else(|| crate::credentials::get_vault_credential("grok_transcription"))
        .or_else(|| crate::credentials::get_vault_credential("grok"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let mut stt_report = json!({
        "configured": !stt_key.is_empty(),
        "ok": true,
        "skipped": stt_key.is_empty(),
    });
    if !stt_key.is_empty() {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
        let stt_start = Instant::now();
        if let Ok(mut req) = "wss://api.x.ai/v1/stt".into_client_request() {
            if let Ok(auth_val) = HeaderValue::from_str(&format!("Bearer {stt_key}")) {
                req.headers_mut().insert(AUTHORIZATION, auth_val);
                match tokio::time::timeout(
                    Duration::from_secs(6),
                    tokio_tungstenite::connect_async(req),
                )
                .await
                {
                    Ok(Ok((mut ws, _))) => {
                        let _ = tokio::time::timeout(
                            Duration::from_millis(400),
                            ws.close(None),
                        )
                        .await;
                        stt_report = json!({
                            "configured": true,
                            "ok": true,
                            "provider": "xai_stt_ws",
                            "latencyMs": stt_start.elapsed().as_millis() as u64,
                        });
                    }
                    Ok(Err(e)) => {
                        stt_report = json!({
                            "configured": true,
                            "ok": false,
                            "provider": "xai_stt_ws",
                            "latencyMs": stt_start.elapsed().as_millis() as u64,
                            "error": e.to_string(),
                        });
                    }
                    Err(_) => {
                        stt_report = json!({
                            "configured": true,
                            "ok": false,
                            "provider": "xai_stt_ws",
                            "latencyMs": stt_start.elapsed().as_millis() as u64,
                            "error": "xAI STT WS handshake timeout",
                        });
                    }
                }
            }
        }
    }

    let out = json!({
        "source": "rust-vault",
        "silentAudioMode": true,
        "elevenlabs": eleven_report,
        "planner": planner_report,
        "stt": stt_report,
    });
    println!("ARGOS_CANARY_JSON:{out}");
    assert!(
        eleven_report["ok"].as_bool().unwrap_or(false),
        "ElevenLabs vault canary failed: {eleven_report}"
    );
    assert!(
        planner_report["ok"].as_bool().unwrap_or(false),
        "Antigravity CLI canary failed: {planner_report}"
    );
    assert!(
        stt_report["ok"].as_bool().unwrap_or(false),
        "xAI STT WS canary failed: {stt_report}"
    );
}

#[tokio::test]
#[ignore]
async fn elevenlabs_vault_quota_probe() {
    let vault_map = crate::credentials::read_real_roaming_vault_read_only();
    let settings_raw = vault_map
        .get("operator_settings_json")
        .cloned()
        .or_else(|| crate::credentials::get_vault_credential("operator_settings_json"));
    let settings: Value = settings_raw
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_else(|| json!({}));

    let configured_voice_id = settings
        .get("elevenlabsVoiceId")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("21m00Tcm4TlvDq8ikWAM");
    let configured_model = settings
        .get("elevenlabsModel")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("eleven_v4_turbo");

    let api_key = vault_map
        .get("elevenlabs")
        .cloned()
        .or_else(|| crate::credentials::get_vault_credential("elevenlabs"))
        .or_else(|| std::env::var("ELEVENLABS_API_KEY").ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    let preview = crate::credentials::mask_key_preview(&api_key);
    if api_key.is_empty() {
        println!(
            "ELEVENLABS_QUOTA_JSON:{}",
            json!({ "configured": false, "error": "missing_key" })
        );
        return;
    }

    let client = shared_http_client().expect("http client");

    // 1. Check /v1/user/subscription
    let sub_report = match client
        .get("https://api.elevenlabs.io/v1/user/subscription")
        .timeout(Duration::from_secs(15))
        .header("xi-api-key", &api_key)
        .send()
        .await
    {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            if (200..300).contains(&status) {
                let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
                let count = parsed.get("character_count").and_then(|v| v.as_i64());
                let limit = parsed.get("character_limit").and_then(|v| v.as_i64());
                let remaining = match (count, limit) {
                    (Some(c), Some(l)) => Some((l - c).max(0)),
                    _ => None,
                };
                json!({
                    "ok": true,
                    "status": status,
                    "tier": parsed.get("tier"),
                    "subscriptionStatus": parsed.get("status"),
                    "characterCount": count,
                    "characterLimit": limit,
                    "remainingCharacters": remaining,
                    "nextResetUnix": parsed.get("next_character_count_reset_unix"),
                    "canExtendCharacterLimit": parsed.get("can_extend_character_limit"),
                    "allowedToExtendCharacterLimit": parsed.get("allowed_to_extend_character_limit"),
                    "voiceSlotsUsed": parsed.get("voice_slots_used"),
                    "voiceLimit": parsed.get("voice_limit"),
                    "currency": parsed.get("currency"),
                })
            } else {
                json!({
                    "ok": false,
                    "status": status,
                    "error": text.chars().take(300).collect::<String>(),
                })
            }
        }
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    };

    // 2. Check /v1/voices
    let voices_report = match client
        .get("https://api.elevenlabs.io/v1/voices")
        .timeout(Duration::from_secs(15))
        .header("xi-api-key", &api_key)
        .send()
        .await
    {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            if (200..300).contains(&status) {
                let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
                let voices = parsed
                    .get("voices")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let has_adam = voices
                    .iter()
                    .any(|v| v.get("voice_id").and_then(|x| x.as_str()) == Some("pNInz6obpgDQGcFmaJgB"));
                let configured_voice_name = voices
                    .iter()
                    .find(|v| v.get("voice_id").and_then(|x| x.as_str()) == Some(configured_voice_id))
                    .and_then(|v| v.get("name"))
                    .and_then(|x| x.as_str())
                    .map(str::to_string);
                let sample: Vec<Value> = voices
                    .iter()
                    .take(8)
                    .map(|v| {
                        json!({
                            "id": v.get("voice_id"),
                            "name": v.get("name"),
                            "category": v.get("category"),
                            "accent": v.pointer("/labels/accent"),
                            "gender": v.pointer("/labels/gender"),
                        })
                    })
                    .collect();
                json!({
                    "ok": true,
                    "status": status,
                    "totalVoices": voices.len(),
                    "hasDefaultAdam": has_adam,
                    "configuredVoiceId": configured_voice_id,
                    "configuredVoiceName": configured_voice_name,
                    "sample": sample,
                })
            } else {
                json!({
                    "ok": false,
                    "status": status,
                    "error": text.chars().take(300).collect::<String>(),
                })
            }
        }
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    };

    // 3. Check /v1/text-to-speech/{voice}/with-timestamps with eleven_multilingual_v2 (11 chars)
    let ts_voice = configured_voice_id;
    let ts_url = format!(
        "https://api.elevenlabs.io/v1/text-to-speech/{ts_voice}/with-timestamps?output_format=mp3_44100_128"
    );
    let timestamps_report = match client
        .post(&ts_url)
        .timeout(Duration::from_secs(20))
        .header("xi-api-key", &api_key)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .json(&json!({
            "text": "Kite ready.",
            "model_id": "eleven_multilingual_v2",
            "voice_settings": { "stability": 0.48, "similarity_boost": 0.78, "style": 0.16, "use_speaker_boost": true, "speed": 1.05 }
        }))
        .send()
        .await
    {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let char_cost = resp
                .headers()
                .get("character-cost")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            let text = resp.text().await.unwrap_or_default();
            if (200..300).contains(&status) {
                let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
                let audio_b64_len = parsed
                    .get("audio_base64")
                    .and_then(|v| v.as_str())
                    .map(|s| s.len())
                    .unwrap_or(0);
                let alignment_chars = parsed
                    .pointer("/alignment/characters")
                    .or_else(|| parsed.pointer("/normalized_alignment/characters"))
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                json!({
                    "ok": audio_b64_len > 100 && alignment_chars > 0,
                    "status": status,
                    "model": "eleven_multilingual_v2",
                    "voiceId": ts_voice,
                    "characterCost": char_cost,
                    "audioBase64Len": audio_b64_len,
                    "alignmentChars": alignment_chars,
                })
            } else {
                json!({
                    "ok": false,
                    "status": status,
                    "model": "eleven_multilingual_v2",
                    "voiceId": ts_voice,
                    "error": text.chars().take(300).collect::<String>(),
                })
            }
        }
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    };

    println!(
        "ELEVENLABS_QUOTA_JSON:{}",
        json!({
            "configured": true,
            "keyPreview": preview,
            "argosConfiguredVoiceId": configured_voice_id,
            "argosConfiguredModel": configured_model,
            "subscription": sub_report,
            "voices": voices_report,
            "withTimestampsProbe": timestamps_report,
        })
    );
}

#[tokio::test]
#[ignore]
async fn elevenlabs_vault_synthesize_reel() {
    let req_path = std::env::var("KITE_REEL_VO_REQ")
        .expect("KITE_REEL_VO_REQ env var must point to synthesis request JSON");
    let out_path = std::env::var("KITE_REEL_VO_OUT")
        .expect("KITE_REEL_VO_OUT env var must point to output response JSON");

    let req_raw = std::fs::read_to_string(&req_path).expect("read KITE_REEL_VO_REQ");
    let req_json: Value = serde_json::from_str(&req_raw).expect("parse KITE_REEL_VO_REQ");

    let text = req_json
        .get("text")
        .or_else(|| req_json.get("script"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .expect("request JSON must contain non-empty 'text' or 'script'");
    let voice_id = req_json
        .get("voiceId")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("pNInz6obpgDQGcFmaJgB");
    let model_id = req_json
        .get("modelId")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("eleven_multilingual_v2");
    let stability = req_json.get("stability").and_then(|v| v.as_f64()).unwrap_or(0.48);
    let similarity_boost = req_json
        .get("similarityBoost")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.78);
    let style = req_json.get("style").and_then(|v| v.as_f64()).unwrap_or(0.16);
    let speed = req_json.get("speed").and_then(|v| v.as_f64()).unwrap_or(1.05);

    let vault_map = crate::credentials::read_real_roaming_vault_read_only();
    let api_key = vault_map
        .get("elevenlabs")
        .cloned()
        .or_else(|| crate::credentials::get_vault_credential("elevenlabs"))
        .or_else(|| std::env::var("ELEVENLABS_API_KEY").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .expect("Missing ElevenLabs API key in Kite vault or ELEVENLABS_API_KEY");

    let client = shared_http_client().expect("http client");
    let url = format!(
        "https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps?output_format=mp3_44100_128"
    );
    let resp = client
        .post(&url)
        .timeout(Duration::from_secs(60))
        .header("xi-api-key", &api_key)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .json(&json!({
            "text": text,
            "model_id": model_id,
            "voice_settings": {
                "stability": stability,
                "similarity_boost": similarity_boost,
                "style": style,
                "use_speaker_boost": true,
                "speed": speed
            }
        }))
        .send()
        .await
        .expect("ElevenLabs HTTP request failed");

    let status = resp.status().as_u16();
    let char_cost = resp
        .headers()
        .get("character-cost")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let body = resp.text().await.expect("read ElevenLabs response body");
    assert!(
        (200..300).contains(&status),
        "ElevenLabs synthesis failed (HTTP {status}): {}",
        body.chars().take(300).collect::<String>()
    );

    let parsed: Value = serde_json::from_str(&body).expect("parse ElevenLabs JSON response");
    let audio_b64_len = parsed
        .get("audio_base64")
        .and_then(|v| v.as_str())
        .map(|s| s.len())
        .unwrap_or(0);
    let alignment_chars = parsed
        .pointer("/alignment/characters")
        .or_else(|| parsed.pointer("/normalized_alignment/characters"))
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    assert!(audio_b64_len > 1000, "unexpectedly small audio_base64 ({audio_b64_len})");
    assert!(alignment_chars > 0, "missing alignment characters");

    if let Some(parent) = std::path::Path::new(&out_path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp_path = format!("{out_path}.tmp");
    std::fs::write(&tmp_path, &body).expect("write temp ElevenLabs response JSON");
    std::fs::rename(&tmp_path, &out_path).expect("rename ElevenLabs response JSON");

    println!(
        "ELEVENLABS_SYNTH_JSON:{}",
        json!({
            "ok": true,
            "status": status,
            "voiceId": voice_id,
            "modelId": model_id,
            "characterCost": char_cost,
            "audioBase64Len": audio_b64_len,
            "alignmentChars": alignment_chars,
            "outPath": out_path,
        })
    );
}
