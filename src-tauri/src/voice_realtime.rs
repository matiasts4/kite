use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::Emitter;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::handshake::client::Request as WsRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderName, HeaderValue, AUTHORIZATION};
use tokio_tungstenite::tungstenite::Message;

#[path = "voice_realtime_hints.rs"]
mod hints;

pub const DEFAULT_REALTIME_ENDPOINT: &str = "wss://api.x.ai/v1/realtime";
pub const DEFAULT_OPENAI_REALTIME_MODEL: &str = "gpt-realtime-2.1-mini";
pub const DEFAULT_OPENAI_REALTIME_ENDPOINT: &str =
    "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini";
pub const DEFAULT_GEMINI_LIVE_ENDPOINT: &str = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
pub const DEFAULT_GEMINI_LIVE_MODEL: &str = "models/gemini-4-live";
pub const DEFAULT_GEMINI_MEDIA_RESOLUTION: &str = "MEDIA_RESOLUTION_LOW";
pub const DEFAULT_ELEVENLABS_REALTIME_ENDPOINT: &str =
    "wss://api.elevenlabs.io/v1/convai/realtime?model=eleven_realtime_v1_mini";
pub const DEFAULT_ELEVENLABS_REALTIME_MODEL: &str = "eleven_realtime_v1_mini";
pub const DEFAULT_ELEVENLABS_REALTIME_VOICE: &str = "21m00Tcm4TlvDq8ikWAM";

pub const REALTIME_SAMPLE_RATE: u32 = 24000;
pub const GEMINI_INPUT_SAMPLE_RATE: u32 = 16000;
pub const MAX_MID_WORK_ITEMS: usize = 20;
pub const MAX_REALTIME_IMAGE_ITEMS: usize = 2;
pub const MAX_REALTIME_IMAGE_BASE64_BYTES: usize = 2 * 1024 * 1024;
const MUTE_FLUSH_CHUNKS: usize = 5;
const MUTE_FLUSH_CHUNK_MS: u32 = 100;
const MAX_PENDING_TOOL_CALLS: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RealtimeProviderKind {
    Xai,
    GeminiLive,
    #[serde(alias = "openai")]
    OpenAi,
    #[serde(
        rename = "elevenlabs",
        alias = "eleven_labs",
        alias = "elevenlabs_realtime"
    )]
    ElevenLabs,
}

impl RealtimeProviderKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Xai => "xai",
            Self::GeminiLive => "gemini_live",
            Self::OpenAi => "openai",
            Self::ElevenLabs => "elevenlabs",
        }
    }

    pub fn capture_sample_rate(self) -> u32 {
        match self {
            Self::GeminiLive => GEMINI_INPUT_SAMPLE_RATE,
            Self::Xai | Self::OpenAi | Self::ElevenLabs => REALTIME_SAMPLE_RATE,
        }
    }

    pub fn output_sample_rate(self) -> u32 {
        REALTIME_SAMPLE_RATE
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealtimeStatus {
    pub connected: bool,
    pub endpoint: Option<String>,
    pub provider: Option<String>,
    pub sample_rate: u32,
    pub tracked_items: usize,
    pub muted: bool,
}

struct RealtimeHandle {
    session_id: u64,
    endpoint: String,
    provider: RealtimeProviderKind,
    input_sample_rate: u32,
    capture_local_mic: bool,
    muted: Arc<AtomicBool>,
    outbound_tx: mpsc::UnboundedSender<String>,
    item_tracker: Mutex<MidWorkItemTracker>,
    image_tracker: Mutex<MidWorkItemTracker>,
    image_seq: AtomicU64,
    resumption_handle: Mutex<Option<String>>,
    pending_tool_calls: Mutex<HashMap<String, String>>,
    stop_tx: tokio::sync::watch::Sender<bool>,
}

static REALTIME_SESSION: OnceLock<Mutex<Option<RealtimeHandle>>> = OnceLock::new();
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);
// 0 = idle, 1 = connecting remote (capture_local_mic=false), 2 = connecting desktop (capture_local_mic=true)
static REALTIME_CONNECTING_MODE: AtomicU8 = AtomicU8::new(0);

struct RealtimeConnectGuard;

impl RealtimeConnectGuard {
    fn acquire(capture_local_mic: bool) -> Self {
        REALTIME_CONNECTING_MODE.store(if capture_local_mic { 2 } else { 1 }, Ordering::SeqCst);
        Self
    }
}

impl Drop for RealtimeConnectGuard {
    fn drop(&mut self) {
        REALTIME_CONNECTING_MODE.store(0, Ordering::SeqCst);
    }
}

fn session_slot() -> &'static Mutex<Option<RealtimeHandle>> {
    REALTIME_SESSION.get_or_init(|| Mutex::new(None))
}

/// Tracks non-essential mid-work commentary item IDs with a sliding cap of 20 items,
/// emitting `conversation.item.delete` payloads for evicted items to keep long calls stable.
#[derive(Debug)]
pub struct MidWorkItemTracker {
    max_items: usize,
    items: VecDeque<String>,
}

impl MidWorkItemTracker {
    pub fn new(max_items: usize) -> Self {
        Self {
            max_items: max_items.max(1),
            items: VecDeque::new(),
        }
    }

    pub fn record(&mut self, item_id: &str) -> Vec<Value> {
        let clean = item_id.trim();
        if clean.is_empty() {
            return Vec::new();
        }
        if !self.items.iter().any(|existing| existing == clean) {
            self.items.push_back(clean.to_string());
        }
        let mut deletions = Vec::new();
        while self.items.len() > self.max_items {
            if let Some(evicted) = self.items.pop_front() {
                deletions.push(json!({
                    "type": "conversation.item.delete",
                    "item_id": evicted
                }));
            }
        }
        deletions
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }
}

fn redact_prefixed_tokens(
    out: &mut String,
    prefix: &str,
    skip_after_prefix_ws: bool,
    keep_prefix: bool,
    require_boundary: bool,
) {
    let mut search_from = 0;
    while search_from < out.len() {
        let Some(rel_idx) = out[search_from..].find(prefix) else {
            break;
        };
        let idx = search_from + rel_idx;
        if require_boundary && idx > 0 {
            if let Some(prev) = out[..idx].chars().next_back() {
                if prev.is_ascii_alphanumeric() || prev == '_' {
                    search_from = idx + prefix.len();
                    continue;
                }
            }
        }
        let mut token_start = idx + prefix.len();
        if skip_after_prefix_ws {
            while token_start < out.len() {
                let Some(ch) = out[token_start..].chars().next() else {
                    break;
                };
                if ch.is_whitespace() {
                    token_start += ch.len_utf8();
                } else {
                    break;
                }
            }
        }
        let end = out[token_start..]
            .find(|c: char| {
                c.is_whitespace() || matches!(c, '"' | '\'' | '&' | ',' | ';' | ')' | ']' | '}')
            })
            .map(|rel| token_start + rel)
            .unwrap_or(out.len());
        if keep_prefix && end == token_start {
            search_from = token_start;
            continue;
        }
        let replace_start = if keep_prefix { token_start } else { idx };
        let replacement = "[REDACTED_SECRET]";
        out.replace_range(replace_start..end, replacement);
        search_from = replace_start + replacement.len();
    }
}

pub fn redact_realtime_error(msg: &str) -> String {
    let mut out = msg.to_string();
    redact_prefixed_tokens(&mut out, "Bearer ", true, false, false);
    redact_prefixed_tokens(&mut out, "bearer ", true, false, false);
    redact_prefixed_tokens(&mut out, "key=", false, true, false);
    redact_prefixed_tokens(&mut out, "AIza", false, false, true);
    redact_prefixed_tokens(&mut out, "xai-", false, false, true);
    redact_prefixed_tokens(&mut out, "sk-", false, false, true);
    redact_prefixed_tokens(&mut out, "sk_", false, false, true);
    redact_prefixed_tokens(&mut out, "ek_", false, false, true);
    out
}

