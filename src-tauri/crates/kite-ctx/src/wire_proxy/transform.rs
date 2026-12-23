//! Request transformation and response usage-sniffing pipeline for the wire proxy.
//!
//! Reuses the exact in-process `kite-ctx` engines (`swarm_kv`, `free_ride`,
//! `output_steering`, `reasoning_drop`, `image_rescale`, `view_latch`, and
//! `cache_ledger`) while remaining strictly fail-open on non-JSON payloads.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde_json::{json, Value};

use crate::cache_ledger::{
    credential_fingerprint, normalize_anthropic_input, text_fingerprint, CacheSample, SampleMeta,
};
use crate::fold_engine::{FoldContentType, FoldMessage, FoldRole};
use crate::free_ride::{compact_json_messages_if_cold, global_ttl_clock, FreeRideConfig};
use crate::image_rescale::{rescale_image_deterministic, DEFAULT_IMAGE_MAX_DIM};
use crate::kv_aligner::CacheEconomics;
use crate::output_steering::{
    apply_steering_to_prompt, decide_output_steering, render_steering_block, OutputSteeringConfig,
    StructuralBlock, StructuralMessage, DEFAULT_STEERING_SENTINEL,
};
use crate::reasoning_drop::{
    plan_closed_round_reasoning_drops, ReasoningDropConfig, ReasoningMessageView,
};
use crate::swarm_kv::{apply_swarm_coalescing_to_wire_json, KvProvider};
use crate::view_latch::{
    apply_view_latch, reset_view_latches, view_latch_config_digest, ViewLatchState,
};
use crate::ContextEngine;

use super::WireProxyConfig;

/// Per-session state maintained across proxy requests.
#[derive(Default)]
pub(crate) struct TransformState {
    latches: Mutex<HashMap<String, ViewLatchState>>,
}

/// Request metadata extracted safely (never containing raw credential values).
#[derive(Debug, Clone)]
pub(crate) struct TransformRequestMeta {
    pub provider: KvProvider,
    pub path: String,
    pub session_id_header: Option<String>,
    pub swarm_id_header: Option<String>,
    #[allow(dead_code)]
    pub cred_fp: Option<String>,
}

/// Outcome of running the wire transform pipeline over a request body.
pub(crate) struct TransformOutcome {
    pub body: Vec<u8>,
    pub transformed: bool,
    pub free_ride_compacted: bool,
    pub images_rescaled: u64,
    pub session_id: String,
    pub model: Option<String>,
    pub sys_fp: Option<String>,
    pub message_count: Option<usize>,
}

/// Parsed provider usage counters for Grand Ledger recording.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ExtractedUsage {
    pub input_tokens: u64,
    pub cached_tokens: u64,
    pub output_tokens: u64,
    pub model: Option<String>,
}

impl ExtractedUsage {
    pub fn has_any(&self) -> bool {
        self.input_tokens > 0 || self.cached_tokens > 0 || self.output_tokens > 0
    }
}

/// Incremental SSE line sniffer retaining parsed usage state with bounded line buffer.
pub(crate) struct SseUsageAccumulator {
    provider: KvProvider,
    partial_line: Vec<u8>,
    line_cap: usize,
    // Anthropic emits input/cache counts in `message_start` and output in `message_delta`.
    anth_fresh: u64,
    anth_cache_read: u64,
    anth_cache_write: u64,
    anth_output: u64,
    openai_prompt: u64,
    openai_cached: u64,
    openai_completion: u64,
    gemini_prompt: u64,
    gemini_cached: u64,
    gemini_output: u64,
    model: Option<String>,
}

impl SseUsageAccumulator {
    pub fn new(provider: KvProvider) -> Self {
        Self {
            provider,
            partial_line: Vec::new(),
            line_cap: 64 * 1024,
            anth_fresh: 0,
            anth_cache_read: 0,
            anth_cache_write: 0,
            anth_output: 0,
            openai_prompt: 0,
            openai_cached: 0,
            openai_completion: 0,
            gemini_prompt: 0,
            gemini_cached: 0,
            gemini_output: 0,
            model: None,
        }
    }

