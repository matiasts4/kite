use super::*;

#[test]
fn builds_24khz_session_update_truncate_and_tool_outputs() {
    let session_ev = build_session_update_event(
        "Ara",
        "Instrucciones",
        &[json!({ "type": "function", "name": "peek_changes" })],
        300,
        500,
    );
    assert_eq!(session_ev["type"], "session.update");
    assert_eq!(session_ev["session"]["sample_rate"], 24000);
    assert_eq!(session_ev["session"]["input_audio_format"], "pcm16");
    assert_eq!(
        session_ev["session"]["turn_detection"]["prefix_padding_ms"],
        300
    );

    let trunc = build_truncate_event("item-abc", 1250);
    assert_eq!(trunc["type"], "conversation.item.truncate");
    assert_eq!(trunc["item_id"], "item-abc");
    assert_eq!(trunc["audio_end_ms"], 1250);

    let (item_ev, resp_ev) = build_tool_output_events("call-1", "{\"ok\":true}");
    assert_eq!(item_ev["type"], "conversation.item.create");
    assert_eq!(item_ev["item"]["type"], "function_call_output");
    assert_eq!(item_ev["item"]["call_id"], "call-1");
    assert_eq!(resp_ev["type"], "response.create");
}

#[test]
fn mid_work_tracker_prunes_beyond_20_item_cap_and_redacts_secrets() {
    let mut tracker = MidWorkItemTracker::new(MAX_MID_WORK_ITEMS);
    for i in 1..=20 {
        assert!(tracker.record(&format!("item-{i}")).is_empty());
    }
    let deletions = tracker.record("item-21");
    assert_eq!(deletions.len(), 1);
    assert_eq!(deletions[0]["type"], "conversation.item.delete");
    assert_eq!(deletions[0]["item_id"], "item-1");
    assert_eq!(tracker.len(), 20);

    let safe = redact_realtime_error("Auth failed with Bearer xai-secretkey1234567890 on socket");
    assert!(!safe.contains("xai-secretkey1234567890"));
    assert!(safe.contains("[REDACTED_SECRET]"));
}

#[test]
fn resolves_providers_sample_rates_endpoints_and_credentials_priority() {
    assert_eq!(
        resolve_provider_kind(Some("gemini_live"), None),
        RealtimeProviderKind::GeminiLive
    );
    assert_eq!(
        resolve_provider_kind(Some("openai"), None),
        RealtimeProviderKind::OpenAi
    );
    assert_eq!(
        resolve_provider_kind(Some("xai"), None),
        RealtimeProviderKind::Xai
    );
    assert_eq!(
        resolve_provider_kind(None, Some(DEFAULT_GEMINI_LIVE_ENDPOINT)),
        RealtimeProviderKind::GeminiLive
    );
    assert_eq!(
        resolve_provider_kind(None, Some(DEFAULT_OPENAI_REALTIME_ENDPOINT)),
        RealtimeProviderKind::OpenAi
    );
    assert_eq!(
        resolve_provider_kind(None, Some(DEFAULT_REALTIME_ENDPOINT)),
        RealtimeProviderKind::Xai
    );

    assert_eq!(RealtimeProviderKind::GeminiLive.capture_sample_rate(), 16000);
    assert_eq!(RealtimeProviderKind::GeminiLive.output_sample_rate(), 24000);
    assert_eq!(RealtimeProviderKind::Xai.capture_sample_rate(), 24000);
    assert_eq!(RealtimeProviderKind::OpenAi.capture_sample_rate(), 24000);

    let vault = |key: &str| -> Option<String> {
        match key {
            "gemini" => Some("AIza-from-gemini".to_string()),
            "google_ai" => Some("AIza-from-google-ai".to_string()),
            "openai" => Some("sk-from-openai".to_string()),
            "grok" => Some("xai-from-grok".to_string()),
            _ => None,
        }
    };
    assert_eq!(
        resolve_realtime_api_key_with(
            RealtimeProviderKind::GeminiLive,
            Some("  AIza-explicit  "),
            &vault
        ),
        "AIza-explicit"
    );
    assert_eq!(
        resolve_realtime_api_key_with(RealtimeProviderKind::GeminiLive, None, &vault),
        "AIza-from-gemini"
    );
    assert_eq!(
        resolve_realtime_api_key_with(RealtimeProviderKind::OpenAi, None, &vault),
        "sk-from-openai"
    );
    assert_eq!(
        resolve_realtime_api_key_with(RealtimeProviderKind::Xai, None, &vault),
        "xai-from-grok"
    );
}

