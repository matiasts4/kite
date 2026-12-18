use super::*;

#[test]
fn builds_wss_stt_url_and_http_fallback_url() {
    assert_eq!(
        build_stt_ws_url("https://api.x.ai/v1", "es-ES", 16000),
        "wss://api.x.ai/v1/stt?sample_rate=16000&encoding=pcm&interim_results=true&language=es&endpointing=400"
    );
    assert_eq!(
        build_stt_ws_url("https://api.x.ai/v1", "auto", 16000),
        "wss://api.x.ai/v1/stt?sample_rate=16000&encoding=pcm&interim_results=true&endpointing=400"
    );
    assert_eq!(
        build_stt_http_url("wss://api.x.ai/v1"),
        "https://api.x.ai/v1/audio/transcriptions"
    );
    assert!(is_xai_streaming_stt_base_url("https://api.x.ai/v1"));
    assert!(!is_xai_streaming_stt_base_url("https://api.openai.com/v1"));
    assert!(!is_xai_streaming_stt_base_url("https://api.groq.com/openai/v1"));
}

#[test]
fn rejects_insecure_or_untrusted_stt_endpoints() {
    assert!(validate_stt_endpoint_url("wss://api.x.ai/v1/stt", true).is_ok());
    assert!(validate_stt_endpoint_url("ws://127.0.0.1:9000/v1/stt", true).is_ok());
    assert!(validate_stt_endpoint_url("ws://api.x.ai/v1/stt", true).is_err());
    assert!(validate_stt_endpoint_url("wss://evil.example/v1/stt", true).is_err());

    assert!(validate_stt_endpoint_url("https://api.openai.com/v1/audio/transcriptions", false).is_ok());
    assert!(validate_stt_endpoint_url("http://127.0.0.1:9000/v1/audio/transcriptions", false).is_ok());
    assert!(validate_stt_endpoint_url("http://api.openai.com/v1/audio/transcriptions", false).is_err());
    assert!(validate_stt_endpoint_url("https://evil.example/v1/audio/transcriptions", false).is_err());
}