    pub fn push_chunk(&mut self, chunk: &[u8]) {
        for &b in chunk {
            if b == b'\n' {
                if !self.partial_line.is_empty() {
                    let line = String::from_utf8_lossy(&self.partial_line).into_owned();
                    self.ingest_line(line.trim());
                    self.partial_line.clear();
                }
            } else if self.partial_line.len() < self.line_cap {
                self.partial_line.push(b);
            }
        }
    }

    pub fn finish(mut self) -> Option<ExtractedUsage> {
        if !self.partial_line.is_empty() {
            let line = String::from_utf8_lossy(&self.partial_line).into_owned();
            self.ingest_line(line.trim());
            self.partial_line.clear();
        }
        let usage = match self.provider {
            KvProvider::Anthropic => ExtractedUsage {
                input_tokens: normalize_anthropic_input(
                    self.anth_fresh, self.anth_cache_read, self.anth_cache_write,
                ),
                cached_tokens: self.anth_cache_read,
                output_tokens: self.anth_output,
                model: self.model,
            },
            KvProvider::OpenAi => ExtractedUsage {
                input_tokens: self.openai_prompt,
                cached_tokens: self.openai_cached,
                output_tokens: self.openai_completion,
                model: self.model,
            },
            KvProvider::Gemini => ExtractedUsage {
                input_tokens: self.gemini_prompt,
                cached_tokens: self.gemini_cached,
                output_tokens: self.gemini_output,
                model: self.model,
            },
        };
        usage.has_any().then_some(usage)
    }

    fn ingest_line(&mut self, line: &str) {
        let Some(data) = line.strip_prefix("data:") else { return };
        let payload = data.trim();
        if payload.is_empty() || payload == "[DONE]" {
            return;
        }
        if let Ok(val) = serde_json::from_str::<Value>(payload) {
            self.ingest_json(&val);
        }
    }

    fn ingest_json(&mut self, val: &Value) {
        if self.model.is_none() {
            self.model = extract_model(val);
        }
        match self.provider {
            KvProvider::Anthropic => {
                if let Some(msg) = val.get("message") {
                    if self.model.is_none() {
                        self.model = extract_model(msg);
                    }
                    if let Some(u) = msg.get("usage") {
                        self.merge_anthropic_usage(u);
                    }
                }
                if let Some(u) = val.get("usage") {
                    self.merge_anthropic_usage(u);
                }
            }
            KvProvider::OpenAi => {
                if let Some(u) = val.get("usage") {
                    self.openai_prompt = self.openai_prompt.max(u64_at(u, "prompt_tokens").max(u64_at(u, "input_tokens")));
                    self.openai_completion = self.openai_completion.max(u64_at(u, "completion_tokens").max(u64_at(u, "output_tokens")));
                    let cached = u.get("prompt_tokens_details")
                        .and_then(|d| d.get("cached_tokens"))
                        .or_else(|| u.get("input_tokens_details").and_then(|d| d.get("cached_tokens")))
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    self.openai_cached = self.openai_cached.max(cached);
                }
            }
            KvProvider::Gemini => {
                if let Some(u) = val.get("usageMetadata") {
                    self.gemini_prompt = self.gemini_prompt.max(u64_at(u, "promptTokenCount"));
                    self.gemini_cached = self.gemini_cached.max(u64_at(u, "cachedContentTokenCount"));
                    self.gemini_output = self.gemini_output.max(u64_at(u, "candidatesTokenCount"));
                }
            }
        }
    }

    fn merge_anthropic_usage(&mut self, u: &Value) {
        self.anth_fresh = self.anth_fresh.max(u64_at(u, "input_tokens"));
        self.anth_cache_read = self.anth_cache_read.max(u64_at(u, "cache_read_input_tokens"));
        self.anth_cache_write = self.anth_cache_write.max(u64_at(u, "cache_creation_input_tokens"));
        self.anth_output = self.anth_output.max(u64_at(u, "output_tokens"));
    }
}