#[test]
fn builds_provider_ws_requests_and_openai_session_update() {
    let gem_req = build_realtime_ws_request(
        RealtimeProviderKind::GeminiLive,
        DEFAULT_GEMINI_LIVE_ENDPOINT,
        "AIzaTestSecret123",
    )
    .expect("gemini ws request");
    assert!(gem_req
        .uri()
        .to_string()
        .contains("?key=AIzaTestSecret123"));
    assert!(gem_req.headers().get(AUTHORIZATION).is_none());

    let oai_req = build_realtime_ws_request(
        RealtimeProviderKind::OpenAi,
        DEFAULT_OPENAI_REALTIME_ENDPOINT,
        "sk-test-123",
    )
    .expect("openai ws request");
    assert_eq!(
        oai_req.headers().get(AUTHORIZATION).unwrap().to_str().unwrap(),
        "Bearer sk-test-123"
    );
    assert_eq!(
        oai_req
            .headers()
            .get("openai-beta")
            .unwrap()
            .to_str()
            .unwrap(),
        "realtime=v1"
    );

    let xai_req = build_realtime_ws_request(
        RealtimeProviderKind::Xai,
        DEFAULT_REALTIME_ENDPOINT,
        "xai-test-123",
    )
    .expect("xai ws request");
    assert_eq!(
        xai_req.headers().get(AUTHORIZATION).unwrap().to_str().unwrap(),
        "Bearer xai-test-123"
    );
    assert!(xai_req.headers().get("openai-beta").is_none());

    // Reject cleartext ws:// to remote hosts and untrusted third-party hosts
    assert!(build_realtime_ws_request(
        RealtimeProviderKind::OpenAi,
        "ws://api.openai.com/v1/realtime",
        "sk-test-123",
    )
    .is_err());
    assert!(build_realtime_ws_request(
        RealtimeProviderKind::Xai,
        "wss://evil.example/v1/realtime",
        "xai-test-123",
    )
    .is_err());
    assert!(build_realtime_ws_request(
        RealtimeProviderKind::GeminiLive,
        "wss://evil.example/ws",
        "AIzaTestSecret123",
    )
    .is_err());
    assert!(build_realtime_ws_request(
        RealtimeProviderKind::ElevenLabs,
        "wss://api.elevenlabs.io.evil.example/v1/convai/realtime",
        "sk_test_elevenlabs_secret_123",
    )
    .is_err());
    assert!(build_realtime_ws_request(
        RealtimeProviderKind::OpenAi,
        "ws://127.0.0.1:9001/v1/realtime",
        "sk-test-123",
    )
    .is_ok());

    let oai_session = build_openai_session_update_event(
        "alloy",
        "Speak concisely.",
        &[json!({
            "type": "function",
            "function": {
                "name": "call_thinker_agent",
                "description": "Delegate heavy work",
                "parameters": { "type": "object" }
            }
        })],
        250,
        450,
    );
    assert_eq!(oai_session["type"], "session.update");
    assert_eq!(oai_session["session"]["voice"], "alloy");
    assert!(oai_session["session"].get("sample_rate").is_none());
    assert_eq!(oai_session["session"]["tools"][0]["name"], "call_thinker_agent");
}

#[test]
fn builds_gemini_live_setup_audio_and_tool_response_frames() {
    let tools = vec![
        json!({
            "type": "function",
            "name": "peek_changes",
            "description": "Inspect git changes",
            "parameters": {
                "$schema": "http://json-schema.org/draft-07/schema#",
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "path": { "type": "string" }
                }
            }
        }),
        json!({
            "function": {
                "name": "call_thinker_agent",
                "description": "Run coding task",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "goal": { "type": "string" }
                    },
                    "required": ["goal"]
                }
            }
        }),
    ];

    let setup = build_gemini_live_setup_event(
        "",
        "Puck",
        "Be crisp and helpful.",
        &tools,
        300,
        500,
    );
    assert_eq!(setup["setup"]["model"], DEFAULT_GEMINI_LIVE_MODEL);
    assert_eq!(setup["setup"]["generationConfig"]["responseModalities"], json!(["AUDIO"]));
    assert_eq!(
        setup["setup"]["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]
            ["voiceName"],
        "Puck"
    );
    assert_eq!(
        setup["setup"]["systemInstruction"]["parts"][0]["text"],
        "Be crisp and helpful."
    );
    let decls = setup["setup"]["tools"][0]["functionDeclarations"]
        .as_array()
        .expect("functionDeclarations array");
    assert_eq!(decls.len(), 2);
    assert_eq!(decls[0]["name"], "peek_changes");
    assert!(decls[0]["parameters"].get("$schema").is_none());
    assert!(decls[0]["parameters"].get("additionalProperties").is_none());
    assert_eq!(decls[1]["name"], "call_thinker_agent");
    assert_eq!(
        setup["setup"]["realtimeInputConfig"]["automaticActivityDetection"]["disabled"],
        false
    );
    assert_eq!(
        setup["setup"]["realtimeInputConfig"]["automaticActivityDetection"]["prefixPaddingMs"],
        300
    );
    assert_eq!(
        setup["setup"]["realtimeInputConfig"]["automaticActivityDetection"]["silenceDurationMs"],
        500
    );
    assert_eq!(setup["setup"]["inputAudioTranscription"], json!({}));
    assert_eq!(setup["setup"]["outputAudioTranscription"], json!({}));
    assert_eq!(
        setup["setup"]["generationConfig"]["mediaResolution"],
        DEFAULT_GEMINI_MEDIA_RESOLUTION
    );
    assert_eq!(
        setup["setup"]["contextWindowCompression"]["slidingWindow"],
        json!({})
    );
    assert_eq!(setup["setup"]["sessionResumption"], json!({}));
    assert_eq!(decls[0]["behavior"], "NON_BLOCKING");
    assert_eq!(decls[1]["behavior"], "NON_BLOCKING");

    let resumed_setup = build_gemini_live_setup_event_with_options(
        "gemini-4-live",
        "Aoede",
        "Resume cleanly.",
        &tools,
        260,
        300,
        Some("resume-handle-abc"),
        Some("MEDIA_RESOLUTION_LOW"),
    );
    assert_eq!(resumed_setup["setup"]["model"], "models/gemini-4-live");
    assert_eq!(
        resumed_setup["setup"]["sessionResumption"]["handle"],
        "resume-handle-abc"
    );

    let audio_ev = build_gemini_audio_input_event(&[1000, -1000]);
    assert_eq!(
        audio_ev["realtimeInput"]["audio"]["mimeType"],
        "audio/pcm;rate=16000"
    );
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(audio_ev["realtimeInput"]["audio"]["data"].as_str().unwrap())
        .unwrap();
    assert_eq!(decoded.len(), 4);

    let video_ev = build_gemini_video_frame_event("ZmFrZWpwZWc=", "image/jpeg");
    assert_eq!(video_ev["realtimeInput"]["video"]["mimeType"], "image/jpeg");
    assert_eq!(video_ev["realtimeInput"]["video"]["data"], "ZmFrZWpwZWc=");

    let oai_img_ev = build_openai_image_item_event(
        "kite_img_000001",
        "ZmFrZWpwZWc=",
        "image/jpeg",
        Some("Browser viewport"),
    );
    assert_eq!(oai_img_ev["type"], "conversation.item.create");
    assert_eq!(oai_img_ev["item"]["id"], "kite_img_000001");
    assert_eq!(oai_img_ev["item"]["content"][0]["type"], "input_text");
    assert_eq!(oai_img_ev["item"]["content"][0]["text"], "Browser viewport");
    assert_eq!(oai_img_ev["item"]["content"][1]["type"], "input_image");
    assert_eq!(
        oai_img_ev["item"]["content"][1]["image_url"],
        "data:image/jpeg;base64,ZmFrZWpwZWc="
    );

    let mut img_tracker = MidWorkItemTracker::new(MAX_REALTIME_IMAGE_ITEMS);
    assert!(img_tracker.record("kite_img_000001").is_empty());
    assert!(img_tracker.record("kite_img_000002").is_empty());
    let evicted = img_tracker.record("kite_img_000003");
    assert_eq!(evicted.len(), 1);
    assert_eq!(evicted[0]["type"], "conversation.item.delete");
    assert_eq!(evicted[0]["item_id"], "kite_img_000001");

    let tool_json = build_gemini_tool_response_event(
        "call-9",
        "call_thinker_agent",
        r#"{"accepted":true,"taskId":"t-1"}"#,
    );
    assert_eq!(tool_json["toolResponse"]["functionResponses"][0]["id"], "call-9");
    assert_eq!(
        tool_json["toolResponse"]["functionResponses"][0]["name"],
        "call_thinker_agent"
    );
    assert_eq!(
        tool_json["toolResponse"]["functionResponses"][0]["response"]["accepted"],
        true
    );

    let tool_silent_with_img = build_gemini_tool_response_event_with_options(
        "call-11",
        "run_capability",
        r#"{"ok":true}"#,
        true,
        Some("data:image/jpeg;base64,ZmFrZWpwZWc="),
    );
    let resp_11 = &tool_silent_with_img["toolResponse"]["functionResponses"][0];
    assert_eq!(resp_11["scheduling"], "SILENT");
    assert_eq!(
        resp_11["parts"][0]["inlineData"]["mimeType"],
        "image/jpeg"
    );
    assert_eq!(
        resp_11["parts"][0]["inlineData"]["data"],
        "ZmFrZWpwZWc="
    );

    let tool_plain = build_gemini_tool_response_event("call-10", "hang_up", "done");
    assert_eq!(
        tool_plain["toolResponse"]["functionResponses"][0]["response"]["result"],
        "done"
    );
}

