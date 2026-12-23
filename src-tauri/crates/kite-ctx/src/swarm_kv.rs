//! Canonical byte-identical Swarm KV-Prefix Coalescing compiler & ledger.
//!
//! Normalizes shared swarm context (instructions, repository capsule, active ODD excerpt,
//! and tool schemas) into deterministic pre-breakpoint bytes so workers `2..N` reuse the
//! provider KV cache primed by worker `1`. Per-worker metadata, assignments, and any
//! volatile tokens discovered inside shared sections are relocated strictly after the
//! cache breakpoint so zero information is lost and the prefix digest stays byte-identical.

use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::kv_aligner::scan_volatile_tokens;
use crate::shared_ctx::canonical_json_string;
use crate::tokens::estimate_tokens;

const VOLATILE_PLACEHOLDER: &str = "<volatile_relocated>";
const AMBIENT_PEER_RADAR_HEADER: &str = "## Active Peer Radar (KiteSpace Level 0)";
const AMBIENT_PEER_RADAR_PREFIX: &str = "## active peer radar";

/// Provider serialization target for KV-cache breakpoint placement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KvProvider {
    Anthropic,
    OpenAi,
    Gemini,
}

impl KvProvider {
    /// Parse a provider identifier string, defaulting to [`KvProvider::Anthropic`].
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "openai" | "codex" => Self::OpenAi,
            "gemini" | "google" | "antigravity" => Self::Gemini,
            _ => Self::Anthropic,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Anthropic => "anthropic",
            Self::OpenAi => "openai",
            Self::Gemini => "gemini",
        }
    }
}

/// Shared swarm context placed before the provider KV-cache breakpoint.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwarmPrefixSpec {
    pub swarm_id: String,
    pub provider: KvProvider,
    pub base_instructions: String,
    pub repo_capsule: String,
    pub active_odd_excerpt: String,
    #[serde(default)]
    pub shared_tool_schemas: Vec<Value>,
}

/// Per-worker suffix placed strictly after the provider KV-cache breakpoint.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerTailSpec {
    pub worker_id: String,
    pub role: String,
    pub assignment: String,
    #[serde(default)]
    pub extra_metadata: BTreeMap<String, String>,
    /// Optional dynamic KiteSpace Level 0 Ambient Peer Radar block, always
    /// emitted strictly after the provider KV-cache breakpoint.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ambient_peer_radar: Option<String>,
}

impl WorkerTailSpec {
    /// Attach a KiteSpace Level 0 Ambient Peer Radar block to the post-breakpoint tail.
    pub fn with_ambient_peer_radar(mut self, radar: impl Into<String>) -> Self {
        let trimmed = radar.into();
        let trimmed = trimmed.trim();
        self.ambient_peer_radar = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
        self
    }
}

/// Compiled provider payload with deterministic pre-breakpoint prefix digest.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompiledSwarmPrefix {
    pub swarm_id: String,
    pub provider: KvProvider,
    pub prefix_blake3: String,
    pub prompt_cache_key: String,
    pub shared_prefix_text: String,
    pub shared_prefix_bytes: Vec<u8>,
    pub worker_tail_text: String,
    pub provider_payload: Value,
    pub shared_prefix_tokens: usize,
    pub worker_tail_tokens: usize,
    pub relocated_volatiles: Vec<String>,
    pub estimated_turn1_hit_pct: f64,
}

/// Aggregated Turn-1 KV-cache reuse telemetry for one swarm prefix cohort.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SwarmPrefixRecord {
    pub swarm_id: String,
    pub prefix_blake3: String,
    pub shared_prefix_tokens: usize,
    pub workers_registered: Vec<String>,
    pub turn1_hits: u64,
    pub turn1_misses: u64,
    pub avg_turn1_hit_pct: f64,
}

/// Outcome returned when registering a compiled worker with [`SwarmPrefixLedger`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SwarmWorkerRegistration {
    pub is_cache_warm: bool,
    pub prefix_matched: bool,
    pub estimated_cached_tokens: usize,
    pub estimated_fresh_tokens: usize,
}

