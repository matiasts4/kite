//! Hierarchical cross-session economy configuration and canonical repository identity.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::str::FromStr;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{CtxError, Result};
use crate::project_memory::derive_project_key;
use crate::store::{now_unix_secs, ContextStore};
use crate::tokens::sha256_hex;

/// Global scope key in `ctx_economy_config`.
pub const GLOBAL_SCOPE_KEY: &str = "__global__";

/// Supported loop-guard operating mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum LoopGuardMode {
    Off,
    #[default]
    On,
}

impl LoopGuardMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::On => "on",
        }
    }
}

impl FromStr for LoopGuardMode {
    type Err = CtxError;

    fn from_str(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "off" | "false" | "0" => Ok(Self::Off),
            "on" | "true" | "1" => Ok(Self::On),
            other => Err(CtxError::InvalidInput(format!(
                "invalid loop_guard mode '{other}' (expected off|on)"
            ))),
        }
    }
}

/// Supported loop-guard sensitivity preset.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum LoopGuardLevel {
    Conservative,
    #[default]
    Default,
    Aggressive,
}

impl LoopGuardLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Conservative => "conservative",
            Self::Default => "default",
            Self::Aggressive => "aggressive",
        }
    }
}

impl FromStr for LoopGuardLevel {
    type Err = CtxError;

    fn from_str(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "conservative" => Ok(Self::Conservative),
            "default" => Ok(Self::Default),
            "aggressive" => Ok(Self::Aggressive),
            other => Err(CtxError::InvalidInput(format!(
                "invalid loop_guard_level '{other}' (expected conservative|default|aggressive)"
            ))),
        }
    }
}

/// Supported environment-facts mode (`envfacts` = zero-LLM default; `on` = includes Stage-2 proposer).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum EnvFactsMode {
    Off,
    #[default]
    EnvFacts,
    On,
}

impl EnvFactsMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::EnvFacts => "envfacts",
            Self::On => "on",
        }
    }
}

impl FromStr for EnvFactsMode {
    type Err = CtxError;

    fn from_str(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "off" => Ok(Self::Off),
            "envfacts" | "env_facts" => Ok(Self::EnvFacts),
            "on" => Ok(Self::On),
            other => Err(CtxError::InvalidInput(format!(
                "invalid env_facts mode '{other}' (expected off|envfacts|on)"
            ))),
        }
    }
}

/// Supported tool-pruning operating mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ToolPruneMode {
    Off,
    Propose,
    #[default]
    Auto,
}

impl ToolPruneMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Propose => "propose",
            Self::Auto => "auto",
        }
    }
}

impl FromStr for ToolPruneMode {
    type Err = CtxError;

    fn from_str(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "off" => Ok(Self::Off),
            "propose" => Ok(Self::Propose),
            "auto" => Ok(Self::Auto),
            other => Err(CtxError::InvalidInput(format!(
                "invalid tool_prune mode '{other}' (expected off|propose|auto)"
            ))),
        }
    }
}

/// Supported incremental fold operating mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum FoldMode {
    Off,
    #[default]
    Auto,
}

impl FoldMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Auto => "auto",
        }
    }
}

impl FromStr for FoldMode {
    type Err = CtxError;

    fn from_str(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "off" | "false" | "0" => Ok(Self::Off),
            "auto" | "on" | "true" | "1" => Ok(Self::Auto),
            other => Err(CtxError::InvalidInput(format!(
                "invalid fold_mode '{other}' (expected off|auto)"
            ))),
        }
    }
}

/// Supported binary toggle mode (`off | on`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ToggleMode {
    Off,
    #[default]
    On,
}

impl ToggleMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::On => "on",
        }
    }

    pub fn as_bool(self) -> bool {
        matches!(self, Self::On)
    }

    pub fn from_bool(value: bool) -> Self {
        if value {
            Self::On
        } else {
            Self::Off
        }
    }
}

impl FromStr for ToggleMode {
    type Err = CtxError;

    fn from_str(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "off" | "false" | "0" | "no" => Ok(Self::Off),
            "on" | "true" | "1" | "yes" => Ok(Self::On),
            other => Err(CtxError::InvalidInput(format!(
                "invalid toggle mode '{other}' (expected off|on)"
            ))),
        }
    }
}

/// Scope selector for `ctx_economy_config`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigScope {
    Global,
    Repo(String),
}

impl ConfigScope {
    pub fn scope_key(&self) -> &str {
        match self {
            Self::Global => GLOBAL_SCOPE_KEY,
            Self::Repo(repo_key) => repo_key.as_str(),
        }
    }
}