/// Extract usage counters from a non-streaming JSON provider response.
pub(crate) fn extract_usage_from_json(provider: KvProvider, body: &[u8]) -> Option<ExtractedUsage> {
    let val: Value = serde_json::from_slice(body).ok()?;
    let mut acc = SseUsageAccumulator::new(provider);
    acc.ingest_json(&val);
    acc.finish()
}

/// Compute a secret-safe credential fingerprint from request headers.
pub(crate) fn extract_cred_fingerprint(headers: &[(String, String)]) -> Option<String> {
    headers.iter().find_map(|(k, v)| {
        matches!(k.to_ascii_lowercase().as_str(), "authorization" | "x-api-key" | "x-goog-api-key")
            .then(|| credential_fingerprint(v))
    })
}

/// Run the fail-open transformation pipeline over a JSON generation request body.
pub(crate) fn transform_request_body(
    raw_body: &[u8],
    meta: &TransformRequestMeta,
    config: &WireProxyConfig,
    engine: &ContextEngine,
    state: &TransformState,
) -> TransformOutcome {
    let passthrough = |session_id: String| TransformOutcome {
        body: raw_body.to_vec(),
        transformed: false,
        free_ride_compacted: false,
        images_rescaled: 0,
        session_id,
        model: None,
        sys_fp: None,
        message_count: None,
    };
    if raw_body.is_empty() || !is_generation_endpoint(meta.provider, &meta.path) {
        return passthrough(resolve_session_id(meta, config, None, None));
    }
    let Ok(mut body_json) = serde_json::from_slice::<Value>(raw_body) else {
        return passthrough(resolve_session_id(meta, config, None, None));
    };
    if !body_json.is_object() {
        return passthrough(resolve_session_id(meta, config, None, None));
    }

    let model = extract_model(&body_json);
    let initial_sys_fp = extract_system_fingerprint(meta.provider, &body_json);
    let session_id = resolve_session_id(meta, config, model.as_deref(), initial_sys_fp.as_deref());
    let is_chat = matches!(meta.provider, KvProvider::Anthropic | KvProvider::OpenAi);

    let mut transformed = false;
    let mut free_ride_compacted = false;
    let mut images_rescaled = 0u64;

    if config.enable_swarm_coalescing {
        let swarm_id = meta.swarm_id_header.as_deref().or(config.swarm_id.as_deref());
        if let Some(sid) = swarm_id.filter(|s| !s.trim().is_empty()) {
            transformed |= apply_swarm_coalescing_to_wire_json(meta.provider, &mut body_json, sid).is_some();
        }
    }
    if config.enable_reasoning_drop && is_chat {
        if let Some(msgs) = body_json.get_mut("messages").and_then(Value::as_array_mut) {
            transformed |= apply_closed_round_drops(msgs) > 0;
        }
    }
    if config.enable_free_ride && is_chat {
        if let Some(msgs) = body_json.get_mut("messages").and_then(Value::as_array_mut) {
            let fr_cfg = FreeRideConfig { provider: meta.provider.as_str().to_string(), ..Default::default() };
            if let Some(summary) = compact_json_messages_if_cold(
                global_ttl_clock(), &session_id, meta.provider.as_str(), msgs, Some(engine.ccr()), now_epoch_ms(), &fr_cfg,
            ) {
                if summary.reasoning_dropped > 0 || summary.tool_results_masked > 0 {
                    free_ride_compacted = true;
                    transformed = true;
                }
            }
        }
    }
    if config.enable_image_rescale && is_chat {
        if let Some(msgs) = body_json.get_mut("messages").and_then(Value::as_array_mut) {
            let count = rescale_json_images(meta.provider, msgs, engine);
            images_rescaled += count;
            transformed |= count > 0;
        }
    }
    if config.enable_output_steering && is_chat {
        transformed |= apply_wire_output_steering(meta.provider, &mut body_json);
    }
    if config.enable_view_latch && is_chat {
        let mut latches = state.latches.lock();
        let latch = latches.entry(session_id.clone()).or_default();
        if free_ride_compacted {
            reset_view_latches(latch);
        } else if let Some(msgs) = body_json.get("messages").and_then(Value::as_array) {
            let projected = project_fold_messages(msgs);
            let ref_map: BTreeMap<String, String> = projected.iter().map(|m| (m.id.clone(), m.id.clone())).collect();
            let digest = view_latch_config_digest(config.enable_free_ride, true, 16_384);
            let _ = apply_view_latch(&projected, &projected, &ref_map, latch, &digest);
        }
    }

    let message_count = body_json.get("messages").or_else(|| body_json.get("contents")).and_then(Value::as_array).map(Vec::len);
    let sys_fp = extract_system_fingerprint(meta.provider, &body_json);
    let out_bytes = if transformed { serde_json::to_vec(&body_json).unwrap_or_else(|_| raw_body.to_vec()) } else { raw_body.to_vec() };

    TransformOutcome {
        body: out_bytes, transformed, free_ride_compacted, images_rescaled,
        session_id, model, sys_fp, message_count,
    }
}