#[test]
fn parses_gemini_resumption_go_away_and_usage_metadata() {
    assert_eq!(DEFAULT_GEMINI_LIVE_MODEL, "models/gemini-4-live");
    assert_eq!(
        DEFAULT_OPENAI_REALTIME_ENDPOINT,
        "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini"
    );

    let resumed = parse_gemini_server_message(&json!({
        "sessionResumptionUpdate": {
            "newHandle": "handle-xyz-99",
            "resumable": true
        }
    }));
    assert_eq!(resumed.resumable, Some(true));
    assert_eq!(resumed.resumption_handle.as_deref(), Some("handle-xyz-99"));
    assert_eq!(resumed.events[0].event_name, "voice:realtime-status");
    assert_eq!(resumed.events[0].payload["resumptionHandle"], "handle-xyz-99");

    let go_away = parse_gemini_server_message(&json!({
        "goAway": { "timeLeft": "45s" }
    }));
    assert_eq!(go_away.go_away_time_left.as_deref(), Some("45s"));
    assert_eq!(go_away.events[0].event_name, "voice:realtime-status");
    assert_eq!(go_away.events[0].payload["goAway"], true);
    assert_eq!(go_away.events[0].payload["timeLeft"], "45s");

    let usage = parse_gemini_server_message(&json!({
        "usageMetadata": {
            "promptTokenCount": 420,
            "responseTokenCount": 88
        }
    }));
    assert_eq!(usage.events[0].event_name, "voice:realtime-usage");
    assert_eq!(usage.events[0].payload["usage"]["promptTokenCount"], 420);
}

#[test]
fn parses_gemini_server_frames_audio_interrupted_transcriptions_and_tool_calls() {
    let setup_res = parse_gemini_server_message(&json!({ "setupComplete": {} }));
    assert_eq!(setup_res.events.len(), 1);
    assert_eq!(setup_res.events[0].event_name, "voice:realtime-status");
    assert_eq!(setup_res.events[0].payload["setupComplete"], true);

    let audio_res = parse_gemini_server_message(&json!({
        "serverContent": {
            "modelTurn": {
                "parts": [{
                    "inlineData": {
                        "mimeType": "audio/pcm;rate=24000",
                        "data": "AQIDBA=="
                    }
                }]
            },
            "outputTranscription": {
                "text": "Hola, revisando."
            }
        }
    }));
    assert_eq!(audio_res.events.len(), 2);
    assert_eq!(audio_res.events[0].event_name, "voice:realtime-audio-delta");
    assert_eq!(audio_res.events[0].payload["delta"], "AQIDBA==");
    assert_eq!(audio_res.events[0].payload["sampleRate"], 24000);
    assert_eq!(audio_res.events[1].event_name, "voice:realtime-transcript");
    assert_eq!(
        audio_res.events[1].payload["type"],
        "response.audio_transcript.delta"
    );
    assert_eq!(audio_res.events[1].payload["delta"], "Hola, revisando.");

    let interrupted_res = parse_gemini_server_message(&json!({
        "serverContent": {
            "interrupted": true,
            "inputTranscription": {
                "text": "para un segundo",
                "finished": false
            }
        }
    }));
    assert_eq!(interrupted_res.events[0].event_name, "voice:realtime-clear-audio");
    assert_eq!(interrupted_res.events[1].event_name, "voice:realtime-user-speech");
    assert_eq!(interrupted_res.events[1].payload["text"], "para un segundo");
    assert_eq!(interrupted_res.events[1].payload["interim"], true);

    let turn_done_res = parse_gemini_server_message(&json!({
        "serverContent": {
            "turnComplete": true,
            "inputTranscription": {
                "text": "para un segundo por favor",
                "finished": true
            }
        }
    }));
    assert_eq!(turn_done_res.events[0].event_name, "voice:realtime-user-speech");
    assert_eq!(turn_done_res.events[0].payload["interim"], false);
    assert_eq!(turn_done_res.events[1].event_name, "voice:realtime-transcript");
    assert_eq!(
        turn_done_res.events[1].payload["type"],
        "response.audio_transcript.done"
    );

    let tool_res = parse_gemini_server_message(&json!({
        "toolCall": {
            "functionCalls": [{
                "id": "gc-42",
                "name": "call_thinker_agent",
                "args": { "task": "Run cargo test" }
            }]
        }
    }));
    assert_eq!(tool_res.tool_calls, vec![("gc-42".to_string(), "call_thinker_agent".to_string())]);
    assert_eq!(tool_res.events[0].event_name, "voice:realtime-tool-call");
    assert_eq!(tool_res.events[0].payload["call_id"], "gc-42");
    assert_eq!(tool_res.events[0].payload["name"], "call_thinker_agent");
    assert_eq!(tool_res.events[0].payload["arguments"]["task"], "Run cargo test");
}

