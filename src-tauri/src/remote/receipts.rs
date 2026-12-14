use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const MAX_RECEIPTS_IN_LEDGER: usize = 2_000;

/// Token, cost, and wall-time receipt attributed to a remote node execution.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteExecutionReceipt {
    pub id: String,
    pub node_id: String,
    pub thread_id: String,
    pub run_id: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    pub cost_usd: f64,
    pub wall_ms: u64,
    pub recorded_at_unix_ms: i64,
}

/// Aggregated cost and usage summary for a single remote node.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeReceiptSummary {
    pub node_id: String,
    pub run_count: usize,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    pub cost_usd: f64,
    pub total_wall_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PersistedReceipts {
    #[serde(default)]
    receipts: Vec<RemoteExecutionReceipt>,
}

type DedupeKey = (String, String, Option<String>);

/// Bounded, idempotent JSON-backed ledger of remote execution receipts.
pub struct RemoteReceiptLedger {
    path: PathBuf,
    state: Mutex<LedgerState>,
}

struct LedgerState {
    receipts: Vec<RemoteExecutionReceipt>,
    seen: HashSet<DedupeKey>,
}

static SHARED_RECEIPT_LEDGER: OnceLock<RemoteReceiptLedger> = OnceLock::new();

/// Returns the global shared receipt ledger backed by `roaming_app_dir()/remote-receipts.json`.
pub fn shared_receipt_ledger() -> &'static RemoteReceiptLedger {
    SHARED_RECEIPT_LEDGER.get_or_init(|| {
        RemoteReceiptLedger::new(crate::persist::roaming_app_dir().join("remote-receipts.json"))
    })
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn clean_opt_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn field<'a>(obj: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    for key in keys {
        if let Some(val) = obj.get(*key) {
            if !val.is_null() {
                return Some(val);
            }
        }
    }
    None
}

fn read_u64(obj: &Value, keys: &[&str]) -> Option<u64> {
    let val = field(obj, keys)?;
    if let Some(u) = val.as_u64() {
        return Some(u);
    }
    if let Some(i) = val.as_i64() {
        return (i >= 0).then_some(i as u64);
    }
    val.as_f64()
        .filter(|f| f.is_finite() && *f >= 0.0)
        .map(|f| f.round() as u64)
}

fn read_f64(obj: &Value, keys: &[&str]) -> Option<f64> {
    let val = field(obj, keys)?;
    val.as_f64()
        .filter(|f| f.is_finite() && *f >= 0.0)
}

fn read_wall_ms(obj: &Value) -> Option<u64> {
    if let Some(ms) = read_u64(
        obj,
        &[
            "wallMs",
            "wall_ms",
            "totalWallMs",
            "total_wall_ms",
            "durationMs",
            "duration_ms",
        ],
    ) {
        return Some(ms);
    }
    read_f64(obj, &["durationSeconds", "duration_seconds", "wallSecs", "wall_secs"])
        .map(|secs| (secs * 1_000.0).round() as u64)
}

fn extract_thread_id(sources: &[&Value]) -> Option<String> {
    for src in sources {
        if let Some(tid) = clean_opt_str(field(src, &["threadId", "thread_id", "id"])) {
            return Some(tid.strip_prefix("thread:").unwrap_or(&tid).trim().to_string());
        }
        if let Some(addr) = clean_opt_str(field(src, &["address"])) {
            if let Some(stripped) = addr.strip_prefix("thread:") {
                let clean = stripped.trim();
                if !clean.is_empty() {
                    return Some(clean.to_string());
                }
            }
        }
    }
    None
}

fn has_usage_keys(obj: &Value) -> bool {
    field(
        obj,
        &[
            "inputTokens",
            "input_tokens",
            "promptTokens",
            "prompt_tokens",
            "outputTokens",
            "output_tokens",
            "completionTokens",
            "completion_tokens",
            "totalTokens",
            "total_tokens",
            "costUsd",
            "cost_usd",
            "totalCostUsd",
            "total_cost_usd",
        ],
    )
    .is_some()
}

struct ParsedMetrics {
    input_tokens: u64,
    output_tokens: u64,
    total_tokens: u64,
    cost_usd: f64,
    wall_ms: u64,
}

