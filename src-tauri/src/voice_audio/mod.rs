pub mod call_receipts;
pub mod capture;
pub mod offline_stt;
pub mod resampler;
pub mod ring_buffer;
pub mod stt_ws;

use capture::{
    ensure_capture_started, finish_capture_turn_with_pcm, get_capture_status, inject_virtual_wav,
    list_input_devices, mark_speech_start, set_capture_muted, snapshot_capture_turn_wav,
    subscribe_capture_frames, NativeAudioInputDevice, NativeCaptureStatus,
};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::Emitter;
use tokio::sync::watch;

#[derive(Clone)]
struct SttSessionConfig {
    api_key: String,
    base_url: String,
    language: String,
    sample_rate: u32,
}

struct ActiveSttStream {
    stop_tx: watch::Sender<bool>,
    finished: Arc<AtomicBool>,
    task: tauri::async_runtime::JoinHandle<Result<String, String>>,
}

static STT_SESSION_CFG: OnceLock<Mutex<Option<SttSessionConfig>>> = OnceLock::new();
static ACTIVE_STT_STREAM: OnceLock<Mutex<Option<ActiveSttStream>>> = OnceLock::new();
static CAPTURE_LIFECYCLE_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn stt_cfg_slot() -> &'static Mutex<Option<SttSessionConfig>> {
    STT_SESSION_CFG.get_or_init(|| Mutex::new(None))
}

fn stt_stream_slot() -> &'static Mutex<Option<ActiveSttStream>> {
    ACTIVE_STT_STREAM.get_or_init(|| Mutex::new(None))
}

fn capture_lifecycle_lock() -> &'static tokio::sync::Mutex<()> {
    CAPTURE_LIFECYCLE_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn cancel_active_stt_stream() {
    stt_ws::advance_stt_generation();
    let active = {
        let mut guard = stt_stream_slot().lock().unwrap();
        guard.take()
    };
    if let Some(s) = active {
        let _ = s.stop_tx.send(true);
        s.task.abort();
    }
}

fn spawn_stt_stream_if_configured(initial_pcm: Vec<i16>) {
    {
        let mut guard = stt_stream_slot().lock().unwrap();
        if let Some(existing) = guard.as_ref() {
            if !existing.finished.load(Ordering::Acquire) {
                return;
            }
            // Previous stream exited or errored early — drop the finished handle so a fresh WS can open.
            let _ = guard.take();
        }
    }
    let cfg = {
        let guard = stt_cfg_slot().lock().unwrap();
        guard.clone()
    };
    let Some(cfg) = cfg else {
        return;
    };
    let Some(rx) = subscribe_capture_frames() else {
        return;
    };
    let generation = stt_ws::next_stt_generation();
    let finished = Arc::new(AtomicBool::new(false));
    let finished_flag = Arc::clone(&finished);
    let (stop_tx, stop_rx) = watch::channel(false);
    let task = tauri::async_runtime::spawn(async move {
        let res = stt_ws::stream_pcm_to_stt_ws_with_preroll_gen(
            &cfg.api_key,
            &cfg.base_url,
            &cfg.language,
            cfg.sample_rate,
            initial_pcm,
            rx,
            stop_rx,
            Some(generation),
        )
        .await;
        finished_flag.store(true, Ordering::Release);
        if let Err(ref err) = res {
            eprintln!("[voice_audio] streaming STT error: {err}");
            if stt_ws::current_stt_generation() == generation {
                if let Some(handle) = crate::get_app_handle() {
                    let _ = handle.emit(
                        "voice:stt-error",
                        json!({ "error": err, "backend": "rust-ws" }),
                    );
                }
            }
        }
        res
    });
    let mut guard = stt_stream_slot().lock().unwrap();
    if let Some(prev) = guard.replace(ActiveSttStream {
        stop_tx,
        finished,
        task,
    }) {
        let _ = prev.stop_tx.send(true);
        prev.task.abort();
    }
}

