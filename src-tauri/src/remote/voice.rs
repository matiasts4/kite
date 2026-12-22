use crate::remote::auth::now_unix_ms;
use crate::remote::events::RemoteEventBus;
use crate::remote::rpc::{blocking, opt_str, req_str, RpcContext, RpcError};
use crate::voice_audio::capture::decode_wav_to_pcm16_mono;
use crate::voice_audio::resampler::encode_pcm16_wav;
use crate::voice_audio::stt_ws::{
    build_stt_ws_url, is_xai_streaming_stt_base_url, join_speech_partial, parse_stt_ws_frame,
    replay_pcm_to_stt_ws_chunked, split_pcm16_segments, SttWsFrame,
};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

const MAX_AUDIO_BYTES: usize = 15 * 1024 * 1024;
const MAX_AUDIO_B64_LEN: usize = ((MAX_AUDIO_BYTES / 3) + 2) * 4;
const MAX_STREAM_PCM_BYTES: usize = 32 * 1024 * 1024;
const MAX_ACTIVE_STT_SESSIONS: usize = 4;
const STT_SESSION_TTL: Duration = Duration::from_secs(120);
const STT_SESSION_MAX_LIFETIME: Duration = Duration::from_secs(1800);
const STT_REAPER_INTERVAL: Duration = Duration::from_secs(15);
const STT_WS_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const STT_WS_CHANNEL_CAPACITY: usize = 512;
const STT_MIN_FALLBACK_PCM_BYTES: usize = 1600;
const STT_STOP_AWAIT_TIMEOUT_MS: u64 = 7000;
const STT_WS_SEGMENT_SOFT_LIMIT: Duration = Duration::from_secs(90);
const STT_WS_SEGMENT_HARD_LIMIT: Duration = Duration::from_secs(120);
const STT_WS_FLUSH_TIMEOUT_MS: u64 = 3500;
const STT_WS_ROLLOVER_FLUSH_MS: u64 = 2500;
const STT_WS_FLUSH_AFTER_FINAL_MS: u64 = 450;
const STT_WS_FLUSH_MAX_MS: u64 = 6000;
const STT_WS_OUT_FRAME_BYTES: usize = 6400; // 200 ms @ 16 kHz mono PCM16
const STT_WS_MAX_RECONNECTS: usize = 6;
const STT_WS_UNFINALIZED_CAP_BYTES: usize = 2 * 1024 * 1024;
const STT_PARTIAL_EMIT_MIN_INTERVAL: Duration = Duration::from_millis(150);
const STT_CLOUD_HTTP_TIMEOUT_SECS: u64 = 45;
const ARGOS_TIMEOUT_SECS: u64 = 45;
const DEFAULT_GROK_BASE_URL: &str = "https://api.x.ai/v1";
const DEFAULT_GROK_MODEL: &str = "grok-voice-transcribe-2.0";
const ELEVENLABS_VOICE: &str = "21m00Tcm4TlvDq8ikWAM";
const ELEVENLABS_MODEL: &str = "eleven_v4_turbo";
const DEFAULT_ELEVENLABS_STABILITY: f64 = 0.5;
const DEFAULT_ELEVENLABS_SIMILARITY: f64 = 0.8;

#[derive(Debug, Clone, PartialEq)]
pub struct DesktopVoiceSettings {
    pub grok_base_url: String,
    pub grok_model: String,
    pub offline_stt_engine: Option<String>,
    pub tts_engine: String,
    pub elevenlabs_voice_id: String,
    pub elevenlabs_model: String,
    pub elevenlabs_stability: f64,
    pub elevenlabs_similarity: f64,
}

impl Default for DesktopVoiceSettings {
    fn default() -> Self {
        Self {
            grok_base_url: DEFAULT_GROK_BASE_URL.to_string(),
            grok_model: DEFAULT_GROK_MODEL.to_string(),
            offline_stt_engine: None,
            tts_engine: "auto".to_string(),
            elevenlabs_voice_id: ELEVENLABS_VOICE.to_string(),
            elevenlabs_model: ELEVENLABS_MODEL.to_string(),
            elevenlabs_stability: DEFAULT_ELEVENLABS_STABILITY,
            elevenlabs_similarity: DEFAULT_ELEVENLABS_SIMILARITY,
        }
    }
}

impl DesktopVoiceSettings {
    pub fn from_json_str(raw: &str) -> Self {
        let mut out = Self::default();
        let Ok(val) = serde_json::from_str::<Value>(raw) else {
            return out;
        };
        if let Some(s) = val
            .get("grokTranscriptionBaseUrl")
            .or_else(|| val.get("grokBaseUrl"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out.grok_base_url = s.to_string();
        }
        if let Some(s) = val
            .get("grokTranscriptionModel")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out.grok_model = s.to_string();
        }
        out.offline_stt_engine = val
            .get("offlineSttEngine")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Some(s) = val
            .get("ttsEngine")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let norm = s.to_ascii_lowercase();
            out.tts_engine = match norm.as_str() {
                "elevenlabs" => "elevenlabs".to_string(),
                "web" | "browser" => "web".to_string(),
                "device" => "device".to_string(),
                "auto" => "auto".to_string(),
                _ => "auto".to_string(),
            };
        }
        if let Some(s) = val
            .get("elevenlabsVoiceId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out.elevenlabs_voice_id = s.to_string();
        }
        if let Some(s) = val
            .get("elevenlabsModel")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out.elevenlabs_model = s.to_string();
        }
        if let Some(v) = val
            .get("elevenlabsStability")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
        {
            out.elevenlabs_stability = v.clamp(0.0, 1.0);
        }
        if let Some(v) = val
            .get("elevenlabsSimilarity")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
        {
            out.elevenlabs_similarity = v.clamp(0.0, 1.0);
        }
        out
    }

    pub fn load() -> Self {
        crate::credentials::get_vault_credential("operator_settings_json")
            .as_deref()
            .map(Self::from_json_str)
            .unwrap_or_default()
    }

    pub fn default_tts_provider(&self) -> &'static str {
        match self.tts_engine.to_ascii_lowercase().as_str() {
            "elevenlabs" => "elevenlabs",
            "web" | "browser" | "device" => "device",
            _ => "auto",
        }
    }

    pub fn effective_grok_model(&self) -> &str {
        let model = self.grok_model.trim();
        if is_xai_base_url(&self.grok_base_url)
            && (model.is_empty() || model == "whisper-large-v3")
        {
            DEFAULT_GROK_MODEL
        } else if model.is_empty() {
            DEFAULT_GROK_MODEL
        } else {
            model
        }
    }
}

fn is_xai_base_url(base_url: &str) -> bool {
    let lower = base_url.trim().to_ascii_lowercase();
    lower.is_empty()
        || lower.contains("api.x.ai")
        || (!lower.contains("openai.com") && !lower.contains("groq.com"))
}

pub fn grok_stt_endpoints(base_url: &str) -> (String, Option<String>) {
    let trimmed = base_url.trim().trim_end_matches('/');
    let base = if trimmed.is_empty() {
        DEFAULT_GROK_BASE_URL
    } else {
        trimmed
    };
    let lower = base.to_ascii_lowercase();
    if lower.contains("openai.com") || lower.contains("groq.com") {
        let primary = if base.ends_with("/audio/transcriptions") {
            base.to_string()
        } else {
            format!("{base}/audio/transcriptions")
        };
        return (primary, None);
    }

    if base.ends_with("/audio/transcriptions") {
        (base.to_string(), None)
    } else if base.ends_with("/stt") {
        let root = base.trim_end_matches("/stt");
        (base.to_string(), Some(format!("{root}/audio/transcriptions")))
    } else {
        (format!("{base}/stt"), Some(format!("{base}/audio/transcriptions")))
    }
}

fn truncate_snippet(raw: &str, max_chars: usize) -> String {
    let compact: String = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_chars)
        .collect();
    compact.trim().to_string()
}

fn extract_stt_transcript(body: &Value) -> String {
    if let Some(text) = body.get("text").and_then(Value::as_str) {
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(res) = body.get("result") {
        if let Some(text) = res.as_str() {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        if let Some(text) = res.get("text").and_then(Value::as_str) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

pub fn normalize_stt_provider(raw: Option<&str>) -> Result<&'static str, RpcError> {
    match raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        None | Some("auto") => Ok("auto"),
        Some("grok") => Ok("grok"),
        Some("openai") => Ok("openai"),
        Some("offline") => Ok("offline"),
        Some(other) => Err(RpcError::invalid_params(format!(
            "Unsupported sttProvider '{other}'. Expected 'auto', 'grok', 'openai', or 'offline'."
        ))),
    }
}

pub fn normalize_tts_provider(raw: Option<&str>) -> Result<&'static str, RpcError> {
    match raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        None | Some("auto") => Ok("auto"),
        Some("elevenlabs") => Ok("elevenlabs"),
        Some("device") => Ok("device"),
        Some(other) => Err(RpcError::invalid_params(format!(
            "Unsupported ttsProvider '{other}'. Expected 'auto', 'elevenlabs', or 'device'."
        ))),
    }
}

pub fn has_grok_stt_key() -> bool {
    resolve_grok_stt_key().is_some()
}

pub fn has_openai_stt_key() -> bool {
    resolve_openai_stt_key().is_some()
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageLatencyBreakdown {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stt_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub argos_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tts_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_ms: Option<u64>,
}

fn apply_stage_latency(out: &mut Value, latency: &StageLatencyBreakdown) {
    if let (Some(obj), Ok(Value::Object(extra))) =
        (out.as_object_mut(), serde_json::to_value(latency))
    {
        for (k, v) in extra {
            obj.insert(k, v);
        }
    }
}

pub async fn handle_voice(ctx: &RpcContext, method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "voice.transcribe" => {
            let b64 = req_str(&params, "audioBase64")?;
            let (text, backend, duration_ms) = transcribe_audio_base64(
                &b64,
                opt_str(&params, "mimeType").as_deref(),
                opt_str(&params, "language").as_deref(),
                opt_str(&params, "sttProvider").as_deref(),
            )
            .await?;
            let mut out = json!({ "text": text, "backend": backend, "durationMs": duration_ms });
            apply_stage_latency(
                &mut out,
                &StageLatencyBreakdown {
                    stt_ms: Some(duration_ms),
                    total_ms: Some(duration_ms),
                    ..Default::default()
                },
            );
            Ok(out)
        }
        "voice.stt.start" => handle_stt_start(ctx, params).await,
        "voice.stt.chunk" => handle_stt_chunk(params).await,
        "voice.stt.stop" => handle_stt_stop(params).await,
        "voice.tts" => handle_voice_tts(params).await,
        "voice.argos.turn" => handle_argos_turn(ctx, params).await,
        "voice.proactive.resolve" => handle_proactive_resolve(ctx, params).await,
        "voice.realtime.start" => {
            if crate::voice_realtime::is_realtime_busy_for_remote() {
                return Ok(json!({
                    "ok": false,
                    "error": "desktop_voice_session_active",
                    "status": crate::voice_realtime::voice_realtime_status().await,
                }));
            }
            let tools = params
                .get("tools")
                .and_then(Value::as_array)
                .cloned();
            let language = opt_str(&params, "language");
            let turn_detection = params.get("turnDetection");
            let prefix_padding_ms = turn_detection
                .and_then(|td| td.get("prefixPaddingMs").or_else(|| td.get("prefix_padding_ms")))
                .or_else(|| params.get("prefixPaddingMs").or_else(|| params.get("prefix_padding_ms")))
                .and_then(Value::as_u64)
                .map(|v| v as u32);
            let silence_duration_ms = turn_detection
                .and_then(|td| td.get("silenceDurationMs").or_else(|| td.get("silence_duration_ms")))
                .or_else(|| params.get("silenceDurationMs").or_else(|| params.get("silence_duration_ms")))
                .and_then(Value::as_u64)
                .map(|v| v as u32);
            let res = crate::voice_realtime::voice_realtime_connect(
                None,
                opt_str(&params, "voice"),
                opt_str(&params, "instructions"),
                tools,
                prefix_padding_ms,
                silence_duration_ms,
                None,
                opt_str(&params, "provider"),
                None,
                None,
                Some(false),
                language,
                opt_str(&params, "resumptionHandle"),
                opt_str(&params, "mediaResolution"), params.get("asrHints").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()),
            )
            .await;
            let ok = res.get("ok").and_then(Value::as_bool).unwrap_or(false);
            let mut out = json!({
                "ok": ok,
                "status": crate::voice_realtime::voice_realtime_status().await,
            });
            if !ok {
                if let Some(err) = res
                    .get("reason")
                    .or_else(|| res.get("error"))
                    .and_then(Value::as_str)
                {
                    out["error"] = json!(err);
                }
            }
            Ok(out)
        }
        "voice.realtime.audio" => {
            if crate::voice_realtime::is_realtime_desktop_active() {
                return Ok(json!({
                    "ok": false,
                    "error": "desktop_voice_session_active",
                }));
            }
            let raw_b64 = req_str(&params, "pcm16Base64")?;
            let bytes = decode_bounded_audio(&raw_b64)?;
            if bytes.len() % 2 != 0 {
                return Err(RpcError::invalid_params("pcm16Base64 must contain whole 16-bit PCM samples."));
            }
            let src_rate = params
                .get("sampleRate")
                .and_then(Value::as_u64)
                .map(|r| r as u32)
                .unwrap_or(24000);
            if !(8000..=96000).contains(&src_rate) {
                return Err(RpcError::invalid_params("sampleRate must be between 8000 and 96000 Hz."));
            }
            let target_rate = crate::voice_realtime::voice_realtime_status().await.sample_rate.max(8000);
            let forward_b64 = if src_rate == target_rate {
                BASE64.encode(&bytes)
            } else {
                let resampled_bytes = blocking(move || resample_pcm16_le(&bytes, src_rate, target_rate)).await?;
                BASE64.encode(resampled_bytes)
            };
            let res = crate::voice_realtime::voice_realtime_send_audio(forward_b64).await;
            Ok(json!({ "ok": res.get("ok").and_then(Value::as_bool).unwrap_or(false) }))
        }
        "voice.realtime.truncate" => {
            if crate::voice_realtime::is_realtime_desktop_active() {
                return Ok(json!({
                    "ok": false,
                    "error": "desktop_voice_session_active",
                }));
            }
            let item_id = req_str(&params, "itemId")?;
            let audio_end_ms = params
                .get("audioEndMs")
                .and_then(Value::as_u64)
                .ok_or_else(|| RpcError::invalid_params("audioEndMs is required."))?;
            let res = crate::voice_realtime::voice_realtime_truncate(item_id, audio_end_ms).await;
            Ok(json!({ "ok": res.get("ok").and_then(Value::as_bool).unwrap_or(false) }))
        }
        "voice.realtime.stop" => {
            if crate::voice_realtime::is_realtime_desktop_active() {
                return Ok(json!({
                    "ok": false,
                    "error": "desktop_voice_session_active",
                }));
            }
            let _ = crate::voice_realtime::voice_realtime_disconnect().await;
            Ok(json!({ "ok": true }))
        }
        "voice.realtime.tool_result" => {
            if crate::voice_realtime::is_realtime_desktop_active() {
                return Ok(json!({
                    "ok": false,
                    "error": "desktop_voice_session_active",
                }));
            }
            let call_id = req_str(&params, "callId")?;
            let output_json = opt_str(&params, "outputJson")
                .or_else(|| {
                    params.get("output").and_then(|v| match v {
                        Value::String(s) => Some(s.clone()),
                        Value::Null => None,
                        other => Some(other.to_string()),
                    })
                })
                .ok_or_else(|| RpcError::invalid_params("outputJson or output is required."))?;
            let tool_name = opt_str(&params, "toolName");
            let res = crate::voice_realtime::voice_realtime_submit_tool_result(
                call_id,
                output_json,
                tool_name,
                params.get("silent").and_then(Value::as_bool),
                opt_str(&params, "imageJpegBase64"),
            )
            .await;
            Ok(res)
        }
        "voice.realtime.send_text" => {
            if crate::voice_realtime::is_realtime_desktop_active() {
                return Ok(json!({
                    "ok": false,
                    "error": "desktop_voice_session_active",
                }));
            }
            let text = req_str(&params, "text")?;
            let role = opt_str(&params, "role");
            let respond = params.get("respond").and_then(Value::as_bool);
            let res = crate::voice_realtime::voice_realtime_send_text(text, role, respond).await;
            Ok(res)
        }
        _ => Err(RpcError::new("method_not_found", format!("Unknown method '{method}'."))),
    }
}

