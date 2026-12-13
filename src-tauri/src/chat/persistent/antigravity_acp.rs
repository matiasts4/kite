//! Shared multiplexed `agy acp --stdio` daemon pool and session transport.
//!
//! Multiple Antigravity conversations and subagents sharing a connection and
//! environment fingerprint multiplex onto a single long-lived `agy acp --stdio
//! --disable-telemetry` process wrapped in Kite's `HiddenChild` Job Object.
//! A background stdout reader demultiplexes JSON-RPC responses by `"id"` and
//! routes notifications (`session/update`, `session/request_permission`, etc.)
//! by `sessionId` into per-session bounded event queues.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::chat::drivers::{declaration, DriverProbe, SystemDriverProbe};
use crate::chat::runtime::bounded_notice;
use crate::chat::session::{
    parse_available_commands_update, SessionTransport, SlashCommandInfo, TransportEvent,
    TransportSpec,
};
use crate::chat::acp_engine::pool::SHARED_DAEMON_STRIP_ENV_KEYS;
use crate::chat::utils::chat_log;
use crate::hidden_exec::{spawn_streaming_with_owned_env_and_strips, HiddenChild};

use super::antigravity::ParsedLine;
use super::controls::{
    frame_schema, push_bounded, read_tail, tail_detail, unhandled_request_reply,
    verify_driver_version, ANTIGRAVITY_DRIVER, PersistentControls,
};

/// Customization tier for multiplexed Antigravity ACP daemons.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum DaemonTier {
    #[default]
    Full,
    Slim,
}

/// Observed CLI flags for the multiplexed Antigravity ACP server.
/// `--process-per-session` is intentionally omitted so sessions multiplex in-process.
pub const AGY_ACP_ARGS: [&str; 3] = ["acp", "--stdio", "--disable-telemetry"];

/// Observed CLI flags for lightweight/scoped subagent ACP daemons that skip
/// loading user-installed default customizations and plugins.
pub const AGY_ACP_SLIM_ARGS: [&str; 4] = [
    "acp",
    "--stdio",
    "--disable-telemetry",
    "--include-default-customizations=false",
];

/// Returns the CLI argument slice for the given [`DaemonTier`].
pub fn agy_acp_args_for_tier(tier: DaemonTier) -> &'static [&'static str] {
    match tier {
        DaemonTier::Full => &AGY_ACP_ARGS,
        DaemonTier::Slim => &AGY_ACP_SLIM_ARGS,
    }
}

fn normalize_acp_dir_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let slash = stripped.replace('\\', "/");
    let trimmed = slash.trim_end_matches('/');
    if cfg!(windows) {
        trimmed.to_ascii_lowercase()
    } else {
        trimmed.to_string()
    }
}

fn clean_acp_dir_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        crate::chat::subagents::normalize_native_path(path)
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

fn is_reparse_or_symlink(path: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn collapse_external_package_root(target: &Path) -> PathBuf {
    // Collapse monorepo linked packages (e.g. `.../canto-ui/packages/ui` and `.../packages/icons`)
    // into their shared parent workspace root (`.../canto-ui`) so argv stays minimal and deduped.
    if let Some(parent) = target.parent() {
        if parent
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|name| matches!(name, "packages" | "libs" | "crates"))
        {
            if let Some(grand) = parent.parent() {
                if grand.is_dir() && grand.join("package.json").is_file() {
                    return clean_acp_dir_path(grand);
                }
            }
        }
    }
    clean_acp_dir_path(target)
}

fn collect_external_node_modules_roots(scan_root: &Path, limit: usize) -> Vec<PathBuf> {
    let nm_dir = scan_root.join("node_modules");
    if !nm_dir.is_dir() {
        return Vec::new();
    }
    let scan_key = normalize_acp_dir_key(&std::fs::canonicalize(scan_root).unwrap_or_else(|_| scan_root.to_path_buf()));
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<PathBuf> = Vec::new();

    let mut inspect_entry = |entry_path: &Path| -> bool {
        if out.len() >= limit {
            return true;
        }
        if !is_reparse_or_symlink(entry_path) {
            return false;
        }
        let Ok(real) = std::fs::canonicalize(entry_path) else {
            return false;
        };
        if !real.is_dir() {
            return false;
        }
        let real_clean = clean_acp_dir_path(&real);
        let real_key = normalize_acp_dir_key(&real_clean);
        if real_key == scan_key || real_key.starts_with(&format!("{scan_key}/")) {
            return false;
        }
        let root = collapse_external_package_root(&real_clean);
        let root_key = normalize_acp_dir_key(&root);
        if root_key == scan_key || root_key.starts_with(&format!("{scan_key}/")) {
            return false;
        }
        if seen.insert(root_key) {
            out.push(root);
        }
        out.len() >= limit
    };

    let Ok(entries) = std::fs::read_dir(&nm_dir) else {
        return out;
    };
    'outer: for entry in entries.flatten().take(128) {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('@') && !is_reparse_or_symlink(&path) && path.is_dir() {
            if let Ok(scoped) = std::fs::read_dir(&path) {
                for sub in scoped.flatten().take(32) {
                    if inspect_entry(&sub.path()) {
                        break 'outer;
                    }
                }
            }
        } else if inspect_entry(&path) {
            break 'outer;
        }
    }
    out.sort();
    out
}

/// Resolves deterministic `--add-dir` workspace roots for a shared `agy acp` daemon:
/// 1. The canonical Git repository root when `cwd` is inside a linked worktree (so shared
///    `CARGO_TARGET_DIR` and `node_modules` remain accessible to sandboxed commands).
/// 2. External symlink/junction package roots under `node_modules/` (such as sibling UI monorepos).
pub fn resolve_acp_additional_dirs(cwd: Option<&Path>) -> Vec<PathBuf> {
    let Some(dir) = cwd.filter(|p| p.is_dir()) else {
        return Vec::new();
    };
    let cwd_real = clean_acp_dir_path(&std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf()));
    let cwd_key = normalize_acp_dir_key(&cwd_real);
    let mut seen: HashSet<String> = HashSet::new();
    seen.insert(cwd_key);

    let mut out: Vec<PathBuf> = Vec::new();
    let canonical_repo = crate::chat::subagents::resolve_canonical_git_repo_root(dir)
        .filter(|p| p.is_dir())
        .map(|p| clean_acp_dir_path(&std::fs::canonicalize(&p).unwrap_or(p)));

    if let Some(ref repo_root) = canonical_repo {
        let key = normalize_acp_dir_key(repo_root);
        if seen.insert(key) {
            out.push(repo_root.clone());
        }
    }

    let scan_root = canonical_repo.as_deref().unwrap_or(&cwd_real);
    for ext in collect_external_node_modules_roots(scan_root, 6) {
        let key = normalize_acp_dir_key(&ext);
        if seen.insert(key) {
            out.push(ext);
        }
    }
    out
}

/// Builds the full CLI argument list for spawning a shared `agy acp` daemon, including
/// deterministic `--add-dir` roots derived from `cwd`.
pub fn agy_acp_spawn_args_for_cwd(tier: DaemonTier, cwd: Option<&Path>) -> Vec<String> {
    let mut args: Vec<String> = agy_acp_args_for_tier(tier)
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    for dir in resolve_acp_additional_dirs(cwd) {
        args.push("--add-dir".to_string());
        args.push(dir.to_string_lossy().to_string());
    }
    args
}

pub const DEFAULT_AGY_MAX_SESSIONS_PER_SHARD: usize = 5;
pub const DEFAULT_AGY_MAX_LIFETIME_SESSIONS: usize = 36;
pub const DEFAULT_AGY_SHARD_RSS_SOFT_MB: u64 = 768;

fn parse_clamped_usize(raw: Option<&str>, default: usize, min: usize, max: usize) -> usize {
    raw.and_then(|v| v.trim().parse::<usize>().ok())
        .map(|n| n.clamp(min, max))
        .unwrap_or(default)
}

fn parse_clamped_u64(raw: Option<&str>, default: u64, min: u64, max: u64) -> u64 {
    raw.and_then(|v| v.trim().parse::<u64>().ok())
        .map(|n| n.clamp(min, max))
        .unwrap_or(default)
}

/// Maximum time to wait for synchronous ACP control requests (`initialize`,
/// `session/new`, `session/set_config_option`).
pub const AGY_ACP_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

/// Extended timeout for `session/load` because replaying long transcripts and
/// initializing configured MCP servers can legitimately exceed the 15s control RPC budget.
pub const AGY_ACP_SESSION_LOAD_TIMEOUT: Duration = Duration::from_secs(45);

/// Best-effort bounded wait for `session/close` on explicit `stop()`.
const AGY_ACP_CLOSE_TIMEOUT: Duration = Duration::from_millis(750);

/// Pool key: `(connection_id_or_default, tier, env_fingerprint)`.
pub type AgyAcpPoolKey = (String, DaemonTier, String);

/// Resolves the Antigravity CLI binary for ACP multiplexing.
pub fn resolve_antigravity_acp_program() -> Result<PathBuf, String> {
    crate::chat::utils::resolve_agy_bin().ok_or_else(|| {
        "Antigravity CLI (agy) is not installed; a shared ACP daemon cannot start without it"
            .to_string()
    })
}

const AGY_PER_THREAD_ENV_KEYS: &[&str] = &[
    "KITE_THREAD_ID",
    "KITE_SESSION_ID",
    "KITE_MODEL",
    "KITE_AGENT_NAME",
    "KITE_SUBAGENT_ROLE",
    "KITE_SWARM_MEMBER",
    "KITE_ROLE",
    "KITE_WORKSPACE_ID",
    "KITE_PROJECT",
    "KITE_AGENT_ID",
    "KITE_ALLOW_SCHEDULING",
    "KITE_ALLOW_MESSAGING",
    "KITE_DISABLED_PLUGINS",
    "KITE_TOOL_POLICIES",
    "KITE_AUTHORIZED_ROOTS",
    "KITE_ACTIVE_SIDECARS_JSON",
];

const AGY_EXTRA_STRIP_ENV_KEYS: &[&str] = &[
    "KITE_SUBAGENT_ROLE",
    "KITE_SWARM_MEMBER",
    "KITE_ROLE",
    "KITE_WORKSPACE_ID",
    "KITE_PROJECT",
    "KITE_AGENT_ID",
    "KITE_ALLOW_SCHEDULING",
    "KITE_ALLOW_MESSAGING",
    "KITE_DISABLED_PLUGINS",
    "KITE_TOOL_POLICIES",
    "KITE_AUTHORIZED_ROOTS",
    "KITE_ACTIVE_SIDECARS_JSON",
];

fn is_per_thread_env_key(key: &str) -> bool {
    AGY_PER_THREAD_ENV_KEYS
        .iter()
        .any(|per_thread| key.eq_ignore_ascii_case(per_thread))
        || key.eq_ignore_ascii_case("KITE_ADDRESS")
        || key.eq_ignore_ascii_case("KITE_CONNECTION_ID")
        || key.eq_ignore_ascii_case("KITE_THREAD_MODE")
        || key.eq_ignore_ascii_case("KITE_MULTIPLEXED_DAEMON")
        || key.eq_ignore_ascii_case("KITE_DAEMON_TIER")
        || key.eq_ignore_ascii_case("AGY_CLI_DISABLE_AUTO_UPDATE")
}

/// Scrubs per-thread identity and policy variables (`KITE_ADDRESS`, `KITE_THREAD_ID`,
/// `KITE_SESSION_ID`, `KITE_MODEL`, `KITE_AGENT_NAME`, `KITE_SUBAGENT_ROLE`, `KITE_SWARM_MEMBER`,
/// `KITE_ROLE`, `KITE_WORKSPACE_ID`, `KITE_PROJECT`, `KITE_AGENT_ID`, `KITE_ALLOW_SCHEDULING`,
/// `KITE_ALLOW_MESSAGING`, `KITE_DISABLED_PLUGINS`, `KITE_TOOL_POLICIES`, `KITE_AUTHORIZED_ROOTS`,
/// `KITE_ACTIVE_SIDECARS_JSON`) before spawning a shared multiplexed daemon so Thread #1's
/// identity never leaks to sibling sessions or shared stdio MCP children, while preserving Thread
/// Mode detection via `KITE_THREAD_MODE=1` and `KITE_MULTIPLEXED_DAEMON=1`.
pub fn shared_daemon_env(extra_env: &[(String, String)]) -> Vec<(String, String)> {
    let mut is_thread_mode = false;
    let mut out: Vec<(String, String)> = Vec::with_capacity(extra_env.len() + 2);
    for (key, value) in extra_env {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.eq_ignore_ascii_case("KITE_ADDRESS") {
            if value.trim().starts_with("thread:") {
                is_thread_mode = true;
            }
            continue;
        }
        if AGY_PER_THREAD_ENV_KEYS
            .iter()
            .any(|per_thread| trimmed.eq_ignore_ascii_case(per_thread))
        {
            continue;
        }
        if trimmed.eq_ignore_ascii_case("KITE_THREAD_MODE") && value.trim() == "1" {
            is_thread_mode = true;
        }
        if trimmed.eq_ignore_ascii_case("KITE_DISPATCH") && value.trim() == "1" {
            is_thread_mode = true;
        }
        if trimmed.eq_ignore_ascii_case("KITE_THREAD_MODE")
            || trimmed.eq_ignore_ascii_case("KITE_MULTIPLEXED_DAEMON")
        {
            continue;
        }
        out.push((key.clone(), value.clone()));
    }
    if is_thread_mode {
        out.push(("KITE_THREAD_MODE".to_string(), "1".to_string()));
    }
    out.push(("KITE_MULTIPLEXED_DAEMON".to_string(), "1".to_string()));
    out
}

/// Computes a stable SHA-256 fingerprint for daemon-scoped environment overrides,
/// excluding per-thread correlation identifiers so parallel threads share one daemon.
pub fn compute_env_fingerprint(extra_env: &[(String, String)]) -> String {
    let mut normalized: BTreeMap<String, String> = BTreeMap::new();
    for (raw_key, raw_val) in extra_env {
        let trimmed_key = raw_key.trim();
        if trimmed_key.is_empty() || is_per_thread_env_key(trimmed_key) {
            continue;
        }
        let key = if cfg!(windows) {
            trimmed_key.to_ascii_uppercase()
        } else {
            trimmed_key.to_string()
        };
        normalized.insert(key, raw_val.clone());
    }
    if normalized.is_empty() {
        return "default".to_string();
    }
    let mut hasher = Sha256::new();
    for (key, value) in &normalized {
        hasher.update(key.as_bytes());
        hasher.update(b"=");
        hasher.update(value.as_bytes());
        hasher.update(b"\0");
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

/// Derives the pool key `(connection_id_or_default, DaemonTier::Full, env_fingerprint)`
/// from a connection id and environment override list.
#[allow(dead_code)]
pub fn pool_key_for(connection_id: Option<&str>, extra_env: &[(String, String)]) -> AgyAcpPoolKey {
    pool_key_for_tier(connection_id, DaemonTier::Full, extra_env)
}

/// Derives the pool key `(connection_id_or_default, tier, env_fingerprint)` from
/// a connection id, customization tier, and environment override list.
pub fn pool_key_for_tier(
    connection_id: Option<&str>,
    tier: DaemonTier,
    extra_env: &[(String, String)],
) -> AgyAcpPoolKey {
    let conn = connection_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            extra_env
                .iter()
                .rev()
                .find(|(k, _)| k.eq_ignore_ascii_case("KITE_CONNECTION_ID"))
                .map(|(_, v)| v.trim())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("default")
        .to_string();
    (conn, tier, compute_env_fingerprint(extra_env))
}

fn rpc_line(id: u64, method: &str, params: Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    })
    .to_string()
}

pub fn agy_acp_initialize_line(id: u64) -> String {
    rpc_line(
        id,
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientCapabilities": {}
        }),
    )
}

fn extract_spec_env(extra_env: &[(String, String)], keys: &[&str]) -> Option<String> {
    extra_env.iter().rev().find_map(|(k, v)| {
        if keys.iter().any(|candidate| k.eq_ignore_ascii_case(candidate)) {
            let trimmed = v.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        } else {
            None
        }
    })
}

fn insert_enabled_mcp_server_names_from_file(
    path: &Path,
    plugin_dir_prefix: Option<&str>,
    out: &mut HashSet<String>,
) {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
        return;
    };
    let Some(map) = parsed
        .get("mcpServers")
        .or_else(|| parsed.get("mcp_servers"))
        .and_then(Value::as_object)
    else {
        return;
    };
    for (raw_name, cfg_val) in map {
        let clean = raw_name.trim();
        if clean.is_empty() {
            continue;
        }
        if let Some(obj) = cfg_val.as_object() {
            if obj.get("disabled").and_then(Value::as_bool) == Some(true)
                || obj.get("enabled").and_then(Value::as_bool) == Some(false)
            {
                continue;
            }
        }
        let lower = clean.to_ascii_lowercase();
        if let Some(prefix) = plugin_dir_prefix.map(str::trim).filter(|s| !s.is_empty()) {
            out.insert(format!("{}_{}", prefix.to_ascii_lowercase(), lower));
        }
        out.insert(lower);
    }
}

/// Collects lowercased MCP server names already configured on disk across
/// Antigravity's global configs and installed plugins
/// (`~/.gemini/config/mcp_config.json`, `~/.gemini/settings.json`,
/// `~/.gemini/config/plugins/*/mcp_config.json`) so `session/new` / `session/load`
/// does not double-register them via `/mcp/pool/<name>`.
pub fn collect_configured_antigravity_mcp_names(home: &Path) -> HashSet<String> {
    let mut names = HashSet::new();
    let gemini_dir = home.join(".gemini");
    insert_enabled_mcp_server_names_from_file(
        &gemini_dir.join("config").join("mcp_config.json"),
        None,
        &mut names,
    );
    insert_enabled_mcp_server_names_from_file(&gemini_dir.join("settings.json"), None, &mut names);

    let plugins_dir = gemini_dir.join("config").join("plugins");
    if let Ok(entries) = std::fs::read_dir(&plugins_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let dir_name = entry.file_name().to_string_lossy().to_string();
            insert_enabled_mcp_server_names_from_file(
                &path.join("mcp_config.json"),
                Some(&dir_name),
                &mut names,
            );
        }
    }
    names
}

/// Builds per-session `mcpServers` entries for `agy acp --stdio` `session/new` and
/// `session/load` handshakes so shared daemons propagate per-thread headers
/// (`X-Kite-Thread-Id`, `X-Kite-Agent-Id`, `X-Kite-Workspace-Id`, `X-Kite-Workspace-Path`,
/// `X-Kite-Role`) and `Full` tier sessions attach opt-in `/mcp/pool/<server_name>` bridges.
pub fn build_agy_acp_session_mcp_servers(
    spec: &TransportSpec,
    session_cwd: &str,
    tier: DaemonTier,
    hub_endpoint: Option<(u16, String)>,
    pooled_servers: &[String],
) -> Vec<Value> {
    build_agy_acp_session_mcp_servers_excluding(
        spec,
        session_cwd,
        tier,
        hub_endpoint,
        pooled_servers,
        &HashSet::new(),
    )
}

fn has_enabled_kite_dispatch_plugin_mcp(home: &Path) -> bool {
    let cfg_path = home
        .join(".gemini")
        .join("config")
        .join("plugins")
        .join("kite-dispatch")
        .join("mcp_config.json");
    let Ok(raw) = std::fs::read_to_string(&cfg_path) else {
        return false;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
        return false;
    };
    let Some(map) = parsed
        .get("mcpServers")
        .or_else(|| parsed.get("mcp_servers"))
        .and_then(Value::as_object)
    else {
        return false;
    };
    map.iter().any(|(name, cfg)| {
        if !name.trim().eq_ignore_ascii_case("kite-dispatch") {
            return false;
        }
        let disabled = cfg
            .as_object()
            .is_some_and(|obj| {
                obj.get("disabled").and_then(Value::as_bool) == Some(true)
                    || obj.get("enabled").and_then(Value::as_bool) == Some(false)
            });
        !disabled
    })
}

/// Removes orphaned hashed ACP per-session MCP schema cache directories
/// (`_<8-hex-digits>`) and stale `kite-dispatch_kite-dispatch` cache directories
/// under `<home>/.gemini/antigravity-cli/mcp/` without touching symlinks or
/// valid base server schema directories.
pub fn prune_stale_antigravity_mcp_cache_dirs_at(home: &Path) -> usize {
    let mcp_cache_dir = home.join(".gemini").join("antigravity-cli").join("mcp");
    if !mcp_cache_dir.is_dir() {
        return 0;
    }
    let keep_doubled_dispatch = has_enabled_kite_dispatch_plugin_mcp(home);
    let Ok(entries) = std::fs::read_dir(&mcp_cache_dir) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let is_hashed = crate::acp::accounts::is_hashed_acp_session_cache_name(&name);
        let is_stale_doubled_dispatch =
            !keep_doubled_dispatch && name.eq_ignore_ascii_case("kite-dispatch_kite-dispatch");
        if (is_hashed || is_stale_doubled_dispatch) && std::fs::remove_dir_all(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Prunes stale Antigravity MCP schema cache directories in the active user's home directory.
pub fn prune_stale_antigravity_mcp_cache_dirs() -> usize {
    let Some(home) = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
    else {
        return 0;
    };
    prune_stale_antigravity_mcp_cache_dirs_at(&home)
}

/// Variant of [`build_agy_acp_session_mcp_servers`] that omits `/mcp/pool/<name>`
/// entries whose names are already present in `already_configured_names`, and honors
/// `KITE_DISABLED_PLUGINS` from `spec.extra_env` for both `kite-dispatch` and pooled servers.
pub fn build_agy_acp_session_mcp_servers_excluding(
    spec: &TransportSpec,
    session_cwd: &str,
    tier: DaemonTier,
    hub_endpoint: Option<(u16, String)>,
    pooled_servers: &[String],
    already_configured_names: &HashSet<String>,
) -> Vec<Value> {
    let Some((port, token)) = hub_endpoint.filter(|(p, t)| *p > 0 && !t.trim().is_empty()) else {
        return Vec::new();
    };
    let raw_disabled: Vec<String> = extract_spec_env(&spec.extra_env, &["KITE_DISABLED_PLUGINS"])
        .map(|raw| raw.split(',').map(str::to_string).collect())
        .unwrap_or_default();
    let disabled_plugins = crate::plugins::normalize_disabled_plugins(&raw_disabled);
    let thread_id = extract_spec_env(&spec.extra_env, &["KITE_THREAD_ID", "KITE_ADDRESS"])
        .map(|v| {
            let trimmed = v.trim();
            trimmed.strip_prefix("thread:").unwrap_or(trimmed).trim().to_string()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            spec.session_id
                .split(':')
                .next()
                .unwrap_or(spec.session_id.as_str())
                .trim()
                .to_string()
        });

    let mut headers = vec![
        json!({ "name": "Authorization", "value": format!("Bearer {token}") }),
        json!({ "name": "X-Kite-Multiplexed", "value": "1" }),
    ];
    if !thread_id.is_empty() {
        headers.push(json!({ "name": "X-Kite-Thread-Id", "value": &thread_id }));
        headers.push(json!({ "name": "X-Kite-Address", "value": format!("thread:{thread_id}") }));
    }
    if let Some(agent_id) = extract_spec_env(&spec.extra_env, &["KITE_AGENT_ID"]) {
        headers.push(json!({ "name": "X-Kite-Agent-Id", "value": agent_id }));
    }
    if let Some(ws_id) = extract_spec_env(&spec.extra_env, &["KITE_WORKSPACE_ID", "KITE_PROJECT"]) {
        headers.push(json!({ "name": "X-Kite-Workspace-Id", "value": ws_id }));
    }
    let clean_cwd = session_cwd.trim();
    if !clean_cwd.is_empty() && clean_cwd != "." {
        headers.push(json!({ "name": "X-Kite-Workspace-Path", "value": clean_cwd }));
    }
    if let Some(role) =
        extract_spec_env(&spec.extra_env, &["KITE_SUBAGENT_ROLE", "KITE_ROLE", "KITE_AGENT_NAME"])
    {
        headers.push(json!({ "name": "X-Kite-Role", "value": role }));
    }
    if let Some(swarm_member) = extract_spec_env(&spec.extra_env, &["KITE_SWARM_MEMBER"]) {
        headers.push(json!({ "name": "X-Kite-Swarm-Member", "value": swarm_member }));
    }

    let mut servers = Vec::new();
    if !crate::plugins::is_plugin_disabled(&disabled_plugins, "kite-dispatch") {
        servers.push(json!({
            "type": "http",
            "name": "kite-dispatch",
            "url": format!("http://127.0.0.1:{port}/mcp"),
            "headers": headers,
        }));
    }

    if tier == DaemonTier::Full {
        for raw_name in pooled_servers {
            let name = raw_name.trim();
            if name.is_empty()
                || name.eq_ignore_ascii_case("kite-dispatch")
                || name.eq_ignore_ascii_case("kite-dispatch_kite-dispatch")
                || name.contains('/')
                || crate::plugins::is_plugin_disabled(&disabled_plugins, name)
                || already_configured_names
                    .iter()
                    .any(|cfg| cfg.eq_ignore_ascii_case(name))
            {
                continue;
            }
            let mut pool_headers = vec![
                json!({ "name": "Authorization", "value": format!("Bearer {token}") }),
            ];
            if !thread_id.is_empty() {
                pool_headers.push(json!({ "name": "Mcp-Session-Id", "value": &thread_id }));
            }
            if !clean_cwd.is_empty() && clean_cwd != "." {
                pool_headers.push(json!({ "name": "X-Kite-Workspace-Path", "value": clean_cwd }));
            }
            servers.push(json!({
                "type": "http",
                "name": name,
                "url": format!("http://127.0.0.1:{port}/mcp/pool/{name}"),
                "headers": pool_headers,
            }));
        }
    }

    servers
}

pub fn agy_acp_session_new_line_with_mcp(id: u64, cwd: &str, mcp_servers: &[Value]) -> String {
    rpc_line(
        id,
        "session/new",
        json!({
            "cwd": cwd,
            "mcpServers": mcp_servers
        }),
    )
}

pub fn agy_acp_session_load_line_with_mcp(
    id: u64,
    session_id: &str,
    cwd: &str,
    mcp_servers: &[Value],
) -> String {
    rpc_line(
        id,
        "session/load",
        json!({
            "sessionId": session_id,
            "cwd": cwd,
            "mcpServers": mcp_servers
        }),
    )
}

pub fn agy_acp_session_new_line(id: u64, cwd: &str) -> String {
    agy_acp_session_new_line_with_mcp(id, cwd, &[])
}

pub fn agy_acp_session_load_line(id: u64, session_id: &str, cwd: &str) -> String {
    agy_acp_session_load_line_with_mcp(id, session_id, cwd, &[])
}

/// Observed `agy acp --stdio` `session/set_config_option` payload: `"value"` is
/// a string (`"model"`, `"thought_level"`, or `"mode"`).
pub fn agy_acp_config_line(id: u64, session_id: &str, config_id: &str, value: &str) -> String {
    rpc_line(
        id,
        "session/set_config_option",
        json!({
            "sessionId": session_id,
            "configId": config_id,
            "value": value
        }),
    )
}

pub fn agy_acp_prompt_line(id: u64, session_id: &str, prompt: &str) -> String {
    rpc_line(
        id,
        "session/prompt",
        json!({
            "sessionId": session_id,
            "prompt": [{ "type": "text", "text": prompt }]
        }),
    )
}

pub fn agy_acp_close_line(id: u64, session_id: &str) -> String {
    rpc_line(
        id,
        "session/close",
        json!({
            "sessionId": session_id
        }),
    )
}

pub fn agy_acp_cancel_line(session_id: &str) -> String {
    json!({
        "jsonrpc": "2.0",
        "method": "session/cancel",
        "params": {
            "sessionId": session_id
        }
    })
    .to_string()
}

/// Normalizes a reasoning effort string onto observed ACP `thought_level` values.
pub fn normalize_agy_thought_level(raw: Option<&str>) -> Option<&'static str> {
    let trimmed = raw.map(str::trim).filter(|s| !s.is_empty())?;
    match trimmed.to_ascii_lowercase().as_str() {
        "low" | "minimal" => Some("low"),
        "medium" => Some("medium"),
        "high" => Some("high"),
        "xhigh" | "x-high" | "extra" | "max" | "ultra" => Some("xhigh"),
        _ => None,
    }
}

/// Maps Kite permission mode names onto observed ACP `mode` config values.
pub fn map_agy_permission_mode(raw: Option<&str>) -> Option<&'static str> {
    let trimmed = raw.map(str::trim).filter(|s| !s.is_empty())?;
    match trimmed.to_ascii_lowercase().as_str() {
        "readonly" | "read_only" | "read-only" | "plan" => Some("plan"),
        "acceptedits" | "accept_edits" | "accept-edits" => Some("accept-edits"),
        "auto" | "fullaccess" | "full_access" | "full-access" | "bypasspermissions"
        | "bypass_permissions" => Some("auto"),
        "default" | "supervised" | "ask" => Some("default"),
        _ => None,
    }
}