/// Resolved cross-session economy configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct EconomyConfig {
    pub enabled: bool,
    pub shadow: bool,
    pub loop_guard: LoopGuardMode,
    pub loop_guard_level: LoopGuardLevel,
    pub loop_guard_nudges: usize,
    pub env_facts: EnvFactsMode,
    pub env_facts_propose_every: usize,
    pub env_facts_max_facts: usize,
    pub env_facts_max_tokens: usize,
    pub tool_prune: ToolPruneMode,
    pub tool_prune_evidence: usize,
    pub tool_prune_min_sessions: usize,
    pub tool_prune_sessions: usize,
    pub tool_prune_quiet_minutes: u64,
    pub history_import: bool,
    pub fold_mode: FoldMode,
    pub output_steering: bool,
    pub verbosity_level: u8,
    pub effort_routing: bool,
    pub reasoning_drop: bool,
    pub image_rescale: bool,
    pub image_rescale_max_dim: u32,
}

impl Default for EconomyConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            shadow: false,
            loop_guard: LoopGuardMode::On,
            loop_guard_level: LoopGuardLevel::Default,
            loop_guard_nudges: 1,
            env_facts: EnvFactsMode::EnvFacts,
            env_facts_propose_every: 3,
            env_facts_max_facts: 4,
            env_facts_max_tokens: 150,
            tool_prune: ToolPruneMode::Auto,
            tool_prune_evidence: 10,
            tool_prune_min_sessions: 2,
            tool_prune_sessions: 5,
            tool_prune_quiet_minutes: 60,
            history_import: false,
            fold_mode: FoldMode::Auto,
            output_steering: true,
            verbosity_level: 2,
            effort_routing: true,
            reasoning_drop: true,
            image_rescale: true,
            image_rescale_max_dim: 1280,
        }
    }
}

/// All recognized configuration keys in `ctx_economy_config`.
pub const KNOWN_CONFIG_KEYS: &[&str] = &[
    "enabled",
    "shadow",
    "loop_guard",
    "loop_guard_level",
    "loop_guard_nudges",
    "env_facts",
    "env_facts_propose_every",
    "env_facts_max_facts",
    "env_facts_max_tokens",
    "tool_prune",
    "tool_prune_evidence",
    "tool_prune_min_sessions",
    "tool_prune_sessions",
    "tool_prune_quiet_minutes",
    "history_import",
    "fold_mode",
    "output_steering",
    "verbosity_level",
    "effort_routing",
    "reasoning_drop",
    "image_rescale",
    "image_rescale_max_dim",
];

/// SQLite-backed hierarchical store for `ctx_economy_config`.
#[derive(Clone)]
pub struct EconomyConfigStore {
    store: ContextStore,
}

impl EconomyConfigStore {
    pub fn new(store: ContextStore) -> Self {
        Self { store }
    }

    pub fn store(&self) -> &ContextStore {
        &self.store
    }

    /// Read a single raw JSON value from `ctx_economy_config` for the given scope and key.
    pub fn get_raw(&self, scope: &ConfigScope, key: &str) -> Result<Option<Value>> {
        let normalized_key = normalize_key(key)?;
        self.store.with_conn(|conn| {
            let raw: Option<String> = conn
                .query_row(
                    "SELECT value_json FROM ctx_economy_config WHERE scope_key = ?1 AND key = ?2",
                    params![scope.scope_key(), normalized_key],
                    |r| r.get(0),
                )
                .optional()?;
            match raw {
                Some(text) => Ok(Some(serde_json::from_str(&text)?)),
                None => Ok(None),
            }
        })
    }

    /// Validate, normalize, and persist a configuration key-value pair for the given scope.
    pub fn set_key(&self, scope: &ConfigScope, key: &str, value: &str) -> Result<Value> {
        let normalized_key = normalize_key(key)?;
        let typed_val = parse_typed_config_value(normalized_key, value)?;
        let value_json = serde_json::to_string(&typed_val)?;
        let now = now_unix_secs();
        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO ctx_economy_config (scope_key, key, value_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(scope_key, key) DO UPDATE SET
                    value_json = excluded.value_json,
                    updated_at = excluded.updated_at",
                params![scope.scope_key(), normalized_key, value_json, now],
            )?;
            Ok(typed_val)
        })
    }

    /// Remove a configuration override from the given scope. Returns `true` if a row was deleted.
    pub fn unset_key(&self, scope: &ConfigScope, key: &str) -> Result<bool> {
        let normalized_key = normalize_key(key)?;
        self.store.with_conn(|conn| {
            let changed = conn.execute(
                "DELETE FROM ctx_economy_config WHERE scope_key = ?1 AND key = ?2",
                params![scope.scope_key(), normalized_key],
            )?;
            Ok(changed > 0)
        })
    }

    /// List all stored key-value overrides for the given scope, ordered by key.
    pub fn list_keys(&self, scope: &ConfigScope) -> Result<BTreeMap<String, Value>> {
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT key, value_json FROM ctx_economy_config WHERE scope_key = ?1 ORDER BY key ASC",
            )?;
            let mut rows = stmt.query(params![scope.scope_key()])?;
            let mut out = BTreeMap::new();
            while let Some(row) = rows.next()? {
                let key: String = row.get(0)?;
                let raw: String = row.get(1)?;
                let val: Value = serde_json::from_str(&raw)?;
                out.insert(key, val);
            }
            Ok(out)
        })
    }

    /// Resolve effective configuration with precedence:
    /// env overrides -> per-repo DB -> `__global__` DB -> defaults.
    ///
    /// Pass `Some(&env_map)` in tests to avoid mutating global process environment variables.
    pub fn resolve(
        &self,
        repo_key: Option<&str>,
        env_override: Option<&BTreeMap<String, String>>,
    ) -> Result<EconomyConfig> {
        let mut cfg = EconomyConfig::default();

        let global_rows = self.list_keys(&ConfigScope::Global)?;
        for (k, v) in &global_rows {
            apply_json_kv(&mut cfg, k, v)?;
        }

        if let Some(rk) = repo_key.map(str::trim).filter(|s| !s.is_empty()) {
            let repo_rows = self.list_keys(&ConfigScope::Repo(rk.to_string()))?;
            for (k, v) in &repo_rows {
                apply_json_kv(&mut cfg, k, v)?;
            }
        }

        apply_env_overrides(&mut cfg, env_override)?;
        Ok(cfg)
    }
}