#[derive(Debug, Default)]
pub(crate) struct SttSharedProgress {
    pub(crate) committed_text: String,
    pub(crate) interim_text: String,
    pub(crate) committed_pcm_offset: usize,
    pub(crate) first_gap_offset: Option<usize>,
    pub(crate) degraded: bool,
}

impl SttSharedProgress {
    fn snapshot_text(&self) -> String {
        join_speech_partial(&self.committed_text, &self.interim_text)
    }

    fn record_gap(&mut self, offset: usize) {
        self.degraded = true;
        self.first_gap_offset = Some(match self.first_gap_offset {
            Some(prev) => prev.min(offset),
            None => offset,
        });
    }
}

pub(crate) struct SttLiveSession {
    created_at: Instant,
    last_activity: Instant,
    client_id: Option<String>,
    language: String,
    provider: String,
    sample_rate: u32,
    use_grok_ws: bool,
    pcm_buffer: Vec<u8>,
    pcm_base_offset: usize,
    progress: Arc<Mutex<SttSharedProgress>>,
    frame_tx: Option<mpsc::Sender<Vec<u8>>>,
    stop_tx: Option<watch::Sender<bool>>,
    ws_task: Option<tokio::task::JoinHandle<Result<String, String>>>,
}

#[cfg(test)]
impl SttLiveSession {
    pub(crate) fn dummy_for_test(last_activity: Instant) -> Self {
        Self {
            created_at: last_activity,
            last_activity,
            client_id: None,
            language: String::new(),
            provider: "offline".to_string(),
            sample_rate: 16000,
            use_grok_ws: false,
            pcm_buffer: Vec::new(),
            pcm_base_offset: 0,
            progress: Arc::new(Mutex::new(SttSharedProgress::default())),
            frame_tx: None,
            stop_tx: None,
            ws_task: None,
        }
    }
}

static STT_LIVE_SESSIONS: OnceLock<Mutex<HashMap<String, SttLiveSession>>> = OnceLock::new();
static STT_REAPER_STARTED: OnceLock<()> = OnceLock::new();

fn stt_live_sessions() -> &'static Mutex<HashMap<String, SttLiveSession>> {
    STT_LIVE_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn ensure_stt_reaper_started() {
    if tokio::runtime::Handle::try_current().is_err() {
        return;
    }
    STT_REAPER_STARTED.get_or_init(|| {
        tokio::spawn(async {
            loop {
                tokio::time::sleep(STT_REAPER_INTERVAL).await;
                let evicted = {
                    let mut map = stt_live_sessions().lock().unwrap_or_else(|e| e.into_inner());
                    prune_stt_sessions(&mut map, Instant::now())
                };
                for sess in evicted {
                    abort_live_session(sess);
                }
            }
        });
    });
}

fn is_stt_session_expired(sess: &SttLiveSession, now: Instant) -> bool {
    now.saturating_duration_since(sess.last_activity) > STT_SESSION_TTL
        || now.saturating_duration_since(sess.created_at) > STT_SESSION_MAX_LIFETIME
}

fn abort_live_session(mut sess: SttLiveSession) {
    if let Some(stop_tx) = sess.stop_tx.take() {
        let _ = stop_tx.send(true);
    }
    if let Some(task) = sess.ws_task.take() {
        task.abort();
    }
}

pub(crate) fn prune_stt_sessions(
    map: &mut HashMap<String, SttLiveSession>,
    now: Instant,
) -> Vec<SttLiveSession> {
    let mut evicted = Vec::new();
    let stale_ids: Vec<String> = map
        .iter()
        .filter(|(_, sess)| is_stt_session_expired(sess, now))
        .map(|(id, _)| id.clone())
        .collect();
    for id in stale_ids {
        if let Some(sess) = map.remove(&id) {
            evicted.push(sess);
        }
    }
    while map.len() >= MAX_ACTIVE_STT_SESSIONS {
        let Some(oldest_id) = map
            .iter()
            .min_by_key(|(_, sess)| sess.last_activity)
            .map(|(id, _)| id.clone())
        else {
            break;
        };
        if let Some(sess) = map.remove(&oldest_id) {
            evicted.push(sess);
        }
    }
    evicted
}

fn parse_stt_sample_rate(params: &Value) -> Result<u32, RpcError> {
    match params.get("sampleRate") {
        None | Some(Value::Null) => Ok(16000),
        Some(v) => {
            let Some(rate) = v.as_u64() else {
                return Err(RpcError::invalid_params(
                    "sampleRate must be an integer between 8000 and 48000 Hz.",
                ));
            };
            if !(8000..=48000).contains(&rate) {
                return Err(RpcError::invalid_params(
                    "sampleRate must be between 8000 and 48000 Hz.",
                ));
            }
            Ok(rate as u32)
        }
    }
}

async fn handle_stt_start(ctx: &RpcContext, params: Value) -> Result<Value, RpcError> {
    let provider = normalize_stt_provider(opt_str(&params, "sttProvider").as_deref())?;
    let sample_rate = parse_stt_sample_rate(&params)?;
    let lang = opt_str(&params, "language").unwrap_or_default();
    let client_id = opt_str(&params, "clientId").or_else(|| opt_str(&params, "deviceId"));
    let replace_session_id = opt_str(&params, "replaceSessionId");

    let (settings, grok_key) =
        blocking(|| (DesktopVoiceSettings::load(), resolve_grok_stt_key())).await?;

    let session_id = Uuid::new_v4().to_string();
    let use_grok_ws = (provider == "auto" || provider == "grok")
        && grok_key.is_some()
        && is_xai_streaming_stt_base_url(&settings.grok_base_url);

    let progress = Arc::new(Mutex::new(SttSharedProgress::default()));
    let (frame_tx, stop_tx, ws_task) = if let Some(key) = grok_key.filter(|_| use_grok_ws) {
        let (tx, rx) = mpsc::channel::<Vec<u8>>(STT_WS_CHANNEL_CAPACITY);
        let (s_tx, s_rx) = watch::channel(false);
        let events = Arc::clone(&ctx.events);
        let sid = session_id.clone();
        let base_url = settings.grok_base_url.clone();
        let ws_lang = lang.clone();
        let shared = Arc::clone(&progress);
        let handle = tokio::spawn(async move {
            run_grok_stt_ws_stream_managed(
                events,
                sid,
                key,
                base_url,
                ws_lang,
                sample_rate,
                rx,
                s_rx,
                shared,
                STT_WS_SEGMENT_SOFT_LIMIT,
                STT_WS_SEGMENT_HARD_LIMIT,
            )
            .await
        });
        (Some(tx), Some(s_tx), Some(handle))
    } else {
        (None, None, None)
    };

    let now = Instant::now();
    let session = SttLiveSession {
        created_at: now,
        last_activity: now,
        client_id: client_id.clone(),
        language: lang,
        provider: provider.to_string(),
        sample_rate,
        use_grok_ws,
        pcm_buffer: Vec::new(),
        pcm_base_offset: 0,
        progress,
        frame_tx,
        stop_tx,
        ws_task,
    };

    ensure_stt_reaper_started();

    let evicted = {
        let mut map = stt_live_sessions().lock().unwrap_or_else(|e| e.into_inner());
        let mut evicted = Vec::new();
        if let Some(ref replace_id) = replace_session_id {
            if let Some(old) = map.remove(replace_id) {
                evicted.push(old);
            }
        }
        if let Some(ref cid) = client_id {
            let prior_ids: Vec<String> = map
                .iter()
                .filter(|(_, s)| s.client_id.as_deref() == Some(cid.as_str()))
                .map(|(id, _)| id.clone())
                .collect();
            for id in prior_ids {
                if let Some(old) = map.remove(&id) {
                    evicted.push(old);
                }
            }
        }
        evicted.extend(prune_stt_sessions(&mut map, now));
        map.insert(session_id.clone(), session);
        evicted
    };
    for old in evicted {
        abort_live_session(old);
    }

    Ok(json!({
        "sessionId": session_id,
        "streaming": use_grok_ws,
        "provider": provider,
        "sampleRate": sample_rate,
    }))
}