/// Splits or normalizes `model` and `thought_level` against `available_models`
/// returned in `session/new` or `session/load` `configOptions`.
pub fn resolve_agy_model_and_thought(
    model: Option<&str>,
    effort: Option<&str>,
    available_models: &[String],
) -> (Option<String>, Option<&'static str>) {
    let trimmed_model = model.map(str::trim).filter(|s| !s.is_empty());
    let mut resolved_model = trimmed_model.map(str::to_string);
    let mut inferred_effort: Option<&str> = None;

    if let Some(m) = trimmed_model {
        if !available_models.is_empty() && !available_models.iter().any(|opt| opt == m) {
            for (suffix, tier) in [
                ("-xhigh", "xhigh"),
                ("-high", "high"),
                ("-medium", "medium"),
                ("-low", "low"),
                ("-max", "xhigh"),
                ("-ultra", "xhigh"),
                ("-minimal", "low"),
            ] {
                if let Some(base) = m.strip_suffix(suffix) {
                    if available_models.iter().any(|opt| opt == base) {
                        resolved_model = Some(base.to_string());
                        inferred_effort = Some(tier);
                        break;
                    }
                }
            }
            if inferred_effort.is_none() {
                let candidate = format!("{m}-medium");
                if available_models.iter().any(|opt| opt == &candidate) {
                    resolved_model = Some(candidate);
                }
            }
        }
    }

    let resolved_thought = normalize_agy_thought_level(effort.or(inferred_effort));
    (resolved_model, resolved_thought)
}

fn extract_available_model_options(value: &Value) -> Vec<String> {
    extract_config_options_snapshot(value)
        .map(|(models, _)| models)
        .unwrap_or_default()
}

/// Extracts `(available_models, available_thought_levels)` from an ACP
/// `result.configOptions` array. Returns `None` when `configOptions` is absent
/// or empty so callers keep any previously observed schema snapshot.
fn extract_config_options_snapshot(value: &Value) -> Option<(Vec<String>, Vec<String>)> {
    let options = value
        .pointer("/result/configOptions")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())?;
    let mut models = Vec::new();
    let mut thought_levels = Vec::new();
    for opt in options {
        let Some(opt_id) = opt.get("id").and_then(Value::as_str) else {
            continue;
        };
        let target = match opt_id {
            "model" => &mut models,
            "thought_level" => &mut thought_levels,
            _ => continue,
        };
        if let Some(entries) = opt.get("options").and_then(Value::as_array) {
            for entry in entries {
                if let Some(val) = entry
                    .get("value")
                    .or_else(|| entry.get("id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    target.push(val.to_string());
                }
            }
        }
    }
    Some((models, thought_levels))
}

fn is_unsupported_thought_level_error(code: Option<i64>, detail: &str) -> bool {
    if code != Some(-32602) {
        return false;
    }
    let lower = detail.to_ascii_lowercase();
    lower.contains("thinking level")
        || lower.contains("thought_level")
        || lower.contains("not offered")
        || lower.contains("not supported")
}

fn extract_session_id(value: &Value) -> Option<&str> {
    [
        "/params/sessionId",
        "/params/session_id",
        "/sessionId",
        "/session_id",
        "/result/sessionId",
        "/result/session_id",
    ]
    .iter()
    .filter_map(|pointer| value.pointer(pointer).and_then(Value::as_str))
    .map(str::trim)
    .find(|candidate| !candidate.is_empty())
}

fn json_id(value: &Value) -> Option<u64> {
    value.get("id").and_then(|id| {
        id.as_u64()
            .or_else(|| id.as_str().and_then(|text| text.trim().parse().ok()))
    })
}

fn rpc_request_id(value: &Value) -> Option<String> {
    let id = value.get("id")?;
    if id.is_null() {
        return None;
    }
    if let Some(number) = id.as_u64() {
        return Some(number.to_string());
    }
    if let Some(number) = id.as_i64() {
        return Some(number.to_string());
    }
    let text = id.as_str()?.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn rpc_error_text(value: &Value) -> String {
    value
        .get("error")
        .and_then(|error| {
            error
                .get("message")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| error.as_str().map(str::to_string))
        })
        .unwrap_or_else(|| "no detail was reported".to_string())
}

fn extract_update_text(update: &Value) -> String {
    if let Some(text) = update
        .pointer("/content/text")
        .or_else(|| update.get("text"))
        .or_else(|| update.pointer("/delta/text"))
        .and_then(Value::as_str)
    {
        return text.to_string();
    }
    if let Some(parts) = update.get("content").and_then(Value::as_array) {
        let mut combined = String::new();
        for part in parts {
            let kind = part.get("type").and_then(Value::as_str).unwrap_or("text");
            if kind == "text" {
                if let Some(t) = part.get("text").and_then(Value::as_str) {
                    combined.push_str(t);
                }
            }
        }
        return combined;
    }
    String::new()
}

/// Normalizes an already-parsed JSON frame from `agy acp --stdio` into `ParsedLine`.
pub fn parse_agy_acp_value(value: &Value, trimmed: &str, prompt_id: Option<u64>) -> ParsedLine {
    let session_id = extract_session_id(value).map(str::to_string);
    let method = value.get("method").and_then(Value::as_str);

    if method.is_none() && (value.get("result").is_some() || value.get("error").is_some()) {
        if prompt_id.is_some() && json_id(value) == prompt_id {
            if value.get("error").is_some() {
                return ParsedLine {
                    conversation_id: session_id,
                    events: vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                        "antigravity acp error: {}",
                        rpc_error_text(value)
                    )))],
                };
            }
            let mut events = Vec::new();
            if let Some(usage) = value.pointer("/result/usage").filter(|u| {
                u.is_object()
                    && (u.get("inputTokens").is_some()
                        || u.get("input_tokens").is_some()
                        || u.get("outputTokens").is_some()
                        || u.get("output_tokens").is_some()
                        || u.get("used").is_some())
            }) {
                events.push(TransportEvent::Activity(
                    json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": session_id.clone().unwrap_or_default(),
                            "update": {
                                "sessionUpdate": "usage_update",
                                "usage": usage
                            }
                        }
                    })
                    .to_string(),
                ));
            }
            if let Some(stop_reason) = value
                .pointer("/result/stopReason")
                .and_then(Value::as_str)
                .map(str::trim)
            {
                if stop_reason.eq_ignore_ascii_case("error")
                    || stop_reason.eq_ignore_ascii_case("failed")
                {
                    let detail = value
                        .pointer("/result/error/message")
                        .or_else(|| value.pointer("/result/error"))
                        .or_else(|| value.pointer("/result/message"))
                        .and_then(Value::as_str)
                        .unwrap_or("antigravity acp ended the turn with an error");
                    return ParsedLine {
                        conversation_id: session_id,
                        events: vec![TransportEvent::TurnFailed(bounded_notice(detail))],
                    };
                }
                if !stop_reason.is_empty()
                    && !matches!(
                        stop_reason.to_ascii_lowercase().as_str(),
                        "end_turn" | "stop" | "stopped" | "completed" | "cancelled"
                    )
                {
                    events.push(TransportEvent::Notice(bounded_notice(&format!(
                        "antigravity acp stopped: {stop_reason}"
                    ))));
                }
            }
            events.push(TransportEvent::TurnEnded);
            return ParsedLine {
                conversation_id: session_id,
                events,
            };
        }
        return ParsedLine {
            conversation_id: session_id,
            events: Vec::new(),
        };
    }

    if method == Some("session/update") {
        let update = value
            .pointer("/params/update")
            .unwrap_or_else(|| value.get("params").unwrap_or(&Value::Null));
        let kind = update
            .get("sessionUpdate")
            .or_else(|| update.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("unknown");

        let events = match kind {
            "agent_message_chunk" | "content_delta" => {
                let raw = extract_update_text(update);
                let clean = crate::chat::threads::sanitize_chat_text(&raw);
                if clean.is_empty() {
                    Vec::new()
                } else {
                    vec![TransportEvent::Text(clean)]
                }
            }
            "agent_thought_chunk"
            | "thought_delta"
            | "tool_call"
            | "tool_call_update"
            | "tool_call_content_chunk"
            | "plan"
            | "plan_update"
            | "usage_update" => vec![TransportEvent::Activity(trimmed.to_string())],
            "turn_completed" | "turn_complete" => {
                let mut out = Vec::new();
                if update.get("usage").is_some() {
                    out.push(TransportEvent::Activity(trimmed.to_string()));
                }
                out.push(TransportEvent::TurnEnded);
                out
            }
            "turn_failed" | "error" => {
                let reason = update
                    .pointer("/error/message")
                    .or_else(|| update.get("error"))
                    .or_else(|| update.get("message"))
                    .or_else(|| update.get("reason"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("antigravity acp turn failed");
                vec![TransportEvent::TurnFailed(bounded_notice(reason))]
            }
            "session_info_update" => {
                let title = update
                    .get("title")
                    .or_else(|| update.pointer("/info/title"))
                    .or_else(|| update.get("name"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let Some(title) = title {
                    vec![TransportEvent::TitleUpdated(title.to_string())]
                } else {
                    Vec::new()
                }
            }
            "available_commands_update" | "commands_update" => {
                let cmds = parse_available_commands_update(update);
                if cmds.is_empty() {
                    Vec::new()
                } else {
                    vec![TransportEvent::AvailableCommands(cmds)]
                }
            }
            "hook_execution"
            | "config_option_update"
            | "current_mode_update"
            | "mode_update"
            | "user_message_chunk" => Vec::new(),
            other => vec![TransportEvent::Notice(bounded_notice(&format!(
                "antigravity acp session update `{other}` is not projected (schema={})",
                frame_schema(update)
            )))],
        };
        return ParsedLine {
            conversation_id: session_id,
            events,
        };
    }

    if matches!(
        method,
        Some("session/request_permission")
            | Some("permission/request")
            | Some("x.ai/ask_user_question")
            | Some("_x.ai/ask_user_question")
            | Some("AskUserQuestion")
            | Some("x.ai/exit_plan_mode")
            | Some("_x.ai/exit_plan_mode")
    ) {
        return ParsedLine {
            conversation_id: session_id,
            events: vec![TransportEvent::Activity(trimmed.to_string())],
        };
    }

    if method.is_some() {
        if let Some(id) = rpc_request_id(value) {
            return ParsedLine {
                conversation_id: session_id,
                events: vec![TransportEvent::UnhandledRequest { id }],
            };
        }
    }

    ParsedLine {
        conversation_id: session_id,
        events: vec![TransportEvent::Notice(bounded_notice(&format!(
            "antigravity acp sent an unknown frame (schema={})",
            frame_schema(value)
        )))],
    }
}

/// Normalizes a single NDJSON line from `agy acp --stdio` into `ParsedLine`.
#[allow(dead_code)]
pub fn parse_agy_acp_line(line: &str, prompt_id: Option<u64>) -> ParsedLine {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return ParsedLine::default();
    }
    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
        return ParsedLine {
            conversation_id: None,
            events: vec![TransportEvent::Notice(bounded_notice(&format!(
                "antigravity acp wrote a non-JSON line (schema=non-json): {trimmed}"
            )))],
        };
    };
    parse_agy_acp_value(&value, trimmed, prompt_id)
}

/// Best-effort RSS (Resident Set Size) query in MiB for a live child process.
pub(crate) fn query_process_rss_mb(pid: u32) -> Option<u64> {
    if pid == 0 {
        return None;
    }
    #[cfg(target_os = "windows")]
    {
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

        #[repr(C)]
        struct ProcessMemoryCountersEx {
            cb: u32,
            page_fault_count: u32,
            peak_working_set_size: usize,
            working_set_size: usize,
            quota_peak_paged_pool_usage: usize,
            quota_paged_pool_usage: usize,
            quota_peak_non_paged_pool_usage: usize,
            quota_non_paged_pool_usage: usize,
            pagefile_usage: usize,
            peak_pagefile_usage: usize,
            private_usage: usize,
        }

        #[link(name = "kernel32")]
        #[allow(clashing_extern_declarations)]
        extern "system" {
            fn OpenProcess(
                dw_desired_access: u32,
                b_inherit_handle: i32,
                dw_process_id: u32,
            ) -> *mut std::ffi::c_void;
            fn K32GetProcessMemoryInfo(
                process: isize,
                ppsmem_counters: *mut ProcessMemoryCountersEx,
                cb: u32,
            ) -> i32;
            fn CloseHandle(h_object: isize) -> i32;
        }

        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            let handle_raw = handle as isize;
            if handle.is_null() || handle_raw == -1 {
                return None;
            }
            let mut counters: ProcessMemoryCountersEx = std::mem::zeroed();
            counters.cb = std::mem::size_of::<ProcessMemoryCountersEx>() as u32;
            let ok = K32GetProcessMemoryInfo(handle_raw, &mut counters, counters.cb);
            let _ = CloseHandle(handle_raw);
            if ok == 0 {
                return None;
            }
            Some((counters.working_set_size as u64) / (1024 * 1024))
        }
    }
    #[cfg(target_os = "linux")]
    {
        let raw = std::fs::read_to_string(format!("/proc/{pid}/statm")).ok()?;
        let resident_pages: u64 = raw.split_whitespace().nth(1)?.parse().ok()?;
        Some(resident_pages.saturating_mul(4096) / (1024 * 1024))
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        None
    }
}

pub(crate) struct SpawnedAgyAcpProcess {
    pub stdin: Box<dyn Write + Send>,
    pub stdout: Box<dyn Read + Send>,
    pub stderr: Option<Box<dyn Read + Send>>,
    pub child: Option<HiddenChild>,
    pub killer: Option<Box<dyn FnMut() + Send>>,
}

pub(crate) trait AgyAcpSpawner: Send + Sync + fmt::Debug {
    fn spawn(
        &self,
        program: &Path,
        cwd: Option<&Path>,
        extra_env: &[(String, String)],
    ) -> Result<SpawnedAgyAcpProcess, String>;

    fn spawn_with_tier(
        &self,
        program: &Path,
        cwd: Option<&Path>,
        extra_env: &[(String, String)],
        _tier: DaemonTier,
    ) -> Result<SpawnedAgyAcpProcess, String> {
        self.spawn(program, cwd, extra_env)
    }
}

fn env_with_daemon_tier(
    extra_env: &[(String, String)],
    tier: DaemonTier,
) -> Vec<(String, String)> {
    let mut spawn_env: Vec<(String, String)> = extra_env
        .iter()
        .filter(|(k, _)| !k.trim().eq_ignore_ascii_case("KITE_DAEMON_TIER"))
        .cloned()
        .collect();
    let tier_val = match tier {
        DaemonTier::Full => "full",
        DaemonTier::Slim => "slim",
    };
    spawn_env.push(("KITE_DAEMON_TIER".to_string(), tier_val.to_string()));
    spawn_env
}

#[derive(Debug, Default)]
struct RealAgyAcpSpawner;

impl AgyAcpSpawner for RealAgyAcpSpawner {
    fn spawn(
        &self,
        program: &Path,
        cwd: Option<&Path>,
        extra_env: &[(String, String)],
    ) -> Result<SpawnedAgyAcpProcess, String> {
        self.spawn_with_tier(program, cwd, extra_env, DaemonTier::Full)
    }

    fn spawn_with_tier(
        &self,
        program: &Path,
        cwd: Option<&Path>,
        extra_env: &[(String, String)],
        tier: DaemonTier,
    ) -> Result<SpawnedAgyAcpProcess, String> {
        let mut strip_keys: Vec<&str> = Vec::with_capacity(
            SHARED_DAEMON_STRIP_ENV_KEYS.len() + AGY_EXTRA_STRIP_ENV_KEYS.len(),
        );
        strip_keys.extend_from_slice(SHARED_DAEMON_STRIP_ENV_KEYS);
        for key in AGY_EXTRA_STRIP_ENV_KEYS {
            if !strip_keys.iter().any(|k| k.eq_ignore_ascii_case(key)) {
                strip_keys.push(key);
            }
        }
        let owned_args = agy_acp_spawn_args_for_cwd(tier, cwd);
        let arg_refs: Vec<&str> = owned_args.iter().map(String::as_str).collect();
        let spawn_env = env_with_daemon_tier(extra_env, tier);
        let mut child = spawn_streaming_with_owned_env_and_strips(
            program,
            &arg_refs,
            cwd,
            &spawn_env,
            &strip_keys,
        )
        .map_err(|error| {
            format!(
                "could not start shared antigravity acp daemon with {}: {error}",
                program.display()
            )
        })?;
        let Some(stdin) = child.stdin.take() else {
            let _ = child.kill();
            return Err("shared antigravity acp daemon started without writable stdin".to_string());
        };
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return Err("shared antigravity acp daemon started without readable stdout".to_string());
        };
        let stderr = child.stderr.take();
        Ok(SpawnedAgyAcpProcess {
            stdin,
            stdout,
            stderr,
            child: Some(child),
            killer: None,
        })
    }
}

#[derive(Debug, Default)]
struct SessionMailbox {
    events: VecDeque<TransportEvent>,
    pending_available_commands: Option<Vec<SlashCommandInfo>>,
    in_flight_prompt_id: Option<u64>,
    prompt_settled: bool,
    exit_emitted: bool,
}

#[derive(Default)]
struct SessionRegistry {
    by_session: HashMap<String, Arc<Mutex<SessionMailbox>>>,
    notify_by_session: HashMap<String, Arc<Condvar>>,
    prompt_owners: HashMap<u64, String>,
    pre_registered_commands: HashMap<String, Vec<SlashCommandInfo>>,
}

#[derive(Default)]
struct RpcWaiters {
    waiters: HashMap<u64, Option<Value>>,
}

struct DaemonLifecycle {
    leases: usize,
    last_active_at: Instant,
    initialized: bool,
    killed: bool,
    pid: Option<u32>,
    #[cfg(test)]
    rss_override_mb: Option<u64>,
    child: Option<HiddenChild>,
    killer: Option<Box<dyn FnMut() + Send>>,
    stdout_reader: Option<JoinHandle<()>>,
    stderr_reader: Option<JoinHandle<()>>,
    stderr_tail: Arc<Mutex<String>>,
}

impl Default for DaemonLifecycle {
    fn default() -> Self {
        Self {
            leases: 0,
            last_active_at: Instant::now(),
            initialized: false,
            killed: false,
            pid: None,
            #[cfg(test)]
            rss_override_mb: None,
            child: None,
            killer: None,
            stdout_reader: None,
            stderr_reader: None,
            stderr_tail: Arc::new(Mutex::new(String::new())),
        }
    }
}

struct DaemonSharedState {
    next_id: AtomicU64,
    eof: AtomicBool,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    rpc: Mutex<RpcWaiters>,
    rpc_cv: Condvar,
    sessions: Mutex<SessionRegistry>,
    lifecycle: Mutex<DaemonLifecycle>,
}

impl DaemonSharedState {
    fn new(initial_leases: usize) -> Self {
        Self {
            next_id: AtomicU64::new(1),
            eof: AtomicBool::new(false),
            writer: Mutex::new(None),
            rpc: Mutex::new(RpcWaiters::default()),
            rpc_cv: Condvar::new(),
            sessions: Mutex::new(SessionRegistry::default()),
            lifecycle: Mutex::new(DaemonLifecycle {
                leases: initial_leases,
                last_active_at: Instant::now(),
                ..DaemonLifecycle::default()
            }),
        }
    }
}

pub(crate) struct AgyAcpDaemon {
    init_lock: Mutex<()>,
    session_open_lock: Mutex<()>,
    total_sessions_opened: AtomicUsize,
    draining: AtomicBool,
    state: Arc<DaemonSharedState>,
}

impl fmt::Debug for AgyAcpDaemon {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("AgyAcpDaemon")
            .field("active_sessions", &self.active_session_count())
            .field("total_sessions_opened", &self.total_sessions_opened())
            .field("draining", &self.is_draining())
            .field("eof", &self.is_eof())
            .finish()
    }
}

impl AgyAcpDaemon {
    fn new_with_lease() -> Arc<Self> {
        Arc::new(Self {
            init_lock: Mutex::new(()),
            session_open_lock: Mutex::new(()),
            total_sessions_opened: AtomicUsize::new(1),
            draining: AtomicBool::new(false),
            state: Arc::new(DaemonSharedState::new(1)),
        })
    }

    fn alloc_id(&self) -> u64 {
        self.state.next_id.fetch_add(1, Ordering::Relaxed)
    }

    fn is_eof(&self) -> bool {
        self.state.eof.load(Ordering::SeqCst)
    }

    fn is_draining(&self) -> bool {
        self.draining.load(Ordering::SeqCst)
    }

    fn mark_draining(&self) {
        self.draining.store(true, Ordering::SeqCst);
    }

    fn total_sessions_opened(&self) -> usize {
        self.total_sessions_opened.load(Ordering::SeqCst)
    }

    fn lease_count(&self) -> usize {
        self.state
            .lifecycle
            .lock()
            .map(|lc| lc.leases)
            .unwrap_or(0)
    }

    fn current_rss_mb(&self) -> Option<u64> {
        #[cfg(test)]
        if let Some(overridden) = self
            .state
            .lifecycle
            .lock()
            .ok()
            .and_then(|lc| lc.rss_override_mb)
        {
            return Some(overridden);
        }
        let pid = self.state.lifecycle.lock().ok().and_then(|lc| lc.pid)?;
        query_process_rss_mb(pid)
    }

    fn is_alive(&self) -> bool {
        if self.is_eof() {
            return false;
        }
        self.state
            .lifecycle
            .lock()
            .map(|lc| !lc.killed)
            .unwrap_or(false)
    }