fn extract_ws_host(endpoint: &str) -> String {
    let trimmed = endpoint.trim();
    let without_scheme = trimmed
        .strip_prefix("wss://")
        .or_else(|| trimmed.strip_prefix("ws://"))
        .or_else(|| trimmed.strip_prefix("https://"))
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let authority = without_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");
    authority
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

pub fn resolve_provider_kind(
    provider: Option<&str>,
    endpoint: Option<&str>,
) -> RealtimeProviderKind {
    if let Some(raw) = provider.map(str::trim).filter(|s| !s.is_empty()) {
        match raw.to_ascii_lowercase().as_str() {
            "gemini_live" | "gemini-live" | "gemini" | "google" | "google_ai" => {
                return RealtimeProviderKind::GeminiLive;
            }
            "openai" | "open_ai" | "openai_realtime" | "openai-realtime" => {
                return RealtimeProviderKind::OpenAi;
            }
            "elevenlabs" | "eleven_labs" | "elevenlabs_realtime" | "elevenlabs-realtime"
            | "eleven" => {
                return RealtimeProviderKind::ElevenLabs;
            }
            "xai" | "x_ai" | "grok" | "grok_realtime" | "grok-realtime" => {
                return RealtimeProviderKind::Xai;
            }
            _ => {}
        }
    }

    if let Some(ep) = endpoint.map(str::trim).filter(|s| !s.is_empty()) {
        let host = extract_ws_host(ep);
        if host == "generativelanguage.googleapis.com"
            || host.ends_with(".generativelanguage.googleapis.com")
            || host.ends_with("aiplatform.googleapis.com")
        {
            return RealtimeProviderKind::GeminiLive;
        }
        if host == "api.openai.com" || host.ends_with(".openai.com") {
            return RealtimeProviderKind::OpenAi;
        }
        if host == "api.elevenlabs.io"
            || host.ends_with(".elevenlabs.io")
            || ep.to_ascii_lowercase().contains("/convai/realtime")
        {
            return RealtimeProviderKind::ElevenLabs;
        }
    }

    RealtimeProviderKind::Xai
}

pub fn default_endpoint_for_provider(
    provider: RealtimeProviderKind,
    model: Option<&str>,
) -> String {
    match provider {
        RealtimeProviderKind::Xai => DEFAULT_REALTIME_ENDPOINT.to_string(),
        RealtimeProviderKind::GeminiLive => DEFAULT_GEMINI_LIVE_ENDPOINT.to_string(),
        RealtimeProviderKind::OpenAi => {
            if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
                format!("wss://api.openai.com/v1/realtime?model={m}")
            } else {
                DEFAULT_OPENAI_REALTIME_ENDPOINT.to_string()
            }
        }
        RealtimeProviderKind::ElevenLabs => {
            if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
                format!("wss://api.elevenlabs.io/v1/convai/realtime?model={m}")
            } else {
                DEFAULT_ELEVENLABS_REALTIME_ENDPOINT.to_string()
            }
        }
    }
}

pub fn vault_credential_candidates(provider: RealtimeProviderKind) -> &'static [&'static str] {
    match provider {
        RealtimeProviderKind::GeminiLive => &["gemini_live", "gemini", "google_ai"],
        RealtimeProviderKind::OpenAi => &["openai_realtime", "openai"],
        RealtimeProviderKind::ElevenLabs => &["elevenlabs"],
        RealtimeProviderKind::Xai => &["grok_realtime", "grok", "grok_transcription"],
    }
}