fn parse_metrics_from_sources(sources: &[&Value]) -> Option<ParsedMetrics> {
    let mut input_tokens = None;
    let mut output_tokens = None;
    let mut total_tokens = None;
    let mut cost_usd = None;
    let mut wall_ms = None;

    for src in sources {
        if input_tokens.is_none() {
            input_tokens = read_u64(
                src,
                &[
                    "inputTokens",
                    "input_tokens",
                    "promptTokens",
                    "prompt_tokens",
                ],
            );
        }
        if output_tokens.is_none() {
            output_tokens = read_u64(
                src,
                &[
                    "outputTokens",
                    "output_tokens",
                    "completionTokens",
                    "completion_tokens",
                ],
            );
        }
        if total_tokens.is_none() {
            total_tokens = read_u64(src, &["totalTokens", "total_tokens"]);
        }
        if cost_usd.is_none() {
            cost_usd = read_f64(
                src,
                &["costUsd", "cost_usd", "totalCostUsd", "total_cost_usd"],
            );
        }
        if wall_ms.is_none() {
            wall_ms = read_wall_ms(src);
        }
    }

    if input_tokens.is_none()
        && output_tokens.is_none()
        && total_tokens.is_none()
        && cost_usd.is_none()
        && wall_ms.is_none()
    {
        return None;
    }

    let in_tok = input_tokens.unwrap_or(0);
    let out_tok = output_tokens.unwrap_or(0);
    let tot_tok = match total_tokens {
        Some(t) if t > 0 => t,
        _ => in_tok.saturating_add(out_tok),
    };

    Some(ParsedMetrics {
        input_tokens: in_tok,
        output_tokens: out_tok,
        total_tokens: tot_tok,
        cost_usd: cost_usd.unwrap_or(0.0),
        wall_ms: wall_ms.unwrap_or(0),
    })
}

/// Extracts a normalized [`RemoteExecutionReceipt`] from a remote `subagent.run`,
/// `subagent.wait`, or `thread.load` RPC result payload.
pub fn extract_receipt_from_rpc_result(
    node_id: &str,
    result: &Value,
) -> Option<RemoteExecutionReceipt> {
    let receipt_obj = result
        .get("receipt")
        .or_else(|| result.get("data").and_then(|d| d.get("receipt")));
    let usage_obj = result
        .get("usage")
        .or_else(|| receipt_obj.and_then(|r| r.get("usage")))
        .or_else(|| result.get("data").and_then(|d| d.get("usage")));

    let mut sources: Vec<&Value> = Vec::new();
    if let Some(r) = receipt_obj {
        sources.push(r);
    }
    if let Some(u) = usage_obj {
        sources.push(u);
    }
    sources.push(result);

    let mut parsed = if receipt_obj.is_some() || usage_obj.is_some() || has_usage_keys(result) {
        parse_metrics_from_sources(&sources)
    } else {
        None
    };

    // Fallback for multi-thread `subagent.wait` / `subagent.run` payloads whose usage lives inside `results[]`.
    let mut first_result_item: Option<&Value> = None;
    if parsed.is_none() {
        if let Some(items) = result.get("results").and_then(Value::as_array) {
            let mut sum_in = 0_u64;
            let mut sum_out = 0_u64;
            let mut sum_total = 0_u64;
            let mut sum_cost = 0.0_f64;
            let mut sum_wall = 0_u64;
            let mut any_item = false;

            for item in items {
                if first_result_item.is_none() {
                    first_result_item = Some(item);
                }
                let item_receipt = item.get("receipt");
                let item_usage = item
                    .get("usage")
                    .or_else(|| item_receipt.and_then(|r| r.get("usage")));
                if item_receipt.is_none() && item_usage.is_none() && !has_usage_keys(item) {
                    continue;
                }
                let mut item_sources = Vec::new();
                if let Some(r) = item_receipt {
                    item_sources.push(r);
                }
                if let Some(u) = item_usage {
                    item_sources.push(u);
                }
                item_sources.push(item);

                if let Some(m) = parse_metrics_from_sources(&item_sources) {
                    any_item = true;
                    sum_in = sum_in.saturating_add(m.input_tokens);
                    sum_out = sum_out.saturating_add(m.output_tokens);
                    sum_total = sum_total.saturating_add(m.total_tokens);
                    sum_cost += m.cost_usd;
                    sum_wall = sum_wall.saturating_add(m.wall_ms);
                }
            }

            if any_item {
                parsed = Some(ParsedMetrics {
                    input_tokens: sum_in,
                    output_tokens: sum_out,
                    total_tokens: if sum_total > 0 {
                        sum_total
                    } else {
                        sum_in.saturating_add(sum_out)
                    },
                    cost_usd: sum_cost,
                    wall_ms: sum_wall,
                });
            }
        }
    }

    let metrics = parsed?;

    if let Some(first) = first_result_item {
        sources.push(first);
    }

    let resolved_node = if !node_id.trim().is_empty() {
        node_id.trim().to_string()
    } else {
        sources
            .iter()
            .find_map(|s| clean_opt_str(field(s, &["nodeId", "node_id"])))
            .unwrap_or_default()
    };
    if resolved_node.is_empty() {
        return None;
    }

    let thread_id = extract_thread_id(&sources).unwrap_or_default();
    let run_id = sources
        .iter()
        .find_map(|s| clean_opt_str(field(s, &["runId", "run_id"])));
    let provider = sources
        .iter()
        .find_map(|s| clean_opt_str(field(s, &["provider"])));
    let model = sources
        .iter()
        .find_map(|s| clean_opt_str(field(s, &["model"])));
    let id = receipt_obj
        .and_then(|r| clean_opt_str(field(r, &["id"])))
        .unwrap_or_else(|| format!("rcpt-{}", Uuid::new_v4().simple()));
    let recorded_at_unix_ms = sources
        .iter()
        .find_map(|s| field(s, &["recordedAtUnixMs", "recorded_at_unix_ms"]).and_then(Value::as_i64))
        .filter(|ts| *ts > 0)
        .unwrap_or_else(now_unix_ms);

    Some(RemoteExecutionReceipt {
        id,
        node_id: resolved_node,
        thread_id,
        run_id,
        provider,
        model,
        input_tokens: metrics.input_tokens,
        output_tokens: metrics.output_tokens,
        total_tokens: metrics.total_tokens,
        cost_usd: metrics.cost_usd,
        wall_ms: metrics.wall_ms,
        recorded_at_unix_ms,
    })
}