    fn try_acquire_lease(&self) -> bool {
        if self.is_eof() || self.is_draining() {
            return false;
        }
        let Ok(mut lc) = self.state.lifecycle.lock() else {
            return false;
        };
        if lc.killed || self.is_eof() || self.is_draining() {
            return false;
        }
        lc.leases += 1;
        lc.last_active_at = Instant::now();
        self.total_sessions_opened.fetch_add(1, Ordering::SeqCst);
        true
    }

    fn release_lease(&self) {
        if let Ok(mut lc) = self.state.lifecycle.lock() {
            lc.leases = lc.leases.saturating_sub(1);
            lc.last_active_at = Instant::now();
        }
    }

    fn touch_activity(&self) {
        if let Ok(mut lc) = self.state.lifecycle.lock() {
            lc.last_active_at = Instant::now();
        }
    }

    fn active_session_count(&self) -> usize {
        self.state
            .sessions
            .lock()
            .map(|reg| reg.by_session.len())
            .unwrap_or(0)
    }

    fn has_session(&self, session_id: &str) -> bool {
        self.state
            .sessions
            .lock()
            .map(|reg| reg.by_session.contains_key(session_id))
            .unwrap_or(false)
    }

    fn register_session_with_cv(
        &self,
        session_id: &str,
    ) -> (Arc<Mutex<SessionMailbox>>, Arc<Condvar>) {
        let mailbox = Arc::new(Mutex::new(SessionMailbox::default()));
        let event_cv = Arc::new(Condvar::new());
        if let Ok(mut reg) = self.state.sessions.lock() {
            if let Some(cmds) = reg.pre_registered_commands.remove(session_id) {
                if let Ok(mut mb) = mailbox.lock() {
                    mb.pending_available_commands = Some(cmds);
                }
            }
            reg.by_session
                .insert(session_id.to_string(), Arc::clone(&mailbox));
            reg.notify_by_session
                .insert(session_id.to_string(), Arc::clone(&event_cv));
        }
        self.touch_activity();
        (mailbox, event_cv)
    }

    #[cfg(test)]
    fn register_session(&self, session_id: &str) -> Arc<Mutex<SessionMailbox>> {
        self.register_session_with_cv(session_id).0
    }

    fn unregister_session(&self, session_id: &str) {
        if let Ok(mut reg) = self.state.sessions.lock() {
            reg.by_session.remove(session_id);
            reg.notify_by_session.remove(session_id);
            reg.prompt_owners.retain(|_, owner| owner != session_id);
            reg.pre_registered_commands.remove(session_id);
        }
        self.touch_activity();
    }

    fn write_raw(&self, frame: &str) -> Result<(), String> {
        if self.is_eof() {
            return Err("the shared antigravity acp daemon ended".to_string());
        }
        let mut guard = self
            .state
            .writer
            .lock()
            .map_err(|_| "the antigravity acp writer lock was poisoned".to_string())?;
        let Some(stdin) = guard.as_mut() else {
            return Err("the shared antigravity acp daemon has no open stdin".to_string());
        };
        let payload = frame.trim_end();
        stdin
            .write_all(payload.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush())
            .map_err(|error| {
                format!("could not write to the shared antigravity acp daemon: {error}")
            })?;
        drop(guard);
        self.touch_activity();
        Ok(())
    }

    fn call_rpc(&self, id: u64, frame: &str, timeout: Duration) -> Result<Value, String> {
        {
            let mut rpc = self
                .state
                .rpc
                .lock()
                .map_err(|_| "the antigravity acp rpc lock was poisoned".to_string())?;
            if self.is_eof() {
                return Err("the shared antigravity acp daemon ended before answering".to_string());
            }
            rpc.waiters.insert(id, None);
        }

        if let Err(err) = self.write_raw(frame) {
            if let Ok(mut rpc) = self.state.rpc.lock() {
                rpc.waiters.remove(&id);
            }
            return Err(err);
        }

        let deadline = Instant::now() + timeout;
        let mut rpc = self
            .state
            .rpc
            .lock()
            .map_err(|_| "the antigravity acp rpc lock was poisoned".to_string())?;
        loop {
            if let Some(Some(resp)) = rpc.waiters.get(&id).cloned() {
                rpc.waiters.remove(&id);
                return Ok(resp);
            }
            if self.is_eof() {
                rpc.waiters.remove(&id);
                return Err("the shared antigravity acp daemon ended before answering".to_string());
            }
            let now = Instant::now();
            if now >= deadline {
                rpc.waiters.remove(&id);
                return Err(format!(
                    "the shared antigravity acp daemon did not answer within {} ms",
                    timeout.as_millis()
                ));
            }
            let (next, _) = self
                .state
                .rpc_cv
                .wait_timeout(rpc, deadline - now)
                .map_err(|_| "the antigravity acp rpc lock was poisoned".to_string())?;
            rpc = next;
        }
    }

    pub(crate) fn call_rpc_batch(
        &self,
        calls: Vec<(u64, String)>,
        timeout: Duration,
    ) -> Result<Vec<(u64, Value)>, String> {
        if calls.is_empty() {
            return Ok(Vec::new());
        }
        let ids: Vec<u64> = calls.iter().map(|(id, _)| *id).collect();
        {
            let mut rpc = self
                .state
                .rpc
                .lock()
                .map_err(|_| "the antigravity acp rpc lock was poisoned".to_string())?;
            if self.is_eof() {
                return Err("the shared antigravity acp daemon ended before answering".to_string());
            }
            for &id in &ids {
                rpc.waiters.insert(id, None);
            }
        }

        let write_res = (|| -> Result<(), String> {
            if self.is_eof() {
                return Err("the shared antigravity acp daemon ended".to_string());
            }
            let mut guard = self
                .state
                .writer
                .lock()
                .map_err(|_| "the antigravity acp writer lock was poisoned".to_string())?;
            let Some(stdin) = guard.as_mut() else {
                return Err("the shared antigravity acp daemon has no open stdin".to_string());
            };
            for (_, frame) in &calls {
                let payload = frame.trim_end();
                stdin
                    .write_all(payload.as_bytes())
                    .and_then(|_| stdin.write_all(b"\n"))
                    .map_err(|error| {
                        format!("could not write to the shared antigravity acp daemon: {error}")
                    })?;
            }
            stdin.flush().map_err(|error| {
                format!("could not write to the shared antigravity acp daemon: {error}")
            })?;
            Ok(())
        })();

        if let Err(err) = write_res {
            if let Ok(mut rpc) = self.state.rpc.lock() {
                for &id in &ids {
                    rpc.waiters.remove(&id);
                }
            }
            return Err(err);
        }
        self.touch_activity();

        let deadline = Instant::now() + timeout;
        let mut rpc = self
            .state
            .rpc
            .lock()
            .map_err(|_| "the antigravity acp rpc lock was poisoned".to_string())?;
        loop {
            let all_ready = ids
                .iter()
                .all(|id| rpc.waiters.get(id).is_some_and(Option::is_some));
            if all_ready {
                let mut results = Vec::with_capacity(ids.len());
                for id in ids {
                    if let Some(Some(resp)) = rpc.waiters.remove(&id) {
                        results.push((id, resp));
                    }
                }
                return Ok(results);
            }
            if self.is_eof() {
                for &id in &ids {
                    rpc.waiters.remove(&id);
                }
                return Err("the shared antigravity acp daemon ended before answering".to_string());
            }
            let now = Instant::now();
            if now >= deadline {
                for &id in &ids {
                    rpc.waiters.remove(&id);
                }
                return Err(format!(
                    "the shared antigravity acp daemon did not answer within {} ms",
                    timeout.as_millis()
                ));
            }
            let (next, _) = self
                .state
                .rpc_cv
                .wait_timeout(rpc, deadline - now)
                .map_err(|_| "the antigravity acp rpc lock was poisoned".to_string())?;
            rpc = next;
        }
    }

    fn ensure_initialized(
        &self,
        spawner: &dyn AgyAcpSpawner,
        program: &Path,
        cwd: Option<&Path>,
        extra_env: &[(String, String)],
        tier: DaemonTier,
    ) -> Result<(), String> {
        let _init_guard = self
            .init_lock
            .lock()
            .map_err(|_| "the antigravity acp init lock was poisoned".to_string())?;

        {
            let lc = self
                .state
                .lifecycle
                .lock()
                .map_err(|_| "the antigravity acp lifecycle lock was poisoned".to_string())?;
            if lc.killed {
                return Err("the shared antigravity acp daemon was shut down".to_string());
            }
            if lc.initialized && !self.is_eof() {
                return Ok(());
            }
        }

        let mut spawned = spawner.spawn_with_tier(program, cwd, extra_env, tier)?;
        let spawned_pid = spawned.child.as_ref().map(|c| c.id());
        let tail = Arc::new(Mutex::new(String::new()));
        let stderr_reader = spawned.stderr.take().and_then(|mut pipe| {
            let tail_ref = Arc::clone(&tail);
            std::thread::Builder::new()
                .name("agy-acp-stderr".to_string())
                .spawn(move || read_tail(&mut pipe, tail_ref))
                .ok()
        });

        self.state.eof.store(false, Ordering::SeqCst);
        {
            let mut writer = self
                .state
                .writer
                .lock()
                .map_err(|_| "the antigravity acp writer lock was poisoned".to_string())?;
            *writer = Some(spawned.stdin);
        }

        let state_for_reader = Arc::clone(&self.state);
        let stdout = spawned.stdout;
        let stdout_reader = match std::thread::Builder::new()
            .name("agy-acp-demux".to_string())
            .spawn(move || read_daemon_stdout(stdout, state_for_reader))
        {
            Ok(handle) => handle,
            Err(err) => {
                if let Ok(mut writer) = self.state.writer.lock() {
                    *writer = None;
                }
                if let Some(mut child) = spawned.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                if let Some(mut killer) = spawned.killer.take() {
                    killer();
                }
                if let Some(handle) = stderr_reader {
                    let _ = handle.join();
                }
                return Err(format!(
                    "could not start antigravity acp demux reader thread: {err}"
                ));
            }
        };

        {
            let mut lc = self
                .state
                .lifecycle
                .lock()
                .map_err(|_| "the antigravity acp lifecycle lock was poisoned".to_string())?;
            lc.pid = spawned_pid;
            lc.child = spawned.child;
            lc.killer = spawned.killer;
            lc.stdout_reader = Some(stdout_reader);
            lc.stderr_reader = stderr_reader;
            lc.stderr_tail = tail;
            lc.last_active_at = Instant::now();
        }

        let init_id = self.alloc_id();
        let init_res = self.call_rpc(
            init_id,
            &agy_acp_initialize_line(init_id),
            AGY_ACP_HANDSHAKE_TIMEOUT,
        );
        match init_res {
            Ok(resp) if resp.get("error").is_none() => {
                if let Ok(mut lc) = self.state.lifecycle.lock() {
                    lc.initialized = true;
                    lc.last_active_at = Instant::now();
                }
                Ok(())
            }
            Ok(resp) => {
                let err = format!(
                    "antigravity acp refused initialize: {}",
                    rpc_error_text(&resp)
                );
                self.shutdown();
                Err(err)
            }
            Err(err) => {
                self.shutdown();
                Err(err)
            }
        }
    }

    fn shutdown(&self) {
        let (child, killer, stdout_reader, stderr_reader) = {
            let Ok(mut lc) = self.state.lifecycle.lock() else {
                return;
            };
            lc.killed = true;
            lc.initialized = false;
            (
                lc.child.take(),
                lc.killer.take(),
                lc.stdout_reader.take(),
                lc.stderr_reader.take(),
            )
        };
        self.state.eof.store(true, Ordering::SeqCst);
        self.state.rpc_cv.notify_all();
        if let Ok(mut writer) = self.state.writer.lock() {
            *writer = None;
        }
        if let Some(mut child) = child {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(mut killer) = killer {
            killer();
        }
        if let Some(handle) = stdout_reader {
            let _ = handle.join();
        }
        if let Some(handle) = stderr_reader {
            let _ = handle.join();
        }
    }

    fn try_mark_idle_for_reap(&self, idle_timeout: Duration) -> bool {
        let has_sessions = self
            .state
            .sessions
            .lock()
            .map(|reg| !reg.by_session.is_empty())
            .unwrap_or(true);
        if has_sessions {
            return false;
        }
        let is_draining = self.is_draining();
        let Ok(mut lc) = self.state.lifecycle.lock() else {
            return false;
        };
        if lc.killed || lc.leases > 0 {
            return false;
        }
        if is_draining || lc.last_active_at.elapsed() >= idle_timeout {
            lc.killed = true;
            true
        } else {
            false
        }
    }
}

fn handle_daemon_eof(state: &Arc<DaemonSharedState>) {
    state.eof.store(true, Ordering::SeqCst);
    state.rpc_cv.notify_all();

    let (killed, mut child, stderr_reader, stderr_tail) = {
        let Ok(mut lc) = state.lifecycle.lock() else {
            return;
        };
        (
            lc.killed,
            lc.child.take(),
            lc.stderr_reader.take(),
            Arc::clone(&lc.stderr_tail),
        )
    };

    let code = child.as_mut().and_then(|c| c.wait().ok());
    if let Some(handle) = stderr_reader {
        let _ = handle.join();
    }
    if killed {
        return;
    }

    let tail = stderr_tail
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default();
    let error = match code {
        Some(0) => None,
        Some(other) => Some(format!(
            "antigravity acp exited with code {other}{}",
            tail_detail(&tail)
        )),
        None => Some(format!(
            "antigravity acp exited unexpectedly{}",
            tail_detail(&tail)
        )),
    };

    let mailboxes: Vec<(Arc<Mutex<SessionMailbox>>, Option<Arc<Condvar>>)> = state
        .sessions
        .lock()
        .map(|reg| {
            reg.by_session
                .iter()
                .map(|(sid, mb)| (Arc::clone(mb), reg.notify_by_session.get(sid).cloned()))
                .collect()
        })
        .unwrap_or_default();

    for (mb, event_cv) in mailboxes {
        let mut pushed = false;
        if let Ok(mut guard) = mb.lock() {
            if !guard.exit_emitted {
                guard.exit_emitted = true;
                push_bounded(
                    &mut guard.events,
                    TransportEvent::Exit {
                        code,
                        error: error.clone(),
                    },
                );
                pushed = true;
            }
        }
        if pushed {
            if let Some(cv) = event_cv {
                cv.notify_all();
            }
        }
    }
}

fn read_daemon_stdout(stdout: Box<dyn Read + Send>, state: Arc<DaemonSharedState>) {
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                    chat_log(&format!(
                        "antigravity acp non-json stdout line ignored: {}",
                        bounded_notice(trimmed)
                    ));
                    continue;
                };

                let method = value.get("method").and_then(Value::as_str);
                if method.is_none()
                    && (value.get("result").is_some() || value.get("error").is_some())
                {
                    if let Some(id) = json_id(&value) {
                        {
                            if let Ok(mut rpc) = state.rpc.lock() {
                                if let Some(slot) = rpc.waiters.get_mut(&id) {
                                    *slot = Some(value.clone());
                                    state.rpc_cv.notify_all();
                                }
                            }
                        }

                        let prompt_owner = state
                            .sessions
                            .lock()
                            .ok()
                            .and_then(|mut reg| {
                                let sid = reg.prompt_owners.remove(&id)?;
                                let mailbox = reg.by_session.get(&sid).cloned()?;
                                let cv = reg.notify_by_session.get(&sid).cloned();
                                Some((mailbox, cv))
                            });
                        if let Some((mailbox, event_cv)) = prompt_owner {
                            let parsed = parse_agy_acp_value(&value, trimmed, Some(id));
                            let mut pushed = false;
                            if let Ok(mut mb) = mailbox.lock() {
                                if mb.in_flight_prompt_id == Some(id) {
                                    mb.in_flight_prompt_id = None;
                                }
                                if !mb.prompt_settled {
                                    mb.prompt_settled = true;
                                    for ev in parsed.events {
                                        push_bounded(&mut mb.events, ev);
                                        pushed = true;
                                    }
                                }
                            }
                            if pushed {
                                if let Some(cv) = event_cv {
                                    cv.notify_all();
                                }
                            }
                        }
                    }
                    continue;
                }

                let parsed = parse_agy_acp_value(&value, trimmed, None);
                if let Some(sid) = parsed.conversation_id {
                    let target = state.sessions.lock().ok().and_then(|reg| {
                        let mailbox = reg.by_session.get(&sid).cloned()?;
                        let cv = reg.notify_by_session.get(&sid).cloned();
                        Some((mailbox, cv))
                    });
                    if let Some((mailbox, event_cv)) = target {
                        let mut pushed = false;
                        if let Ok(mut mb) = mailbox.lock() {
                            // Ignore unprompted notifications such as `session/load` history replay
                            // or trailing frames after turn settlement so prior replies cannot leak
                            // into the follow-up turn.
                            if mb.in_flight_prompt_id.is_some() {
                                for ev in parsed.events {
                                    if matches!(
                                        ev,
                                        TransportEvent::TurnEnded | TransportEvent::TurnFailed(_)
                                    ) {
                                        mb.prompt_settled = true;
                                        mb.in_flight_prompt_id = None;
                                    }
                                    push_bounded(&mut mb.events, ev);
                                    pushed = true;
                                }
                            } else {
                                for ev in parsed.events {
                                    if let TransportEvent::AvailableCommands(cmds) = ev {
                                        mb.pending_available_commands = Some(cmds);
                                        pushed = true;
                                    }
                                }
                            }
                        }
                        if pushed {
                            if let Some(cv) = event_cv {
                                cv.notify_all();
                            }
                        }
                    } else {
                        for ev in parsed.events {
                            if let TransportEvent::AvailableCommands(cmds) = ev {
                                if let Ok(mut reg) = state.sessions.lock() {
                                    if reg.pre_registered_commands.len() >= 64 {
                                        reg.pre_registered_commands.clear();
                                    }
                                    reg.pre_registered_commands.insert(sid.clone(), cmds);
                                }
                            }
                        }
                    }
                } else {
                    for ev in parsed.events {
                        if let TransportEvent::UnhandledRequest { id } = ev {
                            let reply = unhandled_request_reply(&id);
                            if let Ok(mut writer) = state.writer.lock() {
                                if let Some(stdin) = writer.as_mut() {
                                    let _ = stdin.write_all(reply.as_bytes());
                                    let _ = stdin.write_all(b"\n");
                                    let _ = stdin.flush();
                                }
                            }
                        }
                    }
                }
            }
            Err(_) => break,
        }
    }
    handle_daemon_eof(&state);
}

/// Detailed snapshot of the shared Antigravity ACP daemon pool across tiers and RSS.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AgyAcpPoolDetailedStats {
    pub daemons: usize,
    pub sessions: usize,
    pub full_daemons: usize,
    pub slim_daemons: usize,
    pub draining_daemons: usize,
    pub total_rss_mb: u64,
}

/// Global pool of multiplexed `agy acp --stdio --disable-telemetry` daemons,
/// keyed by `(connection_id_or_default, tier, env_fingerprint)` with bounded sharding.
pub struct SharedAgyAcpPool {
    daemons: HashMap<AgyAcpPoolKey, Vec<Arc<AgyAcpDaemon>>>,
    spawner: Arc<dyn AgyAcpSpawner>,
    max_sessions_per_shard: usize,
    max_lifetime_sessions: usize,
    rss_soft_limit_mb: u64,
}

impl fmt::Debug for SharedAgyAcpPool {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (daemons, sessions) = self.stats();
        formatter
            .debug_struct("SharedAgyAcpPool")
            .field("active_daemons", &daemons)
            .field("active_sessions", &sessions)
            .field("max_sessions_per_shard", &self.max_sessions_per_shard)
            .field("max_lifetime_sessions", &self.max_lifetime_sessions)
            .field("rss_soft_limit_mb", &self.rss_soft_limit_mb)
            .finish()
    }
}

impl Default for SharedAgyAcpPool {
    fn default() -> Self {
        Self::new()
    }
}

impl SharedAgyAcpPool {
    pub fn new() -> Self {
        Self::with_spawner(Arc::new(RealAgyAcpSpawner))
    }

