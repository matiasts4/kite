//! Typed forensic report structures for `kite audit report` (Markdown & JSON).

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct AuditReportOptions {
    pub days: Option<u32>,
    pub provider_filter: Option<String>,
    pub kite_db_override: Option<PathBuf>,
    pub ctx_db_override: Option<PathBuf>,
    pub audit_db_override: Option<PathBuf>,
}

impl Default for AuditReportOptions {
    fn default() -> Self {
        Self {
            days: Some(7),
            provider_filter: None,
            kite_db_override: None,
            ctx_db_override: None,
            audit_db_override: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CalibrationStatus {
    Calibrated,
    LowSample,
    Uncalibrated,
}

impl CalibrationStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Calibrated => "CALIBRATED",
            Self::LowSample => "LOW_SAMPLE",
            Self::Uncalibrated => "UNCALIBRATED",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SignalSeverity {
    High,
    Medium,
    Info,
}

impl SignalSeverity {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::High => "HIGH",
            Self::Medium => "MEDIUM",
            Self::Info => "INFO",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataSourcesInfo {
    pub recorder_enabled: bool,
    pub kite_db_path: Option<String>,
    pub kite_db_available: bool,
    pub other_kite_dbs: Vec<String>,
    pub ctx_db_path: String,
    pub ctx_db_available: bool,
    pub audit_db_path: String,
    pub audit_db_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConsumptionRow {
    pub provider: String,
    pub turns: u64,
    pub exact_turns: u64,
    pub estimated_turns: u64,
    pub threads: u64,
    pub input_tokens: u64,
    pub cached_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    pub effective_tokens: f64,
    pub cache_hit_pct: f64,
    pub cost_usd: f64,
    pub duration_ms: u64,
    pub attributed_quota_pct: f64,
    pub raw_quota_delta_pct: f64,
    pub unattributed_quota_pct: f64,
    pub quota_windows: Vec<QuotaWindowSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindowSummary {
    pub window_name: String,
    pub delta_events: u64,
    pub attributed_events: u64,
    pub raw_delta_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OriginConsumptionRow {
    pub origin: String,
    pub turns: u64,
    pub threads: u64,
    pub total_tokens: u64,
    pub effective_tokens: f64,
    pub share_of_effective_pct: f64,
    pub attributed_quota_pct: f64,
    pub cache_hit_pct: f64,
    pub avg_turns_per_thread: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsumptionSummary {
    pub total_turns: u64,
    pub exact_turns: u64,
    pub estimated_turns: u64,
    pub total_threads: u64,
    pub input_tokens: u64,
    pub cached_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    pub effective_tokens: f64,
    pub cache_hit_pct: f64,
    pub cost_usd: f64,
    pub total_duration_ms: u64,
    pub total_attributed_quota_pct: f64,
    pub total_raw_quota_delta_pct: f64,
    pub autonomous_effective_share_pct: f64,
    pub providers: Vec<ProviderConsumptionRow>,
    pub origins: Vec<OriginConsumptionRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCalibrationRow {
    pub provider: String,
    pub status: CalibrationStatus,
    pub delta_windows: u64,
    pub attributed_turns: u64,
    pub exact_attributed_turns: u64,
    pub attributed_quota_pct: f64,
    pub attributed_effective_tokens: f64,
    pub effective_tokens_per_1pct: Option<f64>,
    pub ctx_net_saved_tokens: u64,
    pub calibrated_quota_saved_pct: Option<f64>,
    pub counterfactual_quota_pct: Option<f64>,
    pub quota_reduction_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CtxTechniqueRow {
    pub technique: String,
    pub category: String,
    pub ops: u64,
    pub raw_tokens: u64,
    pub compressed_tokens: u64,
    pub tokens_saved: u64,
    pub savings_pct: f64,
    pub cache_hit_pct: f64,
    pub avg_overhead_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheLedgerAuditSummary {
    pub samples: u64,
    pub input_tokens: u64,
    pub cached_tokens: u64,
    pub cache_hit_pct: f64,
    pub comp_repay_tokens: u64,
    pub ttl_repay_tokens: u64,
    pub fold_count: u64,
    pub folds_paid_back: u64,
    pub fold_payback_pct: f64,
    pub top_miss_cause: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CtxSavingsSummary {
    pub operations: u64,
    pub raw_tokens: u64,
    pub compressed_tokens: u64,
    pub gross_tokens_saved: u64,
    pub ccr_retrieved_tokens: u64,
    pub mechanism_overhead_tokens: u64,
    pub net_tokens_saved: u64,
    pub net_savings_pct_of_ctx_raw: f64,
    pub input_reduction_pct_vs_actual: Option<f64>,
    pub unscoped_provider_saved_tokens: u64,
    pub unscoped_provider_share_pct: f64,
    pub avg_overhead_ms: f64,
    pub browser_runs: u64,
    pub browser_tokens_saved: u64,
    pub loop_nudges: u64,
    pub loop_aborts: u64,
    pub pruned_tools: u64,
    pub active_env_facts: u64,
    pub by_technique: Vec<CtxTechniqueRow>,
    pub cache_ledger: Option<CacheLedgerAuditSummary>,
    pub provider_calibrations: Vec<ProviderCalibrationRow>,
    pub blended_effective_tokens_per_1pct: Option<f64>,
    pub blended_total_quota_saved_pct: Option<f64>,
    pub blended_counterfactual_quota_pct: Option<f64>,
    pub blended_quota_reduction_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactionTriggerRow {
    pub trigger: String,
    pub engine: String,
    pub compacted: u64,
    pub skipped: u64,
    pub failed: u64,
    pub median_reduction_pct: Option<f64>,
    pub p95_duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactionImpactSummary {
    pub evaluated_compactions: u64,
    pub avg_input_before: f64,
    pub avg_input_after: f64,
    pub input_delta_pct: f64,
    pub avg_effective_before: f64,
    pub avg_effective_after: f64,
    pub effective_delta_pct: f64,
    pub avg_cache_hit_before_pct: f64,
    pub avg_cache_hit_after_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactionTimelineEntry {
    pub created_at_ms: i64,
    pub thread_id: String,
    pub provider: String,
    pub trigger: String,
    pub engine: String,
    pub outcome: String,
    pub tokens_before: Option<u64>,
    pub tokens_after: Option<u64>,
    pub reduction_pct: Option<f64>,
    pub post_token_source: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactionReportSummary {
    pub total_events: u64,
    pub compacted: u64,
    pub skipped: u64,
    pub failed: u64,
    pub total_tokens_freed: u64,
    pub median_reduction_pct: Option<f64>,
    pub p50_duration_ms: Option<u64>,
    pub p95_duration_ms: Option<u64>,
    pub breakdown: Vec<CompactionTriggerRow>,
    pub post_turn_impact: Option<CompactionImpactSummary>,
    pub recent: Vec<CompactionTimelineEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceOpLatencyRow {
    pub backend: String,
    pub operation: String,
    pub count: u64,
    pub ok: u64,
    pub conflicts: u64,
    pub dirty_preserved: u64,
    pub errors: u64,
    pub p50_ms: u64,
    pub p95_ms: u64,
    pub max_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceBackendSummary {
    pub backend: String,
    pub total_ops: u64,
    pub begin_count: u64,
    pub warm_hits: u64,
    pub cold_spawns: u64,
    pub warm_hit_rate_pct: Option<f64>,
    pub warm_begin_p50_ms: Option<u64>,
    pub cold_begin_p50_ms: Option<u64>,
    pub land_count: u64,
    pub land_ok: u64,
    pub land_conflicts: u64,
    pub land_p50_ms: Option<u64>,
    pub land_p95_ms: Option<u64>,
    pub slots_recycled: u64,
    pub dirty_preserved: u64,
    pub path_overlaps_caught: u64,
    pub contract_overlaps_caught: u64,
    pub symbol_conflicts_caught: u64,
    pub public_deltas_emitted: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceTimelineEntry {
    pub created_at_ms: i64,
    pub backend: String,
    pub operation: String,
    pub origin: String,
    pub tx_id: Option<String>,
    pub duration_ms: u64,
    pub reused_warm_slot: Option<bool>,
    pub outcome: String,
    pub files_changed: u64,
    pub symbol_conflicts: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceReportSummary {
    pub total_events: u64,
    pub backends: Vec<SpaceBackendSummary>,
    pub operations: Vec<SpaceOpLatencyRow>,
    pub recent: Vec<SpaceTimelineEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImprovementSignal {
    pub severity: SignalSeverity,
    pub area: String,
    pub title: String,
    pub evidence: String,
    pub recommendation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicAuditReport {
    pub generated_at_ms: i64,
    pub window_days: Option<u32>,
    pub since_unix_ms: i64,
    pub provider_filter: Option<String>,
    pub sources: DataSourcesInfo,
    pub consumption: ConsumptionSummary,
    pub ctx_savings: CtxSavingsSummary,
    pub compactions: CompactionReportSummary,
    pub spaces: SpaceReportSummary,
    pub signals: Vec<ImprovementSignal>,
}