#[test]
fn parses_openai_xai_speech_started_and_user_transcriptions() {
    let session_ev = build_session_update_event("Ara", "Instr", &[], 300, 500);
    assert_eq!(session_ev["session"]["input_audio_transcription"]["language_hint"], "es");

    let started = parse_openai_xai_server_message(
        RealtimeProviderKind::OpenAi,
        &json!({ "type": "input_audio_buffer.speech_started", "item_id": "itm-1" }),
    );
    assert_eq!(started.events[0].event_name, "voice:realtime-clear-audio");

    let delta = parse_openai_xai_server_message(
        RealtimeProviderKind::Xai,
        &json!({ "type": "conversation.item.input_audio_transcription.delta", "delta": "hola " }),
    );
    assert_eq!(delta.events[0].event_name, "voice:realtime-user-speech");
    assert_eq!(delta.events[0].payload["interim"], true);
    assert_eq!(delta.events[0].payload["delta"], true);
    assert_eq!(delta.events[0].payload["text"], "hola ");

    let updated = parse_openai_xai_server_message(
        RealtimeProviderKind::Xai,
        &json!({ "type": "conversation.item.input_audio_transcription.updated", "transcript": "hola argos" }),
    );
    assert_eq!(updated.events[0].event_name, "voice:realtime-user-speech");
    assert_eq!(updated.events[0].payload["interim"], true);
    assert_eq!(updated.events[0].payload["delta"], false);
    assert_eq!(updated.events[0].payload["text"], "hola argos");

    let done = parse_openai_xai_server_message(
        RealtimeProviderKind::Xai,
        &json!({ "type": "conversation.item.input_audio_transcription.completed", "transcript": "hola mundo" }),
    );
    assert_eq!(done.events.len(), 2);
    assert_eq!(done.events[0].event_name, "voice:realtime-user-speech");
    assert_eq!(done.events[0].payload["interim"], false);
    assert_eq!(done.events[0].payload["delta"], false);
    assert_eq!(done.events[0].payload["text"], "hola mundo");
    assert_eq!(done.events[1].event_name, "voice:realtime-transcript");

    let gem_interim = parse_gemini_server_message(&json!({
        "serverContent": {
            "inputTranscription": { "text": "abre un hilo", "finished": false }
        }
    }));
    assert_eq!(gem_interim.events[0].event_name, "voice:realtime-user-speech");
    assert_eq!(gem_interim.events[0].payload["interim"], true);
    assert_eq!(gem_interim.events[0].payload["delta"], true);
    assert_eq!(gem_interim.events[0].payload["text"], "abre un hilo");
}

#[test]
fn redacts_aiza_query_key_bearer_xai_and_sk_tokens() {
    let gem_url_err = redact_realtime_error(
        "Handshake failed for wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=AIzaSyDummySecretKey987&alt=json",
    );
    assert!(!gem_url_err.contains("AIzaSyDummySecretKey987"));
    assert!(gem_url_err.contains("[REDACTED_SECRET]"));
    assert!(gem_url_err.contains("&alt=json"));

    let standalone = redact_realtime_error(
        "keys AIzaStandalone999 Bearer jwt.token.123 sk-proj-abc xai-token-xyz failed",
    );
    assert!(!standalone.contains("AIzaStandalone999"));
    assert!(!standalone.contains("jwt.token.123"));
    assert!(!standalone.contains("sk-proj-abc"));
    assert!(!standalone.contains("xai-token-xyz"));
    assert!(standalone.contains("[REDACTED_SECRET]"));
}

#[test]
fn mute_flush_sends_500ms_zero_pcm_only_on_unmuted_to_muted_transition() {
    let gem_frames = build_mute_silence_flush_frames(RealtimeProviderKind::GeminiLive);
    assert_eq!(gem_frames.len(), 5);
    let mut gem_total_samples = 0usize;
    for frame in &gem_frames {
        assert_eq!(
            frame["realtimeInput"]["audio"]["mimeType"],
            "audio/pcm;rate=16000"
        );
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(frame["realtimeInput"]["audio"]["data"].as_str().unwrap())
            .unwrap();
        assert!(bytes.iter().all(|&b| b == 0));
        gem_total_samples += bytes.len() / 2;
    }
    assert_eq!(gem_total_samples, 8000); // 500 ms @ 16 kHz

    let xai_frames = build_mute_silence_flush_frames(RealtimeProviderKind::Xai);
    assert_eq!(xai_frames.len(), 5);
    let mut xai_total_samples = 0usize;
    for frame in &xai_frames {
        assert_eq!(frame["type"], "input_audio_buffer.append");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(frame["audio"].as_str().unwrap())
            .unwrap();
        assert!(bytes.iter().all(|&b| b == 0));
        xai_total_samples += bytes.len() / 2;
    }
    assert_eq!(xai_total_samples, 12000); // 500 ms @ 24 kHz

    let muted_flag = AtomicBool::new(false);
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();

    // unmuted -> muted: sends 5 chunks (500ms)
    let (ok1, sent1, ms1) = apply_mute_toggle(&muted_flag, RealtimeProviderKind::Xai, &tx, true);
    assert!(ok1);
    assert_eq!(sent1, 5);
    assert_eq!(ms1, 500);
    for _ in 0..5 {
        assert!(rx.try_recv().is_ok());
    }
    assert!(rx.try_recv().is_err());

    // muted -> muted (idempotent): sends 0 chunks
    let (ok2, sent2, ms2) = apply_mute_toggle(&muted_flag, RealtimeProviderKind::Xai, &tx, true);
    assert!(ok2);
    assert_eq!(sent2, 0);
    assert_eq!(ms2, 0);

    // muted -> unmuted: sends 0 chunks
    let (ok3, sent3, ms3) =
        apply_mute_toggle(&muted_flag, RealtimeProviderKind::Xai, &tx, false);
    assert!(ok3);
    assert_eq!(sent3, 0);
    assert_eq!(ms3, 0);

    let status = get_realtime_status();
    assert!(!status.connected);
    assert!(!status.muted);
    assert_eq!(status.provider, None);
}