fn normalize_key(key: &str) -> Result<&'static str> {
    let trimmed = key.trim();
    KNOWN_CONFIG_KEYS
        .iter()
        .copied()
        .find(|known| *known == trimmed)
        .ok_or_else(|| CtxError::InvalidInput(format!("unknown economy config key '{trimmed}'")))
}

fn parse_bool_str(raw: &str) -> Result<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Ok(true),
        "0" | "false" | "no" | "off" => Ok(false),
        other => Err(CtxError::InvalidInput(format!(
            "invalid boolean value '{other}'"
        ))),
    }
}

fn strip_json_string_if_any(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Ok(Value::String(s)) = serde_json::from_str::<Value>(trimmed) {
        s
    } else {
        trimmed.to_string()
    }
}

fn parse_typed_config_value(key: &str, raw: &str) -> Result<Value> {
    let unquoted = strip_json_string_if_any(raw);
    match key {
        "enabled"
        | "shadow"
        | "history_import"
        | "output_steering"
        | "effort_routing"
        | "reasoning_drop"
        | "image_rescale" => Ok(Value::Bool(parse_bool_str(&unquoted)?)),
        "fold_mode" => {
            let mode = FoldMode::from_str(&unquoted)?;
            Ok(Value::String(mode.as_str().to_string()))
        }
        "verbosity_level" => {
            let level: u8 = unquoted.trim().parse().map_err(|_| {
                CtxError::InvalidInput(format!("invalid integer for '{key}': '{unquoted}'"))
            })?;
            if level > 4 {
                return Err(CtxError::InvalidInput(format!(
                    "invalid verbosity_level '{level}' (expected 0..=4)"
                )));
            }
            Ok(Value::Number(u64::from(level).into()))
        }
        "image_rescale_max_dim" => {
            let dim: u32 = unquoted.trim().parse().map_err(|_| {
                CtxError::InvalidInput(format!("invalid integer for '{key}': '{unquoted}'"))
            })?;
            if dim < 128 {
                return Err(CtxError::InvalidInput(format!(
                    "invalid image_rescale_max_dim '{dim}' (expected >= 128)"
                )));
            }
            Ok(Value::Number(u64::from(dim).into()))
        }
        "loop_guard" => {
            let mode = LoopGuardMode::from_str(&unquoted)?;
            Ok(Value::String(mode.as_str().to_string()))
        }
        "loop_guard_level" => {
            let level = LoopGuardLevel::from_str(&unquoted)?;
            Ok(Value::String(level.as_str().to_string()))
        }
        "env_facts" => {
            let mode = EnvFactsMode::from_str(&unquoted)?;
            Ok(Value::String(mode.as_str().to_string()))
        }
        "tool_prune" => {
            let mode = ToolPruneMode::from_str(&unquoted)?;
            Ok(Value::String(mode.as_str().to_string()))
        }
        "loop_guard_nudges"
        | "env_facts_propose_every"
        | "env_facts_max_facts"
        | "env_facts_max_tokens"
        | "tool_prune_evidence"
        | "tool_prune_min_sessions"
        | "tool_prune_sessions"
        | "tool_prune_quiet_minutes" => {
            let num: u64 = unquoted.trim().parse().map_err(|_| {
                CtxError::InvalidInput(format!("invalid integer for '{key}': '{unquoted}'"))
            })?;
            Ok(Value::Number(num.into()))
        }
        _ => Err(CtxError::InvalidInput(format!(
            "unknown economy config key '{key}'"
        ))),
    }
}

