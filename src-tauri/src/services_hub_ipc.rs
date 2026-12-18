//! Services Process Hub IPC commands for Phase 4 (Database Explorer & Services Hub).
//!
//! Manages workspace background services using an allowlisted set of runners
//! spawned exclusively through `crate::hidden_exec::hidden_command` (zero visible
//! Windows console popups, zero shell execution). Captures stdout/stderr into a
//! bounded 500-line ring buffer with localhost port detection and clean teardown.

use crate::hidden_exec::hidden_command;
use crate::workspace_mods_ipc::list_workspace_scripts_sync;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const MAX_LOG_LINES: usize = 500;
const MAX_COMMAND_LEN: usize = 512;
const MAX_SERVICE_ID_LEN: usize = 128;
const ALLOWED_RUNNERS: &[&str] = &[
    "npm", "pnpm", "yarn", "bun", "cargo", "make", "node", "python",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceEntryDto {
    pub id: String,
    pub name: String,
    pub command: String,
    pub runner: String,
    pub source_file: Option<String>,
    pub category: Option<String>,
    pub status: String,
    pub pid: Option<u32>,
    pub exit_code: Option<i32>,
    pub detected_ports: Vec<u16>,
    pub started_at_ms: Option<u64>,
    pub log_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServicesHubSnapshotDto {
    pub workspace_path: String,
    pub services: Vec<ServiceEntryDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceLogLineDto {
    pub ts_ms: u64,
    pub stream: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceLogsDto {
    pub service_id: String,
    pub status: String,
    pub total_lines: usize,
    pub lines: Vec<ServiceLogLineDto>,
}

struct ServiceRuntimeState {
    id: String,
    workspace_key: String,
    name: String,
    command: String,
    runner: String,
    status: String,
    pid: Option<u32>,
    exit_code: Option<i32>,
    detected_ports: Vec<u16>,
    started_at_ms: Option<u64>,
    stop_requested: bool,
    logs: VecDeque<ServiceLogLineDto>,
}

impl ServiceRuntimeState {
    fn push_log(&mut self, stream: &str, text: String) {
        for port in extract_localhost_ports(&text) {
            if !self.detected_ports.contains(&port) {
                self.detected_ports.push(port);
                self.detected_ports.sort_unstable();
            }
        }
        if self.logs.len() >= MAX_LOG_LINES {
            self.logs.pop_front();
        }
        self.logs.push_back(ServiceLogLineDto {
            ts_ms: now_ms(),
            stream: stream.to_string(),
            text,
        });
    }

    fn to_dto(&self, source_file: Option<String>, category: Option<String>) -> ServiceEntryDto {
        ServiceEntryDto {
            id: self.id.clone(),
            name: self.name.clone(),
            command: self.command.clone(),
            runner: self.runner.clone(),
            source_file,
            category,
            status: self.status.clone(),
            pid: self.pid,
            exit_code: self.exit_code,
            detected_ports: self.detected_ports.clone(),
            started_at_ms: self.started_at_ms,
            log_count: self.logs.len(),
        }
    }
}

struct ManagedService {
    child: Arc<Mutex<Option<Child>>>,
    state: Arc<Mutex<ServiceRuntimeState>>,
}

static MANAGED_SERVICES: OnceLock<Mutex<HashMap<String, ManagedService>>> = OnceLock::new();

fn registry() -> &'static Mutex<HashMap<String, ManagedService>> {
    MANAGED_SERVICES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{stripped}");
        }
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            return stripped.to_string();
        }
    }
    raw.into_owned()
}

fn validate_workspace_dir(workspace_path: &str) -> Result<PathBuf, String> {
    let trimmed = workspace_path.trim();
    if trimmed.is_empty() {
        return Err("Workspace path cannot be empty.".to_string());
    }
    if trimmed.starts_with("\\\\") || trimmed.starts_with("//") {
        return Err("Access denied: UNC workspace paths are not allowed.".to_string());
    }
    let canonical = fs::canonicalize(Path::new(trimmed))
        .map_err(|err| format!("Invalid workspace directory '{trimmed}': {err}"))?;
    let meta = fs::metadata(&canonical)
        .map_err(|err| format!("Unable to inspect workspace directory '{trimmed}': {err}"))?;
    if !meta.is_dir() {
        return Err(format!("Workspace path '{trimmed}' is not a directory."));
    }
    Ok(canonical)
}