/// Thread-safe in-memory ledger tracking swarm prefix warm-up and Turn-1 hit counts.
#[derive(Default)]
pub struct SwarmPrefixLedger {
    records: Mutex<HashMap<String, SwarmPrefixRecord>>,
}

impl SwarmPrefixLedger {
    pub fn new() -> Self {
        Self::default()
    }

    /// Record a worker launch for `compiled.swarm_id`.
    ///
    /// The first worker warms the provider cache; workers `2..N` with an identical
    /// `prefix_blake3` are counted as Turn-1 KV cache hits.
    pub fn register_worker(
        &self,
        compiled: &CompiledSwarmPrefix,
        worker_id: &str,
    ) -> SwarmWorkerRegistration {
        let total_tokens = compiled.shared_prefix_tokens + compiled.worker_tail_tokens;
        let mut guard = self.records.lock();
        if let Some(record) = guard.get_mut(&compiled.swarm_id) {
            let prefix_matched = record.prefix_blake3 == compiled.prefix_blake3;
            if !record.workers_registered.iter().any(|id| id == worker_id) {
                record.workers_registered.push(worker_id.to_string());
            }
            let sample_hit_pct = if prefix_matched {
                record.turn1_hits += 1;
                compiled.estimated_turn1_hit_pct
            } else {
                record.turn1_misses += 1;
                0.0
            };
            let eval_count = (record.turn1_hits + record.turn1_misses) as f64;
            record.avg_turn1_hit_pct =
                ((record.avg_turn1_hit_pct * (eval_count - 1.0)) + sample_hit_pct) / eval_count;
            let (estimated_cached_tokens, estimated_fresh_tokens) = if prefix_matched {
                (compiled.shared_prefix_tokens, compiled.worker_tail_tokens)
            } else {
                (0, total_tokens)
            };
            return SwarmWorkerRegistration {
                is_cache_warm: true,
                prefix_matched,
                estimated_cached_tokens,
                estimated_fresh_tokens,
            };
        }
        guard.insert(
            compiled.swarm_id.clone(),
            SwarmPrefixRecord {
                swarm_id: compiled.swarm_id.clone(),
                prefix_blake3: compiled.prefix_blake3.clone(),
                shared_prefix_tokens: compiled.shared_prefix_tokens,
                workers_registered: vec![worker_id.to_string()],
                turn1_hits: 0,
                turn1_misses: 0,
                avg_turn1_hit_pct: 0.0,
            },
        );
        SwarmWorkerRegistration {
            is_cache_warm: false,
            prefix_matched: false,
            estimated_cached_tokens: 0,
            estimated_fresh_tokens: total_tokens,
        }
    }

    pub fn snapshot(&self, swarm_id: &str) -> Option<SwarmPrefixRecord> {
        self.records.lock().get(swarm_id).cloned()
    }

    pub fn all_records(&self) -> Vec<SwarmPrefixRecord> {
        self.records.lock().values().cloned().collect()
    }

    pub fn clear(&self) {
        self.records.lock().clear();
    }
}

/// Shared process-wide [`SwarmPrefixLedger`] instance.
pub fn global_swarm_prefix_ledger() -> &'static SwarmPrefixLedger {
    static LEDGER: OnceLock<SwarmPrefixLedger> = OnceLock::new();
    LEDGER.get_or_init(SwarmPrefixLedger::new)
}