#[test]
fn provider_text_events_support_user_and_proactive_injection_for_xai_openai_and_gemini() {
    let xai_events = build_provider_text_events(
        RealtimeProviderKind::Xai,
        "¿Qué tal van los agentes?",
        "user",
        true,
    );
    assert_eq!(xai_events.len(), 2);
    assert_eq!(xai_events[0]["type"], "conversation.item.create");
    assert_eq!(xai_events[0]["item"]["role"], "user");
    assert_eq!(
        xai_events[0]["item"]["content"][0]["text"],
        "¿Qué tal van los agentes?"
    );
    assert_eq!(xai_events[1]["type"], "response.create");

    let sys_silent = build_provider_text_events(
        RealtimeProviderKind::OpenAi,
        "[Contexto actualizado]",
        "system",
        false,
    );
    assert_eq!(sys_silent.len(), 1);
    assert_eq!(sys_silent[0]["item"]["role"], "system");

    let gem_events = build_provider_text_events(
        RealtimeProviderKind::GeminiLive,
        "Nova terminó y propuso un fix.",
        "user",
        true,
    );
    assert_eq!(gem_events.len(), 1);
    assert_eq!(
        gem_events[0]["clientContent"]["turns"][0]["parts"][0]["text"],
        "Nova terminó y propuso un fix."
    );
    assert_eq!(gem_events[0]["clientContent"]["turnComplete"], true);
}

#[test]
fn gemini_live_setup_sanitizes_union_type_arrays_for_control_subagent() {
    let tools = vec![json!({
        "type": "function",
        "name": "control_subagent",
        "description": "Steer or cancel subagent",
        "parameters": {
            "type": "object",
            "properties": {
                "operation": { "type": "string", "enum": ["send", "cancel", "read_finding"] },
                "target": { "type": ["string", "number"] }
            },
            "required": ["operation", "target"]
        }
    })];

    let setup = build_gemini_live_setup_event("", "Aoede", "Instrucciones", &tools, 300, 500);
    let decl = &setup["setup"]["tools"][0]["functionDeclarations"][0];
    assert_eq!(decl["name"], "control_subagent");
    assert_eq!(decl["parameters"]["properties"]["target"]["type"], "string");
}

#[test]
fn resolves_elevenlabs_provider_rates_endpoints_and_credentials() {
    assert_eq!(RealtimeProviderKind::ElevenLabs.as_str(), "elevenlabs");
    assert_eq!(
        serde_json::to_value(RealtimeProviderKind::ElevenLabs).unwrap(),
        json!("elevenlabs")
    );
    for alias in [
        r#""elevenlabs""#,
        r#""eleven_labs""#,
        r#""elevenlabs_realtime""#,
    ] {
        assert_eq!(
            serde_json::from_str::<RealtimeProviderKind>(alias).unwrap(),
            RealtimeProviderKind::ElevenLabs
        );
    }

    for raw in [
        "elevenlabs",
        "eleven_labs",
        "elevenlabs_realtime",
        "elevenlabs-realtime",
        "eleven",
        "ElevenLabs",
    ] {
        assert_eq!(
            resolve_provider_kind(Some(raw), None),
            RealtimeProviderKind::ElevenLabs
        );
    }
    assert_eq!(
        resolve_provider_kind(None, Some(DEFAULT_ELEVENLABS_REALTIME_ENDPOINT)),
        RealtimeProviderKind::ElevenLabs
    );
    assert_eq!(
        resolve_provider_kind(
            None,
            Some("wss://eu.api.elevenlabs.io/v1/convai/realtime")
        ),
        RealtimeProviderKind::ElevenLabs
    );
    assert_eq!(
        resolve_provider_kind(None, Some("ws://127.0.0.1:9123/v1/convai/realtime")),
        RealtimeProviderKind::ElevenLabs
    );

    assert_eq!(
        RealtimeProviderKind::ElevenLabs.capture_sample_rate(),
        24000
    );
    assert_eq!(
        RealtimeProviderKind::ElevenLabs.output_sample_rate(),
        24000
    );

    assert_eq!(
        default_endpoint_for_provider(RealtimeProviderKind::ElevenLabs, None),
        DEFAULT_ELEVENLABS_REALTIME_ENDPOINT
    );
    assert_eq!(
        default_endpoint_for_provider(RealtimeProviderKind::ElevenLabs, Some("  ")),
        DEFAULT_ELEVENLABS_REALTIME_ENDPOINT
    );
    assert_eq!(
        default_endpoint_for_provider(
            RealtimeProviderKind::ElevenLabs,
            Some("eleven_realtime_v1_max")
        ),
        "wss://api.elevenlabs.io/v1/convai/realtime?model=eleven_realtime_v1_max"
    );

    assert_eq!(
        vault_credential_candidates(RealtimeProviderKind::ElevenLabs),
        &["elevenlabs"]
    );
    let vault = |key: &str| -> Option<String> {
        if key == "elevenlabs" {
            Some("  sk_vault_eleven_key_123  ".to_string())
        } else {
            None
        }
    };
    assert_eq!(
        resolve_realtime_api_key_with(RealtimeProviderKind::ElevenLabs, None, &vault),
        "sk_vault_eleven_key_123"
    );
    assert_eq!(
        resolve_realtime_api_key_with(
            RealtimeProviderKind::ElevenLabs,
            Some("  ek_explicit_token_456 "),
            &vault
        ),
        "ek_explicit_token_456"
    );
}