fn apply_json_kv(cfg: &mut EconomyConfig, key: &str, val: &Value) -> Result<()> {
    let as_str = || -> Result<String> {
        match val {
            Value::String(s) => Ok(s.clone()),
            Value::Bool(b) => Ok(b.to_string()),
            Value::Number(n) => Ok(n.to_string()),
            other => Err(CtxError::InvalidInput(format!(
                "invalid value for '{key}': {other}"
            ))),
        }
    };
    let as_usize = || -> Result<usize> {
        match val {
            Value::Number(n) => n
                .as_u64()
                .map(|v| v as usize)
                .ok_or_else(|| CtxError::InvalidInput(format!("invalid integer for '{key}'"))),
            Value::String(s) => s
                .trim()
                .parse::<usize>()
                .map_err(|_| CtxError::InvalidInput(format!("invalid integer for '{key}'"))),
            _ => Err(CtxError::InvalidInput(format!("invalid integer for '{key}'"))),
        }
    };

    match key {
        "enabled" => {
            cfg.enabled = match val {
                Value::Bool(b) => *b,
                _ => parse_bool_str(&as_str()?)?,
            };
        }
        "shadow" => {
            cfg.shadow = match val {
                Value::Bool(b) => *b,
                _ => parse_bool_str(&as_str()?)?,
            };
        }
        "history_import" => {
            cfg.history_import = match val {
                Value::Bool(b) => *b,
                _ => parse_bool_str(&as_str()?)?,
            };
        }
        "fold_mode" => cfg.fold_mode = FoldMode::from_str(&as_str()?)?,
        "output_steering" => {
            cfg.output_steering = match val {
                Value::Bool(b) => *b,
                _ => parse_bool_str(&as_str()?)?,
            };
        }
        "verbosity_level" => {
            let v = as_usize()?;
            if v > 4 {
                return Err(CtxError::InvalidInput(format!(
                    "invalid verbosity_level '{v}' (expected 0..=4)"
                )));
            }
            cfg.verbosity_level = v as u8;
        }
        "effort_routing" => {
            cfg.effort_routing = match val {
                Value::Bool(b) => *b,
                _ => parse_bool_str(&as_str()?)?,
            };
        }
        "reasoning_drop" => {
            cfg.reasoning_drop = match val {
                Value::Bool(b) => *b,
                _ => parse_bool_str(&as_str()?)?,
            };
        }
        "image_rescale" => {
            cfg.image_rescale = match val {
                Value::Bool(b) => *b,
                _ => parse_bool_str(&as_str()?)?,
            };
        }
        "image_rescale_max_dim" => {
            let dim = as_usize()?;
            if dim < 128 || dim > u32::MAX as usize {
                return Err(CtxError::InvalidInput(format!(
                    "invalid image_rescale_max_dim '{dim}' (expected >= 128)"
                )));
            }
            cfg.image_rescale_max_dim = dim as u32;
        }
        "loop_guard" => cfg.loop_guard = LoopGuardMode::from_str(&as_str()?)?,
        "loop_guard_level" => cfg.loop_guard_level = LoopGuardLevel::from_str(&as_str()?)?,
        "loop_guard_nudges" => cfg.loop_guard_nudges = as_usize()?,
        "env_facts" => cfg.env_facts = EnvFactsMode::from_str(&as_str()?)?,
        "env_facts_propose_every" => cfg.env_facts_propose_every = as_usize()?,
        "env_facts_max_facts" => cfg.env_facts_max_facts = as_usize()?,
        "env_facts_max_tokens" => cfg.env_facts_max_tokens = as_usize()?,
        "tool_prune" => cfg.tool_prune = ToolPruneMode::from_str(&as_str()?)?,
        "tool_prune_evidence" => cfg.tool_prune_evidence = as_usize()?,
        "tool_prune_min_sessions" => cfg.tool_prune_min_sessions = as_usize()?,
        "tool_prune_sessions" => cfg.tool_prune_sessions = as_usize()?,
        "tool_prune_quiet_minutes" => {
            cfg.tool_prune_quiet_minutes = match val {
                Value::Number(n) => n
                    .as_u64()
                    .ok_or_else(|| CtxError::InvalidInput(format!("invalid integer for '{key}'")))?,
                Value::String(s) => s
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| CtxError::InvalidInput(format!("invalid integer for '{key}'")))?,
                _ => {
                    return Err(CtxError::InvalidInput(format!(
                        "invalid integer for '{key}'"
                    )))
                }
            };
        }
        _ => {}
    }
    Ok(())
}

fn read_env(env_override: Option<&BTreeMap<String, String>>, name: &str) -> Option<String> {
    match env_override {
        Some(map) => map.get(name).cloned(),
        None => std::env::var(name).ok(),
    }
    .map(|v| v.trim().to_string())
    .filter(|v| !v.is_empty())
}