async fn handle_stt_chunk(params: Value) -> Result<Value, RpcError> {
    let session_id = req_str(&params, "sessionId")?;
    let b64 = req_str(&params, "pcm16Base64")?;
    let bytes = decode_bounded_audio(&b64)?;
    if bytes.len() % 2 != 0 {
        return Err(RpcError::invalid_params(
            "pcm16Base64 must contain whole 16-bit PCM samples.",
        ));
    }

    let now = Instant::now();
    let mut expired_session: Option<SttLiveSession> = None;
    let mut deferred_send: Option<(mpsc::Sender<Vec<u8>>, Vec<u8>, Arc<Mutex<SttSharedProgress>>, usize)> = None;
    let mut streaming_alive = false;

    let res: Result<(), RpcError> = {
        let mut map = stt_live_sessions().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(sess) = map.get(&session_id) {
            if is_stt_session_expired(sess, now) {
                expired_session = map.remove(&session_id);
                Err(RpcError::new(
                    "session_expired",
                    format!("STT session '{session_id}' expired due to inactivity or max lifetime."),
                ))
            } else {
                let sess = map.get_mut(&session_id).expect("session checked");

                // Compact already-finalized head audio when a long streaming session exceeds 32 MiB.
                if sess.pcm_buffer.len().saturating_add(bytes.len()) > MAX_STREAM_PCM_BYTES {
                    let overlap_bytes = (sess.sample_rate as usize) * 4; // keep 2s safety overlap
                    let safe_committed = {
                        let p = sess.progress.lock().unwrap_or_else(|e| e.into_inner());
                        let bound = match p.first_gap_offset {
                            Some(gap) => p.committed_pcm_offset.min(gap),
                            None => p.committed_pcm_offset,
                        };
                        bound.saturating_sub(overlap_bytes)
                    };
                    if safe_committed > sess.pcm_base_offset {
                        let mut drain_len = (safe_committed - sess.pcm_base_offset)
                            .min(sess.pcm_buffer.len());
                        drain_len -= drain_len % 2;
                        if drain_len > 0 {
                            sess.pcm_buffer.drain(..drain_len);
                            sess.pcm_base_offset = sess.pcm_base_offset.saturating_add(drain_len);
                        }
                    }
                }

                if sess.pcm_buffer.len().saturating_add(bytes.len()) > MAX_STREAM_PCM_BYTES {
                    Err(RpcError::new(
                        "payload_too_large",
                        "Streaming audio buffer exceeds maximum 32 MiB limit.",
                    ))
                } else {
                    sess.last_activity = now;
                    let chunk_start_offset = sess.pcm_base_offset.saturating_add(sess.pcm_buffer.len());
                    sess.pcm_buffer.extend_from_slice(&bytes);

                    if let Some(ref tx) = sess.frame_tx {
                        match tx.try_send(bytes) {
                            Ok(()) => {
                                streaming_alive = true;
                            }
                            Err(mpsc::error::TrySendError::Full(returned)) => {
                                streaming_alive = true;
                                deferred_send = Some((
                                    tx.clone(),
                                    returned,
                                    Arc::clone(&sess.progress),
                                    chunk_start_offset,
                                ));
                            }
                            Err(mpsc::error::TrySendError::Closed(_)) => {
                                streaming_alive = false;
                                let mut p = sess.progress.lock().unwrap_or_else(|e| e.into_inner());
                                p.record_gap(chunk_start_offset);
                            }
                        }
                    }
                    Ok(())
                }
            }
        } else {
            Err(RpcError::new(
                "session_not_found",
                format!("Unknown or expired STT session '{session_id}'."),
            ))
        }
    };
    if let Some(old) = expired_session {
        abort_live_session(old);
    }
    res?;

    if let Some((tx, returned, progress, chunk_start_offset)) = deferred_send {
        match tokio::time::timeout(Duration::from_secs(2), tx.send(returned)).await {
            Ok(Ok(())) => {
                streaming_alive = true;
            }
            _ => {
                streaming_alive = false;
                let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                p.record_gap(chunk_start_offset);
            }
        }
    }

    Ok(json!({ "ok": true, "streamingAlive": streaming_alive }))
}

fn pcm_bytes_to_i16(pcm: &[u8]) -> Vec<i16> {
    pcm.chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]))
        .collect()
}

async fn handle_stt_stop(params: Value) -> Result<Value, RpcError> {
    let session_id = req_str(&params, "sessionId")?;
    let cancel = params.get("cancel").and_then(Value::as_bool).unwrap_or(false);

    let mut sess = {
        let mut map = stt_live_sessions().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&session_id).ok_or_else(|| {
            RpcError::new(
                "session_not_found",
                format!("Unknown or expired STT session '{session_id}'."),
            )
        })?
    };

    if cancel {
        let elapsed_ms = sess.created_at.elapsed().as_millis() as u64;
        abort_live_session(sess);
        let mut out = json!({
            "ok": true,
            "cancelled": true,
            "text": "",
            "backend": "cancelled",
            "durationMs": elapsed_ms,
        });
        apply_stage_latency(
            &mut out,
            &StageLatencyBreakdown {
                stt_ms: Some(elapsed_ms),
                total_ms: Some(elapsed_ms),
                ..Default::default()
            },
        );
        return Ok(out);
    }

    // Drop the frame sender once stopped so the stream loop observes end-of-input after draining.
    sess.frame_tx.take();
    let stop_tx = sess.stop_tx.take();
    if let Some(ref tx) = stop_tx {
        let _ = tx.send(true);
    }

    let mut ws_completed_cleanly = false;
    let mut ws_returned_text = String::new();
    if let Some(mut task) = sess.ws_task.take() {
        match tokio::time::timeout(
            Duration::from_millis(STT_STOP_AWAIT_TIMEOUT_MS),
            &mut task,
        )
        .await
        {
            Ok(Ok(Ok(ws_text))) => {
                ws_completed_cleanly = true;
                ws_returned_text = ws_text.trim().to_string();
            }
            Ok(Ok(Err(err))) => {
                eprintln!("[remote::voice] streaming Grok WS STT failed: {err}");
            }
            Ok(Err(join_err)) => {
                eprintln!("[remote::voice] streaming Grok WS STT task error: {join_err}");
            }
            Err(_) => {
                task.abort();
                eprintln!(
                    "[remote::voice] streaming Grok WS STT stop timed out after {STT_STOP_AWAIT_TIMEOUT_MS}ms; preserving committed prefix for tail replay"
                );
            }
        }
    }
    drop(stop_tx);

    let (shared_committed, shared_snapshot, committed_offset, first_gap_offset, degraded) = {
        let p = sess.progress.lock().unwrap_or_else(|e| e.into_inner());
        (
            p.committed_text.trim().to_string(),
            p.snapshot_text().trim().to_string(),
            p.committed_pcm_offset,
            p.first_gap_offset,
            p.degraded,
        )
    };

    let total_stream_bytes = sess.pcm_base_offset.saturating_add(sess.pcm_buffer.len());
    let best_stream_text = if !ws_returned_text.is_empty() {
        ws_returned_text
    } else {
        shared_snapshot
    };
    let effective_committed_offset = match first_gap_offset {
        Some(gap) => committed_offset.min(gap),
        None => committed_offset,
    };
    let uncommitted_tail_bytes = total_stream_bytes.saturating_sub(effective_committed_offset);

    if ws_completed_cleanly
        && !degraded
        && !best_stream_text.is_empty()
        && uncommitted_tail_bytes < STT_MIN_FALLBACK_PCM_BYTES
    {
        let elapsed_ms = sess.created_at.elapsed().as_millis() as u64;
        let mut out = json!({
            "text": best_stream_text,
            "backend": "grok_stt",
            "durationMs": elapsed_ms,
        });
        apply_stage_latency(
            &mut out,
            &StageLatencyBreakdown {
                stt_ms: Some(elapsed_ms),
                total_ms: Some(elapsed_ms),
                ..Default::default()
            },
        );
        return Ok(out);
    }

    // Surgical tail-only (or full-buffer) recovery when streaming dropped, timed out, or had a gap.
    if sess.pcm_buffer.len() >= STT_MIN_FALLBACK_PCM_BYTES {
        let overlap_bytes = ((sess.sample_rate as usize) * 2).min(64_000); // 1s seam overlap
        let replay_abs_start = if !shared_committed.is_empty() && effective_committed_offset > 0 {
            effective_committed_offset
                .saturating_sub(overlap_bytes)
                .max(sess.pcm_base_offset)
        } else {
            sess.pcm_base_offset
        };
        let mut rel_start = replay_abs_start.saturating_sub(sess.pcm_base_offset);
        rel_start -= rel_start % 2;

        let tail_slice = if rel_start < sess.pcm_buffer.len() {
            &sess.pcm_buffer[rel_start..]
        } else {
            &[]
        };

        if tail_slice.len() >= STT_MIN_FALLBACK_PCM_BYTES {
            let tail_pcm = pcm_bytes_to_i16(tail_slice);
            let rate = sess.sample_rate;
            let lang_opt = (!sess.language.is_empty()).then_some(sess.language.as_str());
            let fallback_started = Instant::now();
            match transcribe_pcm16_samples(tail_pcm, rate, lang_opt, Some(sess.provider.as_str()))
                .await
            {
                Ok((tail_text, backend)) => {
                    let merged = if !shared_committed.is_empty() && replay_abs_start > sess.pcm_base_offset {
                        join_speech_partial(&shared_committed, tail_text.trim())
                    } else if !best_stream_text.is_empty() && tail_text.trim().is_empty() {
                        best_stream_text.clone()
                    } else {
                        tail_text.trim().to_string()
                    };
                    let fallback_stt_ms = fallback_started.elapsed().as_millis() as u64;
                    let total_ms = sess.created_at.elapsed().as_millis() as u64;
                    let mut out = json!({
                        "text": merged.trim(),
                        "backend": backend,
                        "durationMs": total_ms,
                    });
                    if sess.use_grok_ws {
                        out["sttFallback"] = json!(true);
                    }
                    apply_stage_latency(
                        &mut out,
                        &StageLatencyBreakdown {
                            stt_ms: Some(fallback_stt_ms),
                            total_ms: Some(total_ms),
                            ..Default::default()
                        },
                    );
                    return Ok(out);
                }
                Err(err) => {
                    if !best_stream_text.is_empty() {
                        eprintln!(
                            "[remote::voice] tail fallback failed ({}), returning preserved streamed transcript",
                            err.message
                        );
                        let total_ms = sess.created_at.elapsed().as_millis() as u64;
                        let mut out = json!({
                            "text": best_stream_text,
                            "backend": "grok_stt",
                            "durationMs": total_ms,
                            "sttPartialRecovery": true,
                        });
                        apply_stage_latency(
                            &mut out,
                            &StageLatencyBreakdown {
                                stt_ms: Some(total_ms),
                                total_ms: Some(total_ms),
                                ..Default::default()
                            },
                        );
                        return Ok(out);
                    }
                    return Err(err);
                }
            }
        }
    }

    let elapsed_ms = sess.created_at.elapsed().as_millis() as u64;
    let mut out = json!({
        "text": best_stream_text,
        "backend": if sess.use_grok_ws { "grok_stt" } else { "offline_stt" },
        "durationMs": elapsed_ms,
    });
    apply_stage_latency(
        &mut out,
        &StageLatencyBreakdown {
            stt_ms: Some(elapsed_ms),
            total_ms: Some(elapsed_ms),
            ..Default::default()
        },
    );
    Ok(out)
}

fn publish_stt_partial(events: &RemoteEventBus, session_id: &str, text: &str, is_final: bool) {
    if !text.trim().is_empty() {
        events.publish(
            "voice.stt_partial",
            json!({
                "sessionId": session_id,
                "text": text,
                "isFinal": is_final,
            }),
        );
    }
}

async fn send_pcm_sliced<S>(write: &mut S, pcm: &[u8]) -> Result<(), String>
where
    S: futures_util::Sink<Message> + Unpin,
{
    for slice in pcm.chunks(STT_WS_OUT_FRAME_BYTES) {
        if !slice.is_empty()
            && write
                .send(Message::Binary(slice.to_vec()))
                .await
                .is_err()
        {
            return Err("STT WebSocket send interrupted".to_string());
        }
    }
    Ok(())
}