#[test]
fn builds_elevenlabs_ws_request_and_redacts_sk_ek_tokens() {
    let sk_req = build_realtime_ws_request(
        RealtimeProviderKind::ElevenLabs,
        DEFAULT_ELEVENLABS_REALTIME_ENDPOINT,
        "sk_test_elevenlabs_secret_123",
    )
    .expect("elevenlabs xi-api-key request");
    assert_eq!(
        sk_req
            .headers()
            .get("xi-api-key")
            .unwrap()
            .to_str()
            .unwrap(),
        "sk_test_elevenlabs_secret_123"
    );
    assert!(sk_req.headers().get(AUTHORIZATION).is_none());

    let ek_req = build_realtime_ws_request(
        RealtimeProviderKind::ElevenLabs,
        DEFAULT_ELEVENLABS_REALTIME_ENDPOINT,
        "ek_ephemeral_token_456",
    )
    .expect("elevenlabs bearer request");
    assert_eq!(
        ek_req
            .headers()
            .get(AUTHORIZATION)
            .unwrap()
            .to_str()
            .unwrap(),
        "Bearer ek_ephemeral_token_456"
    );
    assert!(ek_req.headers().get("xi-api-key").is_none());

    let redacted = redact_realtime_error(
        "ElevenLabs auth failed with xi-api-key sk_live_secret_987 and ek_ephemeral_token_654",
    );
    assert!(!redacted.contains("sk_live_secret_987"));
    assert!(!redacted.contains("ek_ephemeral_token_654"));
    assert!(redacted.contains("[REDACTED_SECRET]"));
}

#[test]
fn builds_elevenlabs_session_update_without_output_rate_and_parses_ga_events() {
    let tools = vec![json!({
        "type": "function",
        "function": {
            "name": "peek_work_status",
            "description": "Inspect running agents and threads",
            "parameters": {
                "type": "object",
                "properties": {}
            }
        }
    })];

    let default_ev = build_elevenlabs_session_update_event("", "", "Sé breve.", &tools);
    assert_eq!(default_ev["type"], "session.update");
    assert_eq!(default_ev["session"]["type"], "realtime");
    assert_eq!(
        default_ev["session"]["model"],
        DEFAULT_ELEVENLABS_REALTIME_MODEL
    );
    assert_eq!(default_ev["session"]["instructions"], "Sé breve.");
    assert_eq!(
        default_ev["session"]["output_modalities"],
        json!(["audio"])
    );
    assert_eq!(
        default_ev["session"]["audio"]["input"]["format"],
        json!({ "type": "audio/pcm", "rate": 24000 })
    );
    assert_eq!(
        default_ev["session"]["audio"]["input"]["transcription"],
        json!({ "language": "es" })
    );
    assert_eq!(
        default_ev["session"]["audio"]["input"]["turn_detection"],
        json!({
            "type": "semantic_vad",
            "eagerness": "medium",
            "create_response": true,
            "interrupt_response": true
        })
    );
    assert_eq!(
        default_ev["session"]["audio"]["output"]["format"],
        json!({ "type": "audio/pcm" })
    );
    assert!(
        default_ev["session"]["audio"]["output"]["format"]
            .get("rate")
            .is_none(),
        "audio.output.format must omit rate for ElevenLabs Realtime"
    );
    assert_eq!(
        default_ev["session"]["audio"]["output"]["voice"],
        DEFAULT_ELEVENLABS_REALTIME_VOICE
    );
    assert_eq!(default_ev["session"]["tools"][0]["type"], "function");
    assert_eq!(
        default_ev["session"]["tools"][0]["name"],
        "peek_work_status"
    );
    assert!(default_ev["session"]["tools"][0]
        .get("function")
        .is_none());

    let custom_ev = build_elevenlabs_session_update_event(
        "eleven_realtime_v1_max",
        "customVoiceId",
        "Hola",
        &[],
    );
    assert_eq!(custom_ev["session"]["model"], "eleven_realtime_v1_max");
    assert_eq!(
        custom_ev["session"]["audio"]["output"]["voice"],
        "customVoiceId"
    );

    let xai_en = build_session_update_event_with_language("Ara", "Be brief.", &[], 200, 400, "en");
    assert_eq!(xai_en["session"]["input_audio_transcription"]["language_hint"], "en");
    let oai_en = build_openai_session_update_event_with_language("alloy", "Be brief.", &[], 200, 400, "en");
    assert_eq!(oai_en["session"]["input_audio_transcription"]["language"], "en");
    let el_en = build_elevenlabs_session_update_event_with_language("", "", "Be brief.", &[], "en");
    assert_eq!(el_en["session"]["audio"]["input"]["transcription"]["language"], "en");

    let audio_ev = build_provider_audio_input_event(
        RealtimeProviderKind::ElevenLabs,
        &[100, -100],
    );
    assert_eq!(audio_ev["type"], "input_audio_buffer.append");
    let audio_b64_ev =
        build_provider_audio_base64_event(RealtimeProviderKind::ElevenLabs, "AQID");
    assert_eq!(audio_b64_ev["type"], "input_audio_buffer.append");
    assert_eq!(audio_b64_ev["audio"], "AQID");
    let text_events = build_provider_text_events(
        RealtimeProviderKind::ElevenLabs,
        "Di solo: listo.",
        "user",
        true,
    );
    assert_eq!(text_events.len(), 2);
    assert_eq!(text_events[0]["type"], "conversation.item.create");
    assert_eq!(text_events[1]["type"], "response.create");

    let added = parse_openai_xai_server_message(
        RealtimeProviderKind::ElevenLabs,
        &json!({
            "type": "conversation.item.added",
            "item": { "id": "item-el-42", "type": "message" }
        }),
    );
    assert_eq!(added.created_item_id.as_deref(), Some("item-el-42"));

    let out_audio = parse_openai_xai_server_message(
        RealtimeProviderKind::ElevenLabs,
        &json!({
            "type": "response.output_audio.delta",
            "delta": "AQIDBA=="
        }),
    );
    assert_eq!(out_audio.events.len(), 1);
    assert_eq!(out_audio.events[0].event_name, "voice:realtime-audio-delta");
    assert_eq!(out_audio.events[0].payload["delta"], "AQIDBA==");

    let out_tr = parse_openai_xai_server_message(
        RealtimeProviderKind::ElevenLabs,
        &json!({
            "type": "response.output_audio_transcript.delta",
            "delta": "listo"
        }),
    );
    assert_eq!(out_tr.events.len(), 1);
    assert_eq!(out_tr.events[0].event_name, "voice:realtime-transcript");
    assert_eq!(out_tr.events[0].payload["delta"], "listo");

    let tool_call = parse_openai_xai_server_message(
        RealtimeProviderKind::ElevenLabs,
        &json!({
            "type": "response.function_call_arguments.done",
            "call_id": "call-el-7",
            "name": "peek_work_status",
            "arguments": "{}"
        }),
    );
    assert_eq!(
        tool_call.tool_call,
        Some(("call-el-7".to_string(), "peek_work_status".to_string()))
    );
    assert_eq!(tool_call.events.len(), 1);
    assert_eq!(tool_call.events[0].event_name, "voice:realtime-tool-call");
}