/// Compile a worker's provider-ready payload with a canonical, volatile-free shared prefix.
pub fn compile_swarm_worker_prefix(
    spec: &SwarmPrefixSpec,
    worker: &WorkerTailSpec,
) -> CompiledSwarmPrefix {
    let mut relocated_volatiles = Vec::new();
    let mut relocated_radar = Vec::new();
    let sections = [
        sanitize_shared_section(
            &spec.base_instructions,
            &mut relocated_volatiles,
            &mut relocated_radar,
        ),
        sanitize_shared_section(
            &spec.repo_capsule,
            &mut relocated_volatiles,
            &mut relocated_radar,
        ),
        sanitize_shared_section(
            &spec.active_odd_excerpt,
            &mut relocated_volatiles,
            &mut relocated_radar,
        ),
    ];

    let shared_prefix_text = sections
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");

    let canonical_tools = canonicalize_tool_schemas(&spec.shared_tool_schemas);
    let pre_breakpoint_fragment =
        build_pre_breakpoint_fragment(spec.provider, &shared_prefix_text, &canonical_tools);
    let shared_prefix_bytes = canonical_json_string(&pre_breakpoint_fragment).into_bytes();
    let prefix_blake3 = blake3::hash(&shared_prefix_bytes).to_hex().to_string();
    let prompt_cache_key = format!("kite-swarm-{}-{}", spec.swarm_id, &prefix_blake3[..16]);

    let worker_tail_text =
        build_worker_tail_text(worker, &relocated_volatiles, &relocated_radar);

    let provider_payload = match spec.provider {
        KvProvider::Anthropic => json!({
            "system": [{ "type": "text", "text": shared_prefix_text, "cache_control": { "type": "ephemeral" } }],
            "tools": canonical_tools,
            "messages": [{ "role": "user", "content": worker_tail_text }]
        }),
        KvProvider::OpenAi => json!({
            "prompt_cache_key": prompt_cache_key,
            "tools": canonical_tools,
            "messages": [
                { "role": "system", "content": shared_prefix_text },
                { "role": "user", "content": worker_tail_text }
            ]
        }),
        KvProvider::Gemini => {
            if canonical_tools.is_empty() {
                json!({
                    "systemInstruction": { "parts": [{ "text": shared_prefix_text }] },
                    "contents": [{ "role": "user", "parts": [{ "text": worker_tail_text }] }]
                })
            } else {
                json!({
                    "systemInstruction": { "parts": [{ "text": shared_prefix_text }] },
                    "tools": canonical_tools,
                    "contents": [{ "role": "user", "parts": [{ "text": worker_tail_text }] }]
                })
            }
        }
    };

    let shared_tools_tokens: usize = canonical_tools
        .iter()
        .map(|t| estimate_tokens(&canonical_json_string(t)))
        .sum();
    let shared_prefix_tokens = estimate_tokens(&shared_prefix_text) + shared_tools_tokens;
    let worker_tail_tokens = estimate_tokens(&worker_tail_text);
    let total_tokens = shared_prefix_tokens + worker_tail_tokens;
    let estimated_turn1_hit_pct = if total_tokens == 0 {
        0.0
    } else {
        (shared_prefix_tokens as f64 / total_tokens as f64) * 100.0
    };

    CompiledSwarmPrefix {
        swarm_id: spec.swarm_id.clone(),
        provider: spec.provider,
        prefix_blake3,
        prompt_cache_key,
        shared_prefix_text,
        shared_prefix_bytes,
        worker_tail_text,
        provider_payload,
        shared_prefix_tokens,
        worker_tail_tokens,
        relocated_volatiles,
        estimated_turn1_hit_pct,
    }
}