#[tauri::command]
pub async fn voice_audio_list_devices() -> Vec<NativeAudioInputDevice> {
    tauri::async_runtime::spawn_blocking(list_input_devices)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn voice_audio_start_capture(
    device_id: Option<String>,
    sample_rate: Option<u32>,
    keep_existing: Option<bool>,
    from_barge_in: Option<bool>,
    stt_api_key: Option<String>,
    stt_base_url: Option<String>,
    stt_language: Option<String>,
) -> Value {
    let _lifecycle = capture_lifecycle_lock().lock().await;
    let rate = sample_rate.unwrap_or(16000);
    let keep = keep_existing.unwrap_or(false);
    let barge_in = from_barge_in.unwrap_or(false);
    cancel_active_stt_stream();

    {
        let mut cfg_guard = stt_cfg_slot().lock().unwrap();
        let resolved_base_url = stt_base_url
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "https://api.x.ai/v1".to_string());
        if let Some(key) = stt_api_key
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && stt_ws::is_xai_streaming_stt_base_url(&resolved_base_url))
        {
            *cfg_guard = Some(SttSessionConfig {
                api_key: key,
                base_url: resolved_base_url,
                language: stt_language
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "es-ES".to_string()),
                sample_rate: rate,
            });
        } else {
            *cfg_guard = None;
        }
    }

    let started = tauri::async_runtime::spawn_blocking(move || {
        ensure_capture_started(device_id, rate, keep, barge_in)
    })
    .await;

    match started {
        Ok(Ok((_rx, pre_roll))) => {
            if barge_in {
                spawn_stt_stream_if_configured(pre_roll);
            }
            json!({ "ok": true, "sampleRate": rate })
        }
        Ok(Err(err)) => json!({ "ok": false, "error": err }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
pub async fn voice_audio_mark_speech_start(pre_roll_ms: Option<u32>) -> Value {
    let ms = pre_roll_ms.unwrap_or(400);
    let pre_roll = tauri::async_runtime::spawn_blocking(move || mark_speech_start(ms))
        .await
        .unwrap_or_default();
    let sample_count = pre_roll.len();
    spawn_stt_stream_if_configured(pre_roll);
    json!({ "ok": true, "preRollSamples": sample_count })
}

#[tauri::command]
pub async fn voice_audio_set_muted(muted: bool) -> Value {
    tauri::async_runtime::spawn_blocking(move || set_capture_muted(muted))
        .await
        .ok();
    if muted {
        cancel_active_stt_stream();
    }
    json!({ "ok": true, "muted": muted })
}

#[tauri::command]
pub async fn voice_audio_stop_capture(
    keep_alive: Option<bool>,
    discard: Option<bool>,
    trim_trailing_ms: Option<u32>,
) -> Value {
    let _lifecycle = capture_lifecycle_lock().lock().await;
    let keep = keep_alive.unwrap_or(false);
    let is_discard = discard.unwrap_or(false);
    let trim_ms = trim_trailing_ms.unwrap_or(0);

    let cfg_snapshot = {
        let guard = stt_cfg_slot().lock().unwrap();
        guard.clone()
    };
    let active_stt = {
        let mut guard = stt_stream_slot().lock().unwrap();
        guard.take()
    };
    let mut stt_transcript: Option<String> = None;
    if let Some(mut stream) = active_stt {
        let _ = stream.stop_tx.send(true);
        if is_discard {
            stt_ws::advance_stt_generation();
            stream.task.abort();
        } else {
            let task_res = tokio::time::timeout(
                std::time::Duration::from_millis(2200),
                &mut stream.task,
            )
            .await;
            match task_res {
                Ok(Ok(Ok(txt))) => {
                    let clean = txt.trim().to_string();
                    if !clean.is_empty() {
                        stt_transcript = Some(clean);
                    }
                }
                Err(_) => {
                    // Explicit abort prevents detached zombie WS connections from leaking across turns.
                    stt_ws::advance_stt_generation();
                    stream.task.abort();
                }
                Ok(_) => {}
            }
        }
    }
    stt_ws::advance_stt_generation();

    if !keep {
        let mut cfg_guard = stt_cfg_slot().lock().unwrap();
        *cfg_guard = None;
    }

    let captured = tauri::async_runtime::spawn_blocking(move || {
        finish_capture_turn_with_pcm(keep, is_discard, trim_ms)
    })
    .await;

    match captured {
        Ok(Some((bytes, pcm_samples, captured_rate))) => {
            // Bounded 1-shot WS replay when live streaming WS dropped/returned empty on xAI streaming-only hosts.
            if !is_discard && stt_transcript.is_none() {
                if let Some(cfg) = cfg_snapshot {
                    let min_replay_samples = ((captured_rate as usize) * 3) / 10;
                    if pcm_samples.len() >= min_replay_samples
                        && stt_ws::is_xai_streaming_stt_base_url(&cfg.base_url)
                    {
                        if let Ok(Ok(replayed)) = tokio::time::timeout(
                            std::time::Duration::from_millis(4500),
                            stt_ws::replay_pcm_to_stt_ws(
                                &cfg.api_key,
                                &cfg.base_url,
                                &cfg.language,
                                captured_rate,
                                pcm_samples,
                            ),
                        )
                        .await
                        {
                            let clean = replayed.trim().to_string();
                            if !clean.is_empty() {
                                stt_transcript = Some(clean);
                            }
                        }
                    }
                }
            }
            use base64::Engine;
            let wav_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            json!({
                "ok": true,
                "wavBytes": bytes.len(),
                "wavBase64": wav_base64,
                "sttTranscript": stt_transcript
            })
        }
        Ok(None) => json!({
            "ok": true,
            "wavBytes": 0,
            "sttTranscript": stt_transcript
        }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
pub async fn voice_audio_snapshot_wav(min_ms: Option<u32>) -> Value {
    let min = min_ms.unwrap_or(500);
    tauri::async_runtime::spawn_blocking(move || {
        let wav = snapshot_capture_turn_wav(min);
        match wav {
            Some(bytes) => {
                use base64::Engine;
                let wav_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                json!({
                    "ok": true,
                    "wavBytes": bytes.len(),
                    "wavBase64": wav_base64
                })
            }
            None => json!({
                "ok": true,
                "wavBytes": 0
            }),
        }
    })
    .await
    .unwrap_or_else(|e| json!({ "ok": false, "wavBytes": 0, "error": e.to_string() }))
}

#[tauri::command]
pub async fn voice_audio_status() -> NativeCaptureStatus {
    tauri::async_runtime::spawn_blocking(get_capture_status)
        .await
        .unwrap_or_else(|_| get_capture_status())
}

#[tauri::command]
pub async fn voice_audio_inject_wav(
    wav_base64: String,
    chunk_ms: Option<u32>,
    realtime_pacing: Option<bool>,
) -> Value {
    use base64::Engine;
    let decoded = match base64::engine::general_purpose::STANDARD.decode(wav_base64.trim()) {
        Ok(bytes) => bytes,
        Err(err) => {
            return json!({
                "ok": false,
                "injectedSamples": 0,
                "error": format!("Invalid wav_base64: {err}")
            });
        }
    };
    let safe_chunk_ms = chunk_ms.unwrap_or(40);
    let safe_pacing = realtime_pacing.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        match inject_virtual_wav(&decoded, safe_chunk_ms, safe_pacing) {
            Ok(samples) => json!({ "ok": true, "injectedSamples": samples }),
            Err(err) => json!({ "ok": false, "injectedSamples": 0, "error": err }),
        }
    })
    .await
    .unwrap_or_else(|e| json!({ "ok": false, "injectedSamples": 0, "error": e.to_string() }))
}

#[tauri::command]
pub async fn voice_audio_local_stt_status(
    whisper_model_override: Option<String>,
    parakeet_model_override: Option<String>,
) -> Value {
    tauri::async_runtime::spawn_blocking(move || {
        let engines = offline_stt::probe_local_engines(
            whisper_model_override.as_deref(),
            parakeet_model_override.as_deref(),
        );
        let available = engines.iter().any(|e| e.available);
        let warm_daemon_available = engines.iter().any(|e| e.warm_daemon_available);
        json!({
            "ok": true,
            "available": available,
            "warmDaemonAvailable": warm_daemon_available,
            "engines": engines
        })
    })
    .await
    .unwrap_or_else(|e| json!({ "ok": false, "available": false, "error": e.to_string() }))
}

#[tauri::command]
pub async fn voice_audio_transcribe_local_wav(
    wav_base64: String,
    language: Option<String>,
    preferred_engine: Option<String>,
    whisper_model_override: Option<String>,
    parakeet_model_override: Option<String>,
) -> Value {
    use base64::Engine;
    let started = std::time::Instant::now();
    let decoded = match base64::engine::general_purpose::STANDARD.decode(wav_base64.trim()) {
        Ok(bytes) => bytes,
        Err(err) => {
            return json!({
                "ok": false,
                "text": "",
                "error": format!("Invalid wav_base64: {err}")
            });
        }
    };
    let lang = language
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("es")
        .to_string();

    tauri::async_runtime::spawn_blocking(move || {
        match offline_stt::transcribe_wav_offline_with_backend(
            &decoded,
            preferred_engine.as_deref(),
            whisper_model_override.as_deref(),
            parakeet_model_override.as_deref(),
            &lang,
        ) {
            Ok((text, backend)) => json!({
                "ok": true,
                "text": text,
                "backend": backend,
                "latencyMs": started.elapsed().as_millis() as u64
            }),
            Err(err) => json!({
                "ok": false,
                "text": "",
                "error": err,
                "latencyMs": started.elapsed().as_millis() as u64
            }),
        }
    })
    .await
    .unwrap_or_else(|e| json!({ "ok": false, "text": "", "error": e.to_string() }))
}