pub fn resolve_realtime_api_key_with(
    provider: RealtimeProviderKind,
    explicit_api_key: Option<&str>,
    vault_lookup: &dyn Fn(&str) -> Option<String>,
) -> String {
    if let Some(explicit) = explicit_api_key.map(str::trim).filter(|s| !s.is_empty()) {
        return explicit.to_string();
    }
    for &candidate in vault_credential_candidates(provider) {
        if let Some(found) = vault_lookup(candidate) {
            let clean = found.trim();
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    String::new()
}

pub fn resolve_realtime_api_key(
    provider: RealtimeProviderKind,
    explicit_api_key: Option<&str>,
) -> String {
    if let Some(explicit) = explicit_api_key.map(str::trim).filter(|s| !s.is_empty()) {
        return explicit.to_string();
    }
    let candidates = vault_credential_candidates(provider);
    let batch = crate::credentials::get_vault_credentials_batch(candidates);
    for &candidate in candidates {
        if let Some(found) = batch.get(candidate) {
            let clean = found.trim();
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    String::new()
}

fn validate_realtime_endpoint(
    provider: RealtimeProviderKind,
    endpoint: &str,
) -> Result<(), String> {
    let parsed =
        reqwest::Url::parse(endpoint).map_err(|_| "invalid_realtime_endpoint_url".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("invalid_realtime_endpoint_userinfo".to_string());
    }
    let host = parsed
        .host_str()
        .map(|h| {
            h.trim_start_matches('[')
                .trim_end_matches(']')
                .trim_end_matches('.')
                .to_ascii_lowercase()
        })
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "missing_realtime_endpoint_host".to_string())?;

    let is_loopback = matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1");
    if is_loopback {
        if !matches!(parsed.scheme(), "wss" | "ws") {
            return Err("invalid_realtime_scheme".to_string());
        }
        return Ok(());
    }

    if parsed.scheme() != "wss" {
        return Err("insecure_realtime_scheme".to_string());
    }

    let expected_host = match provider {
        RealtimeProviderKind::Xai => "api.x.ai",
        RealtimeProviderKind::OpenAi => "api.openai.com",
        RealtimeProviderKind::GeminiLive => "generativelanguage.googleapis.com",
        RealtimeProviderKind::ElevenLabs => "api.elevenlabs.io",
    };
    if host != expected_host {
        return Err("untrusted_realtime_endpoint_host".to_string());
    }

    Ok(())
}

pub fn build_realtime_ws_request(
    provider: RealtimeProviderKind,
    endpoint: &str,
    api_key: &str,
) -> Result<WsRequest, String> {
    let clean_endpoint = endpoint.trim();
    let clean_key = api_key.trim();
    validate_realtime_endpoint(provider, clean_endpoint)?;

    let connect_url = match provider {
        RealtimeProviderKind::GeminiLive => {
            if clean_key.starts_with("ya29.") {
                clean_endpoint.to_string()
            } else if clean_endpoint.contains("key=") {
                clean_endpoint.to_string()
            } else if clean_endpoint.contains('?') {
                format!("{clean_endpoint}&key={clean_key}")
            } else {
                format!("{clean_endpoint}?key={clean_key}")
            }
        }
        RealtimeProviderKind::Xai
        | RealtimeProviderKind::OpenAi
        | RealtimeProviderKind::ElevenLabs => clean_endpoint.to_string(),
    };

    let mut request = connect_url
        .into_client_request()
        .map_err(|err| redact_realtime_error(&err.to_string()))?;

    match provider {
        RealtimeProviderKind::GeminiLive => {
            if clean_key.starts_with("ya29.") {
                let auth_header = HeaderValue::from_str(&format!("Bearer {clean_key}"))
                    .map_err(|_| "invalid_credentials".to_string())?;
                request.headers_mut().insert(AUTHORIZATION, auth_header);
            }
        }
        RealtimeProviderKind::OpenAi => {
            let auth_header = HeaderValue::from_str(&format!("Bearer {clean_key}"))
                .map_err(|_| "invalid_credentials".to_string())?;
            request.headers_mut().insert(AUTHORIZATION, auth_header);
            request.headers_mut().insert(
                HeaderName::from_static("openai-beta"),
                HeaderValue::from_static("realtime=v1"),
            );
        }
        RealtimeProviderKind::ElevenLabs => {
            if clean_key.starts_with("ek_") {
                let auth_header = HeaderValue::from_str(&format!("Bearer {clean_key}"))
                    .map_err(|_| "invalid_credentials".to_string())?;
                request.headers_mut().insert(AUTHORIZATION, auth_header);
            } else {
                let xi_header = HeaderValue::from_str(clean_key)
                    .map_err(|_| "invalid_credentials".to_string())?;
                request
                    .headers_mut()
                    .insert(HeaderName::from_static("xi-api-key"), xi_header);
            }
        }
        RealtimeProviderKind::Xai => {
            let auth_header = HeaderValue::from_str(&format!("Bearer {clean_key}"))
                .map_err(|_| "invalid_credentials".to_string())?;
            request.headers_mut().insert(AUTHORIZATION, auth_header);
        }
    }

    Ok(request)
}

fn encode_pcm16_le_base64(pcm16: &[i16]) -> String {
    let mut bytes = Vec::with_capacity(pcm16.len() * 2);
    for &s in pcm16 {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    base64::engine::general_purpose::STANDARD.encode(&bytes)
}

fn normalize_flat_realtime_tools(tools: &[Value]) -> Vec<Value> {
    tools
        .iter()
        .filter_map(|tool| {
            if let Some(func) = tool.get("function").filter(|v| v.is_object()) {
                let name = func.get("name")?.as_str()?.trim();
                if name.is_empty() {
                    return None;
                }
                let mut obj = serde_json::Map::new();
                obj.insert("type".to_string(), json!("function"));
                obj.insert("name".to_string(), json!(name));
                if let Some(desc) = func.get("description") {
                    obj.insert("description".to_string(), desc.clone());
                }
                if let Some(params) = func.get("parameters") {
                    obj.insert("parameters".to_string(), params.clone());
                }
                Some(Value::Object(obj))
            } else {
                Some(tool.clone())
            }
        })
        .collect()
}

pub fn build_session_update_event(
    voice: &str,
    instructions: &str,
    tools: &[Value],
    prefix_padding_ms: u32,
    silence_duration_ms: u32,
) -> Value {
    build_session_update_event_with_language(
        voice,
        instructions,
        tools,
        prefix_padding_ms,
        silence_duration_ms,
        "es",
    )
}

pub fn build_session_update_event_with_language(
    voice: &str,
    instructions: &str,
    tools: &[Value],
    prefix_padding_ms: u32,
    silence_duration_ms: u32,
    language: &str,
) -> Value {
    let lang = if language.trim().is_empty() {
        "es"
    } else {
        language.trim()
    };
    json!({
        "type": "session.update",
        "session": {
            "modalities": ["audio", "text"],
            "voice": if voice.trim().is_empty() { "Ara" } else { voice.trim() },
            "instructions": instructions,
            "input_audio_format": "pcm16",
            "output_audio_format": "pcm16",
            "sample_rate": REALTIME_SAMPLE_RATE,
            "input_audio_transcription": {
                "language_hint": lang
            },
            "turn_detection": {
                "type": "server_vad",
                "threshold": 0.5,
                "prefix_padding_ms": prefix_padding_ms,
                "silence_duration_ms": silence_duration_ms
            },
            "tools": tools
        }
    })
}

pub fn build_openai_session_update_event(
    voice: &str,
    instructions: &str,
    tools: &[Value],
    prefix_padding_ms: u32,
    silence_duration_ms: u32,
) -> Value {
    build_openai_session_update_event_with_language(
        voice,
        instructions,
        tools,
        prefix_padding_ms,
        silence_duration_ms,
        "es",
    )
}

pub fn build_openai_session_update_event_with_language(
    voice: &str,
    instructions: &str,
    tools: &[Value],
    prefix_padding_ms: u32,
    silence_duration_ms: u32,
    language: &str,
) -> Value {
    let clean_voice = voice.trim();
    let resolved_voice = if clean_voice.is_empty() {
        "alloy"
    } else {
        clean_voice
    };
    let lang = if language.trim().is_empty() {
        "es"
    } else {
        language.trim()
    };
    let normalized_tools = normalize_flat_realtime_tools(tools);
    json!({
        "type": "session.update",
        "session": {
            "modalities": ["audio", "text"],
            "voice": resolved_voice,
            "instructions": instructions,
            "input_audio_format": "pcm16",
            "output_audio_format": "pcm16",
            "input_audio_transcription": {
                "model": "gpt-4o-mini-transcribe",
                "language": lang
            },
            "turn_detection": {
                "type": "server_vad",
                "threshold": 0.5,
                "prefix_padding_ms": prefix_padding_ms,
                "silence_duration_ms": silence_duration_ms
            },
            "tools": normalized_tools
        }
    })
}

pub fn build_elevenlabs_session_update_event(
    model: &str,
    voice: &str,
    instructions: &str,
    tools: &[Value],
) -> Value {
    build_elevenlabs_session_update_event_with_language(model, voice, instructions, tools, "es")
}

pub fn build_elevenlabs_session_update_event_with_language(
    model: &str,
    voice: &str,
    instructions: &str,
    tools: &[Value],
    language: &str,
) -> Value {
    let clean_model = model.trim();
    let resolved_model = if clean_model.is_empty() {
        DEFAULT_ELEVENLABS_REALTIME_MODEL
    } else {
        clean_model
    };
    let clean_voice = voice.trim();
    let resolved_voice = if clean_voice.is_empty() {
        DEFAULT_ELEVENLABS_REALTIME_VOICE
    } else {
        clean_voice
    };
    let lang = if language.trim().is_empty() {
        "es"
    } else {
        language.trim()
    };
    let normalized_tools = normalize_flat_realtime_tools(tools);
    json!({
        "type": "session.update",
        "session": {
            "type": "realtime",
            "model": resolved_model,
            "instructions": instructions,
            "output_modalities": ["audio"],
            "audio": {
                "input": {
                    "format": {
                        "type": "audio/pcm",
                        "rate": REALTIME_SAMPLE_RATE
                    },
                    "transcription": {
                        "language": lang
                    },
                    "turn_detection": {
                        "type": "semantic_vad",
                        "eagerness": "medium",
                        "create_response": true,
                        "interrupt_response": true
                    }
                },
                "output": {
                    "format": {
                        "type": "audio/pcm"
                    },
                    "voice": resolved_voice
                }
            },
            "tools": normalized_tools
        }
    })
}

fn sanitize_gemini_schema(schema: &Value) -> Value {
    match schema {
        Value::Object(map) => {
            let mut clean = serde_json::Map::new();
            for (k, v) in map {
                if k == "$schema" || k == "additionalProperties" {
                    continue;
                }
                if k == "type" {
                    if let Value::Array(types) = v {
                        let resolved = types
                            .iter()
                            .filter_map(|item| item.as_str())
                            .find(|s| !s.eq_ignore_ascii_case("null"))
                            .unwrap_or("string");
                        clean.insert(k.clone(), json!(resolved));
                        continue;
                    }
                }
                clean.insert(k.clone(), sanitize_gemini_schema(v));
            }
            Value::Object(clean)
        }
        Value::Array(items) => Value::Array(items.iter().map(sanitize_gemini_schema).collect()),
        other => other.clone(),
    }
}

fn normalize_gemini_function_declaration(tool: &Value) -> Option<Value> {
    let src = tool.get("function").filter(|v| v.is_object()).unwrap_or(tool);
    let name = src.get("name").and_then(|v| v.as_str())?.trim();
    if name.is_empty() {
        return None;
    }
    let mut decl = serde_json::Map::new();
    decl.insert("name".to_string(), json!(name));
    if let Some(desc) = src.get("description").and_then(|v| v.as_str()) {
        decl.insert("description".to_string(), json!(desc));
    }
    if let Some(params) = src.get("parameters").filter(|v| v.is_object()) {
        decl.insert("parameters".to_string(), sanitize_gemini_schema(params));
    }
    let behavior = src
        .get("behavior")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("NON_BLOCKING");
    decl.insert("behavior".to_string(), json!(behavior));
    Some(Value::Object(decl))
}

pub fn build_gemini_live_setup_event(
    model: &str,
    voice: &str,
    instructions: &str,
    tools: &[Value],
    prefix_padding_ms: u32,
    silence_duration_ms: u32,
) -> Value {
    build_gemini_live_setup_event_with_options(
        model,
        voice,
        instructions,
        tools,
        prefix_padding_ms,
        silence_duration_ms,
        None,
        Some(DEFAULT_GEMINI_MEDIA_RESOLUTION),
    )
}

pub fn build_gemini_live_setup_event_with_options(
    model: &str,
    voice: &str,
    instructions: &str,
    tools: &[Value],
    prefix_padding_ms: u32,
    silence_duration_ms: u32,
    resumption_handle: Option<&str>,
    media_resolution: Option<&str>,
) -> Value {
    let trimmed_model = model.trim();
    let resolved_model = if trimmed_model.is_empty() {
        DEFAULT_GEMINI_LIVE_MODEL.to_string()
    } else if trimmed_model.starts_with("models/") || trimmed_model.starts_with("projects/") {
        trimmed_model.to_string()
    } else {
        format!("models/{trimmed_model}")
    };

    let resolved_voice = if voice.trim().is_empty() {
        "Aoede"
    } else {
        voice.trim()
    };

    let function_declarations: Vec<Value> = tools
        .iter()
        .filter_map(normalize_gemini_function_declaration)
        .collect();

    let mut gen_cfg = serde_json::Map::new();
    gen_cfg.insert("responseModalities".to_string(), json!(["AUDIO"]));
    gen_cfg.insert(
        "speechConfig".to_string(),
        json!({
            "voiceConfig": {
                "prebuiltVoiceConfig": {
                    "voiceName": resolved_voice
                }
            }
        }),
    );
    if let Some(res) = media_resolution.map(str::trim).filter(|s| !s.is_empty()) {
        gen_cfg.insert("mediaResolution".to_string(), json!(res));
    }

    let mut setup_map = serde_json::Map::new();
    setup_map.insert("model".to_string(), json!(resolved_model));
    setup_map.insert("generationConfig".to_string(), Value::Object(gen_cfg));
    setup_map.insert(
        "systemInstruction".to_string(),
        json!({
            "parts": [{ "text": instructions }]
        }),
    );
    if !function_declarations.is_empty() {
        setup_map.insert(
            "tools".to_string(),
            json!([{ "functionDeclarations": function_declarations }]),
        );
    }
    setup_map.insert(
        "realtimeInputConfig".to_string(),
        json!({
            "automaticActivityDetection": {
                "disabled": false,
                "prefixPaddingMs": prefix_padding_ms,
                "silenceDurationMs": silence_duration_ms
            }
        }),
    );
    setup_map.insert("inputAudioTranscription".to_string(), json!({}));
    setup_map.insert("outputAudioTranscription".to_string(), json!({}));
    setup_map.insert(
        "contextWindowCompression".to_string(),
        json!({ "slidingWindow": {} }),
    );
    let resumption_obj = match resumption_handle.map(str::trim).filter(|s| !s.is_empty()) {
        Some(handle) => json!({ "handle": handle }),
        None => json!({}),
    };
    setup_map.insert("sessionResumption".to_string(), resumption_obj);

    json!({
        "setup": Value::Object(setup_map)
    })
}

pub fn build_audio_append_event(pcm16: &[i16]) -> Value {
    let b64 = encode_pcm16_le_base64(pcm16);
    json!({
        "type": "input_audio_buffer.append",
        "audio": b64
    })
}

pub fn build_gemini_audio_input_base64_event(pcm_base64: &str) -> Value {
    json!({
        "realtimeInput": {
            "audio": {
                "mimeType": "audio/pcm;rate=16000",
                "data": pcm_base64
            }
        }
    })
}

pub fn build_gemini_audio_input_event(pcm16: &[i16]) -> Value {
    let b64 = encode_pcm16_le_base64(pcm16);
    build_gemini_audio_input_base64_event(&b64)
}

pub fn build_provider_audio_input_event(provider: RealtimeProviderKind, pcm16: &[i16]) -> Value {
    match provider {
        RealtimeProviderKind::GeminiLive => build_gemini_audio_input_event(pcm16),
        RealtimeProviderKind::Xai
        | RealtimeProviderKind::OpenAi
        | RealtimeProviderKind::ElevenLabs => build_audio_append_event(pcm16),
    }
}

pub fn build_provider_audio_base64_event(
    provider: RealtimeProviderKind,
    pcm_base64: &str,
) -> Value {
    match provider {
        RealtimeProviderKind::GeminiLive => build_gemini_audio_input_base64_event(pcm_base64),
        RealtimeProviderKind::Xai
        | RealtimeProviderKind::OpenAi
        | RealtimeProviderKind::ElevenLabs => json!({
            "type": "input_audio_buffer.append",
            "audio": pcm_base64
        }),
    }
}

pub fn build_truncate_event(item_id: &str, audio_end_ms: u64) -> Value {
    json!({
        "type": "conversation.item.truncate",
        "item_id": item_id,
        "content_index": 0,
        "audio_end_ms": audio_end_ms
    })
}

pub fn build_tool_output_events(call_id: &str, output_json: &str) -> (Value, Value) {
    let item_create = json!({
        "type": "conversation.item.create",
        "item": {
            "type": "function_call_output",
            "call_id": call_id,
            "output": output_json
        }
    });
    let response_create = json!({
        "type": "response.create"
    });
    (item_create, response_create)
}

pub fn build_gemini_video_frame_event(image_base64: &str, mime_type: &str) -> Value {
    let clean_mime = if mime_type.trim().is_empty() {
        "image/jpeg"
    } else {
        mime_type.trim()
    };
    json!({
        "realtimeInput": {
            "video": {
                "mimeType": clean_mime,
                "data": image_base64
            }
        }
    })
}

pub fn build_openai_image_item_event(
    item_id: &str,
    image_base64: &str,
    mime_type: &str,
    note: Option<&str>,
) -> Value {
    let clean_mime = if mime_type.trim().is_empty() {
        "image/jpeg"
    } else {
        mime_type.trim()
    };
    let data_url = if image_base64.starts_with("data:") {
        image_base64.to_string()
    } else {
        format!("data:{clean_mime};base64,{image_base64}")
    };
    let mut content = Vec::new();
    if let Some(text) = note.map(str::trim).filter(|s| !s.is_empty()) {
        content.push(json!({
            "type": "input_text",
            "text": text
        }));
    }
    content.push(json!({
        "type": "input_image",
        "image_url": data_url
    }));
    json!({
        "type": "conversation.item.create",
        "item": {
            "id": item_id,
            "type": "message",
            "role": "user",
            "content": content
        }
    })
}

pub fn build_gemini_tool_response_event(call_id: &str, name: &str, output_json: &str) -> Value {
    build_gemini_tool_response_event_with_options(call_id, name, output_json, false, None)
}

pub fn build_gemini_tool_response_event_with_options(
    call_id: &str,
    name: &str,
    output_json: &str,
    silent: bool,
    image_jpeg_base64: Option<&str>,
) -> Value {
    let response_obj = match serde_json::from_str::<Value>(output_json) {
        Ok(Value::Object(map)) => Value::Object(map),
        Ok(other) => json!({ "result": other }),
        Err(_) => json!({ "result": output_json }),
    };

    let mut func_resp = serde_json::Map::new();
    func_resp.insert("id".to_string(), json!(call_id));
    func_resp.insert("name".to_string(), json!(name));
    func_resp.insert("response".to_string(), response_obj);
    if silent {
        func_resp.insert("scheduling".to_string(), json!("SILENT"));
    }
    if let Some(img) = image_jpeg_base64.map(str::trim).filter(|s| !s.is_empty()) {
        let stripped = img
            .strip_prefix("data:image/jpeg;base64,")
            .or_else(|| img.strip_prefix("data:image/png;base64,"))
            .unwrap_or(img);
        func_resp.insert(
            "parts".to_string(),
            json!([{
                "inlineData": {
                    "mimeType": "image/jpeg",
                    "data": stripped
                }
            }]),
        );
    }

    json!({
        "toolResponse": {
            "functionResponses": [Value::Object(func_resp)]
        }
    })
}

pub fn build_openai_xai_text_events(text: &str, role: &str, respond: bool) -> Vec<Value> {
    let normalized_role = if role.trim().eq_ignore_ascii_case("system") {
        "system"
    } else {
        "user"
    };
    let mut events = vec![json!({
        "type": "conversation.item.create",
        "item": {
            "type": "message",
            "role": normalized_role,
            "content": [{
                "type": "input_text",
                "text": text
            }]
        }
    })];
    if respond {
        events.push(json!({ "type": "response.create" }));
    }
    events
}

pub fn build_gemini_text_event(text: &str, respond: bool) -> Value {
    json!({
        "clientContent": {
            "turns": [{
                "role": "user",
                "parts": [{ "text": text }]
            }],
            "turnComplete": respond
        }
    })
}

pub fn build_provider_text_events(
    provider: RealtimeProviderKind,
    text: &str,
    role: &str,
    respond: bool,
) -> Vec<Value> {
    match provider {
        RealtimeProviderKind::GeminiLive => vec![build_gemini_text_event(text, respond)],
        RealtimeProviderKind::Xai
        | RealtimeProviderKind::OpenAi
        | RealtimeProviderKind::ElevenLabs => build_openai_xai_text_events(text, role, respond),
    }
}

pub fn build_mute_silence_flush_frames(provider: RealtimeProviderKind) -> Vec<Value> {
    let sample_rate = provider.capture_sample_rate();
    let chunk_samples = ((sample_rate as usize) * (MUTE_FLUSH_CHUNK_MS as usize)) / 1000;
    let zeros = vec![0i16; chunk_samples];
    (0..MUTE_FLUSH_CHUNKS)
        .map(|_| build_provider_audio_input_event(provider, &zeros))
        .collect()
}

fn apply_mute_toggle(
    muted_flag: &AtomicBool,
    provider: RealtimeProviderKind,
    outbound_tx: &mpsc::UnboundedSender<String>,
    next_muted: bool,
) -> (bool, usize, u32) {
    let was_muted = muted_flag.swap(next_muted, Ordering::SeqCst);
    if !was_muted && next_muted {
        let frames = build_mute_silence_flush_frames(provider);
        let mut sent = 0usize;
        let mut all_ok = true;
        for frame in frames {
            if outbound_tx.send(frame.to_string()).is_ok() {
                sent += 1;
            } else {
                all_ok = false;
                break;
            }
        }
        return (all_ok, sent, sent as u32 * MUTE_FLUSH_CHUNK_MS);
    }
    (true, 0, 0)
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedRealtimeEvent {
    pub event_name: &'static str,
    pub payload: Value,
}

#[derive(Debug, Default)]
pub struct GeminiServerParseResult {
    pub events: Vec<ParsedRealtimeEvent>,
    pub tool_calls: Vec<(String, String)>,
    pub cancelled_tool_ids: Vec<String>,
    pub resumption_handle: Option<String>,
    pub resumable: Option<bool>,
    pub go_away_time_left: Option<String>,
}

fn parse_pcm_sample_rate_from_mime(mime: &str) -> u32 {
    for part in mime.split(';') {
        let trimmed = part.trim();
        if let Some(rate_str) = trimmed.strip_prefix("rate=") {
            if let Ok(rate) = rate_str.trim().parse::<u32>() {
                if rate >= 8000 {
                    return rate;
                }
            }
        }
    }
    REALTIME_SAMPLE_RATE
}

pub fn parse_gemini_server_message(parsed: &Value) -> GeminiServerParseResult {
    let mut result = GeminiServerParseResult::default();

    if parsed.get("setupComplete").is_some() {
        result.events.push(ParsedRealtimeEvent {
            event_name: "voice:realtime-status",
            payload: json!({
                "ok": true,
                "connected": true,
                "provider": RealtimeProviderKind::GeminiLive.as_str(),
                "setupComplete": true
            }),
        });
    }

    if let Some(sc) = parsed.get("serverContent") {
        if sc.get("interrupted").and_then(|v| v.as_bool()) == Some(true) {
            result.events.push(ParsedRealtimeEvent {
                event_name: "voice:realtime-clear-audio",
                payload: json!({
                    "provider": RealtimeProviderKind::GeminiLive.as_str(),
                    "reason": "interrupted"
                }),
            });
        }

        if let Some(parts) = sc.pointer("/modelTurn/parts").and_then(|v| v.as_array()) {
            for part in parts {
                if let Some(inline) = part.get("inlineData") {
                    let mime = inline
                        .get("mimeType")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let data = inline.get("data").and_then(|v| v.as_str()).unwrap_or("");
                    if !data.is_empty() && (mime.is_empty() || mime.starts_with("audio/")) {
                        let sample_rate = parse_pcm_sample_rate_from_mime(mime);
                        result.events.push(ParsedRealtimeEvent {
                            event_name: "voice:realtime-audio-delta",
                            payload: json!({
                                "delta": data,
                                "sampleRate": sample_rate
                            }),
                        });
                    }
                }
            }
        }

        if let Some(in_tr) = sc.get("inputTranscription") {
            let text = in_tr.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let finished = in_tr
                .get("finished")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !text.is_empty() || finished {
                result.events.push(ParsedRealtimeEvent {
                    event_name: "voice:realtime-user-speech",
                    payload: json!({
                        "text": text,
                        "interim": !finished,
                        "delta": !finished
                    }),
                });
            }
        }

        if let Some(out_tr) = sc.get("outputTranscription") {
            if let Some(text) = out_tr
                .get("text")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                result.events.push(ParsedRealtimeEvent {
                    event_name: "voice:realtime-transcript",
                    payload: json!({
                        "type": "response.audio_transcript.delta",
                        "delta": text
                    }),
                });
            }
        }

        if sc.get("turnComplete").and_then(|v| v.as_bool()) == Some(true) {
            result.events.push(ParsedRealtimeEvent {
                event_name: "voice:realtime-transcript",
                payload: json!({
                    "type": "response.audio_transcript.done",
                    "turnComplete": true
                }),
            });
        }
    }

    if let Some(calls) = parsed
        .pointer("/toolCall/functionCalls")
        .and_then(|v| v.as_array())
    {
        for call in calls {
            let id = call.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let name = call.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = call.get("args").cloned().unwrap_or_else(|| json!({}));
            if !id.is_empty() && !name.is_empty() {
                result.tool_calls.push((id.to_string(), name.to_string()));
                result.events.push(ParsedRealtimeEvent {
                    event_name: "voice:realtime-tool-call",
                    payload: json!({
                        "call_id": id,
                        "name": name,
                        "arguments": args
                    }),
                });
            }
        }
    }

    if let Some(ids) = parsed
        .pointer("/toolCallCancellation/ids")
        .and_then(|v| v.as_array())
    {
        for id in ids.iter().filter_map(|v| v.as_str()) {
            result.cancelled_tool_ids.push(id.to_string());
        }
    }

    if let Some(update) = parsed.get("sessionResumptionUpdate") {
        let resumable = update.get("resumable").and_then(|v| v.as_bool());
        let new_handle = update
            .get("newHandle")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        result.resumable = resumable;
        result.resumption_handle = new_handle.clone();
        if resumable.is_some() || new_handle.is_some() {
            result.events.push(ParsedRealtimeEvent {
                event_name: "voice:realtime-status",
                payload: json!({
                    "ok": true,
                    "connected": true,
                    "provider": RealtimeProviderKind::GeminiLive.as_str(),
                    "resumable": resumable.unwrap_or(false),
                    "resumptionHandle": new_handle
                }),
            });
        }
    }

    if let Some(go_away) = parsed.get("goAway") {
        let time_left = go_away
            .get("timeLeft")
            .and_then(|v| v.as_str())
            .map(ToString::to_string);
        result.go_away_time_left = time_left.clone();
        result.events.push(ParsedRealtimeEvent {
            event_name: "voice:realtime-status",
            payload: json!({
                "ok": true,
                "connected": true,
                "provider": RealtimeProviderKind::GeminiLive.as_str(),
                "goAway": true,
                "timeLeft": time_left
            }),
        });
    }

    if let Some(usage) = parsed.get("usageMetadata") {
        result.events.push(ParsedRealtimeEvent {
            event_name: "voice:realtime-usage",
            payload: json!({
                "provider": RealtimeProviderKind::GeminiLive.as_str(),
                "usage": usage
            }),
        });
    }

    if parsed.get("error").is_some() {
        let safe_err = redact_realtime_error(&parsed.to_string());
        result.events.push(ParsedRealtimeEvent {
            event_name: "voice:realtime-status",
            payload: json!({ "ok": false, "error": safe_err }),
        });
    }

    result
}

#[derive(Debug, Default)]
pub struct OpenAiXaiServerParseResult {
    pub events: Vec<ParsedRealtimeEvent>,
    pub created_item_id: Option<String>,
    pub tool_call: Option<(String, String)>,
}

pub fn parse_openai_xai_server_message(
    provider: RealtimeProviderKind,
    parsed: &Value,
) -> OpenAiXaiServerParseResult {
    let mut result = OpenAiXaiServerParseResult::default();
    let ev_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");

    if matches!(
        ev_type,
        "conversation.item.created" | "conversation.item.added"
    ) {
        if let Some(item_id) = parsed.pointer("/item/id").and_then(|v| v.as_str()) {
            result.created_item_id = Some(item_id.to_string());
        }
    }

    match ev_type {
        "response.audio.delta" | "response.output_audio.delta" => {
            result.events.push(ParsedRealtimeEvent {
                event_name: "voice:realtime-audio-delta",
                payload: parsed.clone(),
            });
        }
        "response.function_call_arguments.done" => {
            let call_id = parsed
                .get("call_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let name = parsed
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if !call_id.is_empty() && !name.is_empty() {
                result.tool_call = Some((call_id, name));
            }
            result.events.push(ParsedRealtimeEvent {
                event_name: "voice:realtime-tool-call",
                payload: parsed.clone(),
            });
        }
        "input_audio_buffer.speech_started" => {
            result.events.push(ParsedRealtimeEvent {
                event_name: "voice:realtime-clear-audio",
                payload: json!({
                    "provider": provider.as_str(),
                    "reason": "speech_started",
                    "item_id": parsed.get("item_id").cloned().unwrap_or(Value::Null)
                }),
            });
        }
        "conversation.item.input_audio_transcription.delta" => {
            let delta = parsed
                .get("delta")
                .or_else(|| parsed.get("transcript"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !delta.is_empty() {
                result.events.push(ParsedRealtimeEvent {
                    event_name: "voice:realtime-user-speech",
                    payload: json!({
                        "text": delta,
                        "interim": true,
                        "delta": true
                    }),
                });
            }
        }
        "conversation.item.input_audio_transcription.updated" => {
            let transcript = parsed
                .get("transcript")
                .or_else(|| parsed.get("text"))
                .or_else(|| parsed.get("delta"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !transcript.is_empty() {
                result.events.push(ParsedRealtimeEvent {
                    event_name: "voice:realtime-user-speech",
                    payload: json!({
                        "text": transcript,
                        "interim": true,
                        "delta": false
                    }),
                });
            }
        }
        "conversation.item.input_audio_transcription.completed" => {
            let transcript = parsed
                .get("transcript")
                .or_else(|| parsed.get("text"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            result.events.push(ParsedRealtimeEvent {
                event_name: "voice:realtime-user-speech",
                payload: json!({
                    "text": transcript,
                    "interim": false,
                    "delta": false
                }),
            });
            result.events.push(ParsedRealtimeEvent {
                event_name: "voice:realtime-transcript",
                payload: parsed.clone(),
            });
        }
        "response.audio_transcript.delta"
        | "response.audio_transcript.done"
        | "response.output_audio_transcript.delta"
        | "response.output_audio_transcript.done"
        | "response.audio.done"
        | "response.output_audio.done"
        | "response.done" => {
            result.events.push(ParsedRealtimeEvent {
                event_name: "voice:realtime-transcript",
                payload: parsed.clone(),
            });
        }
        "error" => {
            let safe_err = redact_realtime_error(&parsed.to_string());
            result.events.push(ParsedRealtimeEvent {
                event_name: "voice:realtime-status",
                payload: json!({ "ok": false, "error": safe_err }),
            });
        }
        _ => {}
    }

    result
}

pub fn is_realtime_connected() -> bool {
    session_slot()
        .lock()
        .map(|slot| slot.is_some())
        .unwrap_or(false)
}

pub fn is_realtime_desktop_active() -> bool {
    if REALTIME_CONNECTING_MODE.load(Ordering::SeqCst) == 2 {
        return true;
    }
    session_slot()
        .lock()
        .map(|slot| slot.as_ref().is_some_and(|h| h.capture_local_mic))
        .unwrap_or(false)
}

pub fn is_realtime_busy_for_remote() -> bool {
    REALTIME_CONNECTING_MODE.load(Ordering::SeqCst) != 0 || is_realtime_connected()
}

#[cfg(test)]
pub(crate) fn install_test_realtime_handle(capture_local_mic: bool) {
    let (outbound_tx, _outbound_rx) = mpsc::unbounded_channel::<String>();
    let (stop_tx, _stop_rx) = tokio::sync::watch::channel(false);
    let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    let mut slot = session_slot().lock().unwrap();
    *slot = Some(RealtimeHandle {
        session_id,
        endpoint: "wss://test.invalid/v1/realtime".to_string(),
        provider: RealtimeProviderKind::Xai,
        input_sample_rate: REALTIME_SAMPLE_RATE,
        capture_local_mic,
        muted: Arc::new(AtomicBool::new(false)),
        outbound_tx,
        item_tracker: Mutex::new(MidWorkItemTracker::new(MAX_MID_WORK_ITEMS)),
        image_tracker: Mutex::new(MidWorkItemTracker::new(MAX_REALTIME_IMAGE_ITEMS)),
        image_seq: AtomicU64::new(0),
        resumption_handle: Mutex::new(None),
        pending_tool_calls: Mutex::new(HashMap::new()),
        stop_tx,
    });
}

pub fn get_realtime_status() -> RealtimeStatus {
    let slot = session_slot().lock().unwrap();
    if let Some(handle) = slot.as_ref() {
        let tracked = handle.item_tracker.lock().map(|t| t.len()).unwrap_or(0);
        let muted = handle.muted.load(Ordering::Relaxed);
        RealtimeStatus {
            connected: true,
            endpoint: Some(handle.endpoint.clone()),
            provider: Some(handle.provider.as_str().to_string()),
            sample_rate: handle.provider.output_sample_rate(),
            tracked_items: tracked,
            muted,
        }
    } else {
        RealtimeStatus {
            connected: false,
            endpoint: None,
            provider: None,
            sample_rate: REALTIME_SAMPLE_RATE,
            tracked_items: 0,
            muted: false,
        }
    }
}

pub fn disconnect_realtime() {
    let handle = {
        let mut slot = session_slot().lock().unwrap();
        slot.take()
    };
    if let Some(h) = handle {
        let _ = h.stop_tx.send(true);
    }
    crate::voice_audio::capture::stop_capture();
}

fn disconnect_realtime_if_session(expected_session_id: u64) {
    let handle = {
        let mut slot = session_slot().lock().unwrap();
        let should_take = slot
            .as_ref()
            .map(|h| h.session_id == expected_session_id)
            .unwrap_or(false);
        if should_take {
            slot.take()
        } else {
            None
        }
    };
    if let Some(h) = handle {
        let _ = h.stop_tx.send(true);
        crate::voice_audio::capture::stop_capture();
    }
}

fn record_pending_tool_call(session_id: u64, call_id: &str, name: &str) {
    let slot = session_slot().lock().unwrap();
    if let Some(handle) = slot.as_ref().filter(|h| h.session_id == session_id) {
        if let Ok(mut pending) = handle.pending_tool_calls.lock() {
            if pending.len() >= MAX_PENDING_TOOL_CALLS {
                if let Some(oldest_key) = pending.keys().next().cloned() {
                    pending.remove(&oldest_key);
                }
            }
            pending.insert(call_id.to_string(), name.to_string());
        }
    }
}

fn remove_pending_tool_calls(session_id: u64, call_ids: &[String]) {
    if call_ids.is_empty() {
        return;
    }
    let slot = session_slot().lock().unwrap();
    if let Some(handle) = slot.as_ref().filter(|h| h.session_id == session_id) {
        if let Ok(mut pending) = handle.pending_tool_calls.lock() {
            for id in call_ids {
                pending.remove(id);
            }
        }
    }
}

fn update_resumption_handle(session_id: u64, resumable: Option<bool>, handle: Option<String>) {
    let slot = session_slot().lock().unwrap();
    if let Some(active) = slot.as_ref().filter(|h| h.session_id == session_id) {
        if let Ok(mut guard) = active.resumption_handle.lock() {
            if resumable == Some(false) {
                *guard = None;
            } else if let Some(h) = handle.filter(|s| !s.trim().is_empty()) {
                *guard = Some(h);
            }
        }
    }
}

#[tauri::command]
pub async fn voice_realtime_connect(
    endpoint: Option<String>,
    voice: Option<String>,
    instructions: Option<String>,
    tools: Option<Vec<Value>>,
    prefix_padding_ms: Option<u32>,
    silence_duration_ms: Option<u32>,
    device_id: Option<String>,
    provider: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
    capture_local_mic: Option<bool>,
    language: Option<String>,
    resumption_handle: Option<String>,
    media_resolution: Option<String>,
    asr_hints: Option<Vec<String>>,
) -> Value {
    let should_capture_local = capture_local_mic.unwrap_or(true);
    let _connecting_guard = RealtimeConnectGuard::acquire(should_capture_local);
    disconnect_realtime();

    let provider_kind = resolve_provider_kind(provider.as_deref(), endpoint.as_deref());
    let resolved_key = resolve_realtime_api_key(provider_kind, api_key.as_deref());

    let fail = |reason: String| {
        json!({ "ok": false, "connected": false, "fallbackToCascaded": true, "provider": provider_kind.as_str(), "reason": reason })
    };
    if resolved_key.is_empty() {
        return fail("missing_credentials".to_string());
    }

    let mut target_endpoint = endpoint
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_endpoint_for_provider(provider_kind, model.as_deref()));

    if matches!(
        provider_kind,
        RealtimeProviderKind::OpenAi | RealtimeProviderKind::ElevenLabs
    ) && !target_endpoint.contains("model=")
    {
        if let Some(m) = model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let sep = if target_endpoint.contains('?') { '&' } else { '?' };
            target_endpoint = format!("{target_endpoint}{sep}model={m}");
        }
    }

    let request = match build_realtime_ws_request(provider_kind, &target_endpoint, &resolved_key) {
        Ok(req) => req,
        Err(reason) => return fail(reason),
    };

    let ws_res = tokio::time::timeout(
        Duration::from_secs(6),
        tokio_tungstenite::connect_async(request),
    )
    .await;

    let ws_stream = match ws_res {
        Ok(Ok((stream, _))) => stream,
        Ok(Err(err)) => return fail(redact_realtime_error(&err.to_string())),
        Err(_) => return fail("realtime_connect_timeout".to_string()),
    };

    let capture_sample_rate = provider_kind.capture_sample_rate();
    let mut capture_rx = if should_capture_local {
        match crate::voice_audio::capture::start_capture(device_id, capture_sample_rate) {
            Ok(rx) => Some(rx),
            Err(err) => {
                let mut ws_stream = ws_stream;
                let _ = tokio::time::timeout(Duration::from_millis(400), ws_stream.close(None)).await;
                return fail(err);
            }
        }
    } else {
        None
    };

    let (outbound_tx, mut outbound_rx) = mpsc::unbounded_channel::<String>();
    let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);

    let default_voice = match provider_kind {
        RealtimeProviderKind::GeminiLive => "Aoede",
        RealtimeProviderKind::OpenAi => "alloy",
        RealtimeProviderKind::ElevenLabs => DEFAULT_ELEVENLABS_REALTIME_VOICE,
        RealtimeProviderKind::Xai => "Ara",
    };
    let raw_voice = voice.as_deref().map(str::trim).unwrap_or("");
    let resolved_voice = if raw_voice.is_empty()
        || (provider_kind != RealtimeProviderKind::Xai && raw_voice.eq_ignore_ascii_case("Ara"))
    {
        default_voice
    } else {
        raw_voice
    };

    let resolved_language = language
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("es");
    let normalized_hints = hints::normalize_asr_hints(asr_hints.as_deref());
    let effective_instructions = hints::append_asr_hints_to_instructions(
        instructions.as_deref().unwrap_or(""),
        &normalized_hints,
    );
    let tools_slice = tools.as_deref().unwrap_or(&[]);
    let prefix_ms = prefix_padding_ms.unwrap_or(300);
    let silence_ms = silence_duration_ms.unwrap_or(hints::DEFAULT_VAD_SILENCE_DURATION_MS);

    let initial_setup = match provider_kind {
        RealtimeProviderKind::GeminiLive => build_gemini_live_setup_event_with_options(
            model.as_deref().unwrap_or(DEFAULT_GEMINI_LIVE_MODEL),
            resolved_voice,
            &effective_instructions,
            tools_slice,
            prefix_ms,
            silence_ms,
            resumption_handle.as_deref(),
            Some(media_resolution.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(DEFAULT_GEMINI_MEDIA_RESOLUTION)),
        ),
        RealtimeProviderKind::OpenAi => build_openai_session_update_event_with_language(
            resolved_voice, &effective_instructions, tools_slice, prefix_ms, silence_ms, resolved_language,
        ),
        RealtimeProviderKind::ElevenLabs => build_elevenlabs_session_update_event_with_language(
            model.as_deref().unwrap_or(DEFAULT_ELEVENLABS_REALTIME_MODEL), resolved_voice, &effective_instructions, tools_slice, resolved_language,
        ),
        RealtimeProviderKind::Xai => build_session_update_event_with_language(
            resolved_voice, &effective_instructions, tools_slice, prefix_ms, silence_ms, resolved_language,
        ),
    };
    let _ = outbound_tx.send(initial_setup.to_string());

    let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    let muted_flag = Arc::new(AtomicBool::new(false));
    let loop_muted = Arc::clone(&muted_flag);

    {
        let mut slot = session_slot().lock().unwrap();
        *slot = Some(RealtimeHandle {
            session_id,
            endpoint: target_endpoint.clone(),
            provider: provider_kind,
            input_sample_rate: capture_sample_rate,
            capture_local_mic: should_capture_local,
            muted: muted_flag,
            outbound_tx: outbound_tx.clone(),
            item_tracker: Mutex::new(MidWorkItemTracker::new(MAX_MID_WORK_ITEMS)),
            image_tracker: Mutex::new(MidWorkItemTracker::new(MAX_REALTIME_IMAGE_ITEMS)),
            image_seq: AtomicU64::new(0),
            resumption_handle: Mutex::new(resumption_handle),
            pending_tool_calls: Mutex::new(HashMap::new()),
            stop_tx,
        });
    }

    tauri::async_runtime::spawn(async move {
        let (mut write, mut read) = ws_stream.split();
        let provider_name = provider_kind.as_str();
        hints::emit_realtime_health(session_id, provider_name, "connected", None);
        let mut ping_interval = tokio::time::interval(Duration::from_secs(hints::REALTIME_PING_INTERVAL_SECS));
        ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        ping_interval.tick().await;
        let (mut exit_status, mut exit_detail) = ("disconnected", None);
        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        let _ = write.close().await;
                        break;
                    }
                }
                _ = ping_interval.tick() => {
                    if write.send(Message::Ping(Vec::new())).await.is_err() {
                        exit_status = "error";
                        exit_detail = Some("ping_failed");
                        break;
                    }
                    hints::emit_realtime_health(session_id, provider_name, "ping", None);
                }
                outbound = outbound_rx.recv() => {
                    match outbound {
                        Some(msg) => {
                            if write.send(Message::Text(msg)).await.is_err() {
                                exit_status = "error";
                                exit_detail = Some("outbound_send_failed");
                                break;
                            }
                        }
                        None => break,
                    }
                }
                pcm_frame = async {
                    if let Some(rx) = capture_rx.as_mut() {
                        rx.recv().await
                    } else {
                        std::future::pending().await
                    }
                } => {
                    match pcm_frame {
                        Ok(pcm) => {
                            if !loop_muted.load(Ordering::Relaxed) && !pcm.is_empty() {
                                let ev = build_provider_audio_input_event(provider_kind, &pcm);
                                if write.send(Message::Text(ev.to_string())).await.is_err() {
                                    exit_status = "error";
                                    exit_detail = Some("audio_send_failed");
                                    break;
                                }
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
                incoming = read.next() => {
                    let frame_text = match incoming {
                        Some(Ok(Message::Text(txt))) => Some(txt),
                        Some(Ok(Message::Binary(bytes))) => String::from_utf8(bytes).ok(),
                        Some(Ok(Message::Pong(_))) => {
                            hints::emit_realtime_health(session_id, provider_name, "pong", None);
                            None
                        }
                        Some(Ok(Message::Close(_))) | None => break,
                        Some(Err(_)) => {
                            exit_status = "error";
                            exit_detail = Some("ws_read_error");
                            break;
                        }
                        _ => None,
                    };

                    if let Some(txt) = frame_text {
                        if let Ok(parsed) = serde_json::from_str::<Value>(&txt) {
                            match provider_kind {
                                RealtimeProviderKind::GeminiLive => {
                                    let res = parse_gemini_server_message(&parsed);
                                    for (call_id, name) in &res.tool_calls {
                                        record_pending_tool_call(session_id, call_id, name);
                                    }
                                    remove_pending_tool_calls(session_id, &res.cancelled_tool_ids);
                                    if res.resumable.is_some() || res.resumption_handle.is_some() {
                                        update_resumption_handle(
                                            session_id,
                                            res.resumable,
                                            res.resumption_handle.clone(),
                                        );
                                    }
                                    if let Some(handle) = crate::get_app_handle() {
                                        for ev in res.events {
                                            let _ = handle.emit(ev.event_name, &ev.payload);
                                        }
                                    }
                                }
                                RealtimeProviderKind::Xai
                                | RealtimeProviderKind::OpenAi
                                | RealtimeProviderKind::ElevenLabs => {
                                    let res = parse_openai_xai_server_message(provider_kind, &parsed);
                                    if let Some(item_id) = res.created_item_id.as_deref() {
                                        let deletions = {
                                            let slot = session_slot().lock().unwrap();
                                            slot.as_ref()
                                                .filter(|h| h.session_id == session_id)
                                                .and_then(|h| {
                                                    h.item_tracker
                                                        .lock()
                                                        .ok()
                                                        .map(|mut t| t.record(item_id))
                                                })
                                                .unwrap_or_default()
                                        };
                                        for del in deletions {
                                            let _ = outbound_tx.send(del.to_string());
                                        }
                                    }
                                    if let Some((call_id, name)) = res.tool_call {
                                        record_pending_tool_call(session_id, &call_id, &name);
                                    }
                                    if let Some(handle) = crate::get_app_handle() {
                                        for ev in res.events {
                                            let _ = handle.emit(ev.event_name, &ev.payload);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        hints::emit_realtime_health(session_id, provider_name, exit_status, exit_detail);
        disconnect_realtime_if_session(session_id);
    });

    json!({
        "ok": true,
        "connected": true,
        "endpoint": target_endpoint,
        "provider": provider_kind.as_str(),
        "sampleRate": REALTIME_SAMPLE_RATE,
        "inputSampleRate": capture_sample_rate
    })
}

#[tauri::command]
pub async fn voice_realtime_disconnect() -> Value {
    tauri::async_runtime::spawn_blocking(disconnect_realtime)
        .await
        .ok();
    json!({ "ok": true, "connected": false })
}

#[tauri::command]
pub async fn voice_realtime_send_audio(pcm_base64: String) -> Value {
    let slot = session_slot().lock().unwrap();
    if let Some(handle) = slot.as_ref() {
        if handle.muted.load(Ordering::Relaxed) {
            return json!({ "ok": true, "muted": true });
        }
        let msg = build_provider_audio_base64_event(handle.provider, &pcm_base64).to_string();
        let ok = handle.outbound_tx.send(msg).is_ok();
        return json!({ "ok": ok });
    }
    json!({ "ok": false, "error": "Realtime session not connected" })
}

#[tauri::command]
pub async fn voice_realtime_truncate(item_id: String, audio_end_ms: u64) -> Value {
    let slot = session_slot().lock().unwrap();
    if let Some(handle) = slot.as_ref() {
        if handle.provider == RealtimeProviderKind::GeminiLive {
            return json!({
                "ok": true,
                "itemId": item_id,
                "audioEndMs": audio_end_ms,
                "ignored": "gemini_server_vad"
            });
        }
        let ev = build_truncate_event(&item_id, audio_end_ms);
        let ok = handle.outbound_tx.send(ev.to_string()).is_ok();
        return json!({ "ok": ok, "itemId": item_id, "audioEndMs": audio_end_ms });
    }
    json!({ "ok": false, "error": "Realtime session not connected" })
}

#[tauri::command]
pub async fn voice_realtime_submit_tool_result(
    call_id: String,
    output_json: String,
    tool_name: Option<String>,
    silent: Option<bool>,
    image_jpeg_base64: Option<String>,
) -> Value {
    let slot = session_slot().lock().unwrap();
    if let Some(handle) = slot.as_ref() {
        let tracked_name = handle
            .pending_tool_calls
            .lock()
            .ok()
            .and_then(|mut map| map.remove(&call_id));
        let resolved_name = tool_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or(tracked_name)
            .unwrap_or_else(|| "tool".to_string());
        let is_silent = silent.unwrap_or(false);

        return match handle.provider {
            RealtimeProviderKind::GeminiLive => {
                let resp_ev = build_gemini_tool_response_event_with_options(
                    &call_id,
                    &resolved_name,
                    &output_json,
                    is_silent,
                    image_jpeg_base64.as_deref(),
                );
                let ok = handle.outbound_tx.send(resp_ev.to_string()).is_ok();
                json!({ "ok": ok, "callId": call_id, "toolName": resolved_name, "silent": is_silent })
            }
            RealtimeProviderKind::Xai
            | RealtimeProviderKind::OpenAi
            | RealtimeProviderKind::ElevenLabs => {
                let (item_ev, resp_ev) = build_tool_output_events(&call_id, &output_json);
                let ok1 = handle.outbound_tx.send(item_ev.to_string()).is_ok();
                let ok2 = if is_silent {
                    true
                } else {
                    handle.outbound_tx.send(resp_ev.to_string()).is_ok()
                };
                json!({ "ok": ok1 && ok2, "callId": call_id, "silent": is_silent })
            }
        };
    }
    json!({ "ok": false, "error": "Realtime session not connected" })
}

#[tauri::command]
pub async fn voice_realtime_send_image(
    image_jpeg_base64: String,
    note: Option<String>,
    mime_type: Option<String>,
) -> Value {
    let trimmed = image_jpeg_base64.trim();
    if trimmed.is_empty() {
        return json!({ "ok": false, "error": "empty_image" });
    }
    if trimmed.len() > MAX_REALTIME_IMAGE_BASE64_BYTES {
        return json!({ "ok": false, "error": "image_too_large" });
    }
    let resolved_mime = mime_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("image/jpeg");
    let raw_b64 = trimmed
        .strip_prefix("data:image/jpeg;base64,")
        .or_else(|| trimmed.strip_prefix("data:image/png;base64,"))
        .or_else(|| trimmed.strip_prefix("data:image/webp;base64,"))
        .unwrap_or(trimmed);

    let slot = session_slot().lock().unwrap();
    if let Some(handle) = slot.as_ref() {
        return match handle.provider {
            RealtimeProviderKind::GeminiLive => {
                let ev = build_gemini_video_frame_event(raw_b64, resolved_mime);
                let mut ok = handle.outbound_tx.send(ev.to_string()).is_ok();
                if ok {
                    if let Some(n) = note.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                        let note_ev = build_gemini_text_event(n, false);
                        ok = handle.outbound_tx.send(note_ev.to_string()).is_ok();
                    }
                }
                json!({ "ok": ok, "provider": handle.provider.as_str(), "evicted": 0 })
            }
            RealtimeProviderKind::Xai
            | RealtimeProviderKind::OpenAi
            | RealtimeProviderKind::ElevenLabs => {
                let seq = handle.image_seq.fetch_add(1, Ordering::Relaxed) + 1;
                let item_id = format!("kite_img_{seq:06}");
                let ev = build_openai_image_item_event(&item_id, raw_b64, resolved_mime, note.as_deref());
                let mut ok = handle.outbound_tx.send(ev.to_string()).is_ok();
                let deletions = handle
                    .image_tracker
                    .lock()
                    .ok()
                    .map(|mut tracker| tracker.record(&item_id))
                    .unwrap_or_default();
                let evicted = deletions.len();
                for del in deletions {
                    if handle.outbound_tx.send(del.to_string()).is_err() {
                        ok = false;
                        break;
                    }
                }
                json!({
                    "ok": ok,
                    "provider": handle.provider.as_str(),
                    "itemId": item_id,
                    "evicted": evicted
                })
            }
        };
    }
    json!({ "ok": false, "error": "Realtime session not connected" })
}

#[tauri::command]
pub async fn voice_realtime_status() -> RealtimeStatus {
    get_realtime_status()
}

#[tauri::command]
pub async fn voice_realtime_send_text(
    text: String,
    role: Option<String>,
    respond: Option<bool>,
) -> Value {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return json!({ "ok": false, "error": "empty_text" });
    }
    let slot = session_slot().lock().unwrap();
    if let Some(handle) = slot.as_ref() {
        let role_str = role.as_deref().unwrap_or("user");
        let should_respond = respond.unwrap_or(true);
        let events = build_provider_text_events(handle.provider, trimmed, role_str, should_respond);
        let mut sent = 0usize;
        let mut all_ok = true;
        for ev in events {
            if handle.outbound_tx.send(ev.to_string()).is_ok() {
                sent += 1;
            } else {
                all_ok = false;
                break;
            }
        }
        return json!({
            "ok": all_ok,
            "provider": handle.provider.as_str(),
            "sentEvents": sent
        });
    }
    json!({ "ok": false, "error": "Realtime session not connected" })
}

#[tauri::command]
pub async fn voice_realtime_update_instructions(instructions: String) -> Value {
    let trimmed = instructions.trim();
    if trimmed.is_empty() {
        return json!({ "ok": false, "error": "empty_instructions" });
    }
    let slot = session_slot().lock().unwrap();
    if let Some(handle) = slot.as_ref() {
        let ev = match handle.provider {
            RealtimeProviderKind::GeminiLive => {
                build_gemini_text_event(&format!("[Actualización de contexto del sistema]\n{trimmed}"), false)
            }
            RealtimeProviderKind::Xai | RealtimeProviderKind::OpenAi => json!({
                "type": "session.update",
                "session": {
                    "instructions": trimmed
                }
            }),
            RealtimeProviderKind::ElevenLabs => json!({
                "type": "session.update",
                "session": {
                    "type": "realtime",
                    "instructions": trimmed
                }
            }),
        };
        let ok = handle.outbound_tx.send(ev.to_string()).is_ok();
        return json!({ "ok": ok, "provider": handle.provider.as_str() });
    }
    json!({ "ok": false, "error": "Realtime session not connected" })
}

#[tauri::command]
pub async fn voice_realtime_set_muted(muted: bool) -> Value {
    let outcome = {
        let slot = session_slot().lock().unwrap();
        slot.as_ref().map(|handle| {
            let (ok, chunks_sent, flushed_ms) = apply_mute_toggle(
                &handle.muted,
                handle.provider,
                &handle.outbound_tx,
                muted,
            );
            (ok, chunks_sent, flushed_ms, handle.input_sample_rate)
        })
    };

    tauri::async_runtime::spawn_blocking(move || {
        crate::voice_audio::capture::set_capture_muted(muted);
    })
    .await
    .ok();

    match outcome {
        Some((ok, chunks_sent, flushed_ms, sample_rate)) => json!({
            "ok": ok,
            "muted": muted,
            "chunksSent": chunks_sent,
            "flushedMs": flushed_ms,
            "sampleRate": sample_rate
        }),
        None => json!({
            "ok": false,
            "muted": muted,
            "chunksSent": 0,
            "flushedMs": 0,
            "error": "Realtime session not connected"
        }),
    }
}

#[cfg(test)]
#[path = "voice_realtime_tests.rs"]
mod tests;