/// Canonicalize tool ordering and inject provider cache breakpoints into a wire JSON body.
///
/// Returns the BLAKE3 hex digest of the canonical pre-breakpoint fragment when `body`
/// is a JSON object.
pub fn apply_swarm_coalescing_to_wire_json(
    provider: KvProvider,
    body: &mut Value,
    swarm_id: &str,
) -> Option<String> {
    let obj = body.as_object_mut()?;

    if let Some(tools_val) = obj.get_mut("tools") {
        if let Some(tools_arr) = tools_val.as_array() {
            *tools_val = Value::Array(canonicalize_tool_schemas(tools_arr));
        }
    }

    let digest_fragment = match provider {
        KvProvider::Anthropic => {
            if let Some(system_val) = obj.get_mut("system") {
                match system_val {
                    Value::String(text) if !text.is_empty() => {
                        let normalized = normalize_line_endings(text);
                        *system_val = json!([{
                            "type": "text",
                            "text": normalized,
                            "cache_control": { "type": "ephemeral" }
                        }]);
                    }
                    Value::Array(blocks) if !blocks.is_empty() => {
                        let has_cache_control = blocks
                            .iter()
                            .any(|b| b.as_object().is_some_and(|m| m.contains_key("cache_control")));
                        if !has_cache_control {
                            if let Some(last_obj) =
                                blocks.last_mut().and_then(|b| b.as_object_mut())
                            {
                                last_obj.insert(
                                    "cache_control".to_string(),
                                    json!({ "type": "ephemeral" }),
                                );
                            }
                        }
                    }
                    _ => {}
                }
            }
            json!({
                "system": obj.get("system").cloned().unwrap_or(Value::Null),
                "tools": obj.get("tools").cloned().unwrap_or_else(|| Value::Array(Vec::new()))
            })
        }
        KvProvider::OpenAi => {
            let system_messages: Vec<Value> = obj
                .get("messages")
                .and_then(|v| v.as_array())
                .map(|msgs| {
                    msgs.iter()
                        .filter(|m| {
                            m.get("role")
                                .and_then(|r| r.as_str())
                                .is_some_and(|r| matches!(r, "system" | "developer"))
                        })
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();

            let fragment = json!({
                "system_messages": system_messages,
                "tools": obj.get("tools").cloned().unwrap_or_else(|| Value::Array(Vec::new()))
            });
            let digest = blake3::hash(canonical_json_string(&fragment).as_bytes())
                .to_hex()
                .to_string();
            let needs_key = obj
                .get("prompt_cache_key")
                .and_then(|v| v.as_str())
                .map_or(true, |s| s.trim().is_empty());
            if needs_key {
                obj.insert(
                    "prompt_cache_key".to_string(),
                    Value::String(format!("kite-swarm-{swarm_id}-{}", &digest[..16])),
                );
            }
            fragment
        }
        KvProvider::Gemini => json!({
            "systemInstruction": obj.get("systemInstruction").cloned().unwrap_or(Value::Null),
            "tools": obj.get("tools").cloned().unwrap_or_else(|| Value::Array(Vec::new()))
        }),
    };

    let bytes = canonical_json_string(&digest_fragment).into_bytes();
    Some(blake3::hash(&bytes).to_hex().to_string())
}

fn normalize_line_endings(input: &str) -> String {
    input
        .replace("\r\n", "\n")
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n")
        .trim_end()
        .to_string()
}

fn sanitize_shared_section(
    raw: &str,
    relocated: &mut Vec<String>,
    relocated_radar: &mut Vec<String>,
) -> String {
    let normalized = normalize_line_endings(raw);
    if normalized.is_empty() {
        return String::new();
    }

    let normalized = strip_ambient_peer_radar_sections(&normalized, relocated_radar);
    if normalized.is_empty() {
        return String::new();
    }

    let findings = scan_volatile_tokens(&normalized);
    if findings.is_empty() {
        return normalized;
    }

    let mut out = String::with_capacity(normalized.len());
    let mut cursor = 0usize;
    for finding in findings {
        // Guard against overlapping regex spans returned by distinct volatile matchers.
        if finding.start < cursor || finding.end > normalized.len() {
            continue;
        }
        out.push_str(&normalized[cursor..finding.start]);
        out.push_str(VOLATILE_PLACEHOLDER);
        relocated.push(finding.matched);
        cursor = finding.end;
    }
    out.push_str(&normalized[cursor..]);
    out
}

/// Remove any `## Active Peer Radar` (KiteSpace Level 0) sections from shared
/// pre-breakpoint text and collect their bodies for relocation after the cache breakpoint.
fn strip_ambient_peer_radar_sections(normalized: &str, relocated_radar: &mut Vec<String>) -> String {
    let mut kept_lines = Vec::new();
    let mut current_radar: Option<Vec<&str>> = None;

    for line in normalized.lines() {
        let trimmed = line.trim_start();
        if let Some(radar_lines) = current_radar.as_mut() {
            if is_top_or_section_heading(trimmed) {
                flush_radar_section(current_radar.take(), relocated_radar);
                kept_lines.push(line);
            } else {
                radar_lines.push(line);
            }
            continue;
        }
        if trimmed
            .to_ascii_lowercase()
            .starts_with(AMBIENT_PEER_RADAR_PREFIX)
        {
            current_radar = Some(Vec::new());
            continue;
        }
        kept_lines.push(line);
    }
    flush_radar_section(current_radar, relocated_radar);

    kept_lines.join("\n").trim_end().to_string()
}

fn is_top_or_section_heading(trimmed: &str) -> bool {
    trimmed.starts_with("# ") || trimmed.starts_with("## ")
}

fn flush_radar_section(section: Option<Vec<&str>>, relocated_radar: &mut Vec<String>) {
    if let Some(lines) = section {
        let body = lines.join("\n").trim().to_string();
        if !body.is_empty() {
            relocated_radar.push(body);
        }
    }
}

fn canonicalize_tool_schemas(tools: &[Value]) -> Vec<Value> {
    let mut keyed: Vec<(String, String, Value)> = tools
        .iter()
        .map(|tool| {
            let name = extract_tool_name(tool).to_string();
            let canonical_str = canonical_json_string(tool);
            let canonical_val =
                serde_json::from_str::<Value>(&canonical_str).unwrap_or_else(|_| tool.clone());
            (name, canonical_str, canonical_val)
        })
        .collect();

    keyed.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    keyed.into_iter().map(|(_, _, val)| val).collect()
}

fn extract_tool_name(tool: &Value) -> &str {
    tool.get("name")
        .and_then(|v| v.as_str())
        .or_else(|| {
            tool.get("function")
                .and_then(|f| f.get("name"))
                .and_then(|v| v.as_str())
        })
        .unwrap_or("")
}

fn build_pre_breakpoint_fragment(
    provider: KvProvider,
    shared_prefix_text: &str,
    canonical_tools: &[Value],
) -> Value {
    match provider {
        KvProvider::Anthropic => json!({
            "system": [{ "type": "text", "text": shared_prefix_text, "cache_control": { "type": "ephemeral" } }],
            "tools": canonical_tools
        }),
        KvProvider::OpenAi => json!({
            "messages": [{ "role": "system", "content": shared_prefix_text }],
            "tools": canonical_tools
        }),
        KvProvider::Gemini => json!({
            "systemInstruction": { "parts": [{ "text": shared_prefix_text }] }
        }),
    }
}

fn build_worker_tail_text(
    worker: &WorkerTailSpec,
    relocated_volatiles: &[String],
    relocated_radar: &[String],
) -> String {
    let mut lines = Vec::new();
    lines.push(format!("Worker: {} ({})", worker.worker_id, worker.role));

    if !worker.extra_metadata.is_empty() {
        lines.push("Metadata:".to_string());
        for (k, v) in &worker.extra_metadata {
            lines.push(format!("- {k}: {v}"));
        }
    }

    lines.push(String::new());
    lines.push(worker.assignment.trim().to_string());

    let mut radar_blocks = Vec::new();
    if let Some(radar) = worker
        .ambient_peer_radar
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        radar_blocks.push(radar);
    }
    for relocated in relocated_radar {
        let trimmed = relocated.trim();
        if !trimmed.is_empty() {
            radar_blocks.push(trimmed);
        }
    }
    if !radar_blocks.is_empty() {
        lines.push(String::new());
        lines.push(AMBIENT_PEER_RADAR_HEADER.to_string());
        lines.push(radar_blocks.join("\n\n"));
    }

    if !relocated_volatiles.is_empty() {
        lines.push(String::new());
        lines.push("Relocated volatile context:".to_string());
        for (idx, val) in relocated_volatiles.iter().enumerate() {
            lines.push(format!("- #{}: {val}", idx + 1));
        }
    }

    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn realistic_shared_spec(provider: KvProvider, tools: Vec<Value>) -> SwarmPrefixSpec {
        let base_instructions =
            "You are a disciplined backend engineer working inside a shared swarm workspace. \
             Preserve strict API boundaries, zero ad-hoc fallbacks, and clean error handling.\n"
                .repeat(24);
        let repo_capsule =
            "Module map: src-tauri/crates/kite-ctx/src/{kv_aligner,shared_ctx,tokens,swarm_kv}.rs. \
             All JSON payloads serialize deterministically with sorted keys and LF endings.\n"
                .repeat(20);
        let active_odd_excerpt =
            "ODD S1: Canonicalize shared swarm prefix bytes across workers 1..N with cache \
             breakpoint immediately before per-worker assignment tails.\n"
                .repeat(12);
        SwarmPrefixSpec {
            swarm_id: "swarm-alpha".to_string(),
            provider,
            base_instructions,
            repo_capsule,
            active_odd_excerpt,
            shared_tool_schemas: tools,
        }
    }

    fn shuffled_tools(seed: usize) -> Vec<Value> {
        let t_read = json!({
            "name": "read_file",
            "description": "Read a workspace file slice",
            "input_schema": { "type": "object", "properties": { "path": { "type": "string" } } }
        });
        let t_edit = json!({
            "description": "Edit an existing file",
            "input_schema": { "properties": { "target": { "type": "string" } }, "type": "object" },
            "name": "edit_file"
        });
        let t_run = json!({
            "name": "run_command",
            "input_schema": { "type": "object", "properties": { "cmd": { "type": "string" } } },
            "description": "Execute a shell command"
        });
        match seed % 3 {
            0 => vec![t_read, t_edit, t_run],
            1 => vec![t_run, t_read, t_edit],
            _ => vec![t_edit, t_run, t_read],
        }
    }

    fn worker(id: &str, assignment: &str) -> WorkerTailSpec {
        WorkerTailSpec {
            worker_id: id.to_string(),
            role: "backend".to_string(),
            assignment: assignment.to_string(),
            extra_metadata: BTreeMap::new(),
            ambient_peer_radar: None,
        }
    }

    #[test]
    fn six_workers_produce_byte_identical_prefixes_across_all_providers() {
        for provider in [KvProvider::Anthropic, KvProvider::OpenAi, KvProvider::Gemini] {
            let mut baseline: Option<CompiledSwarmPrefix> = None;
            for i in 1..=6 {
                let mut spec = realistic_shared_spec(provider, shuffled_tools(i));
                // Inject distinct CRLF/trailing spaces and volatile IDs across workers.
                spec.base_instructions = format!(
                    "{}\r\nSession 550e8400-e29b-41d4-a716-44665544000{i} at 2026-12-23T11:2{i}:00Z   ",
                    spec.base_instructions
                );
                let mut w = worker(&format!("worker-{i}"), &format!("Implement slice #{i}."));
                w.extra_metadata.insert("started_at".into(), format!("2026-12-23T11:2{i}:15Z"));
                w.extra_metadata.insert("trace_id".into(), format!("trace-{i}"));

                let compiled = compile_swarm_worker_prefix(&spec, &w);
                assert!(compiled.prompt_cache_key.starts_with("kite-swarm-swarm-alpha-"));
                assert!(compiled.estimated_turn1_hit_pct >= 85.0);
                if let Some(ref first) = baseline {
                    assert_eq!(compiled.prefix_blake3, first.prefix_blake3);
                    assert_eq!(compiled.shared_prefix_bytes, first.shared_prefix_bytes);
                    assert_eq!(compiled.prompt_cache_key, first.prompt_cache_key);
                } else {
                    baseline = Some(compiled);
                }
            }
            let sample = baseline.unwrap();
            match provider {
                KvProvider::Anthropic => assert_eq!(
                    sample.provider_payload["system"][0]["cache_control"]["type"],
                    "ephemeral"
                ),
                KvProvider::OpenAi => assert_eq!(
                    sample.provider_payload["prompt_cache_key"],
                    sample.prompt_cache_key
                ),
                KvProvider::Gemini => assert!(
                    sample.provider_payload["systemInstruction"]["parts"][0]["text"].is_string()
                ),
            }
        }
    }

    #[test]
    fn volatile_tokens_in_shared_sections_are_relocated_to_tail_without_busting_prefix() {
        let mut spec_a = realistic_shared_spec(KvProvider::Anthropic, shuffled_tools(0));
        let mut spec_b = spec_a.clone();
        let (uuid_a, uuid_b) = ("550e8400-e29b-41d4-a716-446655440001", "9f1c2e3d-1122-4a5b-8c9d-001122334455");
        let (ts_a, ts_b) = ("2026-12-23T10:00:00Z", "2026-12-23T12:45:30Z");
        let jwt_a = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ3b3JrZXIxIn0.signatureTokenAAA";
        let jwt_b = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ3b3JrZXIyIn0.signatureTokenBBB";
        spec_a.repo_capsule = format!("run={uuid_a} ts={ts_a} tok={jwt_a}\n{}", spec_a.repo_capsule);
        spec_b.repo_capsule = format!("run={uuid_b} ts={ts_b} tok={jwt_b}\n{}", spec_b.repo_capsule);

        let out_a = compile_swarm_worker_prefix(&spec_a, &worker("w-1", "Task A"));
        let out_b = compile_swarm_worker_prefix(&spec_b, &worker("w-2", "Task B"));
        assert_eq!(out_a.prefix_blake3, out_b.prefix_blake3);
        for tok in [uuid_a, ts_a, jwt_a] {
            assert!(!out_a.shared_prefix_text.contains(tok));
            assert!(out_a.worker_tail_text.contains(tok));
        }
        assert!(out_a.shared_prefix_text.contains(VOLATILE_PLACEHOLDER));
        assert!(out_b.worker_tail_text.contains(uuid_b));
        assert_eq!(out_a.relocated_volatiles.len(), 3);
        assert_eq!(out_b.relocated_volatiles.len(), 3);
    }

    #[test]
    fn ledger_warms_on_worker_1_and_records_hits_on_workers_2_to_6() {
        let ledger = SwarmPrefixLedger::new();
        let spec = realistic_shared_spec(KvProvider::Anthropic, shuffled_tools(0));
        for i in 1..=6 {
            let w = worker(&format!("w-{i}"), &format!("Own slice {i}."));
            let compiled = compile_swarm_worker_prefix(&spec, &w);
            let reg = ledger.register_worker(&compiled, &w.worker_id);
            if i == 1 {
                assert!(!reg.is_cache_warm && !reg.prefix_matched);
                assert_eq!(reg.estimated_cached_tokens, 0);
            } else {
                assert!(reg.is_cache_warm && reg.prefix_matched);
                assert_eq!(reg.estimated_cached_tokens, compiled.shared_prefix_tokens);
                assert_eq!(reg.estimated_fresh_tokens, compiled.worker_tail_tokens);
            }
        }
        let snap = ledger.snapshot("swarm-alpha").expect("record exists");
        assert_eq!((snap.workers_registered.len(), snap.turn1_hits, snap.turn1_misses), (6, 5, 0));
        assert!(snap.avg_turn1_hit_pct >= 85.0);

        let mut drifted = spec.clone();
        drifted.base_instructions.push_str("\nUnexpected prefix mutation.");
        let reg7 = ledger.register_worker(&compile_swarm_worker_prefix(&drifted, &worker("w-7", "s7")), "w-7");
        assert!(reg7.is_cache_warm && !reg7.prefix_matched && reg7.estimated_cached_tokens == 0);
        let snap_after = ledger.snapshot("swarm-alpha").expect("record exists");
        assert_eq!((snap_after.turn1_hits, snap_after.turn1_misses), (5, 1));
    }

    #[test]
    fn wire_json_helper_injects_breakpoints_and_sorts_tools_deterministically() {
        let mut anth_a = json!({
            "system": "Shared system instructions",
            "tools": [
                { "z": 1, "name": "zebra", "a": 2 },
                { "name": "alpha", "description": "first" }
            ],
            "messages": [{ "role": "user", "content": "hello" }]
        });
        let mut anth_b = json!({
            "system": "Shared system instructions",
            "tools": [
                { "description": "first", "name": "alpha" },
                { "a": 2, "z": 1, "name": "zebra" }
            ],
            "messages": [{ "role": "user", "content": "world" }]
        });

        let da = apply_swarm_coalescing_to_wire_json(KvProvider::Anthropic, &mut anth_a, "s1");
        let db = apply_swarm_coalescing_to_wire_json(KvProvider::Anthropic, &mut anth_b, "s1");
        assert_eq!(da, db);
        assert_eq!(anth_a["system"][0]["cache_control"]["type"], "ephemeral");
        assert_eq!(anth_a["tools"][0]["name"], "alpha");
        assert_eq!(anth_a["tools"][1]["name"], "zebra");

        let mut openai_body = json!({
            "messages": [
                { "role": "system", "content": "Shared sys" },
                { "role": "user", "content": "Task 1" }
            ],
            "tools": [
                { "type": "function", "function": { "name": "zeta" } },
                { "type": "function", "function": { "name": "beta" } }
            ]
        });
        let d_oai =
            apply_swarm_coalescing_to_wire_json(KvProvider::OpenAi, &mut openai_body, "s2")
                .expect("openai digest");
        assert!(openai_body["prompt_cache_key"]
            .as_str()
            .unwrap()
            .starts_with(&format!("kite-swarm-s2-{}", &d_oai[..16])));
        assert_eq!(openai_body["tools"][0]["function"]["name"], "beta");
        assert_eq!(openai_body["tools"][1]["function"]["name"], "zeta");
    }

    #[test]
    fn ambient_peer_radar_stays_post_breakpoint_and_preserves_prefix_byte_identity() {
        let ledger = SwarmPrefixLedger::new();
        let base_spec = realistic_shared_spec(KvProvider::Anthropic, shuffled_tools(0));
        let mut baseline: Option<CompiledSwarmPrefix> = None;

        for i in 1..=6 {
            let tx_id = format!("tx-kitespace-{i:04}");
            let radar = format!(
                "peer=worker-peer-{i} tx={tx_id} seq={} claims=[src/mod_{i}.rs, src/lib_{i}.rs]",
                100 + i
            );
            let mut spec = base_spec.clone();
            // Worker 4 simulates an accidental radar leak inside shared instructions.
            if i == 4 {
                spec.active_odd_excerpt.push_str(&format!(
                    "\n\n{AMBIENT_PEER_RADAR_HEADER}\nleaked_tx={tx_id} leaked_seq={}",
                    200 + i
                ));
            }
            let w = worker(&format!("w-{i}"), &format!("Implement slice #{i}."))
                .with_ambient_peer_radar(radar.clone());
            let compiled = compile_swarm_worker_prefix(&spec, &w);
            let reg = ledger.register_worker(&compiled, &w.worker_id);

            assert!(
                !compiled.shared_prefix_text.contains(&tx_id),
                "radar tx_id leaked into shared pre-breakpoint prefix for worker {i}"
            );
            assert!(
                !compiled.shared_prefix_text.contains("Active Peer Radar"),
                "radar header leaked into shared pre-breakpoint prefix for worker {i}"
            );
            assert!(compiled.worker_tail_text.contains(AMBIENT_PEER_RADAR_HEADER));
            assert!(compiled.worker_tail_text.contains(&radar));
            if i == 4 {
                assert!(compiled.worker_tail_text.contains(&format!("leaked_tx={tx_id}")));
            }
            if let Some(ref first) = baseline {
                assert_eq!(compiled.shared_prefix_bytes, first.shared_prefix_bytes);
                assert_eq!(compiled.prefix_blake3, first.prefix_blake3);
                assert!(reg.is_cache_warm && reg.prefix_matched);
            } else {
                assert!(!reg.is_cache_warm && !reg.prefix_matched);
                baseline = Some(compiled);
            }
        }

        let snap = ledger.snapshot("swarm-alpha").expect("record exists");
        assert_eq!((snap.workers_registered.len(), snap.turn1_hits, snap.turn1_misses), (6, 5, 0));
        assert!(snap.avg_turn1_hit_pct >= 80.0);
    }
}