/// Record extracted usage counters into the Grand Ledger (`cache_ledger_lines`).
pub(crate) fn record_usage_sample(
    engine: &ContextEngine,
    provider: KvProvider,
    outcome: &TransformOutcome,
    cred_fp: Option<String>,
    usage: &ExtractedUsage,
) -> bool {
    let sample = CacheSample {
        at_ms: now_epoch_ms(),
        input_tokens: usage.input_tokens,
        cached_tokens: usage.cached_tokens,
        output_tokens: usage.output_tokens,
    };
    let ttl_ms = (CacheEconomics::for_provider(provider.as_str()).ttl_secs.max(0.0) * 1000.0) as i64;
    let meta = SampleMeta {
        model: usage.model.clone().or_else(|| outcome.model.clone()),
        provider: Some(provider.as_str().to_string()),
        cred_fp,
        effort_fp: None,
        sys_fp: outcome.sys_fp.clone(),
        canon_sys_fp: outcome.sys_fp.clone(),
        body_digest: None,
        divergence_offset: None,
        divergence_class: None,
        message_count: outcome.message_count,
        idle_ms: None,
        provider_ttl_ms: ttl_ms,
    };
    engine.cache_ledger().record_sample(&outcome.session_id, &sample, &meta).is_ok()
}

fn is_generation_endpoint(provider: KvProvider, path: &str) -> bool {
    let clean = path.split('?').next().unwrap_or(path);
    match provider {
        KvProvider::Anthropic => clean.ends_with("/messages") || clean == "/v1/messages",
        KvProvider::OpenAi => clean.ends_with("/chat/completions") || clean.ends_with("/responses"),
        KvProvider::Gemini => clean.contains(":generateContent") || clean.contains(":streamGenerateContent"),
    }
}

fn resolve_session_id(meta: &TransformRequestMeta, config: &WireProxyConfig, model: Option<&str>, sys_fp: Option<&str>) -> String {
    if let Some(h) = meta.session_id_header.as_deref().filter(|s| !s.trim().is_empty()) {
        return h.trim().to_string();
    }
    if let Some(cfg_id) = config.session_id.as_deref().filter(|s| !s.trim().is_empty()) {
        return cfg_id.trim().to_string();
    }
    let key = format!("{}:{}:{}", meta.provider.as_str(), model.unwrap_or("unknown"), sys_fp.unwrap_or("nosys"));
    format!("proxy-{}", &text_fingerprint(&key)[7..])
}

fn extract_model(val: &Value) -> Option<String> {
    val.get("model").and_then(Value::as_str).map(str::to_string)
}