fn apply_env_overrides(
    cfg: &mut EconomyConfig,
    env_override: Option<&BTreeMap<String, String>>,
) -> Result<()> {
    if let Some(v) = read_env(env_override, "KITE_CTX_ECONOMY_DISABLE") {
        if parse_bool_str(&v)? {
            cfg.enabled = false;
        }
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_SHADOW") {
        cfg.shadow = parse_bool_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_LOOPGUARD") {
        cfg.loop_guard = LoopGuardMode::from_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_ENVFACTS") {
        cfg.env_facts = EnvFactsMode::from_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_TOOLPRUNE") {
        cfg.tool_prune = ToolPruneMode::from_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_LOOPGUARD_LEVEL") {
        cfg.loop_guard_level = LoopGuardLevel::from_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_LOOPGUARD_NUDGES") {
        cfg.loop_guard_nudges = v.parse().map_err(|_| {
            CtxError::InvalidInput(format!("invalid KITE_CTX_LOOPGUARD_NUDGES '{v}'"))
        })?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_TOOLPRUNE_QUIET_MINUTES") {
        cfg.tool_prune_quiet_minutes = v.parse().map_err(|_| {
            CtxError::InvalidInput(format!("invalid KITE_CTX_TOOLPRUNE_QUIET_MINUTES '{v}'"))
        })?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_HISTORY_IMPORT") {
        cfg.history_import = parse_bool_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_FOLD") {
        cfg.fold_mode = FoldMode::from_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_OUTPUT_STEERING") {
        cfg.output_steering = parse_bool_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_VERBOSITY") {
        let level: u8 = v.parse().map_err(|_| {
            CtxError::InvalidInput(format!("invalid KITE_CTX_VERBOSITY '{v}'"))
        })?;
        if level > 4 {
            return Err(CtxError::InvalidInput(format!(
                "invalid KITE_CTX_VERBOSITY '{level}' (expected 0..=4)"
            )));
        }
        cfg.verbosity_level = level;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_EFFORT_ROUTING") {
        cfg.effort_routing = parse_bool_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_REASONING_DROP") {
        cfg.reasoning_drop = parse_bool_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_IMAGE_RESCALE") {
        cfg.image_rescale = parse_bool_str(&v)?;
    }
    if let Some(v) = read_env(env_override, "KITE_CTX_IMAGE_MAX_DIM") {
        let dim: u32 = v.parse().map_err(|_| {
            CtxError::InvalidInput(format!("invalid KITE_CTX_IMAGE_MAX_DIM '{v}'"))
        })?;
        if dim < 128 {
            return Err(CtxError::InvalidInput(format!(
                "invalid KITE_CTX_IMAGE_MAX_DIM '{dim}' (expected >= 128)"
            )));
        }
        cfg.image_rescale_max_dim = dim;
    }
    Ok(())
}

/// Derive a canonical repository key using git common-dir remote/root canonicalization so
/// worktrees and separate clones of the same repository share one key, falling back to
/// [`derive_project_key`] for non-git directories.
pub fn derive_canonical_repo_key(dir: &Path) -> String {
    if dir.as_os_str().is_empty() || !dir.exists() {
        return derive_project_key(dir);
    }

    let target_dir = if dir.is_file() {
        dir.parent().unwrap_or(dir)
    } else {
        dir
    };

    if let Some(remote_url) = git_stdout(target_dir, &["config", "--get", "remote.origin.url"]) {
        if let Some((slug, canonical_remote)) = canonicalize_git_remote(&remote_url) {
            let digest = sha256_hex(&canonical_remote);
            return format!("{slug}-{}", &digest[..8]);
        }
    }

    if let Some(common_dir_raw) = git_stdout(target_dir, &["rev-parse", "--git-common-dir"]) {
        let common_path = {
            let p = PathBuf::from(&common_dir_raw);
            if p.is_absolute() {
                p
            } else {
                target_dir.join(p)
            }
        };
        let canonical_common = std::fs::canonicalize(&common_path).unwrap_or(common_path);
        let root_for_slug = if canonical_common
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case(".git"))
        {
            canonical_common.parent().unwrap_or(&canonical_common)
        } else {
            canonical_common.as_path()
        };
        let slug = slugify_name(
            root_for_slug
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("repo"),
        );
        let common_norm = canonical_common
            .to_string_lossy()
            .replace('\\', "/")
            .to_ascii_lowercase();
        let digest = sha256_hex(&common_norm);
        return format!("{slug}-{}", &digest[..8]);
    }

    derive_project_key(dir)
}

fn git_stdout(dir: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = crate::hidden_command("git");
    cmd.arg("-C").arg(dir).args(args);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

fn canonicalize_git_remote(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }

    let without_git = trimmed.strip_suffix(".git").unwrap_or(trimmed);
    let normalized = if let Some(rest) = without_git
        .strip_prefix("https://")
        .or_else(|| without_git.strip_prefix("http://"))
        .or_else(|| without_git.strip_prefix("ssh://"))
        .or_else(|| without_git.strip_prefix("git://"))
    {
        let without_user = rest.split('@').next_back().unwrap_or(rest);
        without_user.to_ascii_lowercase()
    } else if let Some((left, right)) = without_git.split_once(':') {
        // SCP-style git@github.com:org/repo
        let host = left.split('@').next_back().unwrap_or(left);
        format!("{host}/{}", right.trim_start_matches('/')).to_ascii_lowercase()
    } else {
        without_git.replace('\\', "/").to_ascii_lowercase()
    };

    let repo_name = normalized
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("repo");
    Some((slugify_name(repo_name), normalized))
}

fn slugify_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() {
            out.push(lower);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "repo".to_string()
    } else {
        out
    }
}