/// Builds a standardized `receipt` JSON object from a thread or subagent snapshot for RPC responses.
pub fn build_usage_receipt_json(thread: &Value, node_id: Option<&str>) -> Option<Value> {
    let usage_obj = thread.get("usage").filter(|u| u.is_object());
    let receipt_obj = thread.get("receipt").filter(|r| r.is_object());

    let mut sources: Vec<&Value> = Vec::new();
    if let Some(r) = receipt_obj {
        sources.push(r);
    }
    if let Some(u) = usage_obj {
        sources.push(u);
    }
    sources.push(thread);

    if usage_obj.is_none() && receipt_obj.is_none() && !has_usage_keys(thread) {
        return None;
    }

    let metrics = parse_metrics_from_sources(&sources)?;
    let thread_id = extract_thread_id(&sources).unwrap_or_default();
    let run_id = sources
        .iter()
        .find_map(|s| clean_opt_str(field(s, &["runId", "run_id"])));
    let provider = sources
        .iter()
        .find_map(|s| clean_opt_str(field(s, &["provider"])));
    let model = sources
        .iter()
        .find_map(|s| clean_opt_str(field(s, &["model"])));
    let resolved_node = node_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            sources
                .iter()
                .find_map(|s| clean_opt_str(field(s, &["nodeId", "node_id"])))
        });

    Some(json!({
        "nodeId": resolved_node,
        "threadId": thread_id,
        "runId": run_id,
        "provider": provider,
        "model": model,
        "inputTokens": metrics.input_tokens,
        "outputTokens": metrics.output_tokens,
        "totalTokens": metrics.total_tokens,
        "costUsd": metrics.cost_usd,
        "wallMs": metrics.wall_ms,
    }))
}

fn make_dedupe_key(receipt: &RemoteExecutionReceipt) -> DedupeKey {
    (
        receipt.node_id.clone(),
        receipt.thread_id.clone(),
        receipt.run_id.clone(),
    )
}

fn load_receipts_from_disk(path: &Path) -> Vec<RemoteExecutionReceipt> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut receipts = serde_json::from_str::<PersistedReceipts>(&raw)
        .map(|p| p.receipts)
        .unwrap_or_default();
    if receipts.len() > MAX_RECEIPTS_IN_LEDGER {
        let excess = receipts.len() - MAX_RECEIPTS_IN_LEDGER;
        receipts.drain(0..excess);
    }
    receipts
}