fn make_service_key(workspace_key: &str, service_id: &str) -> String {
    format!("{workspace_key}::{service_id}")
}

pub(crate) fn validate_service_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_SERVICE_ID_LEN {
        return Err(format!(
            "Service id must be 1..={MAX_SERVICE_ID_LEN} characters."
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_' | '.' | '/'))
    {
        return Err(format!("Service id '{trimmed}' contains invalid characters."));
    }
    Ok(trimmed.to_string())
}

pub(crate) fn validate_runner(raw: &str) -> Result<String, String> {
    let normalized = raw.trim().to_ascii_lowercase();
    if !ALLOWED_RUNNERS.contains(&normalized.as_str()) {
        return Err(format!(
            "Runner '{raw}' is not allowed. Permitted runners: {}.",
            ALLOWED_RUNNERS.join(", ")
        ));
    }
    Ok(normalized)
}

fn resolve_runner_program(runner: &str) -> String {
    #[cfg(windows)]
    {
        if matches!(runner, "npm" | "pnpm" | "yarn" | "bun") {
            return format!("{runner}.cmd");
        }
    }
    runner.to_string()
}

/// Tokenizes a service command string without invoking a shell, rejecting shell
/// chaining or redirection metacharacters.
pub(crate) fn parse_runner_args(runner: &str, command: &str) -> Result<Vec<String>, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_COMMAND_LEN {
        return Err(format!(
            "Command must be 1..={MAX_COMMAND_LEN} characters."
        ));
    }

    let strict_cmd_wrapper = matches!(runner, "npm" | "pnpm" | "yarn" | "bun");
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;

    for ch in trimmed.chars() {
        if matches!(ch, '\0' | '\n' | '\r') {
            return Err("Command cannot contain control characters.".to_string());
        }
        if strict_cmd_wrapper
            && matches!(
                ch,
                ';' | '&' | '|' | '`' | '$' | '<' | '>' | '%' | '^' | '(' | ')' | '!'
            )
        {
            return Err(format!(
                "Command contains disallowed shell metacharacter '{ch}'."
            ));
        }
        if !in_single && !in_double {
            if matches!(ch, ';' | '&' | '|' | '`' | '$' | '<' | '>') {
                return Err(format!(
                    "Command contains disallowed shell metacharacter '{ch}'."
                ));
            }
            if ch.is_whitespace() {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
                continue;
            }
            if ch == '\'' {
                in_single = true;
                continue;
            }
            if ch == '"' {
                in_double = true;
                continue;
            }
            current.push(ch);
        } else if in_single {
            if ch == '\'' {
                in_single = false;
            } else {
                current.push(ch);
            }
        } else if ch == '"' {
            in_double = false;
        } else {
            current.push(ch);
        }
    }

    if in_single || in_double {
        return Err("Command has an unterminated quote.".to_string());
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    if tokens.is_empty() {
        return Err("Command produced no arguments.".to_string());
    }

    // Strip redundant leading runner binary token if present (e.g., `npm run dev` -> `["run", "dev"]`).
    let first_lower = tokens[0].to_ascii_lowercase();
    let runner_cmd = format!("{runner}.cmd");
    let runner_exe = format!("{runner}.exe");
    if first_lower == runner || first_lower == runner_cmd || first_lower == runner_exe {
        tokens.remove(0);
    }

    Ok(tokens)
}

pub(crate) fn extract_localhost_ports(line: &str) -> Vec<u16> {
    static HOST_PORT_RE: OnceLock<Regex> = OnceLock::new();
    static COLON_PORT_RE: OnceLock<Regex> = OnceLock::new();

    let host_re = HOST_PORT_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b")
            .expect("valid host port regex")
    });
    let colon_re = COLON_PORT_RE.get_or_init(|| {
        Regex::new(r"(?:^|[\s/(\[])(?:https?://)?[A-Za-z0-9.-]*:(\d{4,5})(?:\b|/|$)")
            .expect("valid colon port regex")
    });

    let mut ports = Vec::new();
    let mut seen = HashSet::new();

    for caps in host_re.captures_iter(line) {
        if let Some(m) = caps.get(1) {
            if let Ok(port) = m.as_str().parse::<u16>() {
                if port >= 80 && seen.insert(port) {
                    ports.push(port);
                }
            }
        }
    }
    for caps in colon_re.captures_iter(line) {
        if let Some(m) = caps.get(1) {
            if let Ok(port) = m.as_str().parse::<u16>() {
                if port >= 1000 && seen.insert(port) {
                    ports.push(port);
                }
            }
        }
    }

    ports
}