#[test]
fn parses_partial_and_final_ws_transcript_frames() {
    let partial = parse_stt_ws_message(
        r#"{"type":"transcript.partial","text":"abre dos","is_final":false}"#,
    )
    .unwrap();
    assert_eq!(partial.kind, "partial");
    assert_eq!(partial.text, "abre dos");

    let final_ev = parse_stt_ws_message(
        r#"{"type":"transcript.final","text":"abre dos terminales","is_final":true}"#,
    )
    .unwrap();
    assert_eq!(final_ev.kind, "final");
    assert_eq!(final_ev.text, "abre dos terminales");

    assert_eq!(
        parse_stt_ws_frame(
            r#"{"type":"transcript.created","delta":"hola","is_final":false}"#
        ),
        SttWsFrame::Transcript {
            text: "hola".to_string(),
            is_final: false
        }
    );
    assert_eq!(
        parse_stt_ws_frame(r#"{"type":"interim","data":{"transcript":"en vivo"}}"#),
        SttWsFrame::Transcript {
            text: "en vivo".to_string(),
            is_final: false
        }
    );
    assert_eq!(
        parse_stt_ws_frame(
            r#"{"type":"transcript","channel":{"alternatives":[{"transcript":"listo"}]},"speech_final":true}"#
        ),
        SttWsFrame::Transcript {
            text: "listo".to_string(),
            is_final: true
        }
    );
    assert_eq!(
        parse_stt_ws_frame(r#"{"type":"Done","transcript":"terminado"}"#),
        SttWsFrame::Done {
            text: Some("terminado".to_string())
        }
    );
    assert_eq!(
        parse_stt_ws_frame(r#"{"type":"error","error":{"message":"invalid audio"}}"#),
        SttWsFrame::Error("invalid audio".to_string())
    );
}

#[test]
fn joins_spanish_utf8_partials_on_word_boundaries() {
    assert_eq!(
        join_speech_partial("¿Cómo estás", "estás hoy?"),
        "¿Cómo estás hoy?"
    );
    assert_eq!(
        join_speech_partial("hola mundo", "cómo estás"),
        "hola mundo cómo estás"
    );
    assert_eq!(
        join_speech_partial("abre", "abre dos terminales"),
        "abre dos terminales"
    );
    assert_eq!(
        join_speech_partial("Bueno, correcciones", "Bueno correcciones qué quiero"),
        "Bueno, correcciones qué quiero"
    );
    assert_eq!(
        join_speech_partial("Quiero continuar.", "quiero continuar con el modo voz"),
        "Quiero continuar. con el modo voz"
    );
}

#[tokio::test]
async fn streams_binary_pcm16_frames_and_audio_done_against_mock_xai_ws() {
    use tokio::net::TcpListener;
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let (captured_req_tx, captured_req_rx) = tokio::sync::oneshot::channel::<(String, String)>();
    let server_task = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut req_tx = Some(captured_req_tx);
        let ws_stream = tokio_tungstenite::accept_hdr_async(
            stream,
            move |req: &Request, resp: Response| {
                if let Some(tx) = req_tx.take() {
                    let uri = req.uri().to_string();
                    let auth = req
                        .headers()
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    let _ = tx.send((uri, auth));
                }
                Ok(resp)
            },
        )
        .await
        .unwrap();

        let (mut ws_tx, mut ws_rx) = ws_stream.split();
        let mut binary_frames: Vec<Vec<u8>> = Vec::new();
        let mut saw_audio_done = false;

        // Expect pre-roll binary frame
        if let Some(Ok(Message::Binary(bytes))) = ws_rx.next().await {
            binary_frames.push(bytes);
        }
        // Send first interim partial
        ws_tx
            .send(Message::Text(
                r#"{"type":"transcript","text":"hola","is_final":false}"#.to_string(),
            ))
            .await
            .unwrap();

        // Expect live binary PCM16 frame
        if let Some(Ok(Message::Binary(bytes))) = ws_rx.next().await {
            binary_frames.push(bytes);
        }
        // Emit first finalized segment + next interim segment
        ws_tx
            .send(Message::Text(
                r#"{"type":"transcript","text":"hola mundo","is_final":true}"#.to_string(),
            ))
            .await
            .unwrap();
        ws_tx
            .send(Message::Text(
                r#"{"type":"transcript","delta":"cómo","is_final":false}"#.to_string(),
            ))
            .await
            .unwrap();

        // Wait for audio.done after stop signal
        while let Some(Ok(msg)) = ws_rx.next().await {
            match msg {
                Message::Binary(bytes) => binary_frames.push(bytes),
                Message::Text(txt) => {
                    if txt.contains(r#""type":"audio.done""#) {
                        saw_audio_done = true;
                        ws_tx
                            .send(Message::Text(
                                r#"{"type":"transcript","text":"cómo estás","speech_final":true}"#
                                    .to_string(),
                            ))
                            .await
                            .unwrap();
                        ws_tx
                            .send(Message::Text(r#"{"type":"Done"}"#.to_string()))
                            .await
                            .unwrap();
                        break;
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }

        (binary_frames, saw_audio_done)
    });

    let (frame_tx, frame_rx) = broadcast::channel::<Vec<i16>>(8);
    let (stop_tx, stop_rx) = tokio::sync::watch::channel(false);
    let base_url = format!("http://{addr}/v1");

    let pre_roll = vec![100i16, -200i16];
    let client_task = tokio::spawn(async move {
        stream_pcm_to_stt_ws_with_preroll(
            "xai-test-key",
            &base_url,
            "es-ES",
            16000,
            pre_roll,
            frame_rx,
            stop_rx,
        )
        .await
    });

    let (uri, auth) = captured_req_rx.await.unwrap();
    assert_eq!(
        uri,
        "/v1/stt?sample_rate=16000&encoding=pcm&interim_results=true&language=es&endpointing=400"
    );
    assert_eq!(auth, "Bearer xai-test-key");

    tokio::time::sleep(Duration::from_millis(30)).await;
    frame_tx.send(vec![300i16, -400i16]).unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    stop_tx.send(true).unwrap();

    let final_transcript = client_task.await.unwrap().unwrap();
    let (binary_frames, saw_audio_done) = server_task.await.unwrap();

    assert!(saw_audio_done);
    assert_eq!(binary_frames.len(), 2);
    assert_eq!(binary_frames[0], vec![100u8, 0, 56, 255]); // 100i16, -200i16 LE
    assert_eq!(binary_frames[1], vec![44u8, 1, 112, 254]); // 300i16, -400i16 LE
    assert_eq!(final_transcript, "hola mundo cómo estás");
}

#[test]
fn join_speech_partial_deduplicates_standalone_punctuation_tokens() {
    let first = "Okay, Argos, te cuento un poco de cómo estamos avanzando en cuanto a , el funcionamiento de ti. En general, quiero ver si me escuchas correctamente.";
    let revised = "Okay, Argos, te cuento un poco de cómo estamos avanzando en cuanto a, el funcionamiento de ti. En general, quiero ver si me escuchas correctamente.";
    assert_eq!(join_speech_partial(first, revised), revised);

    let extended = format!("{revised} Avísame por favor.");
    assert_eq!(join_speech_partial(first, &extended), extended);
}

#[test]
fn join_speech_partial_deduplicates_revised_full_utterance_with_minor_mid_edit() {
    let first = "Okay, Argos, te cuento un poco de cómo estamos avanzando en cuanto a el funcionamiento general del sistema hoy.";
    let revised = "Okay, Argos, te cuento un poco de cómo estamos avanzando en cuanto al funcionamiento general del sistema hoy.";
    assert_eq!(join_speech_partial(first, revised), revised);
}

#[test]
fn join_speech_partial_never_truncates_strict_sub_prefix() {
    let full = "uno dos tres cuatro cinco seis siete ocho";
    let lagging = "uno dos tres cuatro cinco seis siete";
    assert_eq!(join_speech_partial(full, lagging), full);
}

#[tokio::test]
async fn stream_pcm_to_stt_ws_flushes_when_stop_arrives_before_connect() {
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server_task = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        // Simulate realistic TLS/WS handshake latency while caller already stopped
        tokio::time::sleep(Duration::from_millis(60)).await;
        let ws_stream = tokio_tungstenite::accept_async(stream).await.unwrap();
        let (mut ws_tx, mut ws_rx) = ws_stream.split();
        let mut rx_pcm_bytes: Vec<u8> = Vec::new();
        let mut saw_done = false;

        while let Some(Ok(msg)) = ws_rx.next().await {
            match msg {
                Message::Binary(bytes) => {
                    rx_pcm_bytes.extend_from_slice(&bytes);
                }
                Message::Text(txt) if txt.contains(r#""type":"audio.done""#) => {
                    saw_done = true;
                    ws_tx
                        .send(Message::Text(
                            r#"{"type":"transcript","text":"pará un segundo","is_final":true}"#
                                .to_string(),
                        ))
                        .await
                        .unwrap();
                    ws_tx
                        .send(Message::Text(r#"{"type":"done"}"#.to_string()))
                        .await
                        .unwrap();
                    break;
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        (rx_pcm_bytes, saw_done)
    });

    let (frame_tx, frame_rx) = broadcast::channel::<Vec<i16>>(8);
    let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);
    let base_url = format!("http://{addr}/v1");

    // Pre-send buffered live frames and pre-observe stop=true (like after a clone/borrow)
    frame_tx.send(vec![400i16, -400i16]).unwrap();
    stop_tx.send(true).unwrap();
    let _ = *stop_rx.borrow_and_update();

    let client_task = tokio::spawn(async move {
        stream_pcm_to_stt_ws_with_preroll(
            "xai-test-key",
            &base_url,
            "es-ES",
            16000,
            Vec::new(),
            frame_rx,
            stop_rx,
        )
        .await
    });

    let final_transcript = tokio::time::timeout(Duration::from_secs(2), client_task)
        .await
        .expect("STT WS stream must flush immediately without timing out")
        .unwrap()
        .unwrap();
    let (rx_pcm_bytes, saw_done) = tokio::time::timeout(Duration::from_secs(2), server_task)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(rx_pcm_bytes, vec![144u8, 1, 112, 254]); // [400i16, -400i16] LE
    assert!(saw_done, "server should receive audio.done even when stopped pre-connect");
    assert_eq!(final_transcript, "pará un segundo");
}

#[test]
fn stt_generation_advances_and_invalidates_older_stream_generations() {
    let g1 = next_stt_generation();
    assert!(generation_is_active(Some(g1)));
    let g2 = advance_stt_generation();
    assert!(g2 > g1);
    assert!(!generation_is_active(Some(g1)));
    assert!(generation_is_active(Some(g2)));
}

#[tokio::test]
async fn replay_pcm_to_stt_ws_recovers_transcript_from_captured_pcm_over_ws() {
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server_task = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let ws_stream = tokio_tungstenite::accept_async(stream).await.unwrap();
        let (mut ws_tx, mut ws_rx) = ws_stream.split();
        let mut total_pcm_bytes = 0usize;
        let mut saw_done = false;

        while let Some(Ok(msg)) = ws_rx.next().await {
            match msg {
                Message::Binary(bytes) => total_pcm_bytes += bytes.len(),
                Message::Text(txt) if txt.contains(r#""type":"audio.done""#) => {
                    saw_done = true;
                    ws_tx
                        .send(Message::Text(
                            r#"{"type":"transcript","text":"repite el último despliegue","is_final":true}"#
                                .to_string(),
                        ))
                        .await
                        .unwrap();
                    ws_tx
                        .send(Message::Text(r#"{"type":"Done"}"#.to_string()))
                        .await
                        .unwrap();
                    break;
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        (total_pcm_bytes, saw_done)
    });

    let base_url = format!("http://{addr}/v1");
    let pcm = vec![120i16; 6400]; // 400ms @ 16kHz -> 12800 bytes across 2 chunks
    let text = replay_pcm_to_stt_ws("xai-test-key", &base_url, "es-ES", 16000, pcm)
        .await
        .expect("WS PCM replay should recover transcript");
    let (total_pcm_bytes, saw_done) = server_task.await.unwrap();

    assert_eq!(total_pcm_bytes, 12800);
    assert!(saw_done);
    assert_eq!(text, "repite el último despliegue");
}

#[test]
fn split_pcm16_segments_cuts_at_quiet_pause_with_overlap() {
    let rate = 16_000u32;
    // 100 seconds of loud tone with a silent pause at t = 44.5s..45.0s
    let mut samples = vec![6000i16; (rate as usize) * 100];
    let pause_start = (rate as usize) * 44 + (rate as usize) / 2;
    let pause_end = (rate as usize) * 45;
    for s in &mut samples[pause_start..pause_end] {
        *s = 0;
    }

    let segments = split_pcm16_segments(&samples, rate, 45, 1);
    assert!(segments.len() >= 2);
    // First segment cut must land inside the silent pause window (44.5s..45.0s)
    assert!(
        segments[0].len() >= pause_start && segments[0].len() <= pause_end,
        "expected cut in pause [{pause_start}, {pause_end}], got {}",
        segments[0].len()
    );
    // Short audio (<= 50s) stays unsplit
    let short = vec![100i16; (rate as usize) * 48];
    assert_eq!(split_pcm16_segments(&short, rate, 45, 1).len(), 1);
}

#[test]
fn join_speech_partial_handles_long_multiminute_transcripts_fast_and_cleanly() {
    let prefix: String = (0..600)
        .map(|i| format!("palabra{i}"))
        .collect::<Vec<_>>()
        .join(" ");
    let joined = join_speech_partial(&prefix, "palabra598 palabra599 última frase completa.");
    assert!(joined.starts_with("palabra0 palabra1"));
    assert!(joined.ends_with("palabra598 palabra599 última frase completa."));
    assert!(!joined.contains("palabra599 palabra598"));
}

#[tokio::test]
async fn replay_pcm_to_stt_ws_chunked_stitches_multi_segment_audio() {
    use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};
    use std::sync::Arc;
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let conn_count = Arc::new(AtomicUsize::new(0));
    let conn_count_srv = Arc::clone(&conn_count);

    let server_task = tokio::spawn(async move {
        // Expect 2 connections for ~95s audio at 8kHz (760,000 samples)
        for _ in 0..2 {
            let (stream, _) = listener.accept().await.unwrap();
            let idx = conn_count_srv.fetch_add(1, AtomicOrdering::SeqCst);
            tokio::spawn(async move {
                let ws_stream = tokio_tungstenite::accept_async(stream).await.unwrap();
                let (mut ws_tx, mut ws_rx) = ws_stream.split();
                while let Some(Ok(msg)) = ws_rx.next().await {
                    match msg {
                        Message::Text(txt) if txt.contains(r#""type":"audio.done""#) => {
                            let phrase = if idx == 0 {
                                "primera parte del mensaje largo"
                            } else {
                                "del mensaje largo y el final completo"
                            };
                            ws_tx
                                .send(Message::Text(
                                    serde_json::json!({
                                        "type": "transcript",
                                        "text": phrase,
                                        "is_final": true
                                    })
                                    .to_string(),
                                ))
                                .await
                                .unwrap();
                            ws_tx
                                .send(Message::Text(r#"{"type":"Done"}"#.to_string()))
                                .await
                                .unwrap();
                            break;
                        }
                        Message::Close(_) => break,
                        _ => {}
                    }
                }
            });
        }
    });

    let base_url = format!("http://{addr}/v1");
    let pcm = vec![200i16; 8000 * 90]; // 90s at 8kHz -> 2 segments ([0..45s], [44s..90s])
    let text = replay_pcm_to_stt_ws_chunked("xai-test-key", &base_url, "es", 8000, &pcm)
        .await
        .expect("chunked WS replay should succeed");
    server_task.await.unwrap();

    assert_eq!(conn_count.load(AtomicOrdering::SeqCst), 2);
    assert_eq!(text, "primera parte del mensaje largo y el final completo");
}