fn save_receipts_to_disk(path: &Path, receipts: &[RemoteExecutionReceipt]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create receipt ledger directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(&PersistedReceipts {
        receipts: receipts.to_vec(),
    })
    .map_err(|e| format!("Failed to serialize receipt ledger: {e}"))?;
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    fs::write(&tmp, payload.as_bytes())
        .map_err(|e| format!("Failed to write temporary receipt ledger: {e}"))?;
    if fs::rename(&tmp, path).is_err() {
        fs::write(path, payload.as_bytes())
            .map_err(|e| format!("Failed to persist receipt ledger: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

impl RemoteReceiptLedger {
    /// Creates a receipt ledger backed by the given JSON file path (loads existing receipts if present).
    pub fn new(path: PathBuf) -> Self {
        let receipts = load_receipts_from_disk(&path);
        let seen = receipts.iter().map(make_dedupe_key).collect();
        Self {
            path,
            state: Mutex::new(LedgerState { receipts, seen }),
        }
    }

    fn lock_state(&self) -> MutexGuard<'_, LedgerState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Records a receipt if `(node_id, thread_id, run_id)` has not been recorded yet.
    /// Returns `true` when inserted, `false` when deduplicated.
    pub fn record(&self, mut receipt: RemoteExecutionReceipt) -> bool {
        receipt.node_id = receipt.node_id.trim().to_string();
        receipt.thread_id = receipt.thread_id.trim().to_string();
        receipt.run_id = receipt
            .run_id
            .take()
            .map(|r| r.trim().to_string())
            .filter(|r| !r.is_empty());
        if receipt.id.trim().is_empty() {
            receipt.id = format!("rcpt-{}", Uuid::new_v4().simple());
        }
        if receipt.total_tokens == 0 && (receipt.input_tokens > 0 || receipt.output_tokens > 0) {
            receipt.total_tokens = receipt.input_tokens.saturating_add(receipt.output_tokens);
        }
        if !receipt.cost_usd.is_finite() || receipt.cost_usd < 0.0 {
            receipt.cost_usd = 0.0;
        }
        if receipt.recorded_at_unix_ms <= 0 {
            receipt.recorded_at_unix_ms = now_unix_ms();
        }

        let key = make_dedupe_key(&receipt);
        let mut guard = self.lock_state();
        if guard.seen.contains(&key) {
            return false;
        }

        guard.seen.insert(key);
        guard.receipts.push(receipt);

        if guard.receipts.len() > MAX_RECEIPTS_IN_LEDGER {
            let excess = guard.receipts.len() - MAX_RECEIPTS_IN_LEDGER;
            let removed: Vec<RemoteExecutionReceipt> = guard.receipts.drain(0..excess).collect();
            for old in removed {
                let old_key = make_dedupe_key(&old);
                if !guard.receipts.iter().any(|r| make_dedupe_key(r) == old_key) {
                    guard.seen.remove(&old_key);
                }
            }
        }

        let _ = save_receipts_to_disk(&self.path, &guard.receipts);
        true
    }

    /// Aggregates token usage, cost, wall time, and run count per node.
    pub fn summarize_by_node(&self, since_unix_ms: Option<i64>) -> Vec<NodeReceiptSummary> {
        let guard = self.lock_state();
        let mut by_node: HashMap<String, NodeReceiptSummary> = HashMap::new();

        for receipt in &guard.receipts {
            if let Some(since) = since_unix_ms {
                if receipt.recorded_at_unix_ms < since {
                    continue;
                }
            }
            let entry = by_node
                .entry(receipt.node_id.clone())
                .or_insert_with(|| NodeReceiptSummary {
                    node_id: receipt.node_id.clone(),
                    ..Default::default()
                });
            entry.run_count += 1;
            entry.input_tokens = entry.input_tokens.saturating_add(receipt.input_tokens);
            entry.output_tokens = entry.output_tokens.saturating_add(receipt.output_tokens);
            entry.total_tokens = entry.total_tokens.saturating_add(receipt.total_tokens);
            entry.cost_usd += receipt.cost_usd;
            entry.total_wall_ms = entry.total_wall_ms.saturating_add(receipt.wall_ms);
        }

        let mut out: Vec<NodeReceiptSummary> = by_node.into_values().collect();
        out.sort_by(|a, b| a.node_id.cmp(&b.node_id));
        out
    }

    /// Returns up to `limit` most recent receipts, optionally filtered to a single node.
    pub fn list_recent(
        &self,
        node_id: Option<&str>,
        limit: usize,
    ) -> Vec<RemoteExecutionReceipt> {
        if limit == 0 {
            return Vec::new();
        }
        let filter_node = node_id.map(str::trim).filter(|s| !s.is_empty());
        let guard = self.lock_state();
        guard
            .receipts
            .iter()
            .rev()
            .filter(|r| filter_node.is_none_or(|nid| r.node_id == nid))
            .take(limit)
            .cloned()
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_ledger_path(name: &str) -> PathBuf {
        std::env::temp_dir()
            .join("kite-remote-receipts-tests")
            .join(format!("{name}-{}.json", Uuid::new_v4().simple()))
    }

    #[test]
    fn extract_receipt_handles_camel_and_snake_case_shapes() {
        let camel = json!({
            "ok": true,
            "threadId": "t-camel",
            "runId": "run-1",
            "provider": "codex",
            "model": "gpt-5",
            "usage": {
                "inputTokens": 1200,
                "outputTokens": 300,
                "costUsd": 0.045,
                "wallMs": 4200
            }
        });
        let rcpt_camel = extract_receipt_from_rpc_result("vps-1", &camel).expect("camel receipt");
        assert_eq!(rcpt_camel.node_id, "vps-1");
        assert_eq!(rcpt_camel.thread_id, "t-camel");
        assert_eq!(rcpt_camel.run_id.as_deref(), Some("run-1"));
        assert_eq!(rcpt_camel.provider.as_deref(), Some("codex"));
        assert_eq!(rcpt_camel.model.as_deref(), Some("gpt-5"));
        assert_eq!(rcpt_camel.input_tokens, 1200);
        assert_eq!(rcpt_camel.output_tokens, 300);
        assert_eq!(rcpt_camel.total_tokens, 1500);
        assert!((rcpt_camel.cost_usd - 0.045).abs() < 1e-9);
        assert_eq!(rcpt_camel.wall_ms, 4200);

        let snake = json!({
            "id": "t-snake",
            "receipt": {
                "run_id": "run-2",
                "provider": "claude",
                "model": "sonnet",
                "input_tokens": 500,
                "output_tokens": 125,
                "total_tokens": 625,
                "cost_usd": 0.012,
                "wall_ms": 1800
            }
        });
        let rcpt_snake = extract_receipt_from_rpc_result("vps-2", &snake).expect("snake receipt");
        assert_eq!(rcpt_snake.node_id, "vps-2");
        assert_eq!(rcpt_snake.thread_id, "t-snake");
        assert_eq!(rcpt_snake.run_id.as_deref(), Some("run-2"));
        assert_eq!(rcpt_snake.input_tokens, 500);
        assert_eq!(rcpt_snake.output_tokens, 125);
        assert_eq!(rcpt_snake.total_tokens, 625);
        assert!((rcpt_snake.cost_usd - 0.012).abs() < 1e-9);
        assert_eq!(rcpt_snake.wall_ms, 1800);

        // Payload without usage or receipt returns None.
        let bare = json!({ "ok": true, "status": "submitted", "threadId": "t-bare" });
        assert!(extract_receipt_from_rpc_result("vps-1", &bare).is_none());
    }

    #[test]
    fn build_usage_receipt_json_standardizes_thread_usage() {
        let thread = json!({
            "id": "thread-42",
            "provider": "gemini",
            "model": "gemini-2.5-pro",
            "usage": {
                "inputTokens": 400,
                "outputTokens": 100,
                "costUsd": 0.008
            }
        });
        let receipt_json =
            build_usage_receipt_json(&thread, Some("vps-eu")).expect("standardized receipt");
        assert_eq!(receipt_json["nodeId"], "vps-eu");
        assert_eq!(receipt_json["threadId"], "thread-42");
        assert_eq!(receipt_json["inputTokens"], 400);
        assert_eq!(receipt_json["outputTokens"], 100);
        assert_eq!(receipt_json["totalTokens"], 500);
        assert_eq!(receipt_json["costUsd"], 0.008);

        let wrapped = json!({ "receipt": receipt_json });
        let parsed = extract_receipt_from_rpc_result("vps-eu", &wrapped).expect("round-trip");
        assert_eq!(parsed.thread_id, "thread-42");
        assert_eq!(parsed.total_tokens, 500);
    }

    #[test]
    fn ledger_dedupes_by_node_thread_run_and_summarizes_by_node() {
        let path = temp_ledger_path("dedupe-summary");
        {
            let ledger = RemoteReceiptLedger::new(path.clone());
            let r1 = RemoteExecutionReceipt {
                id: "r1".to_string(),
                node_id: "vps-1".to_string(),
                thread_id: "t1".to_string(),
                run_id: Some("run-a".to_string()),
                provider: Some("codex".to_string()),
                model: None,
                input_tokens: 100,
                output_tokens: 50,
                total_tokens: 150,
                cost_usd: 0.01,
                wall_ms: 1000,
                recorded_at_unix_ms: 1_000,
            };
            let r1_dup = RemoteExecutionReceipt {
                id: "r1-other-id".to_string(),
                ..r1.clone()
            };
            let r2 = RemoteExecutionReceipt {
                id: "r2".to_string(),
                node_id: "vps-1".to_string(),
                thread_id: "t1".to_string(),
                run_id: Some("run-b".to_string()),
                provider: Some("codex".to_string()),
                model: None,
                input_tokens: 200,
                output_tokens: 100,
                total_tokens: 300,
                cost_usd: 0.02,
                wall_ms: 2000,
                recorded_at_unix_ms: 2_000,
            };
            let r3 = RemoteExecutionReceipt {
                id: "r3".to_string(),
                node_id: "vps-2".to_string(),
                thread_id: "t2".to_string(),
                run_id: None,
                provider: Some("claude".to_string()),
                model: None,
                input_tokens: 400,
                output_tokens: 100,
                total_tokens: 500,
                cost_usd: 0.05,
                wall_ms: 3500,
                recorded_at_unix_ms: 3_000,
            };

            assert!(ledger.record(r1));
            assert!(!ledger.record(r1_dup));
            assert!(ledger.record(r2));
            assert!(ledger.record(r3));
        }

        // Reload from disk and verify persistence, filtering, and aggregation.
        let reloaded = RemoteReceiptLedger::new(path.clone());
        let all = reloaded.summarize_by_node(None);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].node_id, "vps-1");
        assert_eq!(all[0].run_count, 2);
        assert_eq!(all[0].total_tokens, 450);
        assert!((all[0].cost_usd - 0.03).abs() < 1e-9);
        assert_eq!(all[0].total_wall_ms, 3000);

        assert_eq!(all[1].node_id, "vps-2");
        assert_eq!(all[1].run_count, 1);
        assert_eq!(all[1].total_tokens, 500);

        let filtered = reloaded.summarize_by_node(Some(2_500));
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].node_id, "vps-2");

        let recent_vps1 = reloaded.list_recent(Some("vps-1"), 10);
        assert_eq!(recent_vps1.len(), 2);
        assert_eq!(recent_vps1[0].id, "r2");
        assert_eq!(recent_vps1[1].id, "r1");

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn ledger_caps_at_max_2000_receipts() {
        let path = temp_ledger_path("bounded-2000");
        let ledger = RemoteReceiptLedger::new(path.clone());

        for idx in 0..2005 {
            assert!(ledger.record(RemoteExecutionReceipt {
                id: format!("id-{idx}"),
                node_id: "vps-cap".to_string(),
                thread_id: format!("t-{idx}"),
                run_id: Some(format!("run-{idx}")),
                provider: None,
                model: None,
                input_tokens: 1,
                output_tokens: 1,
                total_tokens: 2,
                cost_usd: 0.0001,
                wall_ms: 10,
                recorded_at_unix_ms: (idx + 1) as i64,
            }));
        }

        let recent = ledger.list_recent(Some("vps-cap"), 3000);
        assert_eq!(recent.len(), MAX_RECEIPTS_IN_LEDGER);
        assert_eq!(recent.first().map(|r| r.id.as_str()), Some("id-2004"));
        assert_eq!(recent.last().map(|r| r.id.as_str()), Some("id-5"));

        let _ = fs::remove_file(&path);
    }
}