fn extract_system_fingerprint(provider: KvProvider, body: &Value) -> Option<String> {
    let raw = match provider {
        KvProvider::Anthropic => body.get("system").map(Value::to_string),
        KvProvider::OpenAi => body.get("messages").and_then(Value::as_array).map(|msgs| {
            msgs.iter()
                .filter(|m| matches!(m.get("role").and_then(Value::as_str), Some("system" | "developer")))
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n")
        }),
        KvProvider::Gemini => body.get("systemInstruction").map(Value::to_string),
    }?;
    (!raw.is_empty()).then(|| text_fingerprint(&raw))
}

fn apply_closed_round_drops(messages: &mut [Value]) -> usize {
    let mut views = Vec::new();
    for (mi, msg) in messages.iter().enumerate() {
        let role = msg.get("role").and_then(Value::as_str).unwrap_or("");
        if let Some(blocks) = msg.get("content").and_then(Value::as_array) {
            for (bi, block) in blocks.iter().enumerate() {
                let btype = block.get("type").and_then(Value::as_str).unwrap_or("");
                let tool_call_id = block.get("id").or_else(|| block.get("tool_use_id")).and_then(Value::as_str).map(str::to_string);
                let text_len = block.get("thinking").or_else(|| block.get("text")).and_then(Value::as_str).map_or(0, str::len);
                views.push(ReasoningMessageView {
                    id: format!("{mi}:{bi}"), role: role.to_string(),
                    is_reasoning: matches!(btype, "thinking" | "redacted_thinking"),
                    is_tool_call: btype == "tool_use", is_tool_result: btype == "tool_result",
                    tool_call_id, text_len,
                });
            }
        }
    }
    let drop_ids: BTreeSet<String> = plan_closed_round_reasoning_drops(&views, &ReasoningDropConfig::default());
    if drop_ids.is_empty() {
        return 0;
    }
    let mut dropped = 0usize;
    for (mi, msg) in messages.iter_mut().enumerate() {
        if let Some(blocks) = msg.get_mut("content").and_then(Value::as_array_mut) {
            let mut bi = 0usize;
            blocks.retain(|_| {
                let keep = !drop_ids.contains(&format!("{mi}:{bi}"));
                bi += 1;
                if !keep { dropped += 1; }
                keep
            });
        }
    }
    dropped
}

fn rescale_json_images(provider: KvProvider, messages: &mut [Value], engine: &ContextEngine) -> u64 {
    let mut rescaled = 0u64;
    for msg in messages.iter_mut() {
        let Some(blocks) = msg.get_mut("content").and_then(Value::as_array_mut) else { continue };
        for block in blocks.iter_mut() {
            let btype = block.get("type").and_then(Value::as_str).unwrap_or("");
            if provider == KvProvider::Anthropic && btype == "image" {
                let Some(src) = block.get_mut("source").and_then(Value::as_object_mut) else { continue };
                if src.get("type").and_then(Value::as_str) != Some("base64") { continue; }
                let mime = src.get("media_type").and_then(Value::as_str).unwrap_or("").to_string();
                let data = src.get("data").and_then(Value::as_str).unwrap_or("").to_string();
                if let Some(res) = rescale_image_deterministic(&mime, &data, DEFAULT_IMAGE_MAX_DIM, Some(engine.ccr()), false) {
                    src.insert("media_type".to_string(), Value::String(res.mime));
                    src.insert("data".to_string(), Value::String(res.base64));
                    rescaled += 1;
                }
            } else if provider == KvProvider::OpenAi && btype == "image_url" {
                let Some(img) = block.get_mut("image_url").and_then(Value::as_object_mut) else { continue };
                let Some(url) = img.get("url").and_then(Value::as_str) else { continue };
                let Some((mime, b64)) = url.strip_prefix("data:").and_then(|r| r.split_once(";base64,")) else { continue };
                if let Some(res) = rescale_image_deterministic(mime, b64, DEFAULT_IMAGE_MAX_DIM, Some(engine.ccr()), false) {
                    img.insert("url".to_string(), Value::String(format!("data:{};base64,{}", res.mime, res.base64)));
                    rescaled += 1;
                }
            }
        }
    }
    rescaled
}