fn spawn_pipe_reader<R: std::io::Read + Send + 'static>(
    reader: R,
    stream_name: &'static str,
    state: Arc<Mutex<ServiceRuntimeState>>,
) {
    std::thread::spawn(move || {
        let mut buf_reader = BufReader::new(reader);
        let mut line = String::new();
        loop {
            line.clear();
            match buf_reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {
                    let trimmed = line.trim_end_matches(['\r', '\n']).to_string();
                    if let Ok(mut guard) = state.lock() {
                        guard.push_log(stream_name, trimmed);
                    }
                }
                Err(_) => break,
            }
        }
    });
}

fn spawn_exit_monitor(
    child_slot: Arc<Mutex<Option<Child>>>,
    state: Arc<Mutex<ServiceRuntimeState>>,
) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(120));
        let wait_result = {
            let Ok(mut guard) = child_slot.lock() else {
                break;
            };
            match guard.as_mut() {
                Some(child) => match child.try_wait() {
                    Ok(Some(status)) => {
                        *guard = None;
                        Some(status.code())
                    }
                    Ok(None) => None,
                    Err(_) => {
                        *guard = None;
                        Some(Some(-1))
                    }
                },
                None => break,
            }
        };

        if let Some(exit_code) = wait_result {
            if let Ok(mut st) = state.lock() {
                st.pid = None;
                st.exit_code = exit_code;
                if st.stop_requested {
                    st.status = "stopped".to_string();
                } else if exit_code == Some(0) {
                    st.status = "exited".to_string();
                } else {
                    st.status = "error".to_string();
                }
            }
            break;
        }
    });
}