async fn drain_and_send_audio_done<S>(
    frame_rx: &mut mpsc::Receiver<Vec<u8>>,
    write: &mut S,
    sent_pcm_bytes: &mut usize,
    unfinalized_pcm: &mut Vec<u8>,
) -> Result<(), String>
where
    S: futures_util::Sink<Message> + Unpin,
{
    while let Ok(pcm) = frame_rx.try_recv() {
        if !pcm.is_empty() {
            append_bounded_unfinalized(unfinalized_pcm, &pcm);
            send_pcm_sliced(write, &pcm).await?;
            *sent_pcm_bytes = sent_pcm_bytes.saturating_add(pcm.len());
        }
    }
    let _ = write
        .send(Message::Text(r#"{"type":"audio.done"}"#.to_string()))
        .await;
    Ok(())
}

fn append_bounded_unfinalized(buf: &mut Vec<u8>, chunk: &[u8]) {
    if chunk.len() >= STT_WS_UNFINALIZED_CAP_BYTES {
        buf.clear();
        let mut tail_start = chunk.len() - STT_WS_UNFINALIZED_CAP_BYTES;
        tail_start += tail_start % 2;
        buf.extend_from_slice(&chunk[tail_start..]);
        return;
    }
    if buf.len().saturating_add(chunk.len()) > STT_WS_UNFINALIZED_CAP_BYTES {
        let mut drop_len = buf
            .len()
            .saturating_add(chunk.len())
            .saturating_sub(STT_WS_UNFINALIZED_CAP_BYTES);
        drop_len += drop_len % 2;
        let clamped = drop_len.min(buf.len());
        buf.drain(..clamped);
    }
    buf.extend_from_slice(chunk);
}

enum SegmentOutcome {
    Finished,
    Rollover,
    UnexpectedClose(String),
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_grok_stt_ws_stream(
    events: Arc<RemoteEventBus>,
    session_id: String,
    api_key: String,
    base_url: String,
    language: String,
    sample_rate: u32,
    frame_rx: mpsc::Receiver<Vec<u8>>,
    stop_rx: watch::Receiver<bool>,
) -> Result<String, String> {
    let progress = Arc::new(Mutex::new(SttSharedProgress::default()));
    run_grok_stt_ws_stream_managed(
        events,
        session_id,
        api_key,
        base_url,
        language,
        sample_rate,
        frame_rx,
        stop_rx,
        progress,
        STT_WS_SEGMENT_SOFT_LIMIT,
        STT_WS_SEGMENT_HARD_LIMIT,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_grok_stt_ws_stream_managed(
    events: Arc<RemoteEventBus>,
    session_id: String,
    api_key: String,
    base_url: String,
    language: String,
    sample_rate: u32,
    mut frame_rx: mpsc::Receiver<Vec<u8>>,
    mut stop_rx: watch::Receiver<bool>,
    progress: Arc<Mutex<SttSharedProgress>>,
    segment_soft_limit: Duration,
    segment_hard_limit: Duration,
) -> Result<String, String> {
    let ws_url = build_stt_ws_url(&base_url, &language, sample_rate);
    let mut committed_transcript = String::new();
    let mut unfinalized_pcm: Vec<u8> = Vec::new();
    let mut sent_pcm_bytes: usize = 0;
    let mut rx_closed = false;
    let mut consecutive_failures: usize = 0;
    let mut last_partial_emit_at: Option<Instant> = None;
    let mut last_partial_emitted = String::new();

    loop {
        let mut request = ws_url
            .clone()
            .into_client_request()
            .map_err(|e| format!("Invalid STT WebSocket URL: {e}"))?;
        let auth_val = HeaderValue::from_str(&format!("Bearer {}", api_key.trim()))
            .map_err(|e| format!("Invalid STT credential header: {e}"))?;
        request.headers_mut().insert(AUTHORIZATION, auth_val);

        let connect_res = tokio::time::timeout(
            Duration::from_secs(5),
            tokio_tungstenite::connect_async(request),
        )
        .await;

        let ws_stream = match connect_res {
            Ok(Ok((stream, _))) => stream,
            Ok(Err(e)) => {
                consecutive_failures += 1;
                if consecutive_failures >= STT_WS_MAX_RECONNECTS || *stop_rx.borrow() {
                    let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                    p.degraded = true;
                    return Err(format!("STT WebSocket handshake failed: {e}"));
                }
                tokio::time::sleep(Duration::from_millis((200 * consecutive_failures as u64).min(1000))).await;
                continue;
            }
            Err(_) => {
                consecutive_failures += 1;
                if consecutive_failures >= STT_WS_MAX_RECONNECTS || *stop_rx.borrow() {
                    let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                    p.degraded = true;
                    return Err("STT WebSocket connect timeout".to_string());
                }
                tokio::time::sleep(Duration::from_millis((200 * consecutive_failures as u64).min(1000))).await;
                continue;
            }
        };

        let (mut write, mut read) = ws_stream.split();
        let segment_started_at = Instant::now();
        let mut interim_transcript = String::new();
        let mut flushing = false;
        let mut rollover_flush = false;
        let mut segment_received_any_frame = false;

        // Replay unfinalized audio carried over from an unexpected mid-stream disconnect.
        if !unfinalized_pcm.is_empty() {
            if let Err(err) = send_pcm_sliced(&mut write, &unfinalized_pcm).await {
                consecutive_failures += 1;
                if consecutive_failures >= STT_WS_MAX_RECONNECTS || *stop_rx.borrow() {
                    let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                    p.degraded = true;
                    return Err(err);
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
                continue;
            }
        }

        let flush_sleep = tokio::time::sleep(Duration::from_secs(3600));
        tokio::pin!(flush_sleep);
        let flush_hard_sleep = tokio::time::sleep(Duration::from_secs(3600));
        tokio::pin!(flush_hard_sleep);
        let idle_sleep = tokio::time::sleep(STT_WS_IDLE_TIMEOUT);
        tokio::pin!(idle_sleep);
        let hard_segment_sleep = tokio::time::sleep(segment_hard_limit);
        tokio::pin!(hard_segment_sleep);

        if *stop_rx.borrow_and_update() {
            if let Err(err) = drain_and_send_audio_done(
                &mut frame_rx,
                &mut write,
                &mut sent_pcm_bytes,
                &mut unfinalized_pcm,
            )
            .await
            {
                let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                p.degraded = true;
                return Err(err);
            }
            flushing = true;
            rx_closed = true;
            let now = tokio::time::Instant::now();
            flush_sleep
                .as_mut()
                .reset(now + Duration::from_millis(STT_WS_FLUSH_TIMEOUT_MS));
            flush_hard_sleep
                .as_mut()
                .reset(now + Duration::from_millis(STT_WS_FLUSH_MAX_MS));
        }

        let outcome = loop {
            tokio::select! {
                changed = stop_rx.changed(), if !flushing => {
                    if changed.is_err() || *stop_rx.borrow_and_update() {
                        if let Err(err) = drain_and_send_audio_done(
                            &mut frame_rx,
                            &mut write,
                            &mut sent_pcm_bytes,
                            &mut unfinalized_pcm,
                        ).await {
                            break SegmentOutcome::UnexpectedClose(err);
                        }
                        flushing = true;
                        rollover_flush = false;
                        rx_closed = true;
                        let now = tokio::time::Instant::now();
                        flush_sleep
                            .as_mut()
                            .reset(now + Duration::from_millis(STT_WS_FLUSH_TIMEOUT_MS));
                        flush_hard_sleep
                            .as_mut()
                            .reset(now + Duration::from_millis(STT_WS_FLUSH_MAX_MS));
                    }
                }
                _ = &mut hard_segment_sleep, if !flushing => {
                    // Proactive segment rollover before upstream single-stream duration limits or lag build up.
                    let _ = write
                        .send(Message::Text(r#"{"type":"audio.done"}"#.to_string()))
                        .await;
                    flushing = true;
                    rollover_flush = true;
                    let now = tokio::time::Instant::now();
                    flush_sleep
                        .as_mut()
                        .reset(now + Duration::from_millis(STT_WS_ROLLOVER_FLUSH_MS));
                    flush_hard_sleep
                        .as_mut()
                        .reset(now + Duration::from_millis(STT_WS_FLUSH_MAX_MS));
                }
                _ = &mut flush_sleep, if flushing => {
                    let _ = write.close().await;
                    break if rollover_flush {
                        SegmentOutcome::Rollover
                    } else {
                        SegmentOutcome::Finished
                    };
                }
                _ = &mut flush_hard_sleep, if flushing => {
                    let _ = write.close().await;
                    break if rollover_flush {
                        SegmentOutcome::Rollover
                    } else {
                        SegmentOutcome::Finished
                    };
                }
                _ = &mut idle_sleep, if !flushing => {
                    let _ = write.close().await;
                    break SegmentOutcome::UnexpectedClose("STT WebSocket idle timeout".to_string());
                }
                maybe_pcm = frame_rx.recv(), if !flushing && !rx_closed => {
                    match maybe_pcm {
                        Some(pcm) => {
                            idle_sleep
                                .as_mut()
                                .reset(tokio::time::Instant::now() + STT_WS_IDLE_TIMEOUT);
                            if !pcm.is_empty() {
                                append_bounded_unfinalized(&mut unfinalized_pcm, &pcm);
                                if let Err(err) = send_pcm_sliced(&mut write, &pcm).await {
                                    break SegmentOutcome::UnexpectedClose(err);
                                }
                                sent_pcm_bytes = sent_pcm_bytes.saturating_add(pcm.len());
                            }
                        }
                        None => {
                            rx_closed = true;
                            if *stop_rx.borrow() {
                                let _ = write
                                    .send(Message::Text(r#"{"type":"audio.done"}"#.to_string()))
                                    .await;
                                flushing = true;
                                rollover_flush = false;
                                let now = tokio::time::Instant::now();
                                flush_sleep
                                    .as_mut()
                                    .reset(now + Duration::from_millis(STT_WS_FLUSH_TIMEOUT_MS));
                                flush_hard_sleep
                                    .as_mut()
                                    .reset(now + Duration::from_millis(STT_WS_FLUSH_MAX_MS));
                            }
                        }
                    }
                }
                incoming = read.next() => {
                    match incoming {
                        Some(Ok(Message::Text(txt))) => {
                            segment_received_any_frame = true;
                            consecutive_failures = 0;
                            idle_sleep
                                .as_mut()
                                .reset(tokio::time::Instant::now() + STT_WS_IDLE_TIMEOUT);
                            match parse_stt_ws_frame(&txt) {
                                SttWsFrame::Error(err_msg) => {
                                    let _ = write.close().await;
                                    break SegmentOutcome::UnexpectedClose(err_msg);
                                }
                                SttWsFrame::Done { text } => {
                                    let had_new_text = text.is_some() || !interim_transcript.is_empty();
                                    if let Some(t) = text {
                                        committed_transcript = join_speech_partial(&committed_transcript, &t);
                                    } else if !interim_transcript.is_empty() {
                                        committed_transcript = join_speech_partial(&committed_transcript, &interim_transcript);
                                    }
                                    interim_transcript.clear();
                                    unfinalized_pcm.clear();
                                    {
                                        let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                                        p.committed_text = committed_transcript.clone();
                                        p.interim_text.clear();
                                        p.committed_pcm_offset = sent_pcm_bytes;
                                    }
                                    if had_new_text {
                                        last_partial_emitted = committed_transcript.clone();
                                        last_partial_emit_at = Some(Instant::now());
                                        publish_stt_partial(&events, &session_id, &committed_transcript, true);
                                    }
                                    let _ = write.close().await;
                                    if rollover_flush {
                                        break SegmentOutcome::Rollover;
                                    } else if flushing || rx_closed || *stop_rx.borrow() {
                                        break SegmentOutcome::Finished;
                                    } else {
                                        // Upstream closed this segment proactively (e.g. max utterance duration);
                                        // seamlessly continue streaming on a fresh segment!
                                        break SegmentOutcome::Rollover;
                                    }
                                }
                                SttWsFrame::Transcript { text, is_final: true } => {
                                    committed_transcript = join_speech_partial(&committed_transcript, &text);
                                    interim_transcript.clear();
                                    unfinalized_pcm.clear();
                                    {
                                        let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                                        p.committed_text = committed_transcript.clone();
                                        p.interim_text.clear();
                                        p.committed_pcm_offset = sent_pcm_bytes;
                                    }
                                    last_partial_emitted = committed_transcript.clone();
                                    last_partial_emit_at = Some(Instant::now());
                                    publish_stt_partial(&events, &session_id, &committed_transcript, true);
                                    if flushing {
                                        flush_sleep
                                            .as_mut()
                                            .reset(tokio::time::Instant::now() + Duration::from_millis(STT_WS_FLUSH_AFTER_FINAL_MS));
                                    } else if segment_started_at.elapsed() >= segment_soft_limit {
                                        // Natural sentence pause past soft limit -> graceful zero-cut rollover.
                                        let _ = write
                                            .send(Message::Text(r#"{"type":"audio.done"}"#.to_string()))
                                            .await;
                                        flushing = true;
                                        rollover_flush = true;
                                        let now = tokio::time::Instant::now();
                                        flush_sleep
                                            .as_mut()
                                            .reset(now + Duration::from_millis(STT_WS_ROLLOVER_FLUSH_MS));
                                        flush_hard_sleep
                                            .as_mut()
                                            .reset(now + Duration::from_millis(STT_WS_FLUSH_MAX_MS));
                                    }
                                }
                                SttWsFrame::Transcript { text, is_final: false } => {
                                    interim_transcript = text;
                                    let combined = join_speech_partial(&committed_transcript, &interim_transcript);
                                    {
                                        let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                                        p.interim_text = interim_transcript.clone();
                                    }
                                    let now = Instant::now();
                                    let should_emit = combined != last_partial_emitted
                                        && last_partial_emit_at
                                            .map(|t| now.saturating_duration_since(t) >= STT_PARTIAL_EMIT_MIN_INTERVAL)
                                            .unwrap_or(true);
                                    if should_emit {
                                        last_partial_emitted = combined.clone();
                                        last_partial_emit_at = Some(now);
                                        publish_stt_partial(&events, &session_id, &combined, false);
                                    }
                                    if flushing {
                                        flush_sleep
                                            .as_mut()
                                            .reset(tokio::time::Instant::now() + Duration::from_millis(1200));
                                    }
                                }
                                SttWsFrame::Ignore => {}
                            }
                        }
                        Some(Ok(Message::Close(_))) | None => {
                            if flushing {
                                break if rollover_flush {
                                    SegmentOutcome::Rollover
                                } else {
                                    SegmentOutcome::Finished
                                };
                            }
                            // Upstream closed BEFORE stop was requested -> reconnect transparently!
                            break SegmentOutcome::UnexpectedClose(
                                "STT WebSocket closed unexpectedly before stop".to_string(),
                            );
                        }
                        Some(Err(err)) => {
                            break SegmentOutcome::UnexpectedClose(format!(
                                "STT WebSocket read failed: {err}"
                            ));
                        }
                        _ => {}
                    }
                }
            }
        };

        match outcome {
            SegmentOutcome::Finished => {
                if !interim_transcript.is_empty() {
                    committed_transcript =
                        join_speech_partial(&committed_transcript, &interim_transcript);
                    interim_transcript.clear();
                }
                {
                    let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                    p.committed_text = committed_transcript.clone();
                    p.interim_text.clear();
                    p.committed_pcm_offset = sent_pcm_bytes;
                }
                return Ok(committed_transcript);
            }
            SegmentOutcome::Rollover => {
                if !interim_transcript.is_empty() {
                    committed_transcript =
                        join_speech_partial(&committed_transcript, &interim_transcript);
                    interim_transcript.clear();
                    unfinalized_pcm.clear();
                    let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                    p.committed_text = committed_transcript.clone();
                    p.interim_text.clear();
                    p.committed_pcm_offset = sent_pcm_bytes;
                }
                consecutive_failures = 0;
                // If user stopped during rollover and no further PCM is queued, finish immediately.
                if (*stop_rx.borrow() || rx_closed) && frame_rx.is_empty() {
                    return Ok(committed_transcript);
                }
                continue;
            }
            SegmentOutcome::UnexpectedClose(reason) => {
                // If we have no unfinalized PCM to replay, salvage any interim text before reconnecting.
                if unfinalized_pcm.is_empty() && !interim_transcript.is_empty() {
                    committed_transcript =
                        join_speech_partial(&committed_transcript, &interim_transcript);
                    interim_transcript.clear();
                    let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                    p.committed_text = committed_transcript.clone();
                    p.interim_text.clear();
                    p.committed_pcm_offset = sent_pcm_bytes;
                }

                if *stop_rx.borrow() && frame_rx.is_empty() && unfinalized_pcm.is_empty() {
                    return Ok(committed_transcript);
                }

                if segment_received_any_frame {
                    consecutive_failures = 1;
                } else {
                    consecutive_failures += 1;
                }

                if consecutive_failures >= STT_WS_MAX_RECONNECTS {
                    let mut p = progress.lock().unwrap_or_else(|e| e.into_inner());
                    p.degraded = true;
                    return Err(reason);
                }
                eprintln!(
                    "[remote::voice] upstream STT WS dropped mid-session ({reason}); reconnecting segment (attempt {consecutive_failures}/{STT_WS_MAX_RECONNECTS}, replay={}B)",
                    unfinalized_pcm.len()
                );
                tokio::time::sleep(Duration::from_millis((200 * consecutive_failures as u64).min(1000))).await;
                continue;
            }
        }
    }
}

fn resample_pcm16_le(bytes: &[u8], src_rate: u32, dst_rate: u32) -> Vec<u8> {
    let f32_samples: Vec<f32> = bytes
        .chunks_exact(2)
        .map(|chunk| i16::from_le_bytes([chunk[0], chunk[1]]) as f32 / 32768.0)
        .collect();
    let resampled = crate::voice_audio::resampler::resample_f32_to_pcm16_mono(&f32_samples, src_rate, 1, dst_rate);
    let mut out = Vec::with_capacity(resampled.len() * 2);
    for s in resampled {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

struct PendingArgosGuard {
    events: Arc<RemoteEventBus>,
    turn_id: String,
    completed: bool,
}

impl Drop for PendingArgosGuard {
    fn drop(&mut self) {
        self.events.cancel_argos_turn(&self.turn_id);
        if !self.completed {
            emit_argos_status(
                &self.events,
                &self.turn_id,
                "cancelled",
                Some("Client disconnected or request aborted"),
            );
        }
    }
}

fn emit_argos_status(events: &RemoteEventBus, turn_id: &str, phase: &str, detail: Option<&str>) {
    let mut payload = json!({ "turnId": turn_id, "phase": phase });
    if let Some(d) = detail {
        payload["detail"] = json!(d);
    }
    events.publish("voice.argos_status", payload);
}

async fn handle_voice_tts(params: Value) -> Result<Value, RpcError> {
    let text = req_str(&params, "text")?;
    let tts_provider = normalize_tts_provider(opt_str(&params, "ttsProvider").as_deref())?;
    if tts_provider == "device" {
        let mut out = json!({
            "provider": "device",
            "mimeType": "text/plain",
            "audioBase64": "",
        });
        apply_stage_latency(
            &mut out,
            &StageLatencyBreakdown {
                tts_ms: Some(0),
                total_ms: Some(0),
                ..Default::default()
            },
        );
        return Ok(out);
    }

    let started = Instant::now();
    let voice_override = opt_str(&params, "voiceId");
    let model_override = opt_str(&params, "model");
    let (xi_key, settings) = blocking(|| {
        (
            crate::credentials::resolve_provider_key("elevenlabs"),
            DesktopVoiceSettings::load(),
        )
    })
    .await?;

    let Some(api_key) = xi_key.filter(|k| !k.trim().is_empty()) else {
        return Err(RpcError::new(
            "tts_unavailable",
            "ElevenLabs API key is not configured.",
        ));
    };

    let (mp3, used_voice_id, used_model) = synthesize_elevenlabs_mp3(
        &api_key,
        &text,
        &settings,
        voice_override.as_deref(),
        model_override.as_deref(),
    )
    .await
    .map_err(|err| RpcError::new("tts_failed", err))?;

    let tts_ms = started.elapsed().as_millis() as u64;
    let mut out = json!({
        "audioBase64": BASE64.encode(mp3),
        "mimeType": "audio/mpeg",
        "provider": "elevenlabs",
        "voiceId": used_voice_id,
        "model": used_model,
        "durationMs": tts_ms,
    });
    apply_stage_latency(
        &mut out,
        &StageLatencyBreakdown {
            tts_ms: Some(tts_ms),
            total_ms: Some(tts_ms),
            ..Default::default()
        },
    );
    Ok(out)
}

struct PendingProactiveResolveGuard {
    events: Arc<RemoteEventBus>,
    request_id: String,
    completed: bool,
}

impl Drop for PendingProactiveResolveGuard {
    fn drop(&mut self) {
        if !self.completed {
            self.events.cancel_proactive_resolve(&self.request_id);
        }
    }
}

async fn handle_proactive_resolve(ctx: &RpcContext, params: Value) -> Result<Value, RpcError> {
    let operation = req_str(&params, "operation")?;
    if operation == "accept_campaign_slice" {
        return Err(RpcError::invalid_params(
            "accept_campaign_slice is not permitted via voice.proactive.resolve.",
        ));
    }
    if !matches!(
        operation.as_str(),
        "answer_needs_you"
            | "accept_suggestion"
            | "dismiss_suggestion"
            | "approve_campaign_proposal"
    ) {
        return Err(RpcError::invalid_params(format!(
            "Unsupported proactive resolve operation '{operation}'."
        )));
    }
    if operation == "approve_campaign_proposal"
        && params.get("confirmed").and_then(Value::as_bool) != Some(true)
    {
        return Err(RpcError::invalid_params(
            "approve_campaign_proposal requires confirmed: true.",
        ));
    }

    if let Some(app) = crate::get_app_handle() {
        let request_id = Uuid::new_v4().to_string();
        let rx = ctx.events.register_proactive_resolve(request_id.clone());
        let mut guard = PendingProactiveResolveGuard {
            events: Arc::clone(&ctx.events),
            request_id: request_id.clone(),
            completed: false,
        };
        let mut action = params.clone();
        if let Some(obj) = action.as_object_mut() {
            obj.entry("type")
                .or_insert_with(|| json!("resolve_proactive_item"));
        }
        let req_payload = json!({
            "requestId": request_id,
            "action": action,
        });
        if let Err(err) = app.emit("remote:proactive-resolve-request", &req_payload) {
            guard.completed = true;
            return Err(RpcError::internal(format!(
                "Failed dispatching proactive resolve request: {err}"
            )));
        }
        let reply_val =
            match tokio::time::timeout(Duration::from_secs(ARGOS_TIMEOUT_SECS), rx).await {
                Ok(Ok(val)) => val,
                Ok(Err(_)) => {
                    guard.completed = true;
                    return Err(RpcError::internal(
                        "Desktop proactive resolve reply channel closed.",
                    ));
                }
                Err(_) => {
                    guard.completed = true;
                    return Err(RpcError::new(
                        "proactive_resolve_timeout",
                        "Desktop proactive resolve timed out.",
                    ));
                }
            };
        guard.completed = true;
        return Ok(reply_val);
    }

    match operation.as_str() {
        "answer_needs_you" => {
            let _ = req_str(&params, "itemId")?;
            if opt_str(&params, "answer").is_none() && opt_str(&params, "optionId").is_none() {
                return Err(RpcError::invalid_params(
                    "answer or optionId is required for answer_needs_you.",
                ));
            }
            blocking(move || {
                crate::agent_items::answer_agent_work_item(Some(params))
                    .map_err(|e| RpcError::new("agent_error", e))
            })
            .await?
        }
        "accept_suggestion" => {
            let _ = req_str(&params, "suggestionId")?;
            blocking(move || {
                crate::agent_suggestions::accept_agent_suggestion(Some(params))
                    .map_err(|e| RpcError::new("agent_error", e))
            })
            .await?
        }
        "dismiss_suggestion" => {
            let _ = req_str(&params, "suggestionId")?;
            blocking(move || {
                crate::agent_suggestions::dismiss_agent_suggestion(Some(params))
                    .map_err(|e| RpcError::new("agent_error", e))
            })
            .await?
        }
        "approve_campaign_proposal" => {
            let _ = req_str(&params, "sliceId")?;
            if params.get("confirmed").and_then(Value::as_bool) != Some(true) {
                return Err(RpcError::invalid_params(
                    "approve_campaign_proposal requires confirmed: true.",
                ));
            }
            blocking(move || {
                crate::agent_campaigns::approve_campaign_proposal(Some(params))
                    .map_err(|e| RpcError::new("campaign_error", e))
            })
            .await?
        }
        _ => unreachable!(),
    }
}

async fn handle_argos_turn(ctx: &RpcContext, params: Value) -> Result<Value, RpcError> {
    let stt_provider = opt_str(&params, "sttProvider");
    let _ = normalize_stt_provider(stt_provider.as_deref())?;
    let tts_provider = normalize_tts_provider(opt_str(&params, "ttsProvider").as_deref())?;
    let (started, turn_id) = (Instant::now(), Uuid::new_v4().to_string());
    let language = opt_str(&params, "language");
    let request_tts = params.get("requestTts").and_then(Value::as_bool).unwrap_or(false);

    let mut stt_ms: Option<u64> = None;
    let mut transcript = opt_str(&params, "transcript").unwrap_or_default();
    if transcript.is_empty() {
        let audio_b64 = opt_str(&params, "audioBase64")
            .ok_or_else(|| RpcError::invalid_params("transcript or audioBase64 is required."))?;
        emit_argos_status(&ctx.events, &turn_id, "transcribing", None);
        let (text, _, measured_stt_ms) = transcribe_audio_base64(
            &audio_b64,
            opt_str(&params, "mimeType").as_deref(),
            language.as_deref(),
            stt_provider.as_deref(),
        )
        .await?;
        stt_ms = Some(measured_stt_ms);
        transcript = text.trim().to_string();
        if transcript.is_empty() {
            emit_argos_status(&ctx.events, &turn_id, "error", Some("Empty speech transcript"));
            return Err(RpcError::new("empty_transcript", "No speech detected in audio."));
        }
    }

    let Some(app) = crate::get_app_handle() else {
        let res = crate::remote::voice_watch_routing::handle_headless_voice_turn(ctx, &params, &turn_id, &transcript, stt_ms, started).await;
        emit_argos_status(&ctx.events, &turn_id, if res.is_ok() { "done" } else { "error" }, None);
        return res;
    };

    emit_argos_status(&ctx.events, &turn_id, "thinking", None);
    let rx = ctx.events.register_argos_turn(turn_id.clone());
    let mut guard = PendingArgosGuard {
        events: Arc::clone(&ctx.events),
        turn_id: turn_id.clone(),
        completed: false,
    };
    let mut req_payload = json!({
        "requestId": turn_id,
        "turnId": turn_id,
        "transcript": transcript,
        "workspaceId": params.get("workspaceId").cloned().unwrap_or(Value::Null),
        "history": params.get("history").cloned().unwrap_or_else(|| json!([])),
        "language": language,
        "requestTts": request_tts,
    });
    crate::remote::voice_watch_routing::attach_voice_target_fields(&mut req_payload, &params);
    if let Some(mode) = opt_str(&params, "mode") { req_payload["mode"] = json!(mode); }
    if let Some(ms) = stt_ms { req_payload["sttMs"] = json!(ms); }

    let argos_started = Instant::now();
    if let Err(err) = app.emit("remote:argos-turn-request", &req_payload) {
        guard.completed = true;
        emit_argos_status(&ctx.events, &turn_id, "error", Some(&err.to_string()));
        return Err(RpcError::internal(format!("Failed dispatching Argos turn: {err}")));
    }

    let reply_val = match tokio::time::timeout(Duration::from_secs(ARGOS_TIMEOUT_SECS), rx).await {
        Ok(Ok(val)) => val,
        Ok(Err(_)) => {
            guard.completed = true;
            emit_argos_status(&ctx.events, &turn_id, "error", Some("Argos reply channel closed"));
            return Err(RpcError::internal("Desktop Argos reply channel closed."));
        }
        Err(_) => {
            guard.completed = true;
            emit_argos_status(&ctx.events, &turn_id, "error", Some("Argos turn timed out"));
            return Err(RpcError::new("argos_timeout", "Desktop Argos turn timed out after 45s."));
        }
    };
    let argos_ms = Some(argos_started.elapsed().as_millis() as u64);

    if let Some(err_msg) = reply_val
        .get("error")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    {
        guard.completed = true;
        let err_code = reply_val
            .get("errorCode")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("argos_failed");
        emit_argos_status(&ctx.events, &turn_id, "error", Some(err_msg));
        return Err(RpcError::new(err_code, err_msg));
    }

    let reply = reply_val.get("reply").and_then(Value::as_str).unwrap_or("").to_string();
    let mut tts_b64: Option<String> = None;
    let mut tts_ms: Option<u64> = None;
    let mut tts_fallback: Option<String> = None;
    if request_tts && tts_provider != "device" && !reply.trim().is_empty() {
        let tts_started = Instant::now();
        match blocking(|| {
            (
                crate::credentials::resolve_provider_key("elevenlabs"),
                DesktopVoiceSettings::load(),
            )
        })
        .await
        {
            Ok((Some(xi_key), settings)) => {
                let voice_override = opt_str(&params, "voiceId");
                let model_override = opt_str(&params, "model");
                emit_argos_status(&ctx.events, &turn_id, "speaking", None);
                match synthesize_elevenlabs_mp3(
                    &xi_key,
                    &reply,
                    &settings,
                    voice_override.as_deref(),
                    model_override.as_deref(),
                )
                .await
                {
                    Ok((mp3, _, _)) => {
                        tts_b64 = Some(BASE64.encode(mp3));
                    }
                    Err(err) => {
                        eprintln!("[remote::voice] ElevenLabs TTS failed: {err}");
                        tts_fallback = Some(err);
                    }
                }
                tts_ms = Some(tts_started.elapsed().as_millis() as u64);
            }
            Ok((None, _)) => {
                tts_fallback = Some("ElevenLabs API key is not configured.".to_string());
            }
            Err(err) => {
                tts_fallback = Some(err.message);
            }
        }
    }
    guard.completed = true;
    emit_argos_status(&ctx.events, &turn_id, "done", None);
    let total_ms = started.elapsed().as_millis() as u64;
    let mut out = json!({
        "turnId": turn_id,
        "transcript": transcript,
        "reply": reply,
        "receipts": reply_val.get("receipts").cloned().unwrap_or_else(|| json!([])),
        "proposal": reply_val.get("proposal").cloned().unwrap_or(Value::Null),
        "strategy": reply_val.get("strategy").and_then(Value::as_str).unwrap_or("desktop_argos"),
        "durationMs": total_ms,
    });
    apply_stage_latency(
        &mut out,
        &StageLatencyBreakdown {
            stt_ms,
            argos_ms,
            tts_ms,
            total_ms: Some(total_ms),
        },
    );
    if let Some(audio) = tts_b64 {
        out["ttsAudioBase64"] = json!(audio);
        out["ttsMimeType"] = json!("audio/mpeg");
    }
    if let Some(tts_err) = tts_fallback {
        out["ttsFallback"] = json!(true);
        out["ttsError"] = json!(tts_err);
    }
    Ok(out)
}

fn resolve_grok_stt_key() -> Option<String> {
    crate::credentials::resolve_provider_key("grok_transcription")
        .or_else(|| crate::credentials::resolve_provider_key("grok"))
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
}

fn resolve_openai_stt_key() -> Option<String> {
    crate::credentials::get_vault_credential("openai")
        .or_else(|| crate::credentials::get_vault_credential("openai_realtime"))
        .or_else(|| std::env::var("OPENAI_API_KEY").ok())
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
}

pub fn decode_bounded_audio(raw_b64: &str) -> Result<Vec<u8>, RpcError> {
    let clean_b64 = raw_b64
        .trim()
        .strip_prefix("data:")
        .and_then(|r| r.split_once(";base64,").map(|(_, d)| d))
        .unwrap_or_else(|| raw_b64.trim());
    if clean_b64.len() > MAX_AUDIO_B64_LEN {
        return Err(RpcError::new("payload_too_large", "Audio payload exceeds maximum 15 MiB limit."));
    }
    let bytes = BASE64
        .decode(clean_b64)
        .map_err(|e| RpcError::invalid_params(format!("Invalid base64 audio: {e}")))?;
    if bytes.is_empty() {
        return Err(RpcError::invalid_params("Audio payload is empty."));
    }
    if bytes.len() > MAX_AUDIO_BYTES {
        return Err(RpcError::new("payload_too_large", "Decoded audio exceeds maximum 15 MiB limit."));
    }
    Ok(bytes)
}

async fn post_stt_multipart(
    client: &reqwest::Client,
    url: &str,
    api_key: &str,
    bytes: &[u8],
    ext: &str,
    safe_mime: &str,
    model: &str,
    lang: &str,
) -> Result<reqwest::Response, RpcError> {
    let part = reqwest::multipart::Part::bytes(bytes.to_vec())
        .file_name(format!("speech.{ext}"))
        .mime_str(safe_mime)
        .map_err(|e| RpcError::internal(format!("Multipart error: {e}")))?;
    let mut form = reqwest::multipart::Form::new()
        .part("file", part)
        .text("model", model.to_string());
    if !lang.is_empty() && lang != "auto" {
        form = form.text(
            "language",
            lang.split(['-', '_']).next().unwrap_or(lang).to_string(),
        );
    }
    client
        .post(url)
        .bearer_auth(api_key.trim())
        .multipart(form)
        .send()
        .await
        .map_err(|e| RpcError::new("stt_failed", format!("Cloud STT failed: {e}")))
}

async fn transcribe_grok_stt(
    client: &reqwest::Client,
    api_key: &str,
    settings: &DesktopVoiceSettings,
    bytes: &[u8],
    ext: &str,
    safe_mime: &str,
    lang: &str,
) -> Result<String, RpcError> {
    let (primary_url, fallback_url) = grok_stt_endpoints(&settings.grok_base_url);
    let model = settings.effective_grok_model();

    let mut resp = post_stt_multipart(
        client,
        &primary_url,
        api_key,
        bytes,
        ext,
        safe_mime,
        model,
        lang,
    )
    .await?;

    let status = resp.status();
    let should_fallback = fallback_url.is_some()
        && (status == reqwest::StatusCode::NOT_FOUND
            || status == reqwest::StatusCode::METHOD_NOT_ALLOWED
            || ((status == reqwest::StatusCode::BAD_REQUEST
                || status == reqwest::StatusCode::UNPROCESSABLE_ENTITY)
                && primary_url.ends_with("/stt")));

    if should_fallback {
        if let Some(ref fb_url) = fallback_url {
            resp = post_stt_multipart(
                client,
                fb_url,
                api_key,
                bytes,
                ext,
                safe_mime,
                model,
                lang,
            )
            .await?;
        }
    }

    if !resp.status().is_success() {
        let final_status = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        let snippet = truncate_snippet(&err_body, 180);
        let msg = if snippet.is_empty() {
            format!("Grok STT returned HTTP {final_status}.")
        } else {
            format!("Grok STT returned HTTP {final_status}: {snippet}")
        };
        return Err(RpcError::new("stt_failed", msg));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|e| RpcError::new("stt_failed", format!("Invalid Grok STT JSON: {e}")))?;
    Ok(extract_stt_transcript(&body))
}

async fn transcribe_openai_stt(
    client: &reqwest::Client,
    api_key: &str,
    bytes: &[u8],
    ext: &str,
    safe_mime: &str,
    lang: &str,
) -> Result<String, RpcError> {
    let resp = post_stt_multipart(
        client,
        "https://api.openai.com/v1/audio/transcriptions",
        api_key,
        bytes,
        ext,
        safe_mime,
        "whisper-1",
        lang,
    )
    .await?;
    if !resp.status().is_success() {
        let final_status = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        let snippet = truncate_snippet(&err_body, 180);
        let msg = if snippet.is_empty() {
            format!("OpenAI STT returned HTTP {final_status}.")
        } else {
            format!("OpenAI STT returned HTTP {final_status}: {snippet}")
        };
        return Err(RpcError::new("stt_failed", msg));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|e| RpcError::new("stt_failed", format!("Invalid OpenAI STT JSON: {e}")))?;
    Ok(extract_stt_transcript(&body))
}

async fn transcribe_grok_stt_chunked(
    client: &reqwest::Client,
    api_key: &str,
    settings: &DesktopVoiceSettings,
    bytes: &[u8],
    ext: &str,
    safe_mime: &str,
    lang: &str,
) -> Result<String, RpcError> {
    if bytes.len() > 44 && bytes.starts_with(b"RIFF") {
        if let Ok(pcm16) = decode_wav_to_pcm16_mono(bytes, 16_000) {
            let segments = split_pcm16_segments(&pcm16, 16_000, 45, 1);
            if segments.len() > 1 {
                let mut stitched = String::new();
                let seg_wavs: Vec<Vec<u8>> = segments
                    .into_iter()
                    .map(|seg| encode_pcm16_wav(&seg, 16_000))
                    .collect();
                let results: Vec<Result<String, RpcError>> = futures_util::stream::iter(seg_wavs)
                    .map(|wav| async move {
                        transcribe_grok_stt(client, api_key, settings, &wav, "wav", "audio/wav", lang).await
                    })
                    .buffered(2)
                    .collect()
                    .await;
                for res in results {
                    let part = res?;
                    if !part.trim().is_empty() {
                        stitched = join_speech_partial(&stitched, part.trim());
                    }
                }
                return Ok(stitched);
            }
        }
    }
    transcribe_grok_stt(client, api_key, settings, bytes, ext, safe_mime, lang).await
}

async fn transcribe_openai_stt_chunked(
    client: &reqwest::Client,
    api_key: &str,
    bytes: &[u8],
    ext: &str,
    safe_mime: &str,
    lang: &str,
) -> Result<String, RpcError> {
    if bytes.len() > 44 && bytes.starts_with(b"RIFF") {
        if let Ok(pcm16) = decode_wav_to_pcm16_mono(bytes, 16_000) {
            let segments = split_pcm16_segments(&pcm16, 16_000, 45, 1);
            if segments.len() > 1 {
                let mut stitched = String::new();
                let seg_wavs: Vec<Vec<u8>> = segments
                    .into_iter()
                    .map(|seg| encode_pcm16_wav(&seg, 16_000))
                    .collect();
                let results: Vec<Result<String, RpcError>> = futures_util::stream::iter(seg_wavs)
                    .map(|wav| async move {
                        transcribe_openai_stt(client, api_key, &wav, "wav", "audio/wav", lang).await
                    })
                    .buffered(2)
                    .collect()
                    .await;
                for res in results {
                    let part = res?;
                    if !part.trim().is_empty() {
                        stitched = join_speech_partial(&stitched, part.trim());
                    }
                }
                return Ok(stitched);
            }
        }
    }
    transcribe_openai_stt(client, api_key, bytes, ext, safe_mime, lang).await
}

async fn transcribe_pcm16_samples(
    pcm_samples: Vec<i16>,
    sample_rate: u32,
    language: Option<&str>,
    stt_provider: Option<&str>,
) -> Result<(String, &'static str), RpcError> {
    let provider = normalize_stt_provider(stt_provider)?;
    let lang = language.unwrap_or("").trim().to_string();

    let (settings, grok_key, openai_key) = blocking(|| {
        (
            DesktopVoiceSettings::load(),
            resolve_grok_stt_key(),
            resolve_openai_stt_key(),
        )
    })
    .await?;

    let build_client = || {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(STT_CLOUD_HTTP_TIMEOUT_SECS))
            .build()
            .map_err(|e| RpcError::internal(format!("HTTP client error: {e}")))
    };

    let mut last_cloud_err: Option<RpcError> = None;

    if provider == "grok" || provider == "auto" {
        if let Some(ref key) = grok_key {
            if is_xai_streaming_stt_base_url(&settings.grok_base_url) {
                match replay_pcm_to_stt_ws_chunked(
                    key,
                    &settings.grok_base_url,
                    &lang,
                    sample_rate,
                    &pcm_samples,
                )
                .await
                {
                    Ok(text) => return Ok((text, "grok_stt")),
                    Err(err) => {
                        let rpc_err = RpcError::new("stt_failed", format!("Grok WS STT replay failed: {err}"));
                        if provider == "grok" {
                            return Err(rpc_err);
                        }
                        last_cloud_err = Some(rpc_err);
                    }
                }
            } else {
                let pcm_for_wav = pcm_samples.clone();
                let wav_bytes = blocking(move || encode_pcm16_wav(&pcm_for_wav, sample_rate)).await?;
                let client = build_client()?;
                match transcribe_grok_stt_chunked(&client, key, &settings, &wav_bytes, "wav", "audio/wav", &lang).await {
                    Ok(text) => return Ok((text, "grok_stt")),
                    Err(err) if provider == "grok" => return Err(err),
                    Err(err) => last_cloud_err = Some(err),
                }
            }
        } else if provider == "grok" {
            return Err(RpcError::new(
                "stt_unavailable",
                "Grok STT key is not configured.",
            ));
        }
    }

    let wav_bytes = blocking(move || encode_pcm16_wav(&pcm_samples, sample_rate)).await?;

    if provider == "openai" || provider == "auto" {
        if let Some(ref key) = openai_key {
            let client = build_client()?;
            match transcribe_openai_stt_chunked(&client, key, &wav_bytes, "wav", "audio/wav", &lang).await {
                Ok(text) => return Ok((text, "openai_stt")),
                Err(err) if provider == "openai" => return Err(err),
                Err(err) => last_cloud_err = Some(err),
            }
        } else if provider == "openai" {
            return Err(RpcError::new(
                "stt_unavailable",
                "OpenAI STT key is not configured.",
            ));
        }
    }

    let preferred_offline = settings
        .offline_stt_engine
        .clone()
        .filter(|e| !e.eq_ignore_ascii_case("auto"));
    let offline = blocking(move || {
        let engines = crate::voice_audio::offline_stt::probe_local_engines(None, None);
        if !engines.iter().any(|e| e.available) {
            return Err(
                "No cloud STT key (xAI/OpenAI) configured and no offline Whisper/Parakeet engine ready."
                    .to_string(),
            );
        }
        crate::voice_audio::offline_stt::transcribe_wav_offline(
            &wav_bytes,
            preferred_offline.as_deref(),
            None,
            None,
            &lang,
        )
    })
    .await?;

    match offline {
        Ok(text) => Ok((text, "offline_stt")),
        Err(err) => {
            if provider == "auto" {
                if let Some(cloud_err) = last_cloud_err {
                    return Err(cloud_err);
                }
            }
            Err(RpcError::new("stt_unavailable", err))
        }
    }
}

async fn transcribe_audio_base64(
    raw_b64: &str,
    mime_type: Option<&str>,
    language: Option<&str>,
    stt_provider: Option<&str>,
) -> Result<(String, &'static str, u64), RpcError> {
    let provider = normalize_stt_provider(stt_provider)?;
    let started = Instant::now();
    let bytes = decode_bounded_audio(raw_b64)?;
    let lang = language.unwrap_or("").trim().to_string();
    let (safe_mime, ext) = normalize_audio_mime(mime_type.unwrap_or("audio/m4a"));

    let (settings, grok_key, openai_key) = blocking(|| {
        (
            DesktopVoiceSettings::load(),
            resolve_grok_stt_key(),
            resolve_openai_stt_key(),
        )
    })
    .await?;

    let build_client = || {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(STT_CLOUD_HTTP_TIMEOUT_SECS))
            .build()
            .map_err(|e| RpcError::internal(format!("HTTP client error: {e}")))
    };

    let mut last_cloud_err: Option<RpcError> = None;

    if provider == "grok" || provider == "auto" {
        if let Some(ref key) = grok_key {
            if is_xai_streaming_stt_base_url(&settings.grok_base_url) {
                // xAI /v1/stt is WebSocket-only (HTTP REST returns 404). Replay decoded PCM16
                // in pause-aware 45 s overlapping windows directly over WSS.
                let pcm_for_ws = if bytes.len() > 44 && bytes.starts_with(b"RIFF") {
                    let wav_clone = bytes.clone();
                    blocking(move || decode_wav_to_pcm16_mono(&wav_clone, 16_000)).await?
                } else {
                    let raw_clone = bytes.clone();
                    let ext_owned = ext.to_string();
                    blocking(move || {
                        let wav = transcode_audio_to_wav_ffmpeg(&raw_clone, &ext_owned)?;
                        decode_wav_to_pcm16_mono(&wav, 16_000)
                    })
                    .await?
                };
                match pcm_for_ws {
                    Ok(pcm16) => {
                        match replay_pcm_to_stt_ws_chunked(
                            key,
                            &settings.grok_base_url,
                            &lang,
                            16_000,
                            &pcm16,
                        )
                        .await
                        {
                            Ok(text) => {
                                return Ok((text, "grok_stt", started.elapsed().as_millis() as u64))
                            }
                            Err(err) => {
                                let rpc_err = RpcError::new(
                                    "stt_failed",
                                    format!("Grok WS STT replay failed: {err}"),
                                );
                                if provider == "grok" {
                                    return Err(rpc_err);
                                }
                                last_cloud_err = Some(rpc_err);
                            }
                        }
                    }
                    Err(decode_err) => {
                        // Fall back to HTTP multipart only when local PCM decode/ffmpeg is unavailable.
                        let client = build_client()?;
                        match transcribe_grok_stt_chunked(
                            &client, key, &settings, &bytes, ext, safe_mime, &lang,
                        )
                        .await
                        {
                            Ok(text) => {
                                return Ok((text, "grok_stt", started.elapsed().as_millis() as u64))
                            }
                            Err(http_err) if provider == "grok" => {
                                return Err(RpcError::new(
                                    "stt_failed",
                                    format!("{} ({decode_err})", http_err.message),
                                ));
                            }
                            Err(http_err) => last_cloud_err = Some(http_err),
                        }
                    }
                }
            } else {
                let client = build_client()?;
                match transcribe_grok_stt_chunked(&client, key, &settings, &bytes, ext, safe_mime, &lang).await {
                    Ok(text) => return Ok((text, "grok_stt", started.elapsed().as_millis() as u64)),
                    Err(err) if provider == "grok" => return Err(err),
                    Err(err) => last_cloud_err = Some(err),
                }
            }
        } else if provider == "grok" {
            return Err(RpcError::new(
                "stt_unavailable",
                "Grok STT key is not configured.",
            ));
        }
    }

    if provider == "openai" || provider == "auto" {
        if let Some(ref key) = openai_key {
            let client = build_client()?;
            match transcribe_openai_stt_chunked(&client, key, &bytes, ext, safe_mime, &lang).await {
                Ok(text) => return Ok((text, "openai_stt", started.elapsed().as_millis() as u64)),
                Err(err) if provider == "openai" => return Err(err),
                Err(err) => last_cloud_err = Some(err),
            }
        } else if provider == "openai" {
            return Err(RpcError::new(
                "stt_unavailable",
                "OpenAI STT key is not configured.",
            ));
        }
    }

    let preferred_offline = settings
        .offline_stt_engine
        .clone()
        .filter(|e| !e.eq_ignore_ascii_case("auto"));
    let offline = blocking(move || {
        let engines = crate::voice_audio::offline_stt::probe_local_engines(None, None);
        if !engines.iter().any(|e| e.available) {
            return Err(
                "No cloud STT key (xAI/OpenAI) configured and no offline Whisper/Parakeet engine ready."
                    .to_string(),
            );
        }
        let wav_bytes = if bytes.len() > 44 && bytes.starts_with(b"RIFF") {
            bytes
        } else {
            transcode_audio_to_wav_ffmpeg(&bytes, ext)?
        };
        crate::voice_audio::offline_stt::transcribe_wav_offline(
            &wav_bytes,
            preferred_offline.as_deref(),
            None,
            None,
            &lang,
        )
    })
    .await?;

    match offline {
        Ok(text) => Ok((text, "offline_stt", started.elapsed().as_millis() as u64)),
        Err(err) => {
            if provider == "auto" {
                if let Some(cloud_err) = last_cloud_err {
                    return Err(cloud_err);
                }
            }
            Err(RpcError::new("stt_unavailable", err))
        }
    }
}

struct TempFileGuard(PathBuf);
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn transcode_audio_to_wav_ffmpeg(input_bytes: &[u8], ext: &str) -> Result<Vec<u8>, String> {
    let stamp = format!("{}-{}", now_unix_ms(), Uuid::new_v4().simple());
    let in_path = std::env::temp_dir().join(format!("kite-remote-in-{stamp}.{ext}"));
    let out_path = std::env::temp_dir().join(format!("kite-remote-out-{stamp}.wav"));
    let _in_guard = TempFileGuard(in_path.clone());
    let _out_guard = TempFileGuard(out_path.clone());

    std::fs::write(&in_path, input_bytes)
        .map_err(|e| format!("Failed writing audio buffer for transcoding: {e}"))?;

    let mut cmd = crate::hidden_exec::hidden_command("ffmpeg");
    cmd.args([
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
    ])
    .arg(&in_path)
    .args(["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"])
    .arg(&out_path);
    let output = cmd.output().map_err(|_| {
        "Offline STT received compressed mobile audio without ffmpeg installed; configure a Cloud STT key (xAI/OpenAI) or install ffmpeg.".to_string()
    })?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Audio transcoding via ffmpeg failed: {}", detail.trim()));
    }
    std::fs::read(&out_path).map_err(|e| format!("Failed reading transcoded WAV: {e}"))
}

fn normalize_audio_mime(raw: &str) -> (&'static str, &'static str) {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.contains("wav") { ("audio/wav", "wav") }
    else if lower.contains("webm") { ("audio/webm", "webm") }
    else if lower.contains("ogg") { ("audio/ogg", "ogg") }
    else if lower.contains("mpeg") || lower.contains("mp3") { ("audio/mpeg", "mp3") }
    else { ("audio/mp4", "m4a") }
}

async fn post_elevenlabs_tts(
    client: &reqwest::Client,
    api_key: &str,
    voice_id: &str,
    model: &str,
    text: &str,
    settings: &DesktopVoiceSettings,
) -> Result<reqwest::Response, String> {
    let encoded_voice = crate::remote::auth::percent_encode(voice_id);
    let url = format!(
        "https://api.elevenlabs.io/v1/text-to-speech/{encoded_voice}?output_format=mp3_44100_128"
    );
    client
        .post(&url)
        .header("xi-api-key", api_key.trim())
        .json(&json!({
            "text": text,
            "model_id": model,
            "voice_settings": {
                "stability": settings.elevenlabs_stability,
                "similarity_boost": settings.elevenlabs_similarity,
            }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())
}

async fn synthesize_elevenlabs_mp3(
    api_key: &str,
    text: &str,
    settings: &DesktopVoiceSettings,
    voice_id_override: Option<&str>,
    model_override: Option<&str>,
) -> Result<(Vec<u8>, String, String), String> {
    let voice_id = voice_id_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&settings.elevenlabs_voice_id)
        .to_string();
    let explicit_model = model_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let active_model = explicit_model
        .clone()
        .unwrap_or_else(|| settings.elevenlabs_model.clone());

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = post_elevenlabs_tts(
        &client,
        api_key,
        &voice_id,
        &active_model,
        text,
        settings,
    )
    .await?;

    if !resp.status().is_success() {
        let status = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        if (status == reqwest::StatusCode::BAD_REQUEST
            || status == reqwest::StatusCode::UNPROCESSABLE_ENTITY)
            && active_model == ELEVENLABS_MODEL
            && explicit_model.is_none()
        {
            let fallback_model = "eleven_turbo_v2_5";
            let retry_resp = post_elevenlabs_tts(
                &client,
                api_key,
                &voice_id,
                fallback_model,
                text,
                settings,
            )
            .await?;
            if retry_resp.status().is_success() {
                let bytes = retry_resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
                return Ok((bytes, voice_id, fallback_model.to_string()));
            }
            let retry_status = retry_resp.status();
            let retry_body = retry_resp.text().await.unwrap_or_default();
            let snippet = truncate_snippet(&retry_body, 180);
            return Err(if snippet.is_empty() {
                format!("ElevenLabs HTTP {retry_status}")
            } else {
                format!("ElevenLabs HTTP {retry_status}: {snippet}")
            });
        }
        let snippet = truncate_snippet(&err_body, 180);
        return Err(if snippet.is_empty() {
            format!("ElevenLabs HTTP {status}")
        } else {
            format!("ElevenLabs HTTP {status}: {snippet}")
        });
    }

    let bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
    Ok((bytes, voice_id, active_model))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::auth::AuthStore;
    use std::collections::HashSet;

    fn make_test_rpc_ctx() -> RpcContext {
        let temp_dir = std::env::temp_dir().join(format!("kite-voice-test-{}", Uuid::new_v4()));
        let auth = Arc::new(AuthStore::new(temp_dir));
        RpcContext {
            auth,
            events: RemoteEventBus::new(),
            subscribed_threads: Arc::new(Mutex::new(HashSet::new())),
            device_id: "test-device".to_string(),
            preview_sessions: Arc::new(crate::remote::preview_proxy::PreviewSessionStore::new()),
        }
    }

    #[test]
    fn stage_latency_breakdown_omits_none_and_merges_camel_case_fields() {
        let mut payload = json!({ "turnId": "t-1", "reply": "ok" });
        apply_stage_latency(
            &mut payload,
            &StageLatencyBreakdown {
                stt_ms: Some(110),
                argos_ms: Some(340),
                tts_ms: None,
                total_ms: Some(460),
            },
        );
        assert_eq!(payload["sttMs"], json!(110));
        assert_eq!(payload["argosMs"], json!(340));
        assert!(payload.get("ttsMs").is_none());
        assert_eq!(payload["totalMs"], json!(460));
    }

    #[test]
    fn prune_stt_sessions_evicts_max_lifetime_even_with_recent_activity() {
        let now = Instant::now();
        let mut map = HashMap::new();
        let mut trickled = SttLiveSession::dummy_for_test(now - Duration::from_secs(5));
        trickled.created_at = now - STT_SESSION_MAX_LIFETIME - Duration::from_secs(5);
        map.insert("long-lived".to_string(), trickled);
        let mut three_min = SttLiveSession::dummy_for_test(now - Duration::from_secs(5));
        three_min.created_at = now - Duration::from_secs(210);
        map.insert("three-min".to_string(), three_min);
        map.insert(
            "fresh".to_string(),
            SttLiveSession::dummy_for_test(now - Duration::from_secs(5)),
        );

        let evicted = prune_stt_sessions(&mut map, now);
        assert_eq!(evicted.len(), 1);
        assert!(!map.contains_key("long-lived"));
        assert!(map.contains_key("three-min"));
        assert!(map.contains_key("fresh"));
    }

    #[tokio::test]
    async fn grok_ws_stream_reconnects_after_unexpected_mid_stream_close_and_replays_unfinalized_audio() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let conns = Arc::new(AtomicUsize::new(0));
        let conns_srv = Arc::clone(&conns);

        let server_task = tokio::spawn(async move {
            // Connection 1: transcribes first part, receives unfinalized audio, then abruptly closes.
            let (stream1, _) = listener.accept().await.unwrap();
            conns_srv.fetch_add(1, Ordering::SeqCst);
            let ws1 = tokio_tungstenite::accept_async(stream1).await.unwrap();
            let (mut tx1, mut rx1) = ws1.split();
            let mut conn1_bytes = 0usize;
            if let Some(Ok(Message::Binary(b))) = rx1.next().await {
                conn1_bytes += b.len();
            }
            tx1.send(Message::Text(
                r#"{"type":"transcript","text":"primera parte","is_final":true}"#.to_string(),
            ))
            .await
            .unwrap();
            if let Some(Ok(Message::Binary(b))) = rx1.next().await {
                conn1_bytes += b.len();
            }
            // Drop without Done (simulates upstream ~2-3 min connection drop mid-utterance)
            let _ = tx1.close().await;

            // Connection 2: receives replayed unfinalized audio + trailing audio + audio.done.
            let (stream2, _) = listener.accept().await.unwrap();
            conns_srv.fetch_add(1, Ordering::SeqCst);
            let ws2 = tokio_tungstenite::accept_async(stream2).await.unwrap();
            let (mut tx2, mut rx2) = ws2.split();
            let mut conn2_bytes = 0usize;
            while let Some(Ok(msg)) = rx2.next().await {
                match msg {
                    Message::Binary(b) => conn2_bytes += b.len(),
                    Message::Text(t) if t.contains(r#""type":"audio.done""#) => {
                        tx2.send(Message::Text(
                            r#"{"type":"transcript","text":"segunda parte y final","is_final":true}"#
                                .to_string(),
                        ))
                        .await
                        .unwrap();
                        tx2.send(Message::Text(r#"{"type":"Done"}"#.to_string()))
                            .await
                            .unwrap();
                        break;
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            (conn1_bytes, conn2_bytes)
        });

        let events = RemoteEventBus::new();
        let (frame_tx, frame_rx) = mpsc::channel::<Vec<u8>>(32);
        let (stop_tx, stop_rx) = watch::channel(false);
        let progress = Arc::new(Mutex::new(SttSharedProgress::default()));
        let base_url = format!("http://{addr}/v1");

        let task = tokio::spawn(run_grok_stt_ws_stream_managed(
            Arc::clone(&events),
            "sess-reconnect-1".to_string(),
            "xai-test-key".to_string(),
            base_url,
            "es".to_string(),
            16_000,
            frame_rx,
            stop_rx,
            Arc::clone(&progress),
            Duration::from_secs(90),
            Duration::from_secs(120),
        ));

        // Chunk 1 -> finalized on conn 1
        frame_tx.send(vec![1u8; 400]).await.unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;
        // Chunk 2 -> sent on conn 1 right before abrupt drop -> must be replayed on conn 2!
        frame_tx.send(vec![2u8; 600]).await.unwrap();
        tokio::time::sleep(Duration::from_millis(80)).await;
        // Chunk 3 -> arrives after reconnect on conn 2
        frame_tx.send(vec![3u8; 500]).await.unwrap();
        drop(frame_tx);
        stop_tx.send(true).unwrap();

        let final_text = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("stream task finishes")
            .unwrap()
            .expect("reconnect succeeds");
        let (conn1_bytes, conn2_bytes) = tokio::time::timeout(Duration::from_secs(5), server_task)
            .await
            .unwrap()
            .unwrap();

        assert_eq!(conns.load(Ordering::SeqCst), 2);
        assert_eq!(conn1_bytes, 1000);
        // Conn 2 MUST receive replayed chunk 2 (600B) + chunk 3 (500B) = 1100B!
        assert_eq!(conn2_bytes, 1100);
        assert_eq!(final_text, "primera parte segunda parte y final");
        let snap = progress.lock().unwrap();
        assert_eq!(snap.committed_pcm_offset, 1500);
        assert!(!snap.degraded);
    }

    #[tokio::test]
    async fn grok_ws_stream_rolls_over_proactively_past_soft_limit_without_losing_audio() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let conns = Arc::new(AtomicUsize::new(0));
        let conns_srv = Arc::clone(&conns);
        let (conn1_tx, conn1_rx) = tokio::sync::oneshot::channel::<()>();
        let (conn2_tx, conn2_rx) = tokio::sync::oneshot::channel::<()>();

        let server_task = tokio::spawn(async move {
            let mut conn_notifiers = [Some(conn1_tx), Some(conn2_tx)];
            for idx in 0..2 {
                let (stream, _) = listener.accept().await.unwrap();
                conns_srv.fetch_add(1, Ordering::SeqCst);
                let ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                if let Some(tx) = conn_notifiers[idx].take() {
                    let _ = tx.send(());
                }
                let (mut tx, mut rx) = ws.split();
                let mut sent_first_final = false;
                while let Some(Ok(msg)) = rx.next().await {
                    match msg {
                        Message::Binary(_) if !sent_first_final => {
                            sent_first_final = true;
                            let text = if idx == 0 { "segmento uno" } else { "segmento dos" };
                            tx.send(Message::Text(
                                json!({ "type": "transcript", "text": text, "is_final": true })
                                    .to_string(),
                            ))
                            .await
                            .unwrap();
                        }
                        Message::Text(t) if t.contains(r#""type":"audio.done""#) => {
                            tx.send(Message::Text(r#"{"type":"Done"}"#.to_string()))
                                .await
                                .unwrap();
                            break;
                        }
                        Message::Close(_) => break,
                        _ => {}
                    }
                }
            }
        });

        let events = RemoteEventBus::new();
        let (frame_tx, frame_rx) = mpsc::channel::<Vec<u8>>(32);
        let (stop_tx, stop_rx) = watch::channel(false);
        let progress = Arc::new(Mutex::new(SttSharedProgress::default()));
        let base_url = format!("http://{addr}/v1");

        let task = tokio::spawn(run_grok_stt_ws_stream_managed(
            Arc::clone(&events),
            "sess-rollover-1".to_string(),
            "xai-test-key".to_string(),
            base_url,
            "es".to_string(),
            16_000,
            frame_rx,
            stop_rx,
            Arc::clone(&progress),
            Duration::from_millis(200),
            Duration::from_secs(5),
        ));

        tokio::time::timeout(Duration::from_secs(2), conn1_rx)
            .await
            .unwrap()
            .unwrap();
        // Ensure connection 1 exceeds its soft limit before is_final triggers graceful rollover.
        tokio::time::sleep(Duration::from_millis(230)).await;
        frame_tx.send(vec![7u8; 400]).await.unwrap();

        // Wait deterministically for connection 2 to open after rollover.
        tokio::time::timeout(Duration::from_secs(2), conn2_rx)
            .await
            .unwrap()
            .unwrap();
        frame_tx.send(vec![8u8; 400]).await.unwrap();
        drop(frame_tx);
        stop_tx.send(true).unwrap();

        let text = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), server_task)
            .await
            .unwrap()
            .unwrap();

        assert_eq!(conns.load(Ordering::SeqCst), 2);
        assert_eq!(text, "segmento uno segmento dos");
    }

    #[tokio::test]
    async fn stt_chunk_rejects_expired_session_and_evicts_it() {
        let sid = format!("expired-{}", Uuid::new_v4());
        let old = Instant::now() - Duration::from_secs(130);
        {
            let mut map = stt_live_sessions().lock().unwrap_or_else(|e| e.into_inner());
            map.insert(sid.clone(), SttLiveSession::dummy_for_test(old));
        }

        let err = handle_stt_chunk(json!({
            "sessionId": sid,
            "pcm16Base64": BASE64.encode([0_u8, 0_u8, 1_u8, 0_u8]),
        }))
        .await
        .expect_err("expired session chunk must fail");

        assert_eq!(err.code, "session_expired");
        let map = stt_live_sessions().lock().unwrap_or_else(|e| e.into_inner());
        assert!(!map.contains_key(&sid));
    }

    #[tokio::test]
    async fn stt_start_replaces_existing_session_for_same_client_or_replace_id() {
        let ctx = make_test_rpc_ctx();
        let cid = format!("mobile-client-{}", Uuid::new_v4());

        let first = handle_stt_start(
            &ctx,
            json!({ "sttProvider": "offline", "clientId": cid }),
        )
        .await
        .expect("first start");
        let sid1 = first["sessionId"].as_str().unwrap().to_string();

        let second = handle_stt_start(
            &ctx,
            json!({ "sttProvider": "offline", "clientId": cid }),
        )
        .await
        .expect("second start");
        let sid2 = second["sessionId"].as_str().unwrap().to_string();
        assert_ne!(sid1, sid2);

        {
            let map = stt_live_sessions().lock().unwrap_or_else(|e| e.into_inner());
            assert!(!map.contains_key(&sid1));
            assert!(map.contains_key(&sid2));
        }

        let third = handle_stt_start(
            &ctx,
            json!({ "sttProvider": "offline", "replaceSessionId": sid2 }),
        )
        .await
        .expect("third start");
        let sid3 = third["sessionId"].as_str().unwrap().to_string();

        {
            let map = stt_live_sessions().lock().unwrap_or_else(|e| e.into_inner());
            assert!(!map.contains_key(&sid2));
            assert!(map.contains_key(&sid3));
        }

        let stopped = handle_stt_stop(json!({ "sessionId": sid3, "cancel": true }))
            .await
            .expect("cancel stop");
        assert_eq!(stopped["cancelled"], json!(true));
        assert!(stopped["sttMs"].as_u64().is_some());
        assert!(stopped["totalMs"].as_u64().is_some());
    }

    #[tokio::test]
    async fn pending_argos_guard_cancels_turn_and_emits_cancelled_on_unexpected_drop() {
        let events = RemoteEventBus::new();
        let mut rx_events = events.subscribe_events();
        let turn_id = "turn-disconnect-1".to_string();
        let mut turn_rx = events.register_argos_turn(turn_id.clone());

        {
            let _guard = PendingArgosGuard {
                events: Arc::clone(&events),
                turn_id: turn_id.clone(),
                completed: false,
            };
        }

        assert!(turn_rx.try_recv().is_err());
        assert!(!events.resolve_argos_turn(&turn_id, json!({ "reply": "late" })));
        let ev = rx_events.try_recv().expect("cancelled status event");
        assert_eq!(ev.event, "voice.argos_status");
        assert_eq!(ev.payload["turnId"], json!(turn_id));
        assert_eq!(ev.payload["phase"], json!("cancelled"));

        let turn_id_ok = "turn-ok-1".to_string();
        let _turn_rx_ok = events.register_argos_turn(turn_id_ok.clone());
        {
            let mut guard = PendingArgosGuard {
                events: Arc::clone(&events),
                turn_id: turn_id_ok,
                completed: false,
            };
            guard.completed = true;
        }
        assert!(rx_events.try_recv().is_err());
    }

    #[tokio::test]
    async fn voice_tts_device_includes_stage_latency_fields() {
        let res = handle_voice_tts(json!({
            "text": "Hola",
            "ttsProvider": "device",
        }))
        .await
        .expect("device tts");
        assert_eq!(res["provider"], json!("device"));
        assert_eq!(res["ttsMs"], json!(0));
        assert_eq!(res["totalMs"], json!(0));
    }
}