#[ignore]
#[tokio::test]
async fn elevenlabs_realtime_live_canary_probe() {
    let vault_map = crate::credentials::read_real_roaming_vault_read_only();
    let api_key = vault_map
        .get("elevenlabs")
        .cloned()
        .or_else(|| crate::credentials::get_vault_credential("elevenlabs"))
        .or_else(|| std::env::var("ELEVENLABS_API_KEY").ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    if api_key.is_empty() {
        let out = json!({
            "ok": false,
            "configured": false,
            "provider": RealtimeProviderKind::ElevenLabs.as_str(),
            "model": DEFAULT_ELEVENLABS_REALTIME_MODEL,
            "voice": DEFAULT_ELEVENLABS_REALTIME_VOICE,
            "error": "Missing ElevenLabs API key in vault or ELEVENLABS_API_KEY",
        });
        println!("ARGOS_REALTIME_CANARY_JSON:{out}");
        panic!("Missing ElevenLabs API key in vault or ELEVENLABS_API_KEY");
    }

    let request = match build_realtime_ws_request(
        RealtimeProviderKind::ElevenLabs,
        DEFAULT_ELEVENLABS_REALTIME_ENDPOINT,
        &api_key,
    ) {
        Ok(req) => req,
        Err(err) => {
            let safe = redact_realtime_error(&err);
            let out = json!({
                "ok": false,
                "configured": true,
                "provider": RealtimeProviderKind::ElevenLabs.as_str(),
                "model": DEFAULT_ELEVENLABS_REALTIME_MODEL,
                "voice": DEFAULT_ELEVENLABS_REALTIME_VOICE,
                "error": safe,
            });
            println!("ARGOS_REALTIME_CANARY_JSON:{out}");
            panic!("ElevenLabs realtime WS request build failed: {out}");
        }
    };

    let connect_start = std::time::Instant::now();
    let ws_stream = match tokio::time::timeout(
        Duration::from_secs(12),
        tokio_tungstenite::connect_async(request),
    )
    .await
    {
        Ok(Ok((stream, _))) => stream,
        Ok(Err(err)) => {
            let safe = redact_realtime_error(&err.to_string());
            let out = json!({
                "ok": false,
                "configured": true,
                "provider": RealtimeProviderKind::ElevenLabs.as_str(),
                "model": DEFAULT_ELEVENLABS_REALTIME_MODEL,
                "voice": DEFAULT_ELEVENLABS_REALTIME_VOICE,
                "connectMs": connect_start.elapsed().as_millis() as u64,
                "error": safe,
            });
            println!("ARGOS_REALTIME_CANARY_JSON:{out}");
            panic!("ElevenLabs realtime WS connect failed: {out}");
        }
        Err(_) => {
            let out = json!({
                "ok": false,
                "configured": true,
                "provider": RealtimeProviderKind::ElevenLabs.as_str(),
                "model": DEFAULT_ELEVENLABS_REALTIME_MODEL,
                "voice": DEFAULT_ELEVENLABS_REALTIME_VOICE,
                "connectMs": connect_start.elapsed().as_millis() as u64,
                "error": "realtime_connect_timeout",
            });
            println!("ARGOS_REALTIME_CANARY_JSON:{out}");
            panic!("ElevenLabs realtime WS connect timed out: {out}");
        }
    };
    let connect_ms = connect_start.elapsed().as_millis() as u64;

    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let session_ev = build_elevenlabs_session_update_event(
        DEFAULT_ELEVENLABS_REALTIME_MODEL,
        DEFAULT_ELEVENLABS_REALTIME_VOICE,
        "Responde solo lo que te pida el usuario, en una palabra.",
        &[],
    );
    let session_start = std::time::Instant::now();
    let mut session_updated_ms: Option<u64> = None;
    let mut first_audio_ms: Option<u64> = None;
    let mut total_turn_ms: Option<u64> = None;
    let mut audio_chunks: usize = 0;
    let mut audio_bytes: usize = 0;
    let mut transcript = String::new();
    let mut saw_response_done = false;
    let mut error_msg: Option<String> = None;

    if let Err(err) = ws_tx.send(Message::Text(session_ev.to_string())).await {
        error_msg = Some(redact_realtime_error(&err.to_string()));
    }

    if error_msg.is_none() {
        let setup_deadline = tokio::time::Instant::now() + Duration::from_secs(12);
        loop {
            let incoming = match tokio::time::timeout_at(setup_deadline, ws_rx.next()).await {
                Ok(frame) => frame,
                Err(_) => {
                    error_msg = Some("session.updated timeout".to_string());
                    break;
                }
            };
            let frame_text = match incoming {
                Some(Ok(Message::Text(txt))) => Some(txt),
                Some(Ok(Message::Binary(bytes))) => String::from_utf8(bytes).ok(),
                Some(Ok(Message::Close(frame))) => {
                    let detail = frame
                        .map(|f| format!("code={} reason={}", f.code, redact_realtime_error(&f.reason)))
                        .unwrap_or_else(|| "no close frame".to_string());
                    error_msg = Some(format!("Socket closed before session.updated ({detail})"));
                    break;
                }
                None => {
                    error_msg = Some("Socket ended before session.updated".to_string());
                    break;
                }
                Some(Err(err)) => {
                    error_msg = Some(redact_realtime_error(&err.to_string()));
                    break;
                }
                _ => None,
            };
            if let Some(txt) = frame_text {
                if let Ok(parsed) = serde_json::from_str::<Value>(&txt) {
                    match parsed.get("type").and_then(Value::as_str).unwrap_or("") {
                        "session.updated" => {
                            session_updated_ms =
                                Some(session_start.elapsed().as_millis() as u64);
                            break;
                        }
                        "error" => {
                            error_msg = Some(redact_realtime_error(&txt));
                            break;
                        }
                        _ => {}
                    }
                }
            }
        }
    }

    if session_updated_ms.is_some() && error_msg.is_none() {
        let turn_events = build_provider_text_events(
            RealtimeProviderKind::ElevenLabs,
            "Di solo: listo.",
            "user",
            true,
        );
        let turn_start = std::time::Instant::now();
        for ev in turn_events {
            if let Err(err) = ws_tx.send(Message::Text(ev.to_string())).await {
                error_msg = Some(redact_realtime_error(&err.to_string()));
                break;
            }
        }

        if error_msg.is_none() {
            let turn_deadline = tokio::time::Instant::now() + Duration::from_secs(25);
            loop {
                let incoming =
                    match tokio::time::timeout_at(turn_deadline, ws_rx.next()).await {
                        Ok(frame) => frame,
                        Err(_) => {
                            error_msg = Some("response.done timeout".to_string());
                            break;
                        }
                    };
                let frame_text = match incoming {
                    Some(Ok(Message::Text(txt))) => Some(txt),
                    Some(Ok(Message::Binary(bytes))) => String::from_utf8(bytes).ok(),
                    Some(Ok(Message::Close(frame))) => {
                        if !saw_response_done {
                            let detail = frame
                                .map(|f| {
                                    format!(
                                        "code={} reason={}",
                                        f.code,
                                        redact_realtime_error(&f.reason)
                                    )
                                })
                                .unwrap_or_else(|| "no close frame".to_string());
                            error_msg =
                                Some(format!("Socket closed before response.done ({detail})"));
                        }
                        break;
                    }
                    None => {
                        if !saw_response_done {
                            error_msg =
                                Some("Socket ended before response.done".to_string());
                        }
                        break;
                    }
                    Some(Err(err)) => {
                        error_msg = Some(redact_realtime_error(&err.to_string()));
                        break;
                    }
                    _ => None,
                };
                if let Some(txt) = frame_text {
                    if let Ok(parsed) = serde_json::from_str::<Value>(&txt) {
                        match parsed.get("type").and_then(Value::as_str).unwrap_or("") {
                            "response.output_audio.delta" | "response.audio.delta" => {
                                if let Some(delta) = parsed
                                    .get("delta")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.is_empty())
                                {
                                    if first_audio_ms.is_none() {
                                        first_audio_ms =
                                            Some(turn_start.elapsed().as_millis() as u64);
                                    }
                                    audio_chunks += 1;
                                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD
                                        .decode(delta)
                                    {
                                        audio_bytes += bytes.len();
                                    }
                                }
                            }
                            "response.output_audio_transcript.delta"
                            | "response.audio_transcript.delta" => {
                                if let Some(delta) =
                                    parsed.get("delta").and_then(Value::as_str)
                                {
                                    transcript.push_str(delta);
                                }
                            }
                            "response.output_audio_transcript.done"
                            | "response.audio_transcript.done" => {
                                if transcript.trim().is_empty() {
                                    if let Some(full) =
                                        parsed.get("transcript").and_then(Value::as_str)
                                    {
                                        transcript = full.to_string();
                                    }
                                }
                            }
                            "response.done" => {
                                saw_response_done = true;
                                break;
                            }
                            "error" => {
                                error_msg = Some(redact_realtime_error(&txt));
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
        total_turn_ms = Some(turn_start.elapsed().as_millis() as u64);
    }

    let _ = tokio::time::timeout(Duration::from_millis(400), ws_tx.close()).await;

    let ok = session_updated_ms.is_some()
        && saw_response_done
        && audio_chunks > 0
        && error_msg.is_none();
    let out = json!({
        "ok": ok,
        "configured": true,
        "provider": RealtimeProviderKind::ElevenLabs.as_str(),
        "model": DEFAULT_ELEVENLABS_REALTIME_MODEL,
        "voice": DEFAULT_ELEVENLABS_REALTIME_VOICE,
        "connectMs": connect_ms,
        "sessionUpdatedMs": session_updated_ms,
        "firstAudioMs": first_audio_ms,
        "totalTurnMs": total_turn_ms,
        "audioChunks": audio_chunks,
        "audioBytes": audio_bytes,
        "transcript": transcript.trim(),
        "error": error_msg,
    });
    println!("ARGOS_REALTIME_CANARY_JSON:{out}");
    assert!(ok, "ElevenLabs realtime live canary failed: {out}");
}