fn terminate_managed_service(
    child_slot: &Arc<Mutex<Option<Child>>>,
    state: &Arc<Mutex<ServiceRuntimeState>>,
) {
    if let Ok(mut st) = state.lock() {
        st.stop_requested = true;
    }
    if let Ok(mut child_guard) = child_slot.lock() {
        if let Some(mut child) = child_guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    if let Ok(mut st) = state.lock() {
        st.pid = None;
        st.status = "stopped".to_string();
        st.push_log("system", "Service stopped.".to_string());
    }
}

/// Terminates all currently running managed services for clean desktop shutdown.
pub fn shutdown_all_managed_services() {
    let handles: Vec<(Arc<Mutex<Option<Child>>>, Arc<Mutex<ServiceRuntimeState>>)> = {
        let Ok(guard) = registry().lock() else {
            return;
        };
        guard
            .values()
            .map(|svc| (Arc::clone(&svc.child), Arc::clone(&svc.state)))
            .collect()
    };

    for (child_slot, state) in handles {
        terminate_managed_service(&child_slot, &state);
    }
}

pub fn services_hub_list_sync(workspace_path: &str) -> Result<ServicesHubSnapshotDto, String> {
    let canon_dir = validate_workspace_dir(workspace_path)?;
    let workspace_key = clean_display_path(&canon_dir);

    let discovered = list_workspace_scripts_sync(&workspace_key)?;
    let mut services: Vec<ServiceEntryDto> = Vec::new();
    let mut seen_ids = HashSet::new();

    let live_states: Vec<Arc<Mutex<ServiceRuntimeState>>> = {
        let guard = registry()
            .lock()
            .map_err(|_| "Services registry lock poisoned.".to_string())?;
        guard
            .values()
            .filter(|svc| {
                svc.state
                    .lock()
                    .map(|s| s.workspace_key == workspace_key)
                    .unwrap_or(false)
            })
            .map(|svc| Arc::clone(&svc.state))
            .collect()
    };

    let mut live_by_id: HashMap<String, ServiceEntryDto> = HashMap::new();
    for state_arc in live_states {
        if let Ok(st) = state_arc.lock() {
            live_by_id.insert(st.id.clone(), st.to_dto(None, None));
        }
    }

    for script in discovered.scripts {
        seen_ids.insert(script.id.clone());
        if let Some(mut live) = live_by_id.remove(&script.id) {
            live.source_file = Some(script.source_file);
            live.category = Some(script.category);
            services.push(live);
        } else {
            services.push(ServiceEntryDto {
                id: script.id,
                name: script.name,
                command: script.command,
                runner: script.runner,
                source_file: Some(script.source_file),
                category: Some(script.category),
                status: "stopped".to_string(),
                pid: None,
                exit_code: None,
                detected_ports: Vec::new(),
                started_at_ms: None,
                log_count: 0,
            });
        }
    }

    let mut extra_live: Vec<ServiceEntryDto> = live_by_id
        .into_values()
        .filter(|entry| !seen_ids.contains(&entry.id))
        .collect();
    extra_live.sort_by(|a, b| a.id.cmp(&b.id));
    services.extend(extra_live);

    Ok(ServicesHubSnapshotDto {
        workspace_path: workspace_key,
        services,
    })
}

pub fn services_hub_start_sync(
    workspace_path: &str,
    service_id: &str,
    name: &str,
    command: &str,
    runner: &str,
) -> Result<ServiceEntryDto, String> {
    let canon_dir = validate_workspace_dir(workspace_path)?;
    let workspace_key = clean_display_path(&canon_dir);
    let valid_id = validate_service_id(service_id)?;
    let valid_runner = validate_runner(runner)?;
    let args = parse_runner_args(&valid_runner, command)?;
    let display_name = {
        let t = name.trim();
        if t.is_empty() {
            valid_id.clone()
        } else {
            t.to_string()
        }
    };

    let map_key = make_service_key(&workspace_key, &valid_id);
    {
        let guard = registry()
            .lock()
            .map_err(|_| "Services registry lock poisoned.".to_string())?;
        if let Some(existing) = guard.get(&map_key) {
            if let Ok(st) = existing.state.lock() {
                if st.status == "running" {
                    return Err(format!(
                        "Service '{valid_id}' is already running (PID {:?}). Stop it before restarting.",
                        st.pid
                    ));
                }
            }
        }
    }

    let program = resolve_runner_program(&valid_runner);
    let mut cmd = hidden_command(&program);
    cmd.current_dir(&canon_dir)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|err| format!("Failed starting '{valid_id}' with runner '{program}': {err}"))?;

    let pid = child.id();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let started_at_ms = now_ms();
    let mut runtime_state = ServiceRuntimeState {
        id: valid_id.clone(),
        workspace_key,
        name: display_name,
        command: command.trim().to_string(),
        runner: valid_runner,
        status: "running".to_string(),
        pid: Some(pid),
        exit_code: None,
        detected_ports: Vec::new(),
        started_at_ms: Some(started_at_ms),
        stop_requested: false,
        logs: VecDeque::with_capacity(64),
    };
    runtime_state.push_log("system", format!("Started '{valid_id}' (PID {pid})."));
    let dto = runtime_state.to_dto(None, None);

    let state_arc = Arc::new(Mutex::new(runtime_state));
    let child_arc = Arc::new(Mutex::new(Some(child)));

    if let Some(out_pipe) = stdout {
        spawn_pipe_reader(out_pipe, "stdout", Arc::clone(&state_arc));
    }
    if let Some(err_pipe) = stderr {
        spawn_pipe_reader(err_pipe, "stderr", Arc::clone(&state_arc));
    }
    spawn_exit_monitor(Arc::clone(&child_arc), Arc::clone(&state_arc));

    {
        let mut guard = registry()
            .lock()
            .map_err(|_| "Services registry lock poisoned.".to_string())?;
        guard.insert(
            map_key,
            ManagedService {
                child: child_arc,
                state: state_arc,
            },
        );
    }

    Ok(dto)
}