fn apply_wire_output_steering(provider: KvProvider, body: &mut Value) -> bool {
    let Some(msgs) = body.get("messages").and_then(Value::as_array) else { return false };
    let structural: Vec<StructuralMessage> = msgs.iter().map(to_structural_message).collect();
    let decision = decide_output_steering(&structural, &OutputSteeringConfig::default());
    let Some(block) = render_steering_block(decision.verbosity_level, DEFAULT_STEERING_SENTINEL) else { return false };
    match provider {
        KvProvider::Anthropic => match body.get_mut("system") {
            Some(Value::String(sys)) => {
                let (updated, changed) = apply_steering_to_prompt(sys, &block, DEFAULT_STEERING_SENTINEL);
                if changed { *sys = updated; }
                changed
            }
            Some(Value::Array(arr)) => {
                let already = arr.iter().any(|b| b.get("text").and_then(Value::as_str).is_some_and(|t| t.contains(DEFAULT_STEERING_SENTINEL)));
                if already { return false; }
                arr.push(json!({ "type": "text", "text": block }));
                true
            }
            None => {
                body["system"] = Value::String(block);
                true
            }
            _ => false,
        },
        KvProvider::OpenAi => {
            let Some(msgs_mut) = body.get_mut("messages").and_then(Value::as_array_mut) else { return false };
            if let Some(sys) = msgs_mut.iter_mut().find(|m| m.get("role").and_then(Value::as_str) == Some("system")) {
                if let Some(text) = sys.get("content").and_then(Value::as_str) {
                    let (updated, changed) = apply_steering_to_prompt(text, &block, DEFAULT_STEERING_SENTINEL);
                    if changed { sys["content"] = Value::String(updated); }
                    return changed;
                }
                return false;
            }
            msgs_mut.insert(0, json!({ "role": "system", "content": block }));
            true
        }
        KvProvider::Gemini => false,
    }
}

fn to_structural_message(msg: &Value) -> StructuralMessage {
    let role = msg.get("role").and_then(Value::as_str).unwrap_or("").to_string();
    if let Some(s) = msg.get("content").and_then(Value::as_str) {
        return StructuralMessage { role, text: Some(s.to_string()), blocks: Vec::new() };
    }
    let mut blocks = Vec::new();
    if let Some(arr) = msg.get("content").and_then(Value::as_array) {
        for item in arr {
            match item.get("type").and_then(Value::as_str).unwrap_or("") {
                "text" => blocks.push(StructuralBlock::Text),
                "image" | "image_url" => blocks.push(StructuralBlock::Image),
                "document" => blocks.push(StructuralBlock::Document),
                "tool_result" => blocks.push(StructuralBlock::ToolResult {
                    is_error: item.get("is_error").and_then(Value::as_bool).unwrap_or(false),
                }),
                _ => {}
            }
        }
    }
    StructuralMessage { role, text: None, blocks }
}

fn project_fold_messages(msgs: &[Value]) -> Vec<FoldMessage> {
    msgs.iter()
        .enumerate()
        .map(|(i, m)| FoldMessage {
            id: format!("w{i:05}"),
            role: match m.get("role").and_then(Value::as_str).unwrap_or("user") {
                "system" => FoldRole::System,
                "assistant" => FoldRole::Assistant,
                "tool" => FoldRole::Tool,
                _ => FoldRole::User,
            },
            content_type: FoldContentType::Text,
            text: m.get("content").map(Value::to_string).unwrap_or_default(),
            tool_name: None,
            tool_call_id: None,
        })
        .collect()
}

fn u64_at(val: &Value, key: &str) -> u64 {
    val.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn now_epoch_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