/// Record the latest activity timestamp for `(repo_key, scope_target)` in `repo_activity`
/// to power the KV-cache quiet window for tool pruning.
pub fn record_repo_activity(
    store: &ContextStore,
    repo_key: &str,
    scope_target: &str,
    now_secs: i64,
) -> Result<()> {
    store.with_conn(|conn| {
        conn.execute(
            "INSERT INTO repo_activity (repo_key, scope_target, last_activity_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(repo_key, scope_target) DO UPDATE SET
                last_activity_at = MAX(repo_activity.last_activity_at, excluded.last_activity_at)",
            params![repo_key, scope_target, now_secs],
        )?;
        Ok(())
    })
}

/// Fetch the latest recorded activity timestamp for `(repo_key, scope_target)`.
pub fn last_repo_activity(
    store: &ContextStore,
    repo_key: &str,
    scope_target: &str,
) -> Result<Option<i64>> {
    store.with_conn(|conn| {
        let ts: Option<i64> = conn
            .query_row(
                "SELECT last_activity_at FROM repo_activity WHERE repo_key = ?1 AND scope_target = ?2",
                params![repo_key, scope_target],
                |r| r.get(0),
            )
            .optional()?;
        Ok(ts)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        let out = crate::hidden_command("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .expect("git must execute");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn resolves_precedence_env_over_repo_over_global_over_defaults() {
        let store = ContextStore::open_in_memory().unwrap();
        let cfg_store = EconomyConfigStore::new(store);

        // 1. Defaults
        let defaults = cfg_store.resolve(Some("repo-a"), Some(&BTreeMap::new())).unwrap();
        assert!(defaults.enabled);
        assert!(!defaults.shadow);
        assert_eq!(defaults.loop_guard, LoopGuardMode::On);
        assert_eq!(defaults.loop_guard_level, LoopGuardLevel::Default);
        assert_eq!(defaults.loop_guard_nudges, 1);
        assert_eq!(defaults.env_facts, EnvFactsMode::EnvFacts);
        assert_eq!(defaults.env_facts_propose_every, 3);
        assert_eq!(defaults.env_facts_max_facts, 4);
        assert_eq!(defaults.env_facts_max_tokens, 150);
        assert_eq!(defaults.tool_prune, ToolPruneMode::Auto);
        assert_eq!(defaults.tool_prune_evidence, 10);
        assert_eq!(defaults.tool_prune_min_sessions, 2);
        assert_eq!(defaults.tool_prune_sessions, 5);
        assert_eq!(defaults.tool_prune_quiet_minutes, 60);
        assert!(!defaults.history_import);

        // 2. Global overrides defaults
        cfg_store
            .set_key(&ConfigScope::Global, "loop_guard_level", "conservative")
            .unwrap();
        cfg_store
            .set_key(&ConfigScope::Global, "tool_prune", "propose")
            .unwrap();
        let with_global = cfg_store.resolve(Some("repo-a"), Some(&BTreeMap::new())).unwrap();
        assert_eq!(with_global.loop_guard_level, LoopGuardLevel::Conservative);
        assert_eq!(with_global.tool_prune, ToolPruneMode::Propose);

        // 3. Per-repo overrides global (and does not leak to repo-b)
        cfg_store
            .set_key(
                &ConfigScope::Repo("repo-a".to_string()),
                "loop_guard_level",
                "aggressive",
            )
            .unwrap();
        cfg_store
            .set_key(&ConfigScope::Repo("repo-a".to_string()), "tool_prune_quiet_minutes", "15")
            .unwrap();
        let with_repo_a = cfg_store.resolve(Some("repo-a"), Some(&BTreeMap::new())).unwrap();
        assert_eq!(with_repo_a.loop_guard_level, LoopGuardLevel::Aggressive);
        assert_eq!(with_repo_a.tool_prune, ToolPruneMode::Propose);
        assert_eq!(with_repo_a.tool_prune_quiet_minutes, 15);

        let with_repo_b = cfg_store.resolve(Some("repo-b"), Some(&BTreeMap::new())).unwrap();
        assert_eq!(with_repo_b.loop_guard_level, LoopGuardLevel::Conservative);
        assert_eq!(with_repo_b.tool_prune_quiet_minutes, 60);

        // 4. Env overrides repo + global
        let mut env = BTreeMap::new();
        env.insert("KITE_CTX_ECONOMY_DISABLE".to_string(), "1".to_string());
        env.insert("KITE_CTX_SHADOW".to_string(), "1".to_string());
        env.insert("KITE_CTX_LOOPGUARD".to_string(), "off".to_string());
        env.insert("KITE_CTX_ENVFACTS".to_string(), "on".to_string());
        env.insert("KITE_CTX_TOOLPRUNE".to_string(), "off".to_string());
        env.insert("KITE_CTX_LOOPGUARD_LEVEL".to_string(), "default".to_string());
        env.insert("KITE_CTX_LOOPGUARD_NUDGES".to_string(), "3".to_string());
        env.insert("KITE_CTX_TOOLPRUNE_QUIET_MINUTES".to_string(), "90".to_string());
        env.insert("KITE_CTX_HISTORY_IMPORT".to_string(), "1".to_string());

        let with_env = cfg_store.resolve(Some("repo-a"), Some(&env)).unwrap();
        assert!(!with_env.enabled);
        assert!(with_env.shadow);
        assert_eq!(with_env.loop_guard, LoopGuardMode::Off);
        assert_eq!(with_env.env_facts, EnvFactsMode::On);
        assert_eq!(with_env.tool_prune, ToolPruneMode::Off);
        assert_eq!(with_env.loop_guard_level, LoopGuardLevel::Default);
        assert_eq!(with_env.loop_guard_nudges, 3);
        assert_eq!(with_env.tool_prune_quiet_minutes, 90);
        assert!(with_env.history_import);
    }

    #[test]
    fn set_get_list_unset_round_trip_and_rejects_invalid_inputs() {
        let store = ContextStore::open_in_memory().unwrap();
        let cfg_store = EconomyConfigStore::new(store);
        let scope = ConfigScope::Repo("kite".to_string());

        let set_val = cfg_store.set_key(&scope, "env_facts", "on").unwrap();
        assert_eq!(set_val, Value::String("on".to_string()));
        assert_eq!(
            cfg_store.get_raw(&scope, "env_facts").unwrap(),
            Some(Value::String("on".to_string()))
        );

        cfg_store.set_key(&scope, "shadow", "true").unwrap();
        let listed = cfg_store.list_keys(&scope).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed.get("shadow"), Some(&Value::Bool(true)));

        assert!(cfg_store.unset_key(&scope, "env_facts").unwrap());
        assert!(!cfg_store.unset_key(&scope, "env_facts").unwrap());
        assert_eq!(cfg_store.get_raw(&scope, "env_facts").unwrap(), None);

        assert!(cfg_store.set_key(&scope, "unknown_key", "1").is_err());
        assert!(cfg_store.set_key(&scope, "tool_prune", "invalid").is_err());
        assert!(cfg_store.set_key(&scope, "tool_prune_quiet_minutes", "abc").is_err());
    }

    #[test]
    fn derives_identical_canonical_repo_key_across_worktrees_and_clones() {
        let tmp = tempfile::tempdir().unwrap();
        let main_repo = tmp.path().join("my-repo");
        std::fs::create_dir_all(&main_repo).unwrap();
        git(&main_repo, &["init"]);
        git(&main_repo, &["config", "user.email", "test@kite.dev"]);
        git(&main_repo, &["config", "user.name", "Kite Test"]);
        std::fs::write(main_repo.join("README.md"), "hello").unwrap();
        git(&main_repo, &["add", "README.md"]);
        git(&main_repo, &["commit", "-m", "init"]);

        let worktree_dir = tmp.path().join("my-repo-wt");
        let wt_str = worktree_dir.to_string_lossy().to_string();
        git(&main_repo, &["worktree", "add", &wt_str, "-b", "wt-branch"]);

        let main_key = derive_canonical_repo_key(&main_repo);
        let wt_key = derive_canonical_repo_key(&worktree_dir);
        assert_eq!(main_key, wt_key, "worktrees without remote must share canonical repo key");
        assert!(main_key.starts_with("my-repo-"));

        // Adding equivalent HTTPS vs SSH remotes must also canonicalize identically
        let clone_a = tmp.path().join("clone-a");
        let clone_b = tmp.path().join("clone-b");
        std::fs::create_dir_all(&clone_a).unwrap();
        std::fs::create_dir_all(&clone_b).unwrap();
        git(&clone_a, &["init"]);
        git(&clone_b, &["init"]);
        git(&clone_a, &["remote", "add", "origin", "https://github.com/KiteOrg/KiteApp.git"]);
        git(&clone_b, &["remote", "add", "origin", "git@github.com:kiteorg/kiteapp"]);

        let key_a = derive_canonical_repo_key(&clone_a);
        let key_b = derive_canonical_repo_key(&clone_b);
        assert_eq!(key_a, key_b);
        assert!(key_a.starts_with("kiteapp-"));

        // Non-git fallback
        let plain = tmp.path().join("plain-folder");
        std::fs::create_dir_all(&plain).unwrap();
        assert_eq!(derive_canonical_repo_key(&plain), "plain-folder");
    }

    #[test]
    fn records_and_reads_monotonic_repo_activity() {
        let store = ContextStore::open_in_memory().unwrap();
        assert_eq!(last_repo_activity(&store, "kite", "kite-dispatch").unwrap(), None);

        record_repo_activity(&store, "kite", "kite-dispatch", 1_000).unwrap();
        assert_eq!(
            last_repo_activity(&store, "kite", "kite-dispatch").unwrap(),
            Some(1_000)
        );

        // Older timestamps must not regress last_activity_at
        record_repo_activity(&store, "kite", "kite-dispatch", 900).unwrap();
        assert_eq!(
            last_repo_activity(&store, "kite", "kite-dispatch").unwrap(),
            Some(1_000)
        );

        record_repo_activity(&store, "kite", "kite-dispatch", 1_500).unwrap();
        assert_eq!(
            last_repo_activity(&store, "kite", "kite-dispatch").unwrap(),
            Some(1_500)
        );
    }

    #[test]
    fn resolves_v8_fold_steering_and_image_knobs_with_validation() {
        let store = ContextStore::open_in_memory().unwrap();
        let cfg_store = EconomyConfigStore::new(store);

        // 1. Defaults
        let defaults = cfg_store.resolve(Some("repo-x"), Some(&BTreeMap::new())).unwrap();
        assert_eq!(defaults.fold_mode, FoldMode::Auto);
        assert!(defaults.output_steering);
        assert_eq!(defaults.verbosity_level, 2);
        assert!(defaults.effort_routing);
        assert!(defaults.reasoning_drop);
        assert!(defaults.image_rescale);
        assert_eq!(defaults.image_rescale_max_dim, 1280);

        // 2. Global + Repo precedence
        cfg_store
            .set_key(&ConfigScope::Global, "verbosity_level", "4")
            .unwrap();
        cfg_store
            .set_key(&ConfigScope::Global, "fold_mode", "off")
            .unwrap();
        cfg_store
            .set_key(&ConfigScope::Repo("repo-x".to_string()), "verbosity_level", "1")
            .unwrap();
        cfg_store
            .set_key(
                &ConfigScope::Repo("repo-x".to_string()),
                "image_rescale_max_dim",
                "1024",
            )
            .unwrap();
        cfg_store
            .set_key(
                &ConfigScope::Repo("repo-x".to_string()),
                "output_steering",
                "off",
            )
            .unwrap();

        let repo_x = cfg_store.resolve(Some("repo-x"), Some(&BTreeMap::new())).unwrap();
        assert_eq!(repo_x.fold_mode, FoldMode::Off);
        assert!(!repo_x.output_steering);
        assert_eq!(repo_x.verbosity_level, 1);
        assert_eq!(repo_x.image_rescale_max_dim, 1024);

        let repo_y = cfg_store.resolve(Some("repo-y"), Some(&BTreeMap::new())).unwrap();
        assert_eq!(repo_y.fold_mode, FoldMode::Off);
        assert!(repo_y.output_steering);
        assert_eq!(repo_y.verbosity_level, 4);
        assert_eq!(repo_y.image_rescale_max_dim, 1280);

        // 3. Env overrides all
        let mut env = BTreeMap::new();
        env.insert("KITE_CTX_FOLD".to_string(), "auto".to_string());
        env.insert("KITE_CTX_OUTPUT_STEERING".to_string(), "on".to_string());
        env.insert("KITE_CTX_VERBOSITY".to_string(), "3".to_string());
        env.insert("KITE_CTX_EFFORT_ROUTING".to_string(), "off".to_string());
        env.insert("KITE_CTX_REASONING_DROP".to_string(), "0".to_string());
        env.insert("KITE_CTX_IMAGE_RESCALE".to_string(), "false".to_string());
        env.insert("KITE_CTX_IMAGE_MAX_DIM".to_string(), "768".to_string());

        let with_env = cfg_store.resolve(Some("repo-x"), Some(&env)).unwrap();
        assert_eq!(with_env.fold_mode, FoldMode::Auto);
        assert!(with_env.output_steering);
        assert_eq!(with_env.verbosity_level, 3);
        assert!(!with_env.effort_routing);
        assert!(!with_env.reasoning_drop);
        assert!(!with_env.image_rescale);
        assert_eq!(with_env.image_rescale_max_dim, 768);

        // 4. Validation rejections (CLI/IPC & env)
        let scope = ConfigScope::Repo("repo-x".to_string());
        assert!(cfg_store.set_key(&scope, "verbosity_level", "5").is_err());
        assert!(cfg_store.set_key(&scope, "verbosity_level", "-1").is_err());
        assert!(cfg_store.set_key(&scope, "image_rescale_max_dim", "127").is_err());
        assert!(cfg_store.set_key(&scope, "image_rescale_max_dim", "0").is_err());
        assert!(cfg_store.set_key(&scope, "fold_mode", "invalid").is_err());
        assert!(cfg_store.set_key(&scope, "output_steering", "maybe").is_err());

        let mut bad_env = BTreeMap::new();
        bad_env.insert("KITE_CTX_VERBOSITY".to_string(), "9".to_string());
        assert!(cfg_store.resolve(Some("repo-x"), Some(&bad_env)).is_err());

        let mut bad_dim_env = BTreeMap::new();
        bad_dim_env.insert("KITE_CTX_IMAGE_MAX_DIM".to_string(), "64".to_string());
        assert!(cfg_store.resolve(Some("repo-x"), Some(&bad_dim_env)).is_err());

        // 5. Backwards-compatible serde deserialization of legacy JSON missing new fields
        let legacy_json = r#"{"enabled":true,"shadow":false}"#;
        let parsed: EconomyConfig = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(parsed.fold_mode, FoldMode::Auto);
        assert!(parsed.output_steering);
        assert_eq!(parsed.verbosity_level, 2);
        assert_eq!(parsed.image_rescale_max_dim, 1280);
    }
}