pub fn services_hub_stop_sync(
    workspace_path: &str,
    service_id: &str,
) -> Result<ServiceEntryDto, String> {
    let canon_dir = validate_workspace_dir(workspace_path)?;
    let workspace_key = clean_display_path(&canon_dir);
    let valid_id = validate_service_id(service_id)?;
    let map_key = make_service_key(&workspace_key, &valid_id);

    let handle = {
        let guard = registry()
            .lock()
            .map_err(|_| "Services registry lock poisoned.".to_string())?;
        guard
            .get(&map_key)
            .map(|svc| (Arc::clone(&svc.child), Arc::clone(&svc.state)))
    };

    let Some((child_slot, state)) = handle else {
        return Err(format!(
            "No managed service found with id '{valid_id}' in this workspace."
        ));
    };

    terminate_managed_service(&child_slot, &state);

    let dto = state
        .lock()
        .map_err(|_| "Service state lock poisoned.".to_string())?
        .to_dto(None, None);
    Ok(dto)
}

pub fn services_hub_logs_sync(
    workspace_path: &str,
    service_id: &str,
    tail: Option<usize>,
) -> Result<ServiceLogsDto, String> {
    let canon_dir = validate_workspace_dir(workspace_path)?;
    let workspace_key = clean_display_path(&canon_dir);
    let valid_id = validate_service_id(service_id)?;
    let map_key = make_service_key(&workspace_key, &valid_id);
    let tail_limit = tail.unwrap_or(MAX_LOG_LINES).clamp(1, MAX_LOG_LINES);

    let state_arc = {
        let guard = registry()
            .lock()
            .map_err(|_| "Services registry lock poisoned.".to_string())?;
        guard.get(&map_key).map(|svc| Arc::clone(&svc.state))
    };

    let Some(state) = state_arc else {
        return Ok(ServiceLogsDto {
            service_id: valid_id,
            status: "stopped".to_string(),
            total_lines: 0,
            lines: Vec::new(),
        });
    };

    let st = state
        .lock()
        .map_err(|_| "Service state lock poisoned.".to_string())?;
    let total_lines = st.logs.len();
    let skip = total_lines.saturating_sub(tail_limit);
    let lines = st.logs.iter().skip(skip).cloned().collect();

    Ok(ServiceLogsDto {
        service_id: valid_id,
        status: st.status.clone(),
        total_lines,
        lines,
    })
}

#[tauri::command]
pub async fn services_hub_list(workspace_path: String) -> Result<ServicesHubSnapshotDto, String> {
    tauri::async_runtime::spawn_blocking(move || services_hub_list_sync(&workspace_path))
        .await
        .map_err(|err| format!("services_hub_list task failed: {err}"))?
}

#[tauri::command]
pub async fn services_hub_start(
    workspace_path: String,
    service_id: String,
    name: String,
    command: String,
    runner: String,
) -> Result<ServiceEntryDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        services_hub_start_sync(&workspace_path, &service_id, &name, &command, &runner)
    })
    .await
    .map_err(|err| format!("services_hub_start task failed: {err}"))?
}

#[tauri::command]
pub async fn services_hub_stop(
    workspace_path: String,
    service_id: String,
) -> Result<ServiceEntryDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        services_hub_stop_sync(&workspace_path, &service_id)
    })
    .await
    .map_err(|err| format!("services_hub_stop task failed: {err}"))?
}

#[tauri::command]
pub async fn services_hub_logs(
    workspace_path: String,
    service_id: String,
    tail: Option<usize>,
) -> Result<ServiceLogsDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        services_hub_logs_sync(&workspace_path, &service_id, tail)
    })
    .await
    .map_err(|err| format!("services_hub_logs task failed: {err}"))?
}

#[cfg(test)]
#[path = "services_hub_ipc_tests.rs"]
mod tests;