    pub(crate) fn with_spawner(spawner: Arc<dyn AgyAcpSpawner>) -> Self {
        let max_sessions_per_shard = parse_clamped_usize(
            std::env::var("KITE_AGY_MAX_SESSIONS_PER_SHARD")
                .ok()
                .as_deref(),
            DEFAULT_AGY_MAX_SESSIONS_PER_SHARD,
            1,
            16,
        );
        let max_lifetime_sessions = parse_clamped_usize(
            std::env::var("KITE_AGY_MAX_LIFETIME_SESSIONS")
                .ok()
                .as_deref(),
            DEFAULT_AGY_MAX_LIFETIME_SESSIONS,
            4,
            256,
        );
        let rss_soft_limit_mb = parse_clamped_u64(
            std::env::var("KITE_AGY_SHARD_RSS_SOFT_MB")
                .ok()
                .as_deref(),
            DEFAULT_AGY_SHARD_RSS_SOFT_MB,
            128,
            4096,
        );
        Self {
            daemons: HashMap::new(),
            spawner,
            max_sessions_per_shard,
            max_lifetime_sessions,
            rss_soft_limit_mb,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_limits(
        spawner: Arc<dyn AgyAcpSpawner>,
        max_sessions_per_shard: usize,
        max_lifetime_sessions: usize,
        rss_soft_limit_mb: u64,
    ) -> Self {
        Self {
            daemons: HashMap::new(),
            spawner,
            max_sessions_per_shard: max_sessions_per_shard.clamp(1, 16),
            max_lifetime_sessions: max_lifetime_sessions.clamp(4, 256),
            rss_soft_limit_mb: rss_soft_limit_mb.clamp(128, 4096),
        }
    }

    /// Returns `(active_daemon_count, active_session_count)`.
    pub fn stats(&self) -> (usize, usize) {
        let mut daemon_count = 0usize;
        let mut session_count = 0usize;
        for shards in self.daemons.values() {
            for daemon in shards {
                if daemon.is_alive() {
                    daemon_count += 1;
                    session_count += daemon.active_session_count();
                }
            }
        }
        (daemon_count, session_count)
    }

    /// Returns detailed shard, tier, draining, and RSS telemetry across live daemons.
    pub fn detailed_stats(&self) -> AgyAcpPoolDetailedStats {
        let mut out = AgyAcpPoolDetailedStats::default();
        for (key, shards) in &self.daemons {
            for daemon in shards {
                if daemon.is_alive() {
                    out.daemons += 1;
                    out.sessions += daemon.active_session_count();
                    match key.1 {
                        DaemonTier::Full => out.full_daemons += 1,
                        DaemonTier::Slim => out.slim_daemons += 1,
                    }
                    if daemon.is_draining() {
                        out.draining_daemons += 1;
                    }
                    if let Some(rss_mb) = daemon.current_rss_mb() {
                        out.total_rss_mb = out.total_rss_mb.saturating_add(rss_mb);
                    }
                }
            }
        }
        out
    }

    fn take_idle_or_dead_daemons(&mut self, idle_timeout: Duration) -> Vec<Arc<AgyAcpDaemon>> {
        let mut keys_to_remove = Vec::new();
        let mut to_shutdown = Vec::new();

        for (key, shards) in &mut self.daemons {
            shards.retain(|daemon| {
                if daemon.try_mark_idle_for_reap(idle_timeout) {
                    to_shutdown.push(Arc::clone(daemon));
                    false
                } else if daemon.is_eof() {
                    let no_leases = daemon
                        .state
                        .lifecycle
                        .lock()
                        .map(|lc| lc.leases == 0)
                        .unwrap_or(false);
                    !(no_leases && daemon.active_session_count() == 0)
                } else {
                    true
                }
            });
            if shards.is_empty() {
                keys_to_remove.push(key.clone());
            }
        }

        for key in keys_to_remove {
            self.daemons.remove(&key);
        }

        to_shutdown
    }

    /// Reaps daemons with `active_sessions == 0` whose idle duration is `>= idle_timeout`,
    /// plus draining/EOF shards with zero leases immediately.
    pub fn reap_idle_daemons(&mut self, idle_timeout: Duration) -> usize {
        let to_shutdown = self.take_idle_or_dead_daemons(idle_timeout);
        let reaped = to_shutdown.len();
        for daemon in to_shutdown {
            daemon.shutdown();
        }
        reaped
    }

    fn acquire_leased_slot(
        &mut self,
        key: &AgyAcpPoolKey,
    ) -> (Arc<AgyAcpDaemon>, Arc<dyn AgyAcpSpawner>) {
        let max_sessions = self.max_sessions_per_shard;
        let max_lifetime = self.max_lifetime_sessions;
        let rss_soft_mb = self.rss_soft_limit_mb;

        if let Some(shards) = self.daemons.get(key) {
            let mut best_idx: Option<(usize, usize)> = None;
            for (idx, shard) in shards.iter().enumerate() {
                if !shard.is_alive() || shard.is_draining() {
                    continue;
                }
                let over_lifetime = shard.total_sessions_opened() >= max_lifetime;
                let over_rss = shard
                    .current_rss_mb()
                    .is_some_and(|rss| rss >= rss_soft_mb);
                if over_lifetime || over_rss {
                    shard.mark_draining();
                    continue;
                }
                let leases = shard.lease_count();
                if leases < max_sessions {
                    match best_idx {
                        None => best_idx = Some((idx, leases)),
                        Some((_, best_leases)) if leases < best_leases => {
                            best_idx = Some((idx, leases));
                        }
                        _ => {}
                    }
                }
            }
            if let Some((idx, _)) = best_idx {
                if shards[idx].try_acquire_lease() {
                    return (Arc::clone(&shards[idx]), Arc::clone(&self.spawner));
                }
            }
        }

        let fresh = AgyAcpDaemon::new_with_lease();
        self.daemons
            .entry(key.clone())
            .or_default()
            .push(Arc::clone(&fresh));
        (fresh, Arc::clone(&self.spawner))
    }

    fn remove_if_same(&mut self, key: &AgyAcpPoolKey, candidate: &Arc<AgyAcpDaemon>) {
        if let Some(shards) = self.daemons.get_mut(key) {
            shards.retain(|current| !Arc::ptr_eq(current, candidate));
            if shards.is_empty() {
                self.daemons.remove(key);
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn age_daemon_idle_for_test(&self, key: &AgyAcpPoolKey, age: Duration) {
        if let Some(shards) = self.daemons.get(key) {
            if let Some(backdated) = Instant::now().checked_sub(age) {
                for daemon in shards {
                    if let Ok(mut lc) = daemon.state.lifecycle.lock() {
                        lc.last_active_at = backdated;
                    }
                }
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn shard_session_counts_for(&self, key: &AgyAcpPoolKey) -> Vec<usize> {
        self.daemons
            .get(key)
            .map(|shards| {
                shards
                    .iter()
                    .filter(|d| d.is_alive())
                    .map(|d| d.active_session_count())
                    .collect()
            })
            .unwrap_or_default()
    }

    #[cfg(test)]
    pub(crate) fn set_rss_mb_for_test(&self, key: &AgyAcpPoolKey, rss_mb: Option<u64>) {
        if let Some(shards) = self.daemons.get(key) {
            for daemon in shards {
                if let Ok(mut lc) = daemon.state.lifecycle.lock() {
                    lc.rss_override_mb = rss_mb;
                }
            }
        }
    }
}

/// Global singleton pool for multiplexed `agy acp --stdio` daemons.
pub fn global_agy_acp_pool() -> &'static Mutex<SharedAgyAcpPool> {
    static POOL: OnceLock<Mutex<SharedAgyAcpPool>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(SharedAgyAcpPool::new()))
}

fn reap_idle_in_pool(pool: &Mutex<SharedAgyAcpPool>, idle_timeout: Duration) -> usize {
    let to_shutdown = {
        let Ok(mut guard) = pool.lock() else {
            return 0;
        };
        guard.take_idle_or_dead_daemons(idle_timeout)
    };
    let count = to_shutdown.len();
    for daemon in to_shutdown {
        daemon.shutdown();
    }
    count
}

/// Kills all pooled `agy acp` daemons with zero active sessions whose idle
/// elapsed time meets or exceeds `idle_timeout`, plus draining/EOF shards with zero leases.
pub fn reap_idle_agy_acp_daemons(idle_timeout: Duration) -> usize {
    reap_idle_in_pool(global_agy_acp_pool(), idle_timeout)
}

/// Returns `(active_daemon_count, active_session_count)` for the global pool.
pub fn agy_acp_pool_stats() -> (usize, usize) {
    global_agy_acp_pool()
        .lock()
        .map(|pool| pool.stats())
        .unwrap_or((0, 0))
}

/// Returns detailed tier, draining, and RSS telemetry for the global Antigravity ACP pool.
pub fn agy_acp_pool_detailed_stats() -> AgyAcpPoolDetailedStats {
    global_agy_acp_pool()
        .lock()
        .map(|pool| pool.detailed_stats())
        .unwrap_or_default()
}

fn acquire_or_create_daemon(
    pool: &Mutex<SharedAgyAcpPool>,
    key: &AgyAcpPoolKey,
    program: &Path,
    cwd: Option<&Path>,
    extra_env: &[(String, String)],
) -> Result<Arc<AgyAcpDaemon>, String> {
    if !cfg!(test) {
        let _ = prune_stale_antigravity_mcp_cache_dirs();
    }
    let (daemon, spawner) = {
        let mut guard = pool
            .lock()
            .map_err(|_| "the shared antigravity acp pool lock was poisoned".to_string())?;
        guard.acquire_leased_slot(key)
    };

    if let Err(err) =
        daemon.ensure_initialized(spawner.as_ref(), program, cwd, extra_env, key.1)
    {
        daemon.release_lease();
        if let Ok(mut guard) = pool.lock() {
            guard.remove_if_same(key, &daemon);
        }
        return Err(err);
    }

    Ok(daemon)
}

/// Session transport backed by one logical ACP session inside a shared
/// `agy acp --stdio --disable-telemetry` daemon.
pub struct AgyAcpSessionHandle {
    controls: PersistentControls,
    applied_controls: PersistentControls,
    available_models: Vec<String>,
    available_thought_levels: Option<Vec<String>>,
    connection_id: Option<String>,
    tier: DaemonTier,
    program: Option<PathBuf>,
    probe: Box<dyn DriverProbe>,
    pool: Option<Arc<Mutex<SharedAgyAcpPool>>>,
    daemon: Option<Arc<AgyAcpDaemon>>,
    session_id: Option<String>,
    mailbox: Option<Arc<Mutex<SessionMailbox>>>,
    event_cv: Option<Arc<Condvar>>,
    resume: Arc<Mutex<Option<String>>>,
    stopping: bool,
    spawns: u32,
}

fn is_transient_session_new_error(msg: &str) -> bool {
    let lower = msg.trim().to_ascii_lowercase();
    !lower.is_empty()
        && (lower.contains("failed to start")
            || lower.contains("refused")
            || lower.contains("busy")
            || lower.contains("temporarily unavailable")
            || lower.contains("try again"))
}

impl AgyAcpSessionHandle {
    pub fn new(controls: PersistentControls) -> Self {
        Self::with_probe(controls, None, Box::new(SystemDriverProbe))
    }

    pub fn with_program(controls: PersistentControls, program: Option<PathBuf>) -> Self {
        Self::with_probe(controls, program, Box::new(SystemDriverProbe))
    }

    pub fn with_probe(
        controls: PersistentControls,
        program: Option<PathBuf>,
        probe: Box<dyn DriverProbe>,
    ) -> Self {
        Self {
            applied_controls: controls.clone(),
            controls,
            available_models: Vec::new(),
            available_thought_levels: None,
            connection_id: None,
            tier: DaemonTier::default(),
            program,
            probe,
            pool: None,
            daemon: None,
            session_id: None,
            mailbox: None,
            event_cv: None,
            resume: Arc::new(Mutex::new(None)),
            stopping: false,
            spawns: 0,
        }
    }

    pub fn with_connection_id(mut self, connection_id: Option<String>) -> Self {
        self.connection_id = connection_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self
    }

    pub fn connection_id(&self) -> Option<&str> {
        self.connection_id.as_deref()
    }

    pub fn with_tier(mut self, tier: DaemonTier) -> Self {
        self.tier = tier;
        self
    }

    pub fn tier(&self) -> DaemonTier {
        self.tier
    }

    /// Blocks up to `timeout` waiting for new transport events to arrive in this
    /// session's mailbox, returning immediately when events are already queued.
    pub fn wait_for_events_notify(&self, timeout: Duration) {
        if self.stopping || timeout.is_zero() {
            return;
        }
        let (Some(mailbox), Some(event_cv)) = (&self.mailbox, &self.event_cv) else {
            return;
        };
        let Ok(guard) = mailbox.lock() else {
            return;
        };
        if !guard.events.is_empty() || guard.pending_available_commands.is_some() {
            return;
        }
        let _ = event_cv.wait_timeout(guard, timeout);
    }

    #[cfg(test)]
    pub(crate) fn with_pool_and_probe(
        controls: PersistentControls,
        pool: Arc<Mutex<SharedAgyAcpPool>>,
        program: Option<PathBuf>,
        probe: Box<dyn DriverProbe>,
    ) -> Self {
        let mut handle = Self::with_probe(controls, program, probe);
        handle.pool = Some(pool);
        handle
    }

    fn target_pool(&self) -> &Mutex<SharedAgyAcpPool> {
        match &self.pool {
            Some(custom) => custom.as_ref(),
            None => global_agy_acp_pool(),
        }
    }

    fn handle_config_option_response(
        config_id: &str,
        value: &str,
        resp: Value,
        mailbox: Option<&Arc<Mutex<SessionMailbox>>>,
    ) -> Result<Value, String> {
        if resp.get("error").is_some() {
            let code = resp.pointer("/error/code").and_then(Value::as_i64);
            let detail = rpc_error_text(&resp);
            if code == Some(-32601)
                || (config_id == "thought_level" && is_unsupported_thought_level_error(code, &detail))
            {
                if let Some(mb) = mailbox {
                    if let Ok(mut guard) = mb.lock() {
                        push_bounded(
                            &mut guard.events,
                            TransportEvent::Notice(bounded_notice(&format!(
                                "antigravity acp ignored config `{config_id}`: {detail}"
                            ))),
                        );
                    }
                }
                return Ok(Value::Null);
            }
            return Err(format!(
                "antigravity acp rejected config option `{config_id}` (`{value}`): {detail}"
            ));
        }
        Ok(resp)
    }

    fn apply_config_option(
        daemon: &AgyAcpDaemon,
        session_id: &str,
        config_id: &str,
        value: &str,
        mailbox: Option<&Arc<Mutex<SessionMailbox>>>,
    ) -> Result<Value, String> {
        let id = daemon.alloc_id();
        let line = agy_acp_config_line(id, session_id, config_id, value);
        let resp = daemon.call_rpc(id, &line, AGY_ACP_HANDSHAKE_TIMEOUT)?;
        Self::handle_config_option_response(config_id, value, resp, mailbox)
    }

    fn apply_config_batch(
        daemon: &AgyAcpDaemon,
        session_id: &str,
        options: &[(&str, &str)],
        mailbox: Option<&Arc<Mutex<SessionMailbox>>>,
    ) -> Result<Vec<(String, Value)>, String> {
        if options.is_empty() {
            return Ok(Vec::new());
        }
        if options.len() == 1 {
            let (config_id, value) = options[0];
            let resp = Self::apply_config_option(daemon, session_id, config_id, value, mailbox)?;
            return Ok(vec![(config_id.to_string(), resp)]);
        }
        let mut calls = Vec::with_capacity(options.len());
        for (config_id, value) in options {
            let id = daemon.alloc_id();
            let line = agy_acp_config_line(id, session_id, config_id, value);
            calls.push((id, line));
        }
        let responses = daemon.call_rpc_batch(calls, AGY_ACP_HANDSHAKE_TIMEOUT)?;
        let mut processed = Vec::with_capacity(options.len());
        for ((config_id, value), (_, resp)) in options.iter().zip(responses.into_iter()) {
            let checked = Self::handle_config_option_response(config_id, value, resp, mailbox)?;
            processed.push(((*config_id).to_string(), checked));
        }
        Ok(processed)
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_controls_to_session(
        daemon: &AgyAcpDaemon,
        session_id: &str,
        controls: &PersistentControls,
        previous: Option<&PersistentControls>,
        available_models: &mut Vec<String>,
        available_thought_levels: &mut Option<Vec<String>>,
        accepts_model: bool,
        accepts_effort: bool,
        accepts_permission: bool,
        mailbox: Option<&Arc<Mutex<SessionMailbox>>>,
    ) -> Result<(), String> {
        let (resolved_model, resolved_thought) = resolve_agy_model_and_thought(
            controls.model.as_deref(),
            controls.effort.as_deref(),
            available_models,
        );
        let resolved_mode = map_agy_permission_mode(controls.permission_mode.as_deref());

        let (prev_model, prev_thought, prev_mode) = match previous {
            Some(prev) => {
                let (pm, pt) = resolve_agy_model_and_thought(
                    prev.model.as_deref(),
                    prev.effort.as_deref(),
                    available_models,
                );
                let pmode = map_agy_permission_mode(prev.permission_mode.as_deref());
                (pm, pt, pmode)
            }
            None => (None, None, None),
        };

        let pending_model = if accepts_model {
            resolved_model.as_ref().filter(|model_val| {
                previous.is_none() || prev_model.as_deref() != Some(model_val.as_str())
            })
        } else {
            None
        };
        let pending_mode = if accepts_permission {
            resolved_mode.filter(|mode_val| previous.is_none() || prev_mode != Some(*mode_val))
        } else {
            None
        };

        let mut model_changed = false;
        let mut mode_applied = false;

        if let Some(model_val) = pending_model {
            let thought_depends_on_model = accepts_effort && resolved_thought.is_some();
            if thought_depends_on_model {
                let resp =
                    Self::apply_config_option(daemon, session_id, "model", model_val, mailbox)?;
                model_changed = true;
                if let Some((next_models, next_thoughts)) = extract_config_options_snapshot(&resp) {
                    if !next_models.is_empty() {
                        *available_models = next_models;
                    }
                    *available_thought_levels = Some(next_thoughts);
                }
            } else {
                let mut batch = vec![("model", model_val.as_str())];
                if let Some(mode_val) = pending_mode {
                    batch.push(("mode", mode_val));
                }
                let responses = Self::apply_config_batch(daemon, session_id, &batch, mailbox)?;
                model_changed = true;
                if pending_mode.is_some() {
                    mode_applied = true;
                }
                if let Some((_, model_resp)) = responses.iter().find(|(cfg, _)| cfg == "model") {
                    if let Some((next_models, next_thoughts)) =
                        extract_config_options_snapshot(model_resp)
                    {
                        if !next_models.is_empty() {
                            *available_models = next_models;
                        }
                        *available_thought_levels = Some(next_thoughts);
                    }
                }
            }
        }

        let pending_thought = if accepts_effort {
            let effective_thought: Option<String> = match (
                resolved_thought,
                available_thought_levels.as_deref(),
            ) {
                (Some(thought), Some(offered)) => {
                    if offered.is_empty() {
                        None
                    } else {
                        crate::chat::models::clamp_effort_to_levels(thought, offered)
                    }
                }
                (Some(thought), None) => crate::chat::models::sanitize_antigravity_cli_effort(
                    resolved_model.as_deref(),
                    Some(thought),
                )
                .and_then(|eff| normalize_agy_thought_level(Some(&eff)).map(str::to_string)),
                (None, _) => None,
            };
            effective_thought.filter(|thought_val| {
                previous.is_none() || model_changed || prev_thought != Some(thought_val.as_str())
            })
        } else {
            None
        };

        let mut follow_up_batch: Vec<(&str, &str)> = Vec::with_capacity(2);
        if let Some(ref thought_val) = pending_thought {
            follow_up_batch.push(("thought_level", thought_val.as_str()));
        }
        if !mode_applied {
            if let Some(mode_val) = pending_mode {
                follow_up_batch.push(("mode", mode_val));
            }
        }
        if !follow_up_batch.is_empty() {
            let _ = Self::apply_config_batch(daemon, session_id, &follow_up_batch, mailbox)?;
        }

        Ok(())
    }

    fn close_session_internal(&mut self, wait_close_ack: bool) {
        self.stopping = true;
        self.available_models.clear();
        self.available_thought_levels = None;
        let Some(daemon) = self.daemon.take() else {
            self.session_id = None;
            self.mailbox = None;
            self.event_cv = None;
            return;
        };
        let session_id = self.session_id.take();
        self.mailbox = None;
        self.event_cv = None;

        if let Some(sid) = session_id {
            if !daemon.is_eof() {
                let close_id = daemon.alloc_id();
                let close_frame = agy_acp_close_line(close_id, &sid);
                if wait_close_ack {
                    let _ = daemon.call_rpc(close_id, &close_frame, AGY_ACP_CLOSE_TIMEOUT);
                } else {
                    let _ = daemon.write_raw(&close_frame);
                }
            }
            daemon.unregister_session(&sid);
        }
        daemon.release_lease();
        if !cfg!(test) {
            let _ = prune_stale_antigravity_mcp_cache_dirs();
        }
    }
}

impl fmt::Debug for AgyAcpSessionHandle {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("AgyAcpSessionHandle")
            .field("controls", &self.controls)
            .field("connection_id", &self.connection_id)
            .field("tier", &self.tier)
            .field("session_id", &self.session_id)
            .field("spawns", &self.spawns)
            .field("stopping", &self.stopping)
            .finish()
    }
}

impl SessionTransport for AgyAcpSessionHandle {
    fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
        if self.session_id.is_some() && !self.stopping && self.is_alive() {
            return Err("the antigravity acp session is already running".to_string());
        }
        if self.daemon.is_some() {
            self.close_session_internal(false);
        }

        let declared = declaration(&spec.driver)
            .ok_or_else(|| format!("{} has no driver declaration in this build", spec.driver))?;
        if declared.driver != ANTIGRAVITY_DRIVER {
            return Err(format!(
                "{} does not speak the antigravity acp wire",
                spec.driver
            ));
        }

        let program = match self.program.clone() {
            Some(program) => program,
            None => resolve_antigravity_acp_program()?,
        };
        verify_driver_version(ANTIGRAVITY_DRIVER, &program, self.probe.as_ref())?;

        let pool_key = pool_key_for_tier(self.connection_id.as_deref(), self.tier, &spec.extra_env);
        let daemon_cwd = spec.working_directory.as_deref().map(Path::new);
        let daemon_env = shared_daemon_env(&spec.extra_env);
        let mut daemon = acquire_or_create_daemon(
            self.target_pool(),
            &pool_key,
            &program,
            daemon_cwd,
            &daemon_env,
        )?;

        let session_cwd = spec
            .working_directory
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(".");
        let requested_resume = spec
            .resume_handle
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let already_configured = if cfg!(test) {
            HashSet::new()
        } else {
            std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .map(PathBuf::from)
                .map(|home| collect_configured_antigravity_mcp_names(&home))
                .unwrap_or_default()
        };
        let session_mcp_servers = build_agy_acp_session_mcp_servers_excluding(
            spec,
            session_cwd,
            self.tier,
            crate::dispatch::mcp_http::active_mcp_http_hub_endpoint(),
            &crate::dispatch::mcp_hub::global_stdio_mcp_hub().registered_all_server_names(),
            &already_configured,
        );

        let (session_id, mailbox, event_cv, open_response) = if let Some(ref handle) = requested_resume {
            let mut loaded: Option<(String, Arc<Mutex<SessionMailbox>>, Arc<Condvar>, Value)> = None;
            for attempt in 0..2 {
                let open_result = {
                    let _open_guard = daemon
                        .session_open_lock
                        .lock()
                        .map_err(|_| "antigravity acp session open lock was poisoned".to_string())?;
                    let (mailbox, event_cv) = daemon.register_session_with_cv(handle);
                    let open_id = daemon.alloc_id();
                    let open_line = agy_acp_session_load_line_with_mcp(
                        open_id,
                        handle,
                        session_cwd,
                        &session_mcp_servers,
                    );
                    match daemon.call_rpc(open_id, &open_line, AGY_ACP_SESSION_LOAD_TIMEOUT) {
                        Ok(resp) if resp.get("error").is_none() => {
                            let resolved_sid = extract_session_id(&resp)
                                .map(str::to_string)
                                .unwrap_or_else(|| handle.clone());
                            let (final_mb, final_cv) = if resolved_sid != *handle {
                                daemon.unregister_session(handle);
                                daemon.register_session_with_cv(&resolved_sid)
                            } else {
                                (mailbox, event_cv)
                            };
                            if let Ok(mut mb) = final_mb.lock() {
                                mb.events
                                    .retain(|ev| matches!(ev, TransportEvent::Exit { .. }));
                            }
                            Ok((resolved_sid, final_mb, final_cv, resp))
                        }
                        Ok(resp) => {
                            let err_text = rpc_error_text(&resp);
                            daemon.unregister_session(handle);
                            daemon.release_lease();
                            crate::logger::log_session_diag(&format!(
                                "agy_acp_session_load_refused handle={} reason={}",
                                handle, err_text
                            ));
                            Err((
                                format!("antigravity acp refused session/load: {err_text}"),
                                false,
                            ))
                        }
                        Err(err) => {
                            let dead_daemon = daemon.is_eof()
                                || (!err.contains("did not answer within")
                                    && !err.contains("poisoned"));
                            daemon.unregister_session(handle);
                            daemon.release_lease();
                            Err((err, dead_daemon))
                        }
                    }
                };
                match open_result {
                    Ok(ok) => {
                        loaded = Some(ok);
                        break;
                    }
                    Err((err, true)) if attempt == 0 => {
                        crate::logger::log_session_diag(&format!(
                            "agy_acp_session_load_retry_eof handle={} reason={}",
                            handle, err
                        ));
                        if let Ok(mut guard) = self.target_pool().lock() {
                            guard.remove_if_same(&pool_key, &daemon);
                        }
                        daemon = acquire_or_create_daemon(
                            self.target_pool(),
                            &pool_key,
                            &program,
                            daemon_cwd,
                            &daemon_env,
                        )?;
                    }
                    Err((err, dead_daemon)) => {
                        crate::logger::log_session_diag(&format!(
                            "agy_acp_session_load_failed handle={} dead_daemon={} reason={}",
                            handle, dead_daemon, err
                        ));
                        return Err(err);
                    }
                }
            }
            match loaded {
                Some(ok) => ok,
                None => {
                    return Err("antigravity acp session/load did not complete".to_string());
                }
            }
        } else {
            let _open_guard = daemon
                .session_open_lock
                .lock()
                .map_err(|_| "antigravity acp session open lock was poisoned".to_string())?;
            let retry_delay = Duration::from_millis(if cfg!(test) { 5 } else { 250 });
            let mut last_resp: Option<Value> = None;
            for attempt in 0..2 {
                let open_id = daemon.alloc_id();
                let open_line = agy_acp_session_new_line_with_mcp(
                    open_id,
                    session_cwd,
                    &session_mcp_servers,
                );
                match daemon.call_rpc(open_id, &open_line, AGY_ACP_HANDSHAKE_TIMEOUT) {
                    Ok(resp) if resp.get("error").is_none() => {
                        last_resp = Some(resp);
                        break;
                    }
                    Ok(resp) => {
                        let err_text = rpc_error_text(&resp);
                        if attempt == 0
                            && is_transient_session_new_error(&err_text)
                            && !daemon.is_eof()
                        {
                            chat_log(&format!(
                                "antigravity acp transient session/new failure, retrying: {err_text}"
                            ));
                            std::thread::sleep(retry_delay);
                            continue;
                        }
                        daemon.release_lease();
                        return Err(format!("antigravity acp refused session/new: {err_text}"));
                    }
                    Err(err) => {
                        daemon.release_lease();
                        return Err(err);
                    }
                }
            }
            let Some(resp) = last_resp else {
                daemon.release_lease();
                return Err("antigravity acp session/new did not complete".to_string());
            };
            let Some(sid) = extract_session_id(&resp).map(str::to_string) else {
                daemon.release_lease();
                return Err(
                    "antigravity acp session/new did not return a sessionId".to_string()
                );
            };
            let (mailbox, event_cv) = daemon.register_session_with_cv(&sid);
            (sid, mailbox, event_cv, resp)
        };

        let (mut available_models, mut available_thought_levels) =
            match extract_config_options_snapshot(&open_response) {
                Some((models, thoughts)) => (models, Some(thoughts)),
                None => (extract_available_model_options(&open_response), None),
            };
        if let Err(err) = Self::apply_controls_to_session(
            &daemon,
            &session_id,
            &self.controls,
            None,
            &mut available_models,
            &mut available_thought_levels,
            declared.accepts_model,
            declared.accepts_effort,
            declared.accepts_permission,
            Some(&mailbox),
        ) {
            if requested_resume.is_some() && !daemon.is_eof() {
                crate::logger::log_session_diag(&format!(
                    "agy_acp_post_load_controls_failed session_id={} reason={}",
                    session_id, err
                ));
                if let Ok(mut mb) = mailbox.lock() {
                    push_bounded(
                        &mut mb.events,
                        TransportEvent::Notice(bounded_notice(&format!(
                            "Resumed antigravity session, but applying updated controls failed ({err}); continuing with current session controls."
                        ))),
                    );
                }
            } else {
                if !daemon.is_eof() {
                    let close_id = daemon.alloc_id();
                    let _ = daemon.write_raw(&agy_acp_close_line(close_id, &session_id));
                }
                daemon.unregister_session(&session_id);
                daemon.release_lease();
                return Err(err);
            }
        }

        if let Ok(mut resume) = self.resume.lock() {
            *resume = Some(session_id.clone());
        }
        self.daemon = Some(daemon);
        self.session_id = Some(session_id);
        self.mailbox = Some(mailbox);
        self.event_cv = Some(event_cv);
        self.available_models = available_models;
        self.available_thought_levels = available_thought_levels;
        self.applied_controls = self.controls.clone();
        self.stopping = false;
        self.spawns += 1;
        Ok(())
    }

    fn write_turn(&mut self, prompt: &str) -> Result<(), String> {
        if self.stopping {
            return Err("the antigravity acp session is already stopped".to_string());
        }
        let Some(daemon) = self.daemon.clone() else {
            return Err("the antigravity acp session has not spawned".to_string());
        };
        let Some(session_id) = self.session_id.clone() else {
            return Err("the antigravity acp session has no sessionId".to_string());
        };
        let Some(mailbox) = self.mailbox.clone() else {
            return Err("the antigravity acp session has no event mailbox".to_string());
        };
        if daemon.is_eof() {
            return Err("the shared antigravity acp daemon ended before the turn".to_string());
        }

        if self.applied_controls != self.controls {
            Self::apply_controls_to_session(
                &daemon,
                &session_id,
                &self.controls,
                Some(&self.applied_controls),
                &mut self.available_models,
                &mut self.available_thought_levels,
                true,
                true,
                true,
                Some(&mailbox),
            )?;
            self.applied_controls = self.controls.clone();
        }

        let prompt_id = daemon.alloc_id();
        {
            if let Ok(mut mb) = mailbox.lock() {
                mb.events.retain(|ev| {
                    matches!(ev, TransportEvent::Exit { .. } | TransportEvent::Notice(_))
                });
                mb.in_flight_prompt_id = Some(prompt_id);
                mb.prompt_settled = false;
            }
            if let Ok(mut reg) = daemon.state.sessions.lock() {
                reg.prompt_owners.insert(prompt_id, session_id.clone());
            }
        }

        let frame = agy_acp_prompt_line(prompt_id, &session_id, prompt);
        if let Err(err) = daemon.write_raw(&frame) {
            if let Ok(mut mb) = mailbox.lock() {
                if mb.in_flight_prompt_id == Some(prompt_id) {
                    mb.in_flight_prompt_id = None;
                }
            }
            if let Ok(mut reg) = daemon.state.sessions.lock() {
                reg.prompt_owners.remove(&prompt_id);
            }
            return Err(err);
        }
        Ok(())
    }

    fn write_frame(&mut self, frame: &str) -> Result<(), String> {
        if self.stopping {
            return Err("the antigravity acp session is already stopped".to_string());
        }
        let Some(daemon) = &self.daemon else {
            return Err("the antigravity acp session has no active daemon".to_string());
        };
        daemon.write_raw(frame)
    }

    fn interrupt(&mut self) -> Result<(), String> {
        if self.stopping {
            return Ok(());
        }
        if let (Some(daemon), Some(sid)) = (&self.daemon, &self.session_id) {
            if daemon.is_alive() && !daemon.is_eof() {
                let cancel_res = daemon.write_raw(&agy_acp_cancel_line(sid));
                let prompt_id = self.mailbox.as_ref().and_then(|mb| {
                    mb.lock().ok().and_then(|mut guard| {
                        let pid = guard.in_flight_prompt_id.take();
                        guard.prompt_settled = true;
                        pid
                    })
                });
                if let Ok(mut reg) = daemon.state.sessions.lock() {
                    if let Some(pid) = prompt_id {
                        reg.prompt_owners.remove(&pid);
                    }
                    reg.prompt_owners.retain(|_, owner| owner != sid);
                }
                if cancel_res.is_ok() && daemon.is_alive() && !daemon.is_eof() {
                    return Ok(());
                }
            }
        }
        self.close_session_internal(true);
        Ok(())
    }

    fn stop(&mut self) -> Result<(), String> {
        if self.stopping && self.daemon.is_none() {
            return Ok(());
        }
        self.close_session_internal(true);
        Ok(())
    }

    fn spawn_count(&self) -> u32 {
        self.spawns
    }

    fn resume_handle(&self) -> Option<String> {
        self.resume.lock().ok().and_then(|guard| guard.clone())
    }

    fn drain(&mut self) -> Vec<TransportEvent> {
        let Some(mailbox) = &self.mailbox else {
            return Vec::new();
        };
        mailbox
            .lock()
            .map(|mut mb| {
                let mut out = Vec::new();
                if let Some(cmds) = mb.pending_available_commands.take() {
                    out.push(TransportEvent::AvailableCommands(cmds));
                }
                out.extend(mb.events.drain(..));
                out
            })
            .unwrap_or_default()
    }

    fn is_alive(&self) -> bool {
        if self.spawns == 0 {
            return !self.stopping;
        }
        if self.stopping {
            return false;
        }
        match (&self.daemon, &self.session_id) {
            (Some(daemon), Some(sid)) => daemon.is_alive() && daemon.has_session(sid),
            _ => false,
        }
    }

    fn controls(&self) -> Option<PersistentControls> {
        Some(self.controls.clone())
    }

    fn update_controls(&mut self, next: &PersistentControls) -> bool {
        if self.spawns == 0 {
            self.controls = next.clone();
            self.applied_controls = next.clone();
            return true;
        }
        if !self.is_alive() {
            return false;
        }
        if next
            .model
            .as_deref()
            .is_some_and(crate::chat::models::is_antigravity_orchestrator_model)
        {
            return false;
        }
        if self.controls == *next {
            return true;
        }
        let (Some(daemon), Some(session_id)) = (&self.daemon, &self.session_id) else {
            return false;
        };
        match Self::apply_controls_to_session(
            daemon,
            session_id,
            next,
            Some(&self.controls),
            &mut self.available_models,
            &mut self.available_thought_levels,
            true,
            true,
            true,
            self.mailbox.as_ref(),
        ) {
            Ok(()) => {
                self.controls = next.clone();
                self.applied_controls = next.clone();
                true
            }
            Err(err) => {
                if !daemon.is_eof() {
                    crate::logger::log_session_diag(&format!(
                        "agy_acp_live_controls_failed session_id={} reason={}",
                        session_id, err
                    ));
                    if let Some(mb) = self.mailbox.as_ref() {
                        if let Ok(mut guard) = mb.lock() {
                            push_bounded(
                                &mut guard.events,
                                TransportEvent::Notice(bounded_notice(&format!(
                                    "Could not update antigravity controls in-place ({err}); keeping warm session active."
                                ))),
                            );
                        }
                    }
                    self.controls = next.clone();
                    self.applied_controls = next.clone();
                    true
                } else {
                    false
                }
            }
        }
    }

    fn is_multiplexed(&self) -> bool {
        true
    }

    fn event_waiter(&self) -> Option<Arc<dyn Fn(Duration) + Send + Sync>> {
        if self.stopping {
            return None;
        }
        let mailbox = Arc::clone(self.mailbox.as_ref()?);
        let event_cv = Arc::clone(self.event_cv.as_ref()?);
        Some(Arc::new(move |timeout: Duration| {
            if timeout.is_zero() {
                return;
            }
            let Ok(guard) = mailbox.lock() else {
                return;
            };
            if !guard.events.is_empty() || guard.pending_available_commands.is_some() {
                return;
            }
            let _ = event_cv.wait_timeout(guard, timeout);
        }))
    }
}

impl Drop for AgyAcpSessionHandle {
    fn drop(&mut self) {
        if self.daemon.is_some() {
            self.close_session_internal(false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::drivers::DriverVersion;
    use crate::chat::session::SessionMode;

    #[derive(Debug)]
    struct FakeAgyProbe {
        version: String,
    }

    impl DriverProbe for FakeAgyProbe {
        fn probe(
            &self,
            _driver: &str,
            _program: &Path,
            _evidence: &DriverVersion,
        ) -> Result<String, String> {
            Ok(self.version.clone())
        }
    }

    fn fake_probe() -> Box<dyn DriverProbe> {
        Box::new(FakeAgyProbe {
            version: "1.5.17".to_string(),
        })
    }

    fn spec_for(thread_id: &str, resume_handle: Option<&str>) -> TransportSpec {
        TransportSpec {
            session_id: format!("{thread_id}:1"),
            driver: "antigravity".to_string(),
            working_directory: Some(".".to_string()),
            mode: SessionMode::Persistent,
            recipe_revision: Some("rev-1".to_string()),
            resume_handle: resume_handle.map(str::to_string),
            extra_env: Vec::new(),
        }
    }

    #[derive(Default)]
    struct PipeInner {
        buf: VecDeque<u8>,
        closed: bool,
    }

    #[derive(Clone)]
    struct PipeWriter(Arc<(Mutex<PipeInner>, Condvar)>);

    #[derive(Clone)]
    struct PipeReader(Arc<(Mutex<PipeInner>, Condvar)>);

    fn memory_pipe() -> (PipeWriter, PipeReader) {
        let shared = Arc::new((Mutex::new(PipeInner::default()), Condvar::new()));
        (PipeWriter(Arc::clone(&shared)), PipeReader(shared))
    }

    impl PipeWriter {
        fn close(&self) {
            let (lock, cv) = &*self.0;
            if let Ok(mut inner) = lock.lock() {
                inner.closed = true;
                cv.notify_all();
            }
        }
    }

    impl Write for PipeWriter {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            let (lock, cv) = &*self.0;
            let mut inner = lock.lock().unwrap();
            if inner.closed {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "pipe closed",
                ));
            }
            inner.buf.extend(data);
            cv.notify_all();
            Ok(data.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl Drop for PipeWriter {
        fn drop(&mut self) {
            self.close();
        }
    }

    impl Read for PipeReader {
        fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
            if out.is_empty() {
                return Ok(0);
            }
            let (lock, cv) = &*self.0;
            let mut inner = lock.lock().unwrap();
            while inner.buf.is_empty() && !inner.closed {
                inner = cv.wait(inner).unwrap();
            }
            if inner.buf.is_empty() && inner.closed {
                return Ok(0);
            }
            let count = out.len().min(inner.buf.len());
            for slot in out.iter_mut().take(count) {
                *slot = inner.buf.pop_front().unwrap();
            }
            Ok(count)
        }
    }

    #[derive(Debug)]
    struct MockServerRecord {
        spawns: AtomicUsize,
        kills: AtomicUsize,
        requests: Mutex<Vec<Value>>,
        closed_sessions: Mutex<Vec<String>>,
    }

    impl MockServerRecord {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                spawns: AtomicUsize::new(0),
                kills: AtomicUsize::new(0),
                requests: Mutex::new(Vec::new()),
                closed_sessions: Mutex::new(Vec::new()),
            })
        }

        fn requests_for_method(&self, method: &str) -> Vec<Value> {
            self.requests
                .lock()
                .unwrap()
                .iter()
                .filter(|v| v.get("method").and_then(Value::as_str) == Some(method))
                .cloned()
                .collect()
        }
    }

    #[derive(Debug)]
    struct MockAgyAcpSpawner {
        record: Arc<MockServerRecord>,
        interleave_on_prompt: bool,
    }

    impl MockAgyAcpSpawner {
        fn new(record: Arc<MockServerRecord>, interleave_on_prompt: bool) -> Arc<Self> {
            Arc::new(Self {
                record,
                interleave_on_prompt,
            })
        }
    }

    impl AgyAcpSpawner for MockAgyAcpSpawner {
        fn spawn(
            &self,
            _program: &Path,
            _cwd: Option<&Path>,
            _extra_env: &[(String, String)],
        ) -> Result<SpawnedAgyAcpProcess, String> {
            let spawn_idx = self.record.spawns.fetch_add(1, Ordering::SeqCst) + 1;
            let (c2s_w, c2s_r) = memory_pipe();
            let (s2c_w, s2c_r) = memory_pipe();

            let s2c_killer = s2c_w.clone();
            let c2s_killer = c2s_w.clone();
            let record = Arc::clone(&self.record);
            let record_for_kill = Arc::clone(&self.record);
            let interleave = self.interleave_on_prompt;

            std::thread::spawn(move || {
                let mut reader = BufReader::new(c2s_r);
                let mut line = String::new();
                let mut next_session = 0usize;
                let mut s2c = s2c_w;

                let write_frame = |writer: &mut PipeWriter, payload: Value| -> bool {
                    let text = format!("{payload}\n");
                    writer.write_all(text.as_bytes()).is_ok()
                };

                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let trimmed = line.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            let Ok(req) = serde_json::from_str::<Value>(trimmed) else {
                                continue;
                            };
                            record.requests.lock().unwrap().push(req.clone());
                            let id = req.get("id").cloned();
                            let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                            match method {
                                "initialize" => {
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": {
                                                "protocolVersion": 1,
                                                "agentInfo": {
                                                    "name": "Antigravity ACP Server",
                                                    "version": "1.5.17"
                                                }
                                            }
                                        }),
                                    );
                                }
                                "session/new" => {
                                    next_session += 1;
                                    let sid = format!("d{spawn_idx}-s{next_session}");
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": {
                                                "sessionId": sid,
                                                "configOptions": [
                                                    {
                                                        "id": "model",
                                                        "options": [
                                                            { "value": "gemini-4-neon" },
                                                            { "value": "gemini-4-argon" },
                                                            { "value": "gpt-oss-120b-medium" }
                                                        ]
                                                    },
                                                    {
                                                        "id": "thought_level",
                                                        "options": [
                                                            { "value": "low" },
                                                            { "value": "medium" },
                                                            { "value": "high" },
                                                            { "value": "xhigh" }
                                                        ]
                                                    },
                                                    {
                                                        "id": "mode",
                                                        "options": [
                                                            { "value": "default" },
                                                            { "value": "accept-edits" },
                                                            { "value": "auto" },
                                                            { "value": "plan" }
                                                        ]
                                                    }
                                                ]
                                            }
                                        }),
                                    );
                                }
                                "session/load" => {
                                    let sid = req
                                        .pointer("/params/sessionId")
                                        .and_then(Value::as_str)
                                        .unwrap_or("loaded-1");
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": {
                                                "sessionId": sid,
                                                "configOptions": []
                                            }
                                        }),
                                    );
                                }
                                "session/set_config_option" => {
                                    let sid = req
                                        .pointer("/params/sessionId")
                                        .and_then(Value::as_str)
                                        .unwrap_or("");
                                    let cfg_id = req
                                        .pointer("/params/configId")
                                        .and_then(Value::as_str)
                                        .unwrap_or("");
                                    let cfg_val = req
                                        .pointer("/params/value")
                                        .and_then(Value::as_str)
                                        .unwrap_or("");
                                    if cfg_id == "mode" && !cfg_val.is_empty() {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({
                                                "jsonrpc": "2.0",
                                                "method": "session/update",
                                                "params": {
                                                    "sessionId": sid,
                                                    "update": {
                                                        "sessionUpdate": "current_mode_update",
                                                        "currentModeId": cfg_val
                                                    }
                                                }
                                            }),
                                        );
                                    }
                                    if cfg_id == "model" && cfg_val == "gemini-pro-orchestrator-neon" {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({
                                                "jsonrpc": "2.0",
                                                "id": id,
                                                "result": {
                                                    "configOptions": [
                                                        {
                                                            "id": "model",
                                                            "currentValue": "gemini-pro-orchestrator-neon",
                                                            "options": [
                                                                { "value": "gemini-4-neon" },
                                                                { "value": "gemini-4-argon" },
                                                                { "value": "gemini-pro-orchestrator-neon" },
                                                                { "value": "gpt-oss-120b-medium" }
                                                            ]
                                                        },
                                                        {
                                                            "id": "mode",
                                                            "options": [
                                                                { "value": "default" },
                                                                { "value": "accept-edits" },
                                                                { "value": "auto" },
                                                                { "value": "plan" }
                                                            ]
                                                        }
                                                    ]
                                                }
                                            }),
                                        );
                                    } else if cfg_id == "model" && cfg_val == "gemini-4-narrow" {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({
                                                "jsonrpc": "2.0",
                                                "id": id,
                                                "result": {
                                                    "configOptions": [
                                                        {
                                                            "id": "model",
                                                            "currentValue": "gemini-4-narrow",
                                                            "options": [
                                                                { "value": "gemini-4-neon" },
                                                                { "value": "gemini-4-narrow" },
                                                                { "value": "gemini-pro-orchestrator-neon" },
                                                                { "value": "gpt-oss-120b-medium" }
                                                            ]
                                                        },
                                                        {
                                                            "id": "thought_level",
                                                            "currentValue": "medium",
                                                            "options": [
                                                                { "value": "low" },
                                                                { "value": "medium" },
                                                                { "value": "high" }
                                                            ]
                                                        },
                                                        {
                                                            "id": "mode",
                                                            "options": [
                                                                { "value": "default" },
                                                                { "value": "accept-edits" },
                                                                { "value": "auto" },
                                                                { "value": "plan" }
                                                            ]
                                                        }
                                                    ]
                                                }
                                            }),
                                        );
                                    } else {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({
                                                "jsonrpc": "2.0",
                                                "id": id,
                                                "result": { "configOptions": [] }
                                            }),
                                        );
                                    }
                                }
                                "session/prompt" => {
                                    let sid = req
                                        .pointer("/params/sessionId")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string();
                                    let prompt = req
                                        .pointer("/params/prompt/0/text")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string();
                                    if prompt == "__crash__" {
                                        s2c.close();
                                        break;
                                    }
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({
                                            "jsonrpc": "2.0",
                                            "method": "session/update",
                                            "params": {
                                                "sessionId": sid,
                                                "update": {
                                                    "sessionUpdate": "agent_thought_chunk",
                                                    "content": { "type": "text", "text": format!("thinking:{sid}") }
                                                }
                                            }
                                        }),
                                    );
                                    if interleave {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({
                                                "jsonrpc": "2.0",
                                                "method": "session/update",
                                                "params": {
                                                    "sessionId": sid,
                                                    "update": {
                                                        "sessionUpdate": "tool_call",
                                                        "toolCallId": format!("call-{sid}"),
                                                        "title": "Read file",
                                                        "kind": "read",
                                                        "status": "completed"
                                                    }
                                                }
                                            }),
                                        );
                                    }
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({
                                            "jsonrpc": "2.0",
                                            "method": "session/update",
                                            "params": {
                                                "sessionId": sid,
                                                "update": {
                                                    "sessionUpdate": "agent_message_chunk",
                                                    "content": { "type": "text", "text": format!("reply[{sid}]:{prompt}") }
                                                }
                                            }
                                        }),
                                    );
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": { "stopReason": "end_turn" }
                                        }),
                                    );
                                }
                                "session/close" => {
                                    let sid = req
                                        .pointer("/params/sessionId")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string();
                                    record.closed_sessions.lock().unwrap().push(sid);
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": {}
                                        }),
                                    );
                                }
                                _ => {
                                    if id.is_some() {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({
                                                "jsonrpc": "2.0",
                                                "id": id,
                                                "result": {}
                                            }),
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            });

            Ok(SpawnedAgyAcpProcess {
                stdin: Box::new(c2s_w),
                stdout: Box::new(s2c_r),
                stderr: None,
                child: None,
                killer: Some(Box::new(move || {
                    record_for_kill.kills.fetch_add(1, Ordering::SeqCst);
                    c2s_killer.close();
                    s2c_killer.close();
                })),
            })
        }
    }

    fn drain_until_turn_ended(handle: &mut AgyAcpSessionHandle) -> Vec<TransportEvent> {
        let mut collected = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            let chunk = handle.drain();
            let done = chunk.iter().any(|ev| {
                matches!(
                    ev,
                    TransportEvent::TurnEnded | TransportEvent::TurnFailed(_)
                )
            });
            collected.extend(chunk);
            if done {
                return collected;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!("timed out waiting for TurnEnded; collected={collected:?}");
    }

    #[test]
    fn three_concurrent_sessions_demux_strictly_by_session_id() {
        let record = MockServerRecord::new();
        let spawner = MockAgyAcpSpawner::new(Arc::clone(&record), true);
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        let mut handles: Vec<AgyAcpSessionHandle> = (0..3)
            .map(|_| {
                AgyAcpSessionHandle::with_pool_and_probe(
                    PersistentControls::default(),
                    Arc::clone(&pool),
                    Some(PathBuf::from("mock-agy")),
                    fake_probe(),
                )
            })
            .collect();

        for (idx, handle) in handles.iter_mut().enumerate() {
            let mut spec = spec_for(&format!("thread-{idx}"), None);
            // Per-thread correlation env vars must NOT fragment the shared daemon pool.
            spec.extra_env = vec![
                ("KITE_THREAD_ID".to_string(), format!("thread-{idx}")),
                ("KITE_ADDRESS".to_string(), format!("thread:thread-{idx}")),
                ("KITE_SESSION_ID".to_string(), format!("thread-{idx}")),
            ];
            handle.spawn(&spec).expect("spawn session on shared daemon");
        }

        assert_eq!(record.spawns.load(Ordering::SeqCst), 1);
        assert_eq!(pool.lock().unwrap().stats(), (1, 3));

        let session_ids: Vec<String> = handles
            .iter()
            .map(|h| h.resume_handle().expect("sessionId"))
            .collect();
        assert_eq!(session_ids, vec!["d1-s1", "d1-s2", "d1-s3"]);

        std::thread::scope(|scope| {
            let mut workers = Vec::new();
            for (idx, handle) in handles.iter_mut().enumerate() {
                let expected_sid = session_ids[idx].clone();
                workers.push(scope.spawn(move || {
                    let prompt = format!("hello-from-{idx}");
                    handle.write_turn(&prompt).expect("write_turn");
                    let events = drain_until_turn_ended(handle);
                    let texts: Vec<String> = events
                        .iter()
                        .filter_map(|ev| match ev {
                            TransportEvent::Text(t) => Some(t.clone()),
                            _ => None,
                        })
                        .collect();
                    assert_eq!(texts, vec![format!("reply[{expected_sid}]:{prompt}")]);

                    let activities: Vec<&str> = events
                        .iter()
                        .filter_map(|ev| match ev {
                            TransportEvent::Activity(raw) => Some(raw.as_str()),
                            _ => None,
                        })
                        .collect();
                    assert_eq!(activities.len(), 2);
                    for act in activities {
                        assert!(
                            act.contains(&expected_sid),
                            "activity leaked across sessions: {act} expected {expected_sid}"
                        );
                    }
                    assert_eq!(events.last(), Some(&TransportEvent::TurnEnded));
                }));
            }
            for worker in workers {
                worker.join().unwrap();
            }
        });
    }

    #[test]
    fn session_close_frees_one_session_without_killing_siblings() {
        let record = MockServerRecord::new();
        let spawner = MockAgyAcpSpawner::new(Arc::clone(&record), false);
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        let mut h1 = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        let mut h2 = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        let mut h3 = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );

        h1.spawn(&spec_for("t1", None)).unwrap();
        h2.spawn(&spec_for("t2", None)).unwrap();
        h3.spawn(&spec_for("t3", None)).unwrap();
        let sid2 = h2.resume_handle().unwrap();
        assert_eq!(pool.lock().unwrap().stats(), (1, 3));

        h2.stop().expect("stop session 2");
        assert!(!h2.is_alive());
        assert_eq!(h2.resume_handle().as_deref(), Some(sid2.as_str()));
        assert_eq!(record.kills.load(Ordering::SeqCst), 0);
        assert_eq!(pool.lock().unwrap().stats(), (1, 2));
        assert_eq!(*record.closed_sessions.lock().unwrap(), vec![sid2]);

        assert!(h1.is_alive());
        assert!(h3.is_alive());
        h1.write_turn("still alive 1").unwrap();
        h3.write_turn("still alive 3").unwrap();
        let ev1 = drain_until_turn_ended(&mut h1);
        let ev3 = drain_until_turn_ended(&mut h3);
        assert!(ev1
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Text(t) if t.contains("still alive 1"))));
        assert!(ev3
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Text(t) if t.contains("still alive 3"))));
    }

    #[test]
    fn observed_config_options_model_thought_level_and_mode_are_sent_and_updated() {
        let record = MockServerRecord::new();
        let spawner = MockAgyAcpSpawner::new(Arc::clone(&record), false);
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        let controls = PersistentControls {
            model: Some("gemini-4-argon-high".to_string()),
            effort: Some("xhigh".to_string()),
            permission_mode: Some("acceptEdits".to_string()),
            orchestrator: None,
        };
        let mut handle = AgyAcpSessionHandle::with_pool_and_probe(
            controls,
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        handle.spawn(&spec_for("cfg-thread", None)).unwrap();

        let cfg_reqs = record.requests_for_method("session/set_config_option");
        assert_eq!(cfg_reqs.len(), 3);
        assert_eq!(cfg_reqs[0]["params"]["configId"], "model");
        assert_eq!(cfg_reqs[0]["params"]["value"], "gemini-4-argon");
        assert_eq!(cfg_reqs[1]["params"]["configId"], "thought_level");
        assert_eq!(cfg_reqs[1]["params"]["value"], "xhigh");
        assert_eq!(cfg_reqs[2]["params"]["configId"], "mode");
        assert_eq!(cfg_reqs[2]["params"]["value"], "accept-edits");

        let updated = PersistentControls {
            model: Some("gemini-4-neon".to_string()),
            effort: Some("low".to_string()),
            permission_mode: Some("readOnly".to_string()),
            orchestrator: None,
        };
        assert!(handle.update_controls(&updated));
        let cfg_reqs = record.requests_for_method("session/set_config_option");
        assert_eq!(cfg_reqs.len(), 6);
        assert_eq!(cfg_reqs[3]["params"]["configId"], "model");
        assert_eq!(cfg_reqs[3]["params"]["value"], "gemini-4-neon");
        assert_eq!(cfg_reqs[4]["params"]["configId"], "thought_level");
        assert_eq!(cfg_reqs[4]["params"]["value"], "low");
        assert_eq!(cfg_reqs[5]["params"]["configId"], "mode");
        assert_eq!(cfg_reqs[5]["params"]["value"], "plan");

        let sid = handle.resume_handle().unwrap();
        handle.stop().unwrap();

        let mut resumed = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls {
                model: Some("gemini-4-neon".to_string()),
                effort: Some("medium".to_string()),
                permission_mode: Some("auto".to_string()),
                orchestrator: None,
            },
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        resumed.spawn(&spec_for("cfg-thread", Some(&sid))).unwrap();
        let loads = record.requests_for_method("session/load");
        assert_eq!(loads.len(), 1);
        assert_eq!(loads[0]["params"]["sessionId"], sid);
        let cfg_reqs = record.requests_for_method("session/set_config_option");
        assert_eq!(cfg_reqs.last().unwrap()["params"]["configId"], "mode");
        assert_eq!(cfg_reqs.last().unwrap()["params"]["value"], "auto");
    }

    #[test]
    fn reap_idle_daemons_preserves_active_sessions_and_reaps_zero_session_past_ttl() {
        let record = MockServerRecord::new();
        let spawner = MockAgyAcpSpawner::new(Arc::clone(&record), false);
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        let mut active_handle = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        )
        .with_connection_id(Some("conn-active".to_string()));
        active_handle.spawn(&spec_for("active", None)).unwrap();

        let mut idle_handle = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        )
        .with_connection_id(Some("conn-idle".to_string()));
        idle_handle.spawn(&spec_for("idle", None)).unwrap();
        assert_eq!(pool.lock().unwrap().stats(), (2, 2));

        idle_handle.stop().unwrap();
        assert_eq!(pool.lock().unwrap().stats(), (2, 1));
        assert_eq!(record.kills.load(Ordering::SeqCst), 0);

        // Before TTL expires, zero-session daemon stays warm.
        assert_eq!(reap_idle_in_pool(&pool, Duration::from_secs(60)), 0);
        assert_eq!(pool.lock().unwrap().stats(), (2, 1));

        // Age both keys past TTL: only the zero-session daemon is reaped; the active daemon remains.
        let active_key = pool_key_for(Some("conn-active"), &[]);
        let idle_key = pool_key_for(Some("conn-idle"), &[]);
        {
            let guard = pool.lock().unwrap();
            guard.age_daemon_idle_for_test(&active_key, Duration::from_secs(120));
            guard.age_daemon_idle_for_test(&idle_key, Duration::from_secs(120));
        }

        assert_eq!(reap_idle_in_pool(&pool, Duration::from_secs(60)), 1);
        assert_eq!(record.kills.load(Ordering::SeqCst), 1);
        assert_eq!(pool.lock().unwrap().stats(), (1, 1));
        assert!(active_handle.is_alive());

        active_handle.stop().unwrap();
        assert_eq!(reap_idle_in_pool(&pool, Duration::ZERO), 1);
        assert_eq!(record.kills.load(Ordering::SeqCst), 2);
        assert_eq!(pool.lock().unwrap().stats(), (0, 0));
    }

    #[test]
    fn parse_agy_acp_line_maps_updates_permissions_and_errors_cleanly() {
        let text = parse_agy_acp_line(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hello acp"}}}}"#,
            None,
        );
        assert_eq!(text.conversation_id.as_deref(), Some("s-1"));
        assert_eq!(text.events, vec![TransportEvent::Text("hello acp".to_string())]);

        let perm = parse_agy_acp_line(
            r#"{"jsonrpc":"2.0","id":"perm-1","method":"session/request_permission","params":{"sessionId":"s-1","toolCall":{"toolCallId":"tc-1","name":"shell"}}}"#,
            None,
        );
        assert_eq!(perm.conversation_id.as_deref(), Some("s-1"));
        assert!(matches!(perm.events.first(), Some(TransportEvent::Activity(_))));

        for housekeeping in [
            "available_commands_update",
            "config_option_update",
            "current_mode_update",
            "session_info_update",
        ] {
            let line = format!(
                r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"s-1","update":{{"sessionUpdate":"{housekeeping}"}}}}}}"#
            );
            assert!(parse_agy_acp_line(&line, None).events.is_empty());
        }

        let title_update = parse_agy_acp_line(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"session_info_update","title":"  Fix OAuth Login  "}}}"#,
            None,
        );
        assert_eq!(
            title_update.events,
            vec![TransportEvent::TitleUpdated("Fix OAuth Login".to_string())]
        );

        let info_title_update = parse_agy_acp_line(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"session_info_update","info":{"title":"Nested Title"}}}}"#,
            None,
        );
        assert_eq!(
            info_title_update.events,
            vec![TransportEvent::TitleUpdated("Nested Title".to_string())]
        );

        let name_title_update = parse_agy_acp_line(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"session_info_update","name":"Fallback Name"}}}"#,
            None,
        );
        assert_eq!(
            name_title_update.events,
            vec![TransportEvent::TitleUpdated("Fallback Name".to_string())]
        );

        let populated_commands = parse_agy_acp_line(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"available_commands_update","availableCommands":[{"name":"plan","description":"Plan mode","input":{"hint":"goal"}}]}}}"#,
            None,
        );
        assert_eq!(
            populated_commands.events,
            vec![TransportEvent::AvailableCommands(vec![SlashCommandInfo {
                name: "/plan".to_string(),
                description: Some("Plan mode".to_string()),
                input_hint: Some("goal".to_string()),
            }])]
        );

        let failed = parse_agy_acp_line(
            r#"{"jsonrpc":"2.0","id":42,"error":{"code":-32000,"message":"quota reached"}}"#,
            Some(42),
        );
        assert!(matches!(
            failed.events.first(),
            Some(TransportEvent::TurnFailed(reason)) if reason.contains("quota reached")
        ));

        let with_usage_and_reason = parse_agy_acp_line(
            r#"{"jsonrpc":"2.0","id":43,"result":{"stopReason":"max_tokens","usage":{"inputTokens":1200,"outputTokens":350}}}"#,
            Some(43),
        );
        assert_eq!(with_usage_and_reason.events.len(), 3);
        let usage_activity = match &with_usage_and_reason.events[0] {
            TransportEvent::Activity(line) => line.clone(),
            other => panic!("expected Activity, got {other:?}"),
        };
        assert!(matches!(
            &with_usage_and_reason.events[1],
            TransportEvent::Notice(msg) if msg.contains("max_tokens")
        ));
        assert_eq!(with_usage_and_reason.events[2], TransportEvent::TurnEnded);

        let mut tracker = crate::chat::normalize::ToolCallTracker::default();
        let parsed_usage = tracker.ingest(&serde_json::from_str::<Value>(&usage_activity).unwrap());
        assert!(matches!(
            parsed_usage.first(),
            Some(crate::chat::normalize::ProviderTurnEvent::UsageUpdated { usage })
                if usage.input_tokens == 1200 && usage.output_tokens == 350
        ));
    }

    #[test]
    fn pool_key_env_fingerprint_and_drop_cleanup() {
        let base = vec![
            ("KITE_THREAD_ID".to_string(), "t-1".to_string()),
            ("KITE_ADDRESS".to_string(), "thread:t-1".to_string()),
            ("KITE_SESSION_ID".to_string(), "t-1".to_string()),
            ("KITE_MODEL".to_string(), "gemini-4-neon".to_string()),
            ("KITE_AGENT_NAME".to_string(), "researcher".to_string()),
            ("KITE_WORKSPACE_ID".to_string(), "ws-1".to_string()),
            ("KITE_PROJECT".to_string(), "proj-alpha".to_string()),
            ("KITE_AGENT_ID".to_string(), "agent-1".to_string()),
            ("KITE_ALLOW_SCHEDULING".to_string(), "1".to_string()),
            ("KITE_ALLOW_MESSAGING".to_string(), "1".to_string()),
            ("KITE_DISABLED_PLUGINS".to_string(), "none".to_string()),
            ("KITE_TOOL_POLICIES".to_string(), r#"{"bash":"allow"}"#.to_string()),
            ("KITE_AUTHORIZED_ROOTS".to_string(), r#"["/repo-a"]"#.to_string()),
            ("KITE_ACTIVE_SIDECARS_JSON".to_string(), "[]".to_string()),
            ("GEMINI_HOME".to_string(), "/accounts/home-a".to_string()),
        ];
        let same_daemon = vec![
            ("KITE_THREAD_ID".to_string(), "t-2".to_string()),
            ("KITE_ADDRESS".to_string(), "thread:t-2".to_string()),
            ("KITE_SESSION_ID".to_string(), "t-2".to_string()),
            ("KITE_MODEL".to_string(), "gemini-4-argon".to_string()),
            ("KITE_AGENT_NAME".to_string(), "reviewer".to_string()),
            ("KITE_WORKSPACE_ID".to_string(), "ws-2".to_string()),
            ("KITE_PROJECT".to_string(), "proj-beta".to_string()),
            ("KITE_AGENT_ID".to_string(), "agent-2".to_string()),
            ("KITE_ALLOW_SCHEDULING".to_string(), "0".to_string()),
            ("KITE_ALLOW_MESSAGING".to_string(), "0".to_string()),
            ("KITE_DISABLED_PLUGINS".to_string(), "kite-browser".to_string()),
            ("KITE_TOOL_POLICIES".to_string(), r#"{"bash":"deny"}"#.to_string()),
            ("KITE_AUTHORIZED_ROOTS".to_string(), r#"["/repo-b"]"#.to_string()),
            ("KITE_ACTIVE_SIDECARS_JSON".to_string(), r#"[{"id":"sc"}]"#.to_string()),
            ("GEMINI_HOME".to_string(), "/accounts/home-a".to_string()),
        ];
        let diff_daemon = vec![
            ("KITE_THREAD_ID".to_string(), "t-3".to_string()),
            ("KITE_WORKSPACE_ID".to_string(), "ws-1".to_string()),
            ("GEMINI_HOME".to_string(), "/accounts/home-b".to_string()),
        ];

        assert_eq!(
            pool_key_for(None, &base),
            pool_key_for(None, &same_daemon),
            "per-thread role/workspace/policy env vars must coalesce onto the same daemon key"
        );
        assert_ne!(
            pool_key_for(None, &base),
            pool_key_for(None, &diff_daemon),
            "different daemon-scoped env vars (GEMINI_HOME) must isolate onto distinct keys"
        );
        assert_ne!(
            pool_key_for(Some("conn-a"), &base),
            pool_key_for(Some("conn-b"), &base),
            "different connections must isolate onto distinct keys"
        );
        assert_eq!(
            pool_key_for(
                None,
                &[("KITE_CONNECTION_ID".to_string(), "conn-env".to_string())]
            ),
            pool_key_for(Some("conn-env"), &[]),
            "KITE_CONNECTION_ID fallback must match explicit connection_id"
        );

        let record = MockServerRecord::new();
        let spawner = MockAgyAcpSpawner::new(Arc::clone(&record), false);
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        {
            let mut h1 = AgyAcpSessionHandle::with_pool_and_probe(
                PersistentControls::default(),
                Arc::clone(&pool),
                Some(PathBuf::from("mock-agy")),
                fake_probe(),
            );
            h1.spawn(&spec_for("drop-1", None)).unwrap();
            assert_eq!(pool.lock().unwrap().stats(), (1, 1));
        }

        // Dropping handle without explicit stop() releases session and lease cleanly.
        assert_eq!(pool.lock().unwrap().stats(), (1, 0));
        assert_eq!(reap_idle_in_pool(&pool, Duration::ZERO), 1);
        assert_eq!(pool.lock().unwrap().stats(), (0, 0));

        // AgyAcpSessionHandle::spawn honors explicit connection_id and falls back to KITE_CONNECTION_ID.
        let mut conn_explicit = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        )
        .with_connection_id(Some("conn-shared".to_string()));
        let mut conn_fallback = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        let mut fallback_spec = spec_for("conn-fb", None);
        fallback_spec.extra_env = vec![
            ("KITE_CONNECTION_ID".to_string(), "conn-shared".to_string()),
            ("KITE_AGENT_NAME".to_string(), "reviewer".to_string()),
        ];
        conn_explicit.spawn(&spec_for("conn-ex", None)).unwrap();
        conn_fallback.spawn(&fallback_spec).unwrap();
        assert_eq!(
            pool.lock().unwrap().stats(),
            (1, 2),
            "explicit connection_id and matching KITE_CONNECTION_ID fallback must share one daemon"
        );
        let mut conn_other = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        )
        .with_connection_id(Some("conn-other".to_string()));
        conn_other.spawn(&spec_for("conn-oth", None)).unwrap();
        assert_eq!(
            pool.lock().unwrap().stats(),
            (2, 3),
            "distinct connection_id must isolate onto a separate daemon"
        );
        conn_explicit.stop().unwrap();
        conn_fallback.stop().unwrap();
        conn_other.stop().unwrap();
        assert_eq!(reap_idle_in_pool(&pool, Duration::ZERO), 2);
    }

    #[test]
    fn interrupt_and_unexpected_daemon_eof_emit_clean_events() {
        let record = MockServerRecord::new();
        let spawner = MockAgyAcpSpawner::new(Arc::clone(&record), false);
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        let mut h1 = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        let mut h2 = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        h1.spawn(&spec_for("int-1", None)).unwrap();
        h2.spawn(&spec_for("int-2", None)).unwrap();
        let sid1 = h1.resume_handle().unwrap();

        h1.interrupt().expect("interrupt session 1");
        assert!(
            h1.is_alive(),
            "healthy ACP session must stay warm across interrupt()"
        );
        assert_eq!(h1.resume_handle().as_deref(), Some(sid1.as_str()));
        assert!(h2.is_alive());
        assert_eq!(pool.lock().unwrap().stats(), (1, 2));
        assert!(
            record.closed_sessions.lock().unwrap().is_empty(),
            "interrupt() must not send session/close on healthy daemon"
        );
        let cancel_deadline = Instant::now() + Duration::from_secs(1);
        while Instant::now() < cancel_deadline
            && record.requests_for_method("session/cancel").is_empty()
        {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(record.requests_for_method("session/cancel").len(), 1);

        // Warm interrupted session can still execute another turn cleanly, then close on stop().
        h1.write_turn("resumed-after-cancel").unwrap();
        let ev1 = drain_until_turn_ended(&mut h1);
        assert!(ev1
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Text(t) if t.contains("resumed-after-cancel"))));

        h1.stop().expect("stop session 1");
        assert!(!h1.is_alive());
        assert_eq!(pool.lock().unwrap().stats(), (1, 1));
        assert_eq!(*record.closed_sessions.lock().unwrap(), vec![sid1]);

        // Trigger unexpected daemon crash/EOF while h2 is open -> Exit must reach h2.
        h2.write_turn("__crash__").unwrap();

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut saw_exit = false;
        while Instant::now() < deadline {
            if h2
                .drain()
                .iter()
                .any(|ev| matches!(ev, TransportEvent::Exit { .. }))
            {
                saw_exit = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(saw_exit, "unexpected daemon EOF must emit Exit to active sessions");
        assert!(!h2.is_alive());
        assert_eq!(pool.lock().unwrap().stats(), (0, 0));
    }

    #[test]
    fn acp_omits_thought_level_when_model_drops_it_and_clamps_narrow_tiers() {
        let record = MockServerRecord::new();
        let spawner = MockAgyAcpSpawner::new(Arc::clone(&record), false);
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        // 1. Spawn on gemini-pro-orchestrator-neon with stale effort="high":
        //    ACP set_config_option("model", "gemini-pro-orchestrator-neon") returns configOptions
        //    WITHOUT thought_level -> thought_level MUST NOT be sent!
        let mut handle = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls {
                model: Some("gemini-pro-orchestrator-neon".to_string()),
                effort: Some("high".to_string()),
                permission_mode: Some("fullAccess".to_string()),
                orchestrator: None,
            },
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        handle.spawn(&spec_for("orch-thread", None)).expect("spawn orchestrator session");

        let cfg_reqs = record.requests_for_method("session/set_config_option");
        assert_eq!(cfg_reqs.len(), 2, "must send only model + mode, never thought_level: {cfg_reqs:?}");
        assert_eq!(cfg_reqs[0]["params"]["configId"], "model");
        assert_eq!(cfg_reqs[0]["params"]["value"], "gemini-pro-orchestrator-neon");
        assert_eq!(cfg_reqs[1]["params"]["configId"], "mode");
        assert!(
            !cfg_reqs.iter().any(|r| r["params"]["configId"] == "thought_level"),
            "thought_level must be omitted for orchestrator model"
        );

        // 2. Switch mid-session to gemini-4-narrow (only offers low|medium|high) with effort="xhigh":
        //    thought_level must clamp xhigh -> high!
        assert!(handle.update_controls(&PersistentControls {
            model: Some("gemini-4-narrow".to_string()),
            effort: Some("xhigh".to_string()),
            permission_mode: Some("fullAccess".to_string()),
            orchestrator: None,
        }));
        let cfg_reqs = record.requests_for_method("session/set_config_option");
        assert_eq!(cfg_reqs.len(), 4, "expected model + clamped thought_level: {cfg_reqs:?}");
        assert_eq!(cfg_reqs[2]["params"]["configId"], "model");
        assert_eq!(cfg_reqs[2]["params"]["value"], "gemini-4-narrow");
        assert_eq!(cfg_reqs[3]["params"]["configId"], "thought_level");
        assert_eq!(cfg_reqs[3]["params"]["value"], "high");

        // 3. Switch mid-session to gpt-oss-120b: retained available_models must resolve to gpt-oss-120b-medium!
        assert!(handle.update_controls(&PersistentControls {
            model: Some("gpt-oss-120b".to_string()),
            effort: None,
            permission_mode: Some("fullAccess".to_string()),
            orchestrator: None,
        }));
        let cfg_reqs = record.requests_for_method("session/set_config_option");
        assert_eq!(cfg_reqs.last().unwrap()["params"]["configId"], "model");
        assert_eq!(cfg_reqs.last().unwrap()["params"]["value"], "gpt-oss-120b-medium");

        // 4. Switching back onto an orchestrator refuses in-place ACP mutation so
        //    SessionManager hands off to AntigravitySession with --settings!
        assert!(!handle.update_controls(&PersistentControls {
            model: Some("gemini-pro-orchestrator-neon".to_string()),
            effort: None,
            permission_mode: Some("fullAccess".to_string()),
            orchestrator: None,
        }));
    }

    #[test]
    fn session_load_history_replay_and_idle_updates_do_not_leak_into_next_turn() {
        let daemon = AgyAcpDaemon::new_with_lease();
        let mailbox = daemon.register_session("s-replay");

        let replay_lines = [
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-replay",
                    "update": {
                        "sessionUpdate": "user_message_chunk",
                        "content": { "type": "text", "text": "Prior user prompt" }
                    }
                }
            })
            .to_string(),
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-replay",
                    "update": {
                        "sessionUpdate": "agent_thought_chunk",
                        "content": { "type": "text", "text": "Prior thought" }
                    }
                }
            })
            .to_string(),
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-replay",
                    "update": {
                        "sessionUpdate": "tool_call",
                        "toolCallId": "tc-old-1",
                        "title": "Read old file",
                        "status": "completed"
                    }
                }
            })
            .to_string(),
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-replay",
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": { "type": "text", "text": "Prior assistant reply M1" }
                    }
                }
            })
            .to_string(),
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "result": { "sessionId": "s-replay" }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";

        read_daemon_stdout(
            Box::new(std::io::Cursor::new(replay_lines.into_bytes())),
            Arc::clone(&daemon.state),
        );

        {
            let guard = mailbox.lock().unwrap();
            let non_exit: Vec<&TransportEvent> = guard
                .events
                .iter()
                .filter(|ev| !matches!(ev, TransportEvent::Exit { .. }))
                .collect();
            assert!(
                non_exit.is_empty(),
                "session/load history replay must not enqueue turn events when idle: {non_exit:?}"
            );
        }

        // Active Turn 2 prompt in flight must receive only Turn 2 events; stray post-turn chunks are dropped.
        let active_daemon = AgyAcpDaemon::new_with_lease();
        let active_mailbox = active_daemon.register_session("s-replay");
        {
            let mut guard = active_mailbox.lock().unwrap();
            guard.in_flight_prompt_id = Some(3);
            guard.prompt_settled = false;
        }
        active_daemon
            .state
            .sessions
            .lock()
            .unwrap()
            .prompt_owners
            .insert(3, "s-replay".to_string());
        let active_and_trailing_lines = [
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-replay",
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": { "type": "text", "text": "Fresh Turn 2 reply" }
                    }
                }
            })
            .to_string(),
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "result": { "stopReason": "end_turn" }
            })
            .to_string(),
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-replay",
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": { "type": "text", "text": "Stale trailing update" }
                    }
                }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";

        read_daemon_stdout(
            Box::new(std::io::Cursor::new(active_and_trailing_lines.into_bytes())),
            Arc::clone(&active_daemon.state),
        );

        let events: Vec<TransportEvent> = active_mailbox
            .lock()
            .unwrap()
            .events
            .drain(..)
            .filter(|ev| !matches!(ev, TransportEvent::Exit { .. }))
            .collect();
        assert_eq!(
            events,
            vec![
                TransportEvent::Text("Fresh Turn 2 reply".to_string()),
                TransportEvent::TurnEnded,
            ]
        );
    }

    #[test]
    fn shared_daemon_env_scrubs_per_thread_kite_address_and_preserves_thread_mode() {
        let thread1_env = vec![
            ("KITE_DISPATCH".to_string(), "1".to_string()),
            ("KITE_SKILL_FILE".to_string(), "/skills/kite-dispatch/SKILL.md".to_string()),
            ("KITE_ADDRESS".to_string(), "thread:thread-1-uuid".to_string()),
            ("KITE_THREAD_ID".to_string(), "thread-1-uuid".to_string()),
            ("KITE_SESSION_ID".to_string(), "sess-1".to_string()),
            ("KITE_MODEL".to_string(), "gemini-4-hydrogen".to_string()),
            ("KITE_AGENT_NAME".to_string(), "researcher".to_string()),
            ("KITE_WORKSPACE_ID".to_string(), "ws-42".to_string()),
            ("KITE_PROJECT".to_string(), "kite".to_string()),
            ("KITE_AGENT_ID".to_string(), "agent-9".to_string()),
            ("KITE_ALLOW_SCHEDULING".to_string(), "1".to_string()),
            ("KITE_ALLOW_MESSAGING".to_string(), "1".to_string()),
            ("KITE_DISABLED_PLUGINS".to_string(), "none".to_string()),
            ("KITE_TOOL_POLICIES".to_string(), r#"{"bash":"allow"}"#.to_string()),
            ("KITE_AUTHORIZED_ROOTS".to_string(), r#"["/repo"]"#.to_string()),
            ("KITE_ACTIVE_SIDECARS_JSON".to_string(), "[]".to_string()),
            ("GEMINI_HOME".to_string(), "/accounts/agy-1".to_string()),
            ("PATH".to_string(), "/usr/local/bin".to_string()),
            ("GEMINI_API_KEY".to_string(), "secret-key".to_string()),
        ];
        let scrubbed = shared_daemon_env(&thread1_env);
        for forbidden in [
            "KITE_ADDRESS",
            "KITE_THREAD_ID",
            "KITE_SESSION_ID",
            "KITE_MODEL",
            "KITE_AGENT_NAME",
            "KITE_WORKSPACE_ID",
            "KITE_PROJECT",
            "KITE_AGENT_ID",
            "KITE_ALLOW_SCHEDULING",
            "KITE_ALLOW_MESSAGING",
            "KITE_DISABLED_PLUGINS",
            "KITE_TOOL_POLICIES",
            "KITE_AUTHORIZED_ROOTS",
            "KITE_ACTIVE_SIDECARS_JSON",
        ] {
            assert!(
                !scrubbed.iter().any(|(k, _)| k.eq_ignore_ascii_case(forbidden)),
                "{forbidden} must never bake Thread #1 identity into shared daemon: {scrubbed:?}"
            );
        }
        assert!(
            scrubbed
                .iter()
                .any(|(k, v)| k == "KITE_THREAD_MODE" && v == "1"),
            "KITE_THREAD_MODE=1 must be preserved for PreToolUse hooks and loopback routing: {scrubbed:?}"
        );
        assert!(
            scrubbed
                .iter()
                .any(|(k, v)| k == "KITE_MULTIPLEXED_DAEMON" && v == "1"),
            "KITE_MULTIPLEXED_DAEMON=1 must be injected: {scrubbed:?}"
        );
        for (preserved_k, preserved_v) in [
            ("KITE_DISPATCH", "1"),
            ("KITE_SKILL_FILE", "/skills/kite-dispatch/SKILL.md"),
            ("GEMINI_HOME", "/accounts/agy-1"),
            ("PATH", "/usr/local/bin"),
            ("GEMINI_API_KEY", "secret-key"),
        ] {
            assert!(
                scrubbed
                    .iter()
                    .any(|(k, v)| k == preserved_k && v == preserved_v),
                "{preserved_k} must remain intact: {scrubbed:?}"
            );
        }
    }

    #[test]
    fn swarm_workers_share_env_fingerprint_and_pool_key_across_roles_and_member_names() {
        let workers = [
            ("worker-1", "hunter", "hunter", "thr-w1"),
            ("worker-2", "backend", "backend", "thr-w2"),
            ("worker-3", "frontend", "frontend", "thr-w3"),
            ("worker-4", "tester", "tester", "thr-w4"),
            ("worker-5", "sentinel", "sentinel", "thr-w5"),
        ];
        let mut envs: Vec<Vec<(String, String)>> = Vec::with_capacity(workers.len());
        for (member, subagent_role, role, thread_id) in workers {
            envs.push(vec![
                ("KITE_DISPATCH".to_string(), "1".to_string()),
                ("KITE_THREAD_MODE".to_string(), "1".to_string()),
                ("KITE_SWARM_MEMBER".to_string(), member.to_string()),
                ("KITE_SUBAGENT_ROLE".to_string(), subagent_role.to_string()),
                ("KITE_ROLE".to_string(), role.to_string()),
                ("KITE_THREAD_ID".to_string(), thread_id.to_string()),
                ("GEMINI_HOME".to_string(), "/accounts/agy-shared".to_string()),
            ]);
        }
        let baseline_fp = compute_env_fingerprint(&envs[0]);
        let baseline_key = pool_key_for_tier(Some("conn-swarm"), DaemonTier::Full, &envs[0]);
        for (idx, env) in envs.iter().enumerate().skip(1) {
            assert_eq!(
                compute_env_fingerprint(env),
                baseline_fp,
                "worker {} must share compute_env_fingerprint",
                idx + 1
            );
            assert_eq!(
                pool_key_for_tier(Some("conn-swarm"), DaemonTier::Full, env),
                baseline_key,
                "worker {} must share pool_key_for_tier",
                idx + 1
            );
        }
    }

    #[test]
    fn shared_daemon_env_strips_role_and_swarm_member_case_insensitively() {
        let env = vec![
            ("KITE_THREAD_MODE".to_string(), "1".to_string()),
            ("kite_subagent_role".to_string(), "backend".to_string()),
            ("Kite_Swarm_Member".to_string(), "worker-3".to_string()),
            ("KITE_ROLE".to_string(), "sentinel".to_string()),
            ("GEMINI_HOME".to_string(), "/accounts/agy-1".to_string()),
        ];
        let scrubbed = shared_daemon_env(&env);
        for forbidden in ["KITE_SUBAGENT_ROLE", "KITE_SWARM_MEMBER", "KITE_ROLE"] {
            assert!(
                !scrubbed.iter().any(|(k, _)| k.eq_ignore_ascii_case(forbidden)),
                "{forbidden} must be stripped from shared_daemon_env: {scrubbed:?}"
            );
        }
        assert!(
            scrubbed
                .iter()
                .any(|(k, v)| k == "KITE_THREAD_MODE" && v == "1"),
            "KITE_THREAD_MODE=1 must be preserved: {scrubbed:?}"
        );
        assert!(
            scrubbed
                .iter()
                .any(|(k, v)| k == "KITE_MULTIPLEXED_DAEMON" && v == "1"),
            "KITE_MULTIPLEXED_DAEMON=1 must be preserved: {scrubbed:?}"
        );
    }

    #[test]
    fn concurrent_session_new_calls_serialize_and_transient_error_retries_once() {
        #[derive(Debug)]
        struct SerialCheckSpawner {
            spawns: Arc<AtomicUsize>,
            active_session_new: Arc<AtomicUsize>,
            overlapping_detected: Arc<AtomicBool>,
            session_new_attempts: Arc<AtomicUsize>,
            fail_first_session_new: bool,
        }

        impl AgyAcpSpawner for SerialCheckSpawner {
            fn spawn(
                &self,
                _program: &Path,
                _cwd: Option<&Path>,
                _extra_env: &[(String, String)],
            ) -> Result<SpawnedAgyAcpProcess, String> {
                let spawn_idx = self.spawns.fetch_add(1, Ordering::SeqCst) + 1;
                let (c2s_w, c2s_r) = memory_pipe();
                let (s2c_w, s2c_r) = memory_pipe();
                let c2s_killer = c2s_w.clone();
                let s2c_killer = s2c_w.clone();
                let active = Arc::clone(&self.active_session_new);
                let overlap = Arc::clone(&self.overlapping_detected);
                let attempts = Arc::clone(&self.session_new_attempts);
                let fail_first = self.fail_first_session_new;

                std::thread::spawn(move || {
                    let mut reader = BufReader::new(c2s_r);
                    let mut line = String::new();
                    let mut next_session = 0usize;
                    let mut s2c = s2c_w;
                    let write_frame = |writer: &mut PipeWriter, payload: Value| -> bool {
                        let text = format!("{payload}\n");
                        writer.write_all(text.as_bytes()).is_ok()
                    };
                    loop {
                        line.clear();
                        match reader.read_line(&mut line) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                let Ok(req) = serde_json::from_str::<Value>(line.trim()) else {
                                    continue;
                                };
                                let id = req.get("id").cloned();
                                let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                                match method {
                                    "initialize" => {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({
                                                "jsonrpc": "2.0",
                                                "id": id,
                                                "result": { "protocolVersion": 1 }
                                            }),
                                        );
                                    }
                                    "session/new" => {
                                        if active.fetch_add(1, Ordering::SeqCst) > 0 {
                                            overlap.store(true, Ordering::SeqCst);
                                        }
                                        std::thread::sleep(Duration::from_millis(20));
                                        let n = attempts.fetch_add(1, Ordering::SeqCst);
                                        active.fetch_sub(1, Ordering::SeqCst);
                                        if fail_first && n == 0 {
                                            let _ = write_frame(
                                                &mut s2c,
                                                json!({
                                                    "jsonrpc": "2.0",
                                                    "id": id,
                                                    "error": {
                                                        "code": -32000,
                                                        "message": "Failed to start Antigravity conversation"
                                                    }
                                                }),
                                            );
                                        } else {
                                            next_session += 1;
                                            let _ = write_frame(
                                                &mut s2c,
                                                json!({
                                                    "jsonrpc": "2.0",
                                                    "id": id,
                                                    "result": {
                                                        "sessionId": format!("ser-{spawn_idx}-s{next_session}"),
                                                        "configOptions": []
                                                    }
                                                }),
                                            );
                                        }
                                    }
                                    _ => {
                                        if id.is_some() {
                                            let _ = write_frame(
                                                &mut s2c,
                                                json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    }
                });

                Ok(SpawnedAgyAcpProcess {
                    stdin: Box::new(c2s_w),
                    stdout: Box::new(s2c_r),
                    stderr: None,
                    child: None,
                    killer: Some(Box::new(move || {
                        c2s_killer.close();
                        s2c_killer.close();
                    })),
                })
            }
        }

        // 1. 4 concurrent session/new calls serialize via session_open_lock without overlap.
        let overlap = Arc::new(AtomicBool::new(false));
        let attempts = Arc::new(AtomicUsize::new(0));
        let spawner = Arc::new(SerialCheckSpawner {
            spawns: Arc::new(AtomicUsize::new(0)),
            active_session_new: Arc::new(AtomicUsize::new(0)),
            overlapping_detected: Arc::clone(&overlap),
            session_new_attempts: Arc::clone(&attempts),
            fail_first_session_new: false,
        });
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        let sids: Vec<String> = std::thread::scope(|scope| {
            let jobs: Vec<_> = (0..4)
                .map(|idx| {
                    let pool = Arc::clone(&pool);
                    scope.spawn(move || {
                        let mut handle = AgyAcpSessionHandle::with_pool_and_probe(
                            PersistentControls::default(),
                            pool,
                            Some(PathBuf::from("mock-agy")),
                            fake_probe(),
                        );
                        handle
                            .spawn(&spec_for(&format!("burst-{idx}"), None))
                            .expect("concurrent spawn must succeed");
                        handle.resume_handle().expect("sessionId")
                    })
                })
                .collect();
            jobs.into_iter().map(|j| j.join().unwrap()).collect()
        });
        assert!(!overlap.load(Ordering::SeqCst), "session/new RPCs must not overlap in flight");
        assert_eq!(attempts.load(Ordering::SeqCst), 4);
        let uniq: std::collections::HashSet<&str> = sids.iter().map(String::as_str).collect();
        assert_eq!(uniq.len(), 4);

        // 2. Transient "Failed to start Antigravity conversation" retries once and succeeds.
        let retry_attempts = Arc::new(AtomicUsize::new(0));
        let retry_spawner = Arc::new(SerialCheckSpawner {
            spawns: Arc::new(AtomicUsize::new(0)),
            active_session_new: Arc::new(AtomicUsize::new(0)),
            overlapping_detected: Arc::new(AtomicBool::new(false)),
            session_new_attempts: Arc::clone(&retry_attempts),
            fail_first_session_new: true,
        });
        let retry_pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(retry_spawner)));
        let mut h = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            retry_pool,
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        h.spawn(&spec_for("retry-new", None))
            .expect("transient session/new refusal should recover on bounded retry");
        assert_eq!(retry_attempts.load(Ordering::SeqCst), 2);
        assert_eq!(h.resume_handle().as_deref(), Some("ser-1-s1"));
    }

    #[test]
    fn apply_controls_pipelines_independent_config_calls_and_batch_matches_out_of_order_replies() {
        #[derive(Debug)]
        struct PipelinedBatchSpawner {
            spawns: Arc<AtomicUsize>,
            round_trips: Arc<AtomicUsize>,
            observed_batches: Arc<Mutex<Vec<Vec<(String, String)>>>>,
        }

        impl AgyAcpSpawner for PipelinedBatchSpawner {
            fn spawn(
                &self,
                _program: &Path,
                _cwd: Option<&Path>,
                _extra_env: &[(String, String)],
            ) -> Result<SpawnedAgyAcpProcess, String> {
                self.spawns.fetch_add(1, Ordering::SeqCst);
                let (c2s_w, c2s_r) = memory_pipe();
                let (s2c_w, s2c_r) = memory_pipe();
                let c2s_killer = c2s_w.clone();
                let s2c_killer = s2c_w.clone();
                let round_trips = Arc::clone(&self.round_trips);
                let observed_batches = Arc::clone(&self.observed_batches);

                std::thread::spawn(move || {
                    let mut reader = BufReader::new(c2s_r);
                    let mut line = String::new();
                    let mut s2c = s2c_w;
                    let mut held: Vec<(Value, String, String)> = Vec::new();
                    let mut expected_batch_len = 0usize;

                    let write_frame = |writer: &mut PipeWriter, payload: Value| -> bool {
                        let text = format!("{payload}\n");
                        writer.write_all(text.as_bytes()).is_ok()
                    };

                    loop {
                        line.clear();
                        match reader.read_line(&mut line) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                let Ok(req) = serde_json::from_str::<Value>(line.trim()) else {
                                    continue;
                                };
                                let id = req.get("id").cloned().unwrap_or(Value::Null);
                                let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                                match method {
                                    "initialize" => {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({ "jsonrpc": "2.0", "id": id, "result": { "protocolVersion": 1 } }),
                                        );
                                    }
                                    "session/new" => {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({
                                                "jsonrpc": "2.0",
                                                "id": id,
                                                "result": {
                                                    "sessionId": "pipe-s1",
                                                    "configOptions": [
                                                        {
                                                            "id": "model",
                                                            "options": [
                                                                { "value": "gemini-4-neon" },
                                                                { "value": "gemini-4-narrow" }
                                                            ]
                                                        },
                                                        {
                                                            "id": "thought_level",
                                                            "options": [
                                                                { "value": "low" },
                                                                { "value": "medium" },
                                                                { "value": "high" },
                                                                { "value": "xhigh" }
                                                            ]
                                                        },
                                                        {
                                                            "id": "mode",
                                                            "options": [
                                                                { "value": "default" },
                                                                { "value": "accept-edits" },
                                                                { "value": "auto" },
                                                                { "value": "plan" }
                                                            ]
                                                        }
                                                    ]
                                                }
                                            }),
                                        );
                                    }
                                    "session/set_config_option" => {
                                        let cfg_id = req
                                            .pointer("/params/configId")
                                            .and_then(Value::as_str)
                                            .unwrap_or("")
                                            .to_string();
                                        let cfg_val = req
                                            .pointer("/params/value")
                                            .and_then(Value::as_str)
                                            .unwrap_or("")
                                            .to_string();
                                        if cfg_id == "model" && cfg_val == "gemini-4-narrow" {
                                            // Model change with effort updates available thought levels first (1 round-trip).
                                            round_trips.fetch_add(1, Ordering::SeqCst);
                                            observed_batches
                                                .lock()
                                                .unwrap()
                                                .push(vec![(cfg_id, cfg_val)]);
                                            let _ = write_frame(
                                                &mut s2c,
                                                json!({
                                                    "jsonrpc": "2.0",
                                                    "id": id,
                                                    "result": {
                                                        "configOptions": [
                                                            {
                                                                "id": "model",
                                                                "options": [
                                                                    { "value": "gemini-4-neon" },
                                                                    { "value": "gemini-4-narrow" }
                                                                ]
                                                            },
                                                            {
                                                                "id": "thought_level",
                                                                "options": [
                                                                    { "value": "low" },
                                                                    { "value": "medium" },
                                                                    { "value": "high" }
                                                                ]
                                                            }
                                                        ]
                                                    }
                                                }),
                                            );
                                            expected_batch_len = 2;
                                            continue;
                                        }
                                        held.push((id, cfg_id, cfg_val));
                                        // Hold until 2 pipelined frames arrive in the same batch;
                                        // sequential RPCs would deadlock before answering frame 1.
                                        if expected_batch_len == 0 {
                                            expected_batch_len = 2;
                                        }
                                        if held.len() == expected_batch_len {
                                            round_trips.fetch_add(1, Ordering::SeqCst);
                                            observed_batches.lock().unwrap().push(
                                                held.iter()
                                                    .map(|(_, c, v)| (c.clone(), v.clone()))
                                                    .collect(),
                                            );
                                            // Reply in reverse order to verify ID demux ordering.
                                            for (resp_id, _, _) in held.drain(..).rev() {
                                                let _ = write_frame(
                                                    &mut s2c,
                                                    json!({ "jsonrpc": "2.0", "id": resp_id, "result": { "configOptions": [] } }),
                                                );
                                            }
                                            expected_batch_len = 0;
                                        }
                                    }
                                    _ => {
                                        if !id.is_null() {
                                            let _ = write_frame(
                                                &mut s2c,
                                                json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    }
                });

                Ok(SpawnedAgyAcpProcess {
                    stdin: Box::new(c2s_w),
                    stdout: Box::new(s2c_r),
                    stderr: None,
                    child: None,
                    killer: Some(Box::new(move || {
                        c2s_killer.close();
                        s2c_killer.close();
                    })),
                })
            }
        }

        let round_trips = Arc::new(AtomicUsize::new(0));
        let observed_batches = Arc::new(Mutex::new(Vec::new()));
        let spawner = Arc::new(PipelinedBatchSpawner {
            spawns: Arc::new(AtomicUsize::new(0)),
            round_trips: Arc::clone(&round_trips),
            observed_batches: Arc::clone(&observed_batches),
        });
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        // 1. Initial spawn with model + no effort + permission_mode pipelines [model, mode] into 1 round-trip.
        let mut handle = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls {
                model: Some("gemini-4-neon".to_string()),
                effort: None,
                permission_mode: Some("acceptEdits".to_string()),
                orchestrator: None,
            },
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        handle.spawn(&spec_for("pipe-1", None)).unwrap();
        assert_eq!(round_trips.load(Ordering::SeqCst), 1);

        // 2. Updating effort + mode (same model) pipelines [thought_level, mode] into 1 round-trip.
        assert!(handle.update_controls(&PersistentControls {
            model: Some("gemini-4-neon".to_string()),
            effort: Some("high".to_string()),
            permission_mode: Some("readOnly".to_string()),
            orchestrator: None,
        }));
        assert_eq!(round_trips.load(Ordering::SeqCst), 2);

        // 3. Updating model + effort + mode sends model first (1 RT), clamps xhigh->high,
        //    then pipelines [thought_level, mode] (1 RT) => 2 RTs total instead of 3!
        assert!(handle.update_controls(&PersistentControls {
            model: Some("gemini-4-narrow".to_string()),
            effort: Some("xhigh".to_string()),
            permission_mode: Some("fullAccess".to_string()),
            orchestrator: None,
        }));
        assert_eq!(round_trips.load(Ordering::SeqCst), 4);

        let batches = observed_batches.lock().unwrap().clone();
        assert_eq!(
            batches,
            vec![
                vec![
                    ("model".to_string(), "gemini-4-neon".to_string()),
                    ("mode".to_string(), "accept-edits".to_string()),
                ],
                vec![
                    ("thought_level".to_string(), "high".to_string()),
                    ("mode".to_string(), "plan".to_string()),
                ],
                vec![("model".to_string(), "gemini-4-narrow".to_string())],
                vec![
                    ("thought_level".to_string(), "high".to_string()),
                    ("mode".to_string(), "auto".to_string()),
                ],
            ]
        );
        handle.stop().unwrap();
    }

    #[test]
    fn interrupt_while_prompt_in_flight_clears_prompt_state_and_drops_stale_reply() {
        let daemon = AgyAcpDaemon::new_with_lease();
        let mailbox = daemon.register_session("s-cancel");
        let (c2s_w, mut c2s_r) = memory_pipe();
        *daemon.state.writer.lock().unwrap() = Some(Box::new(c2s_w));

        let mut handle = AgyAcpSessionHandle::with_probe(
            PersistentControls::default(),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        )
        .with_connection_id(Some("conn-cancel".to_string()));
        handle.daemon = Some(Arc::clone(&daemon));
        handle.session_id = Some("s-cancel".to_string());
        handle.mailbox = Some(Arc::clone(&mailbox));
        handle.spawns = 1;

        handle.write_turn("long task").unwrap();
        let pid = mailbox.lock().unwrap().in_flight_prompt_id.unwrap();
        assert!(daemon
            .state
            .sessions
            .lock()
            .unwrap()
            .prompt_owners
            .contains_key(&pid));

        handle.interrupt().expect("interrupt warm session");
        assert!(handle.is_alive());
        assert_eq!(mailbox.lock().unwrap().in_flight_prompt_id, None);
        assert!(mailbox.lock().unwrap().prompt_settled);
        assert!(!daemon
            .state
            .sessions
            .lock()
            .unwrap()
            .prompt_owners
            .contains_key(&pid));

        // Verify prompt + session/cancel written, without session/close.
        drop(daemon.state.writer.lock().unwrap().take());
        let mut written = String::new();
        c2s_r.read_to_string(&mut written).unwrap();
        assert!(written.contains("session/cancel"));
        assert!(!written.contains("session/close"));

        // Late cancelled response + chunk for `pid` must be suppressed cleanly.
        let late_frames = [
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-cancel",
                    "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "late chunk" } }
                }
            })
            .to_string(),
            json!({
                "jsonrpc": "2.0",
                "id": pid,
                "result": { "stopReason": "cancelled" }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";
        read_daemon_stdout(
            Box::new(std::io::Cursor::new(late_frames.into_bytes())),
            Arc::clone(&daemon.state),
        );
        let events: Vec<TransportEvent> = handle
            .drain()
            .into_iter()
            .filter(|ev| !matches!(ev, TransportEvent::Exit { .. }))
            .collect();
        assert!(
            events.is_empty(),
            "late cancelled turn frames must not leak into warm session: {events:?}"
        );
    }

    #[test]
    fn slim_vs_full_tier_separates_pool_keys_and_argv() {
        assert_eq!(
            agy_acp_args_for_tier(DaemonTier::Full),
            &["acp", "--stdio", "--disable-telemetry"]
        );
        assert_eq!(
            agy_acp_args_for_tier(DaemonTier::Slim),
            &[
                "acp",
                "--stdio",
                "--disable-telemetry",
                "--include-default-customizations=false",
            ]
        );
        assert_eq!(AGY_ACP_SLIM_ARGS.len(), 4);
        assert_eq!(
            pool_key_for(Some("conn-1"), &[]),
            pool_key_for_tier(Some("conn-1"), DaemonTier::Full, &[])
        );
        assert_ne!(
            pool_key_for_tier(Some("conn-1"), DaemonTier::Full, &[]),
            pool_key_for_tier(Some("conn-1"), DaemonTier::Slim, &[])
        );

        let args_none = agy_acp_spawn_args_for_cwd(DaemonTier::Full, None);
        assert_eq!(args_none, vec!["acp", "--stdio", "--disable-telemetry"]);

        // External linked monorepo packages under node_modules/@scope/* collapse into one `--add-dir`
        let tmp = std::env::temp_dir().join(format!("kite-acp-add-dir-{}", uuid::Uuid::new_v4()));
        let repo = tmp.join("repo");
        let ext_mono = tmp.join("canto-ui");
        let ext_ui = ext_mono.join("packages").join("ui");
        let ext_icons = ext_mono.join("packages").join("icons");
        std::fs::create_dir_all(repo.join("node_modules").join("@canto-ui")).unwrap();
        std::fs::create_dir_all(&ext_ui).unwrap();
        std::fs::create_dir_all(&ext_icons).unwrap();
        std::fs::write(ext_mono.join("package.json"), r#"{"name":"canto-ui"}"#).unwrap();
        #[cfg(windows)]
        {
            let _ = crate::hidden_exec::hidden_command("cmd")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(repo.join("node_modules").join("@canto-ui").join("ui"))
                .arg(&ext_ui)
                .output();
            let _ = crate::hidden_exec::hidden_command("cmd")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(repo.join("node_modules").join("@canto-ui").join("icons"))
                .arg(&ext_icons)
                .output();
        }
        #[cfg(not(windows))]
        {
            let _ = std::os::unix::fs::symlink(
                &ext_ui,
                repo.join("node_modules").join("@canto-ui").join("ui"),
            );
            let _ = std::os::unix::fs::symlink(
                &ext_icons,
                repo.join("node_modules").join("@canto-ui").join("icons"),
            );
        }
        let extra_dirs = resolve_acp_additional_dirs(Some(&repo));
        let spawn_args = agy_acp_spawn_args_for_cwd(DaemonTier::Full, Some(&repo));
        let _ = std::fs::remove_dir_all(&tmp);
        assert_eq!(
            extra_dirs.len(),
            1,
            "two sibling packages under canto-ui/packages/* must collapse to one --add-dir: {extra_dirs:?}"
        );
        assert!(
            extra_dirs[0]
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.eq_ignore_ascii_case("canto-ui")),
            "expected collapsed monorepo root canto-ui, got {:?}",
            extra_dirs[0]
        );
        assert_eq!(
            spawn_args.iter().filter(|a| a.as_str() == "--add-dir").count(),
            1
        );

        #[derive(Debug)]
        struct TierRecordingSpawner {
            inner: Arc<MockAgyAcpSpawner>,
            tiers: Mutex<Vec<DaemonTier>>,
        }

        impl AgyAcpSpawner for TierRecordingSpawner {
            fn spawn(
                &self,
                program: &Path,
                cwd: Option<&Path>,
                extra_env: &[(String, String)],
            ) -> Result<SpawnedAgyAcpProcess, String> {
                self.spawn_with_tier(program, cwd, extra_env, DaemonTier::Full)
            }

            fn spawn_with_tier(
                &self,
                program: &Path,
                cwd: Option<&Path>,
                extra_env: &[(String, String)],
                tier: DaemonTier,
            ) -> Result<SpawnedAgyAcpProcess, String> {
                self.tiers.lock().unwrap().push(tier);
                self.inner.spawn(program, cwd, extra_env)
            }
        }

        let record = MockServerRecord::new();
        let spawner = Arc::new(TierRecordingSpawner {
            inner: MockAgyAcpSpawner::new(Arc::clone(&record), false),
            tiers: Mutex::new(Vec::new()),
        });
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(Arc::clone(&spawner) as Arc<dyn AgyAcpSpawner>)));

        let mut h_full = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        )
        .with_connection_id(Some("conn-tier".to_string()));
        assert_eq!(h_full.tier(), DaemonTier::Full);

        let mut h_slim = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        )
        .with_connection_id(Some("conn-tier".to_string()))
        .with_tier(DaemonTier::Slim);
        assert_eq!(h_slim.tier(), DaemonTier::Slim);

        h_full.spawn(&spec_for("full-1", None)).unwrap();
        h_slim.spawn(&spec_for("slim-1", None)).unwrap();

        assert_eq!(
            *spawner.tiers.lock().unwrap(),
            vec![DaemonTier::Full, DaemonTier::Slim]
        );
        let stats = pool.lock().unwrap().detailed_stats();
        assert_eq!(stats.daemons, 2);
        assert_eq!(stats.sessions, 2);
        assert_eq!(stats.full_daemons, 1);
        assert_eq!(stats.slim_daemons, 1);
        assert_eq!(stats.draining_daemons, 0);

        h_full.stop().unwrap();
        h_slim.stop().unwrap();
        assert_eq!(reap_idle_in_pool(&pool, Duration::ZERO), 2);
    }

    #[test]
    fn shard_overflow_splits_sessions_4_plus_3_and_reuses_freed_slot() {
        let record = MockServerRecord::new();
        let spawner = MockAgyAcpSpawner::new(Arc::clone(&record), false);
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_limits(
            spawner, 4, 36, 768,
        )));

        let mut handles: Vec<AgyAcpSessionHandle> = (0..7)
            .map(|i| {
                let mut h = AgyAcpSessionHandle::with_pool_and_probe(
                    PersistentControls::default(),
                    Arc::clone(&pool),
                    Some(PathBuf::from("mock-agy")),
                    fake_probe(),
                );
                h.spawn(&spec_for(&format!("overflow-{i}"), None)).unwrap();
                h
            })
            .collect();

        assert_eq!(record.spawns.load(Ordering::SeqCst), 2);
        assert_eq!(pool.lock().unwrap().stats(), (2, 7));

        let key = pool_key_for(None, &[]);
        assert_eq!(pool.lock().unwrap().shard_session_counts_for(&key), vec![4, 3]);

        // Free two slots on shard 1 (down to 2 active vs 3 on shard 2); next session goes to least-loaded shard 1.
        handles[0].stop().unwrap();
        handles[1].stop().unwrap();
        assert_eq!(pool.lock().unwrap().shard_session_counts_for(&key), vec![2, 3]);

        let mut h_next = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        h_next.spawn(&spec_for("overflow-next", None)).unwrap();
        assert_eq!(record.spawns.load(Ordering::SeqCst), 2);
        assert_eq!(pool.lock().unwrap().shard_session_counts_for(&key), vec![3, 3]);

        h_next.stop().unwrap();
        for h in handles.iter_mut().skip(2) {
            h.stop().unwrap();
        }
        assert_eq!(reap_idle_in_pool(&pool, Duration::ZERO), 2);
    }

    #[test]
    fn cumulative_cap_and_rss_breach_gracefully_drain_without_interrupting_siblings() {
        // 1. Cumulative lifetime cap = 4
        let record = MockServerRecord::new();
        let spawner = MockAgyAcpSpawner::new(Arc::clone(&record), false);
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_limits(
            spawner, 5, 4, 768,
        )));

        let mut h1 = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        h1.spawn(&spec_for("cap-1", None)).unwrap();

        for i in 2..=4 {
            let mut transient = AgyAcpSessionHandle::with_pool_and_probe(
                PersistentControls::default(),
                Arc::clone(&pool),
                Some(PathBuf::from("mock-agy")),
                fake_probe(),
            );
            transient.spawn(&spec_for(&format!("cap-{i}"), None)).unwrap();
            transient.stop().unwrap();
        }
        assert_eq!(record.spawns.load(Ordering::SeqCst), 1);

        // 5th session sees total_sessions_opened == 4 >= 4 -> marks shard 1 draining, spawns shard 2.
        let mut h5 = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        h5.spawn(&spec_for("cap-5", None)).unwrap();
        assert_eq!(record.spawns.load(Ordering::SeqCst), 2);
        let detailed = pool.lock().unwrap().detailed_stats();
        assert_eq!(detailed.daemons, 2);
        assert_eq!(detailed.sessions, 2);
        assert_eq!(detailed.draining_daemons, 1);

        // Active sibling h1 blocks reaping and finishes its turn cleanly on shard 1.
        assert_eq!(reap_idle_in_pool(&pool, Duration::from_secs(3600)), 0);
        h1.write_turn("finish before drain").unwrap();
        let ev1 = drain_until_turn_ended(&mut h1);
        assert!(ev1
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Text(t) if t.contains("finish before drain"))));

        // Once h1 stops (leases == 0), draining shard 1 reaps immediately regardless of idle timeout!
        h1.stop().unwrap();
        assert_eq!(reap_idle_in_pool(&pool, Duration::from_secs(3600)), 1);
        assert_eq!(pool.lock().unwrap().stats(), (1, 1));
        h5.stop().unwrap();
        assert_eq!(reap_idle_in_pool(&pool, Duration::ZERO), 1);

        // 2. RSS soft limit = 256 MiB
        assert!(query_process_rss_mb(0).is_none());
        #[cfg(any(target_os = "windows", target_os = "linux"))]
        assert!(query_process_rss_mb(std::process::id()).is_some());

        let rss_record = MockServerRecord::new();
        let rss_spawner = MockAgyAcpSpawner::new(Arc::clone(&rss_record), false);
        let rss_pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_limits(
            rss_spawner, 5, 36, 256,
        )));

        let mut r1 = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&rss_pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        r1.spawn(&spec_for("rss-1", None)).unwrap();
        let key = pool_key_for(None, &[]);
        rss_pool.lock().unwrap().set_rss_mb_for_test(&key, Some(512));

        let mut r2 = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&rss_pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        r2.spawn(&spec_for("rss-2", None)).unwrap();
        assert_eq!(rss_record.spawns.load(Ordering::SeqCst), 2);
        let rss_stats = rss_pool.lock().unwrap().detailed_stats();
        assert_eq!(rss_stats.draining_daemons, 1);
        assert!(rss_stats.total_rss_mb >= 512);

        r1.write_turn("still works under drain").unwrap();
        let ev_r1 = drain_until_turn_ended(&mut r1);
        assert!(ev_r1
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Text(t) if t.contains("still works under drain"))));

        r1.stop().unwrap();
        assert_eq!(reap_idle_in_pool(&rss_pool, Duration::from_secs(3600)), 1);
        assert_eq!(rss_pool.lock().unwrap().stats(), (1, 1));
        r2.stop().unwrap();
        assert_eq!(reap_idle_in_pool(&rss_pool, Duration::ZERO), 1);
    }

    #[test]
    fn wait_for_events_notify_wakes_on_pushed_event_and_parse_agy_acp_value_matches() {
        let record = MockServerRecord::new();
        let spawner = MockAgyAcpSpawner::new(Arc::clone(&record), false);
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        let mut handle = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        handle.spawn(&spec_for("notify-1", None)).unwrap();

        let mailbox = Arc::clone(handle.mailbox.as_ref().unwrap());
        let event_cv = Arc::clone(handle.event_cv.as_ref().unwrap());

        // Pre-queued event returns immediately without waiting the full 2s timeout.
        mailbox
            .lock()
            .unwrap()
            .events
            .push_back(TransportEvent::Text("prequeued".to_string()));
        let t0 = Instant::now();
        handle.wait_for_events_notify(Duration::from_secs(2));
        assert!(t0.elapsed() < Duration::from_millis(500));
        assert_eq!(
            handle.drain(),
            vec![TransportEvent::Text("prequeued".to_string())]
        );

        // Background push wakes wait_for_events_notify well before the 3s timeout.
        let mb_for_pusher = Arc::clone(&mailbox);
        let cv_for_pusher = Arc::clone(&event_cv);
        let start = Instant::now();
        std::thread::scope(|scope| {
            let pusher = scope.spawn(move || {
                std::thread::sleep(Duration::from_millis(30));
                {
                    let mut mb = mb_for_pusher.lock().unwrap();
                    mb.events
                        .push_back(TransportEvent::Text("woke-up".to_string()));
                }
                cv_for_pusher.notify_all();
            });
            handle.wait_for_events_notify(Duration::from_secs(3));
            pusher.join().unwrap();
        });
        assert!(start.elapsed() < Duration::from_secs(1));
        assert_eq!(
            handle.drain(),
            vec![TransportEvent::Text("woke-up".to_string())]
        );
        handle.stop().unwrap();

        // Single-pass parse_agy_acp_value parity with parse_agy_acp_line.
        let sample = r#"{"jsonrpc":"2.0","id":7,"result":{"stopReason":"end_turn","usage":{"inputTokens":12,"outputTokens":8}}}"#;
        let val: Value = serde_json::from_str(sample).unwrap();
        assert_eq!(
            parse_agy_acp_value(&val, sample, Some(7)),
            parse_agy_acp_line(sample, Some(7))
        );

        // Pool limit env parsers clamp cleanly to bounded intervals.
        assert_eq!(parse_clamped_usize(None, 5, 1, 16), 5);
        assert_eq!(parse_clamped_usize(Some("0"), 5, 1, 16), 1);
        assert_eq!(parse_clamped_usize(Some("99"), 5, 1, 16), 16);
        assert_eq!(parse_clamped_usize(Some("bad"), 36, 4, 256), 36);
        assert_eq!(parse_clamped_usize(Some("2"), 36, 4, 256), 4);
        assert_eq!(parse_clamped_usize(Some("512"), 36, 4, 256), 256);
        assert_eq!(parse_clamped_u64(Some("64"), 768, 128, 4096), 128);
        assert_eq!(parse_clamped_u64(Some("8192"), 768, 128, 4096), 4096);
    }

    #[test]
    fn build_agy_acp_session_mcp_servers_injects_per_session_headers_and_tier_pools() {
        let mut s = spec_for("thr-sess-42", None);
        s.working_directory = Some("C:\\repo\\alpha".to_string());
        s.extra_env = vec![
            ("KITE_AGENT_ID".to_string(), "ag-research-1".to_string()),
            ("KITE_WORKSPACE_ID".to_string(), "ws-alpha".to_string()),
            ("KITE_SUBAGENT_ROLE".to_string(), "research".to_string()),
            ("KITE_SWARM_MEMBER".to_string(), "researcher-1".to_string()),
        ];

        assert!(build_agy_acp_session_mcp_servers(
            &s,
            "C:\\repo\\alpha",
            DaemonTier::Full,
            None,
            &["engram".to_string()],
        )
        .is_empty());

        let full_servers = build_agy_acp_session_mcp_servers(
            &s,
            "C:\\repo\\alpha",
            DaemonTier::Full,
            Some((45210, "hub-tok-xyz".to_string())),
            &["kite-dispatch".to_string(), "engram".to_string(), "context7".to_string()],
        );
        assert_eq!(full_servers.len(), 3);
        assert_eq!(full_servers[0]["name"], "kite-dispatch");
        assert_eq!(full_servers[0]["url"], "http://127.0.0.1:45210/mcp");
        let hdrs = full_servers[0]["headers"].as_array().unwrap();
        let has_hdr = |k: &str, v: &str| {
            hdrs.iter()
                .any(|h| h["name"] == k && h["value"] == v)
        };
        assert!(has_hdr("Authorization", "Bearer hub-tok-xyz"));
        assert!(has_hdr("X-Kite-Thread-Id", "thr-sess-42"));
        assert!(has_hdr("X-Kite-Agent-Id", "ag-research-1"));
        assert!(has_hdr("X-Kite-Workspace-Id", "ws-alpha"));
        assert!(has_hdr("X-Kite-Workspace-Path", "C:\\repo\\alpha"));
        assert!(has_hdr("X-Kite-Role", "research"));
        assert!(has_hdr("X-Kite-Swarm-Member", "researcher-1"));
        assert_eq!(full_servers[1]["name"], "engram");
        assert_eq!(full_servers[1]["url"], "http://127.0.0.1:45210/mcp/pool/engram");
        assert_eq!(full_servers[2]["name"], "context7");
        assert_eq!(full_servers[2]["url"], "http://127.0.0.1:45210/mcp/pool/context7");

        let slim_servers = build_agy_acp_session_mcp_servers(
            &s,
            "C:\\repo\\alpha",
            DaemonTier::Slim,
            Some((45210, "hub-tok-xyz".to_string())),
            &["engram".to_string(), "context7".to_string()],
        );
        assert_eq!(slim_servers.len(), 1);
        assert_eq!(slim_servers[0]["name"], "kite-dispatch");
    }

    #[test]
    fn daemon_tier_env_is_injected_without_breaking_pool_fingerprint_and_mcp_servers_deduplicate() {
        assert_eq!(
            compute_env_fingerprint(&[("KITE_DAEMON_TIER".into(), "slim".into())]),
            "default"
        );
        assert_eq!(
            compute_env_fingerprint(&[("KITE_DAEMON_TIER".into(), "full".into())]),
            "default"
        );
        let full_env = env_with_daemon_tier(&[("FOO".into(), "bar".into())], DaemonTier::Full);
        assert!(full_env.iter().any(|(k, v)| k == "KITE_DAEMON_TIER" && v == "full"));
        let slim_env = env_with_daemon_tier(&full_env, DaemonTier::Slim);
        assert_eq!(
            slim_env
                .iter()
                .filter(|(k, _)| k == "KITE_DAEMON_TIER")
                .collect::<Vec<_>>(),
            vec![&("KITE_DAEMON_TIER".to_string(), "slim".to_string())]
        );

        let home = std::env::temp_dir().join(format!(
            "kite-acp-dedup-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let cfg_dir = home.join(".gemini").join("config");
        let plugin_dir = cfg_dir.join("plugins").join("gentle-ai-engram");
        std::fs::create_dir_all(&plugin_dir).unwrap();
        std::fs::write(
            cfg_dir.join("mcp_config.json"),
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "codegraph": { "command": "codegraph", "args": ["mcp"] },
                    "disabled-srv": { "command": "x", "disabled": true }
                }
            }))
            .unwrap(),
        )
        .unwrap();
        std::fs::write(
            home.join(".gemini").join("settings.json"),
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "context7": { "command": "npx", "args": ["-y", "@upstash/context7-mcp"] }
                }
            }))
            .unwrap(),
        )
        .unwrap();
        std::fs::write(
            plugin_dir.join("mcp_config.json"),
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "engram": { "command": "engram", "args": ["mcp"] },
                    "kite-dispatch": { "type": "http", "url": "http://127.0.0.1:45210/mcp" }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let configured = collect_configured_antigravity_mcp_names(&home);
        assert!(configured.contains("codegraph"));
        assert!(configured.contains("context7"));
        assert!(configured.contains("engram"));
        assert!(configured.contains("gentle-ai-engram_engram"));
        assert!(!configured.contains("disabled-srv"));

        let mut s = spec_for("thr-dedup-1", None);
        s.extra_env = vec![
            ("KITE_AGENT_ID".to_string(), "ag-1".to_string()),
            ("KITE_SUBAGENT_ROLE".to_string(), "coder".to_string()),
        ];
        let deduped = build_agy_acp_session_mcp_servers_excluding(
            &s,
            "C:\\repo\\kite",
            DaemonTier::Full,
            Some((45210, "hub-tok-xyz".to_string())),
            &[
                "kite-dispatch".to_string(),
                "codegraph".to_string(),
                "context7".to_string(),
                "engram".to_string(),
                "gentle-ai-engram_engram".to_string(),
                "extra-only-in-hub".to_string(),
                "disabled-srv".to_string(),
            ],
            &configured,
        );

        let names: Vec<&str> = deduped
            .iter()
            .filter_map(|v| v["name"].as_str())
            .collect();
        assert_eq!(names, vec!["kite-dispatch", "extra-only-in-hub", "disabled-srv"]);
        let dispatch_hdrs = deduped[0]["headers"].as_array().unwrap();
        assert!(dispatch_hdrs
            .iter()
            .any(|h| h["name"] == "X-Kite-Thread-Id" && h["value"] == "thr-dedup-1"));
        assert!(dispatch_hdrs
            .iter()
            .any(|h| h["name"] == "X-Kite-Role" && h["value"] == "coder"));

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn build_agy_acp_session_mcp_servers_respects_kite_disabled_plugins() {
        let mut s = spec_for("thr-disabled-1", None);
        s.extra_env = vec![(
            "KITE_DISABLED_PLUGINS".to_string(),
            "kite-dispatch, mcp:antigravity:engram".to_string(),
        )];

        let servers = build_agy_acp_session_mcp_servers_excluding(
            &s,
            "C:\\repo\\kite",
            DaemonTier::Full,
            Some((45210, "hub-tok-xyz".to_string())),
            &[
                "kite-dispatch_kite-dispatch".to_string(),
                "engram".to_string(),
                "context7".to_string(),
            ],
            &HashSet::new(),
        );

        let names: Vec<&str> = servers.iter().filter_map(|v| v["name"].as_str()).collect();
        assert_eq!(names, vec!["context7"]);
    }

    #[test]
    fn prune_stale_antigravity_mcp_cache_dirs_removes_hashed_and_stale_doubled_dispatch() {
        let home = std::env::temp_dir().join(format!(
            "kite-acp-prune-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let mcp_dir = home.join(".gemini").join("antigravity-cli").join("mcp");
        let dispatch_plugin_cfg = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-dispatch")
            .join("mcp_config.json");
        std::fs::create_dir_all(dispatch_plugin_cfg.parent().unwrap()).unwrap();
        std::fs::write(&dispatch_plugin_cfg, r#"{"mcpServers":{}}"#).unwrap();

        let stale_dirs = [
            "kite-dispatch_3619f333",
            "gentle-ai-engram_engram_5e5cd478",
            "kite-dispatch_kite-dispatch",
        ];
        let base_dirs = [
            "context7",
            "gentle-ai-engram_engram",
            "kite-dispatch",
            "supabase_mcp",
            "vercel-plugin_vercel",
        ];
        for d in stale_dirs.iter().chain(base_dirs.iter()) {
            let p = mcp_dir.join(d);
            std::fs::create_dir_all(&p).unwrap();
            std::fs::write(p.join("tool.json"), "{}").unwrap();
        }

        let removed = prune_stale_antigravity_mcp_cache_dirs_at(&home);
        assert_eq!(removed, 3);
        for d in stale_dirs {
            assert!(!mcp_dir.join(d).exists(), "expected {d} to be pruned");
        }
        for d in base_dirs {
            assert!(mcp_dir.join(d).is_dir(), "expected base dir {d} preserved");
        }

        // When kite-dispatch plugin config DOES define an enabled kite-dispatch server,
        // kite-dispatch_kite-dispatch is preserved while hashed dirs are still pruned.
        std::fs::write(
            &dispatch_plugin_cfg,
            r#"{"mcpServers":{"kite-dispatch":{"type":"http","url":"http://127.0.0.1:45210/mcp"}}}"#,
        )
        .unwrap();
        std::fs::create_dir_all(mcp_dir.join("kite-dispatch_kite-dispatch")).unwrap();
        std::fs::create_dir_all(mcp_dir.join("context7_abcdef12")).unwrap();

        let removed_second = prune_stale_antigravity_mcp_cache_dirs_at(&home);
        assert_eq!(removed_second, 1);
        assert!(!mcp_dir.join("context7_abcdef12").exists());
        assert!(mcp_dir.join("kite-dispatch_kite-dispatch").is_dir());

        let _ = std::fs::remove_dir_all(&home);
    }

    #[derive(Debug)]
    struct RecoveryTestAgySpawner {
        spawns: Arc<AtomicUsize>,
        closed_sessions: Arc<Mutex<Vec<String>>>,
        eof_first_load: bool,
        reject_set_config: bool,
    }

    impl AgyAcpSpawner for RecoveryTestAgySpawner {
        fn spawn(
            &self,
            _program: &Path,
            _cwd: Option<&Path>,
            _extra_env: &[(String, String)],
        ) -> Result<SpawnedAgyAcpProcess, String> {
            let spawn_idx = self.spawns.fetch_add(1, Ordering::SeqCst) + 1;
            let (c2s_w, c2s_r) = memory_pipe();
            let (s2c_w, s2c_r) = memory_pipe();
            let s2c_killer = s2c_w.clone();
            let c2s_killer = c2s_w.clone();
            let closed_sessions = Arc::clone(&self.closed_sessions);
            let eof_first_load = self.eof_first_load;
            let reject_set_config = self.reject_set_config;

            std::thread::spawn(move || {
                let mut reader = BufReader::new(c2s_r);
                let mut line = String::new();
                let mut s2c = s2c_w;
                let write_frame = |writer: &mut PipeWriter, payload: Value| -> bool {
                    let text = format!("{payload}\n");
                    writer.write_all(text.as_bytes()).is_ok()
                };

                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let Ok(req) = serde_json::from_str::<Value>(line.trim()) else {
                                continue;
                            };
                            let id = req.get("id").cloned();
                            let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                            match method {
                                "initialize" => {
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": {
                                                "protocolVersion": 1,
                                                "agentInfo": { "name": "Antigravity ACP Server", "version": "1.5.17" }
                                            }
                                        }),
                                    );
                                }
                                "session/load" => {
                                    if eof_first_load && spawn_idx == 1 {
                                        s2c.close();
                                        break;
                                    }
                                    let sid = req
                                        .pointer("/params/sessionId")
                                        .and_then(Value::as_str)
                                        .unwrap_or("loaded-1");
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": { "sessionId": sid, "configOptions": [] }
                                        }),
                                    );
                                }
                                "session/set_config_option" => {
                                    if reject_set_config {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({
                                                "jsonrpc": "2.0",
                                                "id": id,
                                                "error": { "code": -32602, "message": "temporary config rejection" }
                                            }),
                                        );
                                    } else {
                                        let _ = write_frame(
                                            &mut s2c,
                                            json!({ "jsonrpc": "2.0", "id": id, "result": { "configOptions": [] } }),
                                        );
                                    }
                                }
                                "session/prompt" => {
                                    let sid = req
                                        .pointer("/params/sessionId")
                                        .and_then(Value::as_str)
                                        .unwrap_or("loaded-1");
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({
                                            "jsonrpc": "2.0",
                                            "method": "session/update",
                                            "params": {
                                                "sessionId": sid,
                                                "update": {
                                                    "sessionUpdate": "agent_message_chunk",
                                                    "content": { "type": "text", "text": "ok-after-recovery" }
                                                }
                                            }
                                        }),
                                    );
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({ "jsonrpc": "2.0", "id": id, "result": { "stopReason": "end_turn" } }),
                                    );
                                }
                                "session/close" => {
                                    if let Some(sid) = req.pointer("/params/sessionId").and_then(Value::as_str) {
                                        closed_sessions.lock().unwrap().push(sid.to_string());
                                    }
                                    let _ = write_frame(
                                        &mut s2c,
                                        json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                                    );
                                }
                                _ => {}
                            }
                        }
                    }
                }
                s2c.close();
            });

            Ok(SpawnedAgyAcpProcess {
                stdin: Box::new(c2s_w),
                stdout: Box::new(s2c_r),
                stderr: None,
                child: None,
                killer: Some(Box::new(move || {
                    c2s_killer.close();
                    s2c_killer.close();
                })),
            })
        }
    }

    #[test]
    fn session_load_preserves_resumed_session_on_post_load_and_live_control_errors() {
        assert_eq!(AGY_ACP_SESSION_LOAD_TIMEOUT, Duration::from_secs(45));

        let spawns = Arc::new(AtomicUsize::new(0));
        let closed_sessions = Arc::new(Mutex::new(Vec::new()));
        let spawner = Arc::new(RecoveryTestAgySpawner {
            spawns: Arc::clone(&spawns),
            closed_sessions: Arc::clone(&closed_sessions),
            eof_first_load: false,
            reject_set_config: true,
        });
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        let mut handle = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls {
                model: Some("gemini-4-neon".to_string()),
                effort: Some("high".to_string()),
                permission_mode: Some("fullAccess".to_string()),
                orchestrator: None,
            },
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        handle
            .spawn(&spec_for("t-post-ctrl", Some("existing-sid-1")))
            .expect("resumed session must survive non-EOF post-load control rejection");
        assert!(handle.is_alive());
        assert_eq!(handle.resume_handle().as_deref(), Some("existing-sid-1"));
        assert!(
            closed_sessions.lock().unwrap().is_empty(),
            "post-load control error must never send session/close on a live resumed session"
        );

        handle.write_turn("continue").expect("write_turn should succeed without re-failing controls");
        let events = drain_until_turn_ended(&mut handle);
        assert!(
            events.iter().any(|ev| matches!(ev, TransportEvent::Notice(msg) if msg.contains("continuing with current session controls"))),
            "notice must survive write_turn and reach transcript: {events:?}"
        );
        assert!(
            events.iter().any(|ev| matches!(ev, TransportEvent::Text(t) if t == "ok-after-recovery")),
            "turn text must stream normally: {events:?}"
        );

        // Live update_controls failure on a healthy daemon keeps warm session alive + emits notice.
        assert!(
            handle.update_controls(&PersistentControls {
                model: Some("gemini-4-argon".to_string()),
                effort: Some("medium".to_string()),
                permission_mode: Some("fullAccess".to_string()),
                orchestrator: None,
            }),
            "non-EOF live control rejection must keep warm session alive"
        );
        let live_events = handle.drain();
        assert!(
            live_events.iter().any(|ev| matches!(ev, TransportEvent::Notice(msg) if msg.contains("keeping warm session active"))),
            "live control failure must emit visible notice: {live_events:?}"
        );

        // Orchestrator switch must still return false so SessionManager hands off to AntigravitySession.
        assert!(!handle.update_controls(&PersistentControls {
            model: Some("gemini-pro-orchestrator-neon".to_string()),
            effort: None,
            permission_mode: Some("fullAccess".to_string()),
            orchestrator: None,
        }));

        handle.stop().unwrap();
        reap_idle_in_pool(&pool, Duration::ZERO);
    }

    #[test]
    fn session_load_retries_once_on_dead_daemon_eof() {
        let spawns = Arc::new(AtomicUsize::new(0));
        let closed_sessions = Arc::new(Mutex::new(Vec::new()));
        let spawner = Arc::new(RecoveryTestAgySpawner {
            spawns: Arc::clone(&spawns),
            closed_sessions,
            eof_first_load: true,
            reject_set_config: false,
        });
        let pool = Arc::new(Mutex::new(SharedAgyAcpPool::with_spawner(spawner)));

        let mut handle = AgyAcpSessionHandle::with_pool_and_probe(
            PersistentControls::default(),
            Arc::clone(&pool),
            Some(PathBuf::from("mock-agy")),
            fake_probe(),
        );
        handle
            .spawn(&spec_for("t-eof-retry", Some("resumed-sid-9")))
            .expect("session/load must recover by retrying once on a fresh daemon after EOF");
        assert_eq!(
            spawns.load(Ordering::SeqCst),
            2,
            "must spawn replacement daemon once after initial EOF"
        );
        assert!(handle.is_alive());
        assert_eq!(handle.resume_handle().as_deref(), Some("resumed-sid-9"));

        handle.stop().unwrap();
        reap_idle_in_pool(&pool, Duration::ZERO);
    }
}
