//! First-class execution target and host abstraction (`Local`, `Worktree`, `RemoteNode`).
//!
//! Keeps `kite-exec` strictly local while allowing subagent dispatch and cross-host
//! operations to target paired remote nodes over `RemoteNodeStore::call_node_rpc`
//! without ever holding synchronous locks across network awaits or leaking local
//! filesystem paths (`C:\...`, `/Users/...`) to remote hosts.

use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::dispatch::port::{Port, StartRequest, StartThreadRequest, Started, SubmitMeta};
use crate::dispatch::types::{DispatchError, Family};

pub const DEFAULT_REMOTE_RPC_TIMEOUT: Duration = Duration::from_secs(30);
pub const MAX_REMOTE_WAIT_SLICE_MS: u64 = 25_000;
pub const MAX_REMOTE_WAIT_TOTAL_MS: u64 = 150_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExecutionTarget {
    Local,
    Worktree,
    #[serde(rename_all = "camelCase")]
    RemoteNode {
        node_id: String,
        workspace_id: String,
    },
}

/// Formats a canonical cross-host thread address (`remote:<node_id>:thread:<thread_id>`).
pub fn format_remote_thread_address(node_id: &str, thread_id: &str) -> String {
    format!("remote:{}:thread:{}", node_id.trim(), thread_id.trim())
}

/// Parses `remote:<node_id>:thread:<thread_id>` into `(node_id, thread_id)`.
pub fn parse_remote_thread_address(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim();
    let rest = trimmed.strip_prefix("remote:")?;
    let (node_id, thread_id) = rest.split_once(":thread:")?;
    let node_id = node_id.trim();
    let thread_id = thread_id.trim();
    if node_id.is_empty()
        || thread_id.is_empty()
        || node_id.contains(':')
        || thread_id.contains(':')
        || node_id.chars().any(|c| c.is_whitespace() || c.is_control())
        || thread_id
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    Some((node_id.to_string(), thread_id.to_string()))
}

/// Normalizes a Git remote URL (SSH, SCP-like, or HTTPS) into canonical `<host>/<path>` form
/// with any embedded credentials stripped so URLs can be matched safely across OSes.
pub fn normalize_git_remote_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let (host_part, path_part) = if let Some(scheme_idx) = trimmed.find("://") {
        let after_scheme = &trimmed[scheme_idx + 3..];
        let (authority, path) = after_scheme.split_once('/')?;
        // Strip embedded credentials (`user:pass@host`).
        let host_with_port = authority
            .rsplit_once('@')
            .map(|(_, h)| h)
            .unwrap_or(authority);
        let host = strip_port_from_host(host_with_port);
        (host, path)
    } else if let Some((left, path)) = trimmed.split_once(':') {
        // SCP-like syntax: `git@github.com:org/repo.git`
        if left.contains('/') || left.contains('\\') || left.len() <= 1 {
            return None;
        }
        let host = left.rsplit_once('@').map(|(_, h)| h).unwrap_or(left);
        (host, path)
    } else {
        return None;
    };

    let host = host_part.trim().to_ascii_lowercase();
    if host.is_empty() || host.chars().any(char::is_whitespace) {
        return None;
    }

    let mut clean_path = path_part.trim().replace('\\', "/");
    while clean_path.starts_with('/') {
        clean_path.remove(0);
    }
    while clean_path.ends_with('/') {
        clean_path.pop();
    }
    if let Some(stripped) = clean_path.strip_suffix(".git") {
        clean_path = stripped.to_string();
    }
    while clean_path.ends_with('/') {
        clean_path.pop();
    }
    if clean_path.is_empty() {
        return None;
    }
    Some(format!("{host}/{clean_path}"))
}

fn strip_port_from_host(host_with_port: &str) -> &str {
    let trimmed = host_with_port.trim();
    if trimmed.starts_with('[') {
        if let Some(end) = trimmed.find(']') {
            return &trimmed[..=end];
        }
        return trimmed;
    }
    trimmed.split_once(':').map(|(h, _)| h).unwrap_or(trimmed)
}

/// Reads and normalizes the local repository's primary git remote URL (`origin` preferred).
pub fn read_local_git_remote_url(dir: &Path) -> Option<String> {
    if let Ok(out) = crate::git::run_git(dir, &["config", "--get", "remote.origin.url"]) {
        if out.status.success() {
            let raw = String::from_utf8_lossy(&out.stdout);
            if let Some(norm) = normalize_git_remote_url(&raw) {
                return Some(norm);
            }
        }
    }
    let remotes = crate::git::run_git(dir, &["remote"]).ok()?;
    if !remotes.status.success() {
        return None;
    }
    let first = String::from_utf8_lossy(&remotes.stdout)
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?
        .to_string();
    let key = format!("remote.{first}.url");
    let out = crate::git::run_git(dir, &["config", "--get", &key]).ok()?;
    if !out.status.success() {
        return None;
    }
    normalize_git_remote_url(&String::from_utf8_lossy(&out.stdout))
}

/// Reads the local repository's current branch name (if not detached).
pub fn read_local_git_branch(dir: &Path) -> Option<String> {
    let out = crate::git::run_git(dir, &["rev-parse", "--abbrev-ref", "HEAD"]).ok()?;
    if !out.status.success() {
        return None;
    }
    let branch = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if branch.is_empty() || branch == "HEAD" {
        None
    } else {
        Some(branch)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteWorkspaceCandidate {
    pub id: String,
    pub name: String,
    pub git_remote_url: Option<String>,
    pub git_branch: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteWorkspaceMatch {
    pub workspace_id: String,
    pub workspace_name: String,
    pub matched_remote_url: String,
    pub branch_matched: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkspaceResolutionError {
    InvalidLocalRemote,
    MissingRemoteRepo {
        normalized_url: String,
        suggested_action: String,
    },
    AmbiguousRemoteRepo {
        normalized_url: String,
        candidate_ids: Vec<String>,
    },
}

impl std::fmt::Display for WorkspaceResolutionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidLocalRemote => {
                write!(
                    f,
                    "Local workspace has no recognizable Git remote URL for cross-host matching."
                )
            }
            Self::MissingRemoteRepo {
                normalized_url,
                suggested_action,
            } => write!(
                f,
                "Remote node has no registered workspace matching '{normalized_url}'. {suggested_action}"
            ),
            Self::AmbiguousRemoteRepo {
                normalized_url,
                candidate_ids,
            } => write!(
                f,
                "Multiple remote workspaces match '{normalized_url}' ({}); pass an explicit workspaceId or align branches.",
                candidate_ids.join(", ")
            ),
        }
    }
}

/// Matches a local Git remote URL (+ optional branch) against a remote node's `workspace.list` candidates.
pub fn resolve_remote_workspace_match(
    local_remote_url: &str,
    local_branch: Option<&str>,
    candidates: &[RemoteWorkspaceCandidate],
) -> Result<RemoteWorkspaceMatch, WorkspaceResolutionError> {
    let target_url = normalize_git_remote_url(local_remote_url)
        .or_else(|| {
            let trimmed = local_remote_url.trim().to_ascii_lowercase();
            if trimmed.contains('/') && !trimmed.contains("://") && !trimmed.contains('\\') {
                Some(trimmed)
            } else {
                None
            }
        })
        .ok_or(WorkspaceResolutionError::InvalidLocalRemote)?;

    let matching: Vec<&RemoteWorkspaceCandidate> = candidates
        .iter()
        .filter(|cand| {
            cand.git_remote_url
                .as_deref()
                .and_then(|u| {
                    normalize_git_remote_url(u).or_else(|| {
                        let t = u.trim().to_ascii_lowercase();
                        (!t.is_empty() && t.contains('/')).then_some(t)
                    })
                })
                .is_some_and(|norm| norm == target_url)
        })
        .collect();

    if matching.is_empty() {
        return Err(WorkspaceResolutionError::MissingRemoteRepo {
            normalized_url: target_url.clone(),
            suggested_action:
                "Clone on node using the node's own Git credentials and register the workspace on the remote host."
                    .to_string(),
        });
    }

    if let Some(branch) = local_branch.map(str::trim).filter(|b| !b.is_empty()) {
        let branch_matches: Vec<&RemoteWorkspaceCandidate> = matching
            .iter()
            .copied()
            .filter(|c| c.git_branch.as_deref().map(str::trim) == Some(branch))
            .collect();
        if branch_matches.len() == 1 {
            let m = branch_matches[0];
            return Ok(RemoteWorkspaceMatch {
                workspace_id: m.id.clone(),
                workspace_name: m.name.clone(),
                matched_remote_url: target_url,
                branch_matched: true,
            });
        }
    }

    if matching.len() == 1 {
        let m = matching[0];
        return Ok(RemoteWorkspaceMatch {
            workspace_id: m.id.clone(),
            workspace_name: m.name.clone(),
            matched_remote_url: target_url,
            branch_matched: false,
        });
    }

    Err(WorkspaceResolutionError::AmbiguousRemoteRepo {
        normalized_url: target_url,
        candidate_ids: matching.iter().map(|c| c.id.clone()).collect(),
    })
}

pub fn parse_workspace_candidates_from_rpc(payload: &Value) -> Vec<RemoteWorkspaceCandidate> {
    payload
        .get("workspaces")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|w| {
                    let id = w.get("id").and_then(Value::as_str)?.trim().to_string();
                    if id.is_empty() {
                        return None;
                    }
                    let name = w
                        .get("displayName")
                        .or_else(|| w.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or(&id)
                        .to_string();
                    let git_remote_url = w
                        .get("gitRemoteUrl")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    let git_branch = w
                        .get("gitBranch")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    Some(RemoteWorkspaceCandidate {
                        id,
                        name,
                        git_remote_url,
                        git_branch,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Ensures no local filesystem path (`C:\...`, UNC `\\...`, or local `cwd`/`workspacePath` keys)
/// is ever serialized into an outbound remote node RPC payload.
pub fn assert_no_local_path_leak(payload: &Value) -> Result<(), String> {
    check_value_for_local_path(payload, None)
}

fn check_value_for_local_path(value: &Value, key: Option<&str>) -> Result<(), String> {
    if let Some(k) = key {
        if matches!(
            k,
            "cwd" | "workspacePath" | "workspace_path" | "localPath" | "local_path"
        ) && !value.is_null()
        {
            return Err(format!(
                "Blocked outbound remote RPC key '{k}': local filesystem paths must never cross hosts."
            ));
        }
    }
    match value {
        Value::String(s) => {
            if is_suspicious_local_fs_path(s) && !matches!(key, Some("task" | "message")) {
                return Err(format!(
                    "Blocked outbound remote RPC value containing a local filesystem path in field '{}'.",
                    key.unwrap_or("<root>")
                ));
            }
        }
        Value::Array(items) => {
            for item in items {
                check_value_for_local_path(item, key)?;
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                check_value_for_local_path(v, Some(k.as_str()))?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn is_suspicious_local_fs_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return true;
    }
    if trimmed.starts_with(r"\\") {
        return true;
    }
    trimmed.starts_with("/Users/") || trimmed.starts_with("/home/")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteNodeSummary {
    pub id: String,
    pub name: String,
    pub status: String,
}

/// Resolves a `--host` selector (`<node-id>` or case-insensitive unique `<node-name>`) to a node ID.
pub fn resolve_node_id_by_name_or_id(
    selector: &str,
    nodes: &[RemoteNodeSummary],
) -> Result<String, String> {
    let trimmed = selector.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
        return Err("Host selector must name a paired remote node (not empty or 'local').".into());
    }
    if let Some(exact_id) = nodes.iter().find(|n| n.id == trimmed) {
        return Ok(exact_id.id.clone());
    }
    let name_matches: Vec<&RemoteNodeSummary> = nodes
        .iter()
        .filter(|n| n.name.eq_ignore_ascii_case(trimmed))
        .collect();
    match name_matches.len() {
        1 => Ok(name_matches[0].id.clone()),
        0 => Err(format!(
            "Remote node '{trimmed}' not found among paired nodes."
        )),
        _ => Err(format!(
            "Remote node name '{trimmed}' is ambiguous; pass the exact node ID instead."
        )),
    }
}

/// Transport seam for `RemoteNodeHost` enabling lock-free async calls and deterministic tests.
pub trait RemoteRpcTransport: Send + Sync {
    fn call_rpc<'a>(
        &'a self,
        node_id: &'a str,
        method: &'a str,
        params: Value,
        timeout: Duration,
    ) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send + 'a>>;
}

/// Production transport delegating to `RemoteNodeStore::default_store()`.
#[derive(Debug, Default, Clone, Copy)]
pub struct LiveRemoteTransport;

impl RemoteRpcTransport for LiveRemoteTransport {
    fn call_rpc<'a>(
        &'a self,
        node_id: &'a str,
        method: &'a str,
        params: Value,
        timeout: Duration,
    ) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send + 'a>> {
        let node_id = node_id.to_string();
        let method = method.to_string();
        Box::pin(async move {
            crate::remote::client::default_store()
                .call_node_rpc_with_timeout(node_id, method, Some(params), timeout)
                .await
        })
    }
}

/// Common host metadata contract shared by `LocalHost`, `WorktreeHost`, and `RemoteNodeHost`.
pub trait ExecutionHost {
    fn target(&self) -> ExecutionTarget;
}

/// Local execution host wrapping a local `dispatch::Port` (`LivePort` / `FakePort`).
pub struct LocalHost<'a, P: Port> {
    port: &'a mut P,
}

impl<'a, P: Port> LocalHost<'a, P> {
    pub fn new(port: &'a mut P) -> Self {
        Self { port }
    }

    pub fn start_thread(&mut self, request: &StartThreadRequest) -> Result<Started, DispatchError> {
        self.port.start_thread(request)
    }

    pub fn start_terminal(&mut self, request: &StartRequest) -> Result<Started, DispatchError> {
        self.port.start_terminal(request)
    }

    pub fn submit(
        &mut self,
        family: Family,
        id: &str,
        text: &str,
        meta: &SubmitMeta,
    ) -> Result<(), DispatchError> {
        self.port.submit(family, id, text, meta)
    }

    pub fn read(&mut self, family: Family, id: &str, lines: usize) -> Result<String, DispatchError> {
        self.port.read(family, id, lines)
    }

    pub fn stop(&mut self, family: Family, id: &str) -> Result<(), DispatchError> {
        self.port.stop(family, id)
    }
}

impl<P: Port> ExecutionHost for LocalHost<'_, P> {
    fn target(&self) -> ExecutionTarget {
        ExecutionTarget::Local
    }
}

/// Worktree-isolated local host wrapping a local `dispatch::Port` with `workspace_mode = "share"`.
pub struct WorktreeHost<'a, P: Port> {
    port: &'a mut P,
}

impl<'a, P: Port> WorktreeHost<'a, P> {
    pub fn new(port: &'a mut P) -> Self {
        Self { port }
    }

    pub fn start_thread(&mut self, request: &StartThreadRequest) -> Result<Started, DispatchError> {
        let mut isolated = request.clone();
        if isolated.workspace_mode.as_deref().unwrap_or("inherit") == "inherit" {
            isolated.workspace_mode = Some("share".to_string());
        }
        self.port.start_thread(&isolated)
    }

    pub fn stop(&mut self, family: Family, id: &str) -> Result<(), DispatchError> {
        self.port.stop(family, id)
    }
}

impl<P: Port> ExecutionHost for WorktreeHost<'_, P> {
    fn target(&self) -> ExecutionTarget {
        ExecutionTarget::Worktree
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSubagentRunRequest {
    pub workspace_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tasks: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub n: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    #[serde(default)]
    pub override_stack: bool,
    #[serde(default)]
    pub wait: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
}

/// Lock-free remote node host routing subagent operations through `RemoteRpcTransport`.
pub struct RemoteNodeHost<T: RemoteRpcTransport> {
    node_id: String,
    workspace_id: String,
    transport: Arc<T>,
    rpc_timeout: Duration,
}

impl<T: RemoteRpcTransport> RemoteNodeHost<T> {
    pub fn new(
        node_id: impl Into<String>,
        workspace_id: impl Into<String>,
        transport: Arc<T>,
    ) -> Self {
        Self {
            node_id: node_id.into(),
            workspace_id: workspace_id.into(),
            transport,
            rpc_timeout: DEFAULT_REMOTE_RPC_TIMEOUT,
        }
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.rpc_timeout = timeout;
        self
    }

    pub async fn run_subagent(&self, req: &RemoteSubagentRunRequest) -> Result<Value, String> {
        let mut params = serde_json::to_value(req)
            .map_err(|e| format!("Failed serializing remote subagent request: {e}"))?;
        if let Some(obj) = params.as_object_mut() {
            obj.insert("workspaceId".to_string(), json!(self.workspace_id));
        }
        assert_no_local_path_leak(&params)?;
        let timeout = if req.wait {
            let wait_ms = req
                .timeout_ms
                .unwrap_or(MAX_REMOTE_WAIT_SLICE_MS)
                .clamp(1_000, MAX_REMOTE_WAIT_TOTAL_MS);
            Duration::from_millis(wait_ms.saturating_add(5_000))
        } else {
            self.rpc_timeout
        };
        self.transport
            .call_rpc(&self.node_id, "subagent.run", params, timeout)
            .await
    }

    pub async fn wait_subagent(
        &self,
        thread_ids: &[String],
        total_timeout_ms: u64,
    ) -> Result<Value, String> {
        if thread_ids.is_empty() {
            return Err("subagent.wait requires at least one threadId.".to_string());
        }
        let clamped_total = total_timeout_ms.clamp(500, MAX_REMOTE_WAIT_TOTAL_MS);
        let deadline = tokio::time::Instant::now() + Duration::from_millis(clamped_total);
        loop {
            let remaining_ms = deadline
                .saturating_duration_since(tokio::time::Instant::now())
                .as_millis() as u64;
            let slice_ms = remaining_ms.clamp(500, MAX_REMOTE_WAIT_SLICE_MS);
            let params = json!({
                "threadId": thread_ids[0],
                "threadIds": thread_ids,
                "timeoutMs": slice_ms,
            });
            assert_no_local_path_leak(&params)?;
            let rpc_timeout = Duration::from_millis(slice_ms.saturating_add(5_000));
            let res = self
                .transport
                .call_rpc(&self.node_id, "subagent.wait", params, rpc_timeout)
                .await?;
            let settled = res.get("settled").and_then(Value::as_bool).unwrap_or(false);
            if settled || tokio::time::Instant::now() >= deadline {
                return Ok(res);
            }
        }
    }

    pub async fn send_subagent(&self, thread_id: &str, message: &str) -> Result<Value, String> {
        let params = json!({
            "threadId": thread_id,
            "prompt": message,
        });
        assert_no_local_path_leak(&params)?;
        self.transport
            .call_rpc(&self.node_id, "thread.send", params, self.rpc_timeout)
            .await
    }

    pub async fn read_subagent(&self, thread_id: &str) -> Result<Value, String> {
        let params = json!({
            "threadId": thread_id,
            "tailItems": 40,
        });
        assert_no_local_path_leak(&params)?;
        self.transport
            .call_rpc(&self.node_id, "thread.load", params, self.rpc_timeout)
            .await
    }

    pub async fn stop_subagent(&self, thread_id: &str) -> Result<Value, String> {
        let params = json!({ "threadId": thread_id });
        assert_no_local_path_leak(&params)?;
        self.transport
            .call_rpc(&self.node_id, "thread.cancel", params, self.rpc_timeout)
            .await
    }
}

impl<T: RemoteRpcTransport> ExecutionHost for RemoteNodeHost<T> {
    fn target(&self) -> ExecutionTarget {
        ExecutionTarget::RemoteNode {
            node_id: self.node_id.clone(),
            workspace_id: self.workspace_id.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dispatch::port::FakePort;
    use std::sync::Mutex;

    struct FakeRemoteTransport {
        /// Shared mutex representing the dispatch service lock; tests verify it is never
        /// held when `call_rpc` runs across an `.await` boundary.
        service_lock: Arc<Mutex<()>>,
        calls: Arc<Mutex<Vec<(String, String, Value)>>>,
        responder: Arc<dyn Fn(&str, &Value) -> Result<Value, String> + Send + Sync>,
    }

    impl RemoteRpcTransport for FakeRemoteTransport {
        fn call_rpc<'a>(
            &'a self,
            node_id: &'a str,
            method: &'a str,
            params: Value,
            _timeout: Duration,
        ) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send + 'a>> {
            let lock = Arc::clone(&self.service_lock);
            let calls = Arc::clone(&self.calls);
            let responder = Arc::clone(&self.responder);
            let node_id = node_id.to_string();
            let method = method.to_string();
            Box::pin(async move {
                assert!(
                    lock.try_lock().is_ok(),
                    "sync service lock must NOT be held across remote RPC await"
                );
                tokio::task::yield_now().await;
                assert!(
                    lock.try_lock().is_ok(),
                    "sync service lock must remain unlocked after await resume"
                );
                calls
                    .lock()
                    .unwrap()
                    .push((node_id, method.clone(), params.clone()));
                responder(&method, &params)
            })
        }
    }

    #[test]
    fn normalize_git_remote_url_handles_ssh_https_and_strips_credentials() {
        assert_eq!(
            normalize_git_remote_url("git@github.com:Acme/Kite.git").as_deref(),
            Some("github.com/Acme/Kite")
        );
        assert_eq!(
            normalize_git_remote_url("https://token:secret@GitHub.com/Acme/Kite.git/").as_deref(),
            Some("github.com/Acme/Kite")
        );
        assert_eq!(
            normalize_git_remote_url("ssh://git@github.com:22/Acme/Kite.git").as_deref(),
            Some("github.com/Acme/Kite")
        );
        assert_eq!(normalize_git_remote_url(r"C:\Users\PC\Desktop\kite"), None);
    }

    #[test]
    fn resolve_remote_workspace_match_prefers_url_and_branch_and_suggests_clone() {
        let candidates = vec![
            RemoteWorkspaceCandidate {
                id: "ws-main".into(),
                name: "kite (main)".into(),
                git_remote_url: Some("https://github.com/acme/kite.git".into()),
                git_branch: Some("main".into()),
            },
            RemoteWorkspaceCandidate {
                id: "ws-feat".into(),
                name: "kite (feat)".into(),
                git_remote_url: Some("git@github.com:acme/kite.git".into()),
                git_branch: Some("feat/remote".into()),
            },
        ];

        let matched = resolve_remote_workspace_match(
            "git@github.com:acme/kite.git",
            Some("feat/remote"),
            &candidates,
        )
        .expect("branch match should disambiguate");
        assert_eq!(matched.workspace_id, "ws-feat");
        assert!(matched.branch_matched);

        let missing = resolve_remote_workspace_match(
            "https://github.com/acme/other-repo.git",
            Some("main"),
            &candidates,
        )
        .expect_err("unmatched repo should return clone action");
        match missing {
            WorkspaceResolutionError::MissingRemoteRepo {
                suggested_action, ..
            } => assert!(suggested_action.contains("Clone on node")),
            other => panic!("unexpected error: {other:?}"),
        }
    }

    #[test]
    fn assert_no_local_path_leak_rejects_windows_paths_and_cwd_keys() {
        assert!(assert_no_local_path_leak(&json!({
            "workspaceId": "ws-1",
            "role": "backend",
            "task": "Run cargo test in src-tauri/src/remote"
        }))
        .is_ok());

        assert!(assert_no_local_path_leak(&json!({
            "workspaceId": "ws-1",
            "cwd": r"C:\Users\PC\Desktop\Proyectos\kite"
        }))
        .is_err());

        assert!(assert_no_local_path_leak(&json!({
            "workspaceId": r"C:\Users\PC\Desktop\Proyectos\kite"
        }))
        .is_err());

        assert!(assert_no_local_path_leak(&json!({
            "workspaceId": r"\\server\share\kite"
        }))
        .is_err());
    }

    #[test]
    fn parse_and_format_remote_thread_address_roundtrip() {
        let addr = format_remote_thread_address("node-vps-1", "th-99");
        assert_eq!(addr, "remote:node-vps-1:thread:th-99");
        assert_eq!(
            parse_remote_thread_address(&addr),
            Some(("node-vps-1".into(), "th-99".into()))
        );
        assert_eq!(parse_remote_thread_address("thread:th-99"), None);
        assert_eq!(parse_remote_thread_address("remote::thread:th-99"), None);
    }

    #[test]
    fn resolve_node_id_matches_id_or_unique_name() {
        let nodes = vec![
            RemoteNodeSummary {
                id: "node-1".into(),
                name: "Ubuntu VPS".into(),
                status: "connected".into(),
            },
            RemoteNodeSummary {
                id: "node-2".into(),
                name: "Mac Mini".into(),
                status: "connected".into(),
            },
        ];
        assert_eq!(
            resolve_node_id_by_name_or_id("node-1", &nodes).unwrap(),
            "node-1"
        );
        assert_eq!(
            resolve_node_id_by_name_or_id("ubuntu vps", &nodes).unwrap(),
            "node-1"
        );
        assert!(resolve_node_id_by_name_or_id("local", &nodes).is_err());
        assert!(resolve_node_id_by_name_or_id("missing", &nodes).is_err());
    }

    #[tokio::test]
    async fn execution_hosts_drive_local_worktree_and_remote_lock_free() {
        // 1. LocalHost and WorktreeHost over FakePort
        let mut fake = FakePort::default();
        let base_req = StartThreadRequest {
            provider: Some("codex".into()),
            model: None,
            effort: None,
            workspace_mode: Some("inherit".into()),
            cwd: Some("/repo".into()),
            parent: None,
            role: Some("backend".into()),
            title: None,
            name: None,
            task: "Check repo".into(),
            caller: crate::dispatch::Caller::Agent,
            hidden: true,
        };
        {
            let mut local = LocalHost::new(&mut fake);
            assert_eq!(local.target(), ExecutionTarget::Local);
            let started = local.start_thread(&base_req).unwrap();
            assert_eq!(started.session_id, "th-1");
        }
        {
            let mut wt = WorktreeHost::new(&mut fake);
            assert_eq!(wt.target(), ExecutionTarget::Worktree);
            let started = wt.start_thread(&base_req).unwrap();
            assert_eq!(started.session_id, "th-2");
        }
        assert_eq!(fake.thread_starts[0].workspace_mode.as_deref(), Some("inherit"));
        assert_eq!(fake.thread_starts[1].workspace_mode.as_deref(), Some("share"));

        // 2. RemoteNodeHost lock-free async dispatch with zero path leakage
        let service_lock = Arc::new(Mutex::new(()));
        let calls = Arc::new(Mutex::new(Vec::new()));
        let transport = Arc::new(FakeRemoteTransport {
            service_lock: Arc::clone(&service_lock),
            calls: Arc::clone(&calls),
            responder: Arc::new(|method, _params| match method {
                "subagent.run" => Ok(json!({
                    "ok": true,
                    "status": "submitted",
                    "threadId": "remote-th-42",
                    "address": "thread:remote-th-42"
                })),
                "subagent.wait" => Ok(json!({
                    "ok": true,
                    "settled": true,
                    "threadId": "remote-th-42",
                    "state": "done",
                    "text": "VPS test passed"
                })),
                _ => Ok(json!({ "ok": true })),
            }),
        });
        let remote = RemoteNodeHost::new("node-vps-1", "ws-remote-kite", transport);
        assert_eq!(
            remote.target(),
            ExecutionTarget::RemoteNode {
                node_id: "node-vps-1".into(),
                workspace_id: "ws-remote-kite".into(),
            }
        );

        let run_res = remote
            .run_subagent(&RemoteSubagentRunRequest {
                workspace_id: "ws-remote-kite".into(),
                task: Some("Run cargo check".into()),
                tasks: Vec::new(),
                n: None,
                role: Some("backend".into()),
                provider: None,
                model: None,
                effort: None,
                workspace: Some("share".into()),
                override_stack: false,
                wait: false,
                timeout_ms: None,
            })
            .await
            .expect("remote run_subagent");
        assert_eq!(run_res["threadId"], json!("remote-th-42"));

        let wait_res = remote
            .wait_subagent(&["remote-th-42".to_string()], 5_000)
            .await
            .expect("remote wait_subagent");
        assert_eq!(wait_res["settled"], json!(true));
        assert_eq!(wait_res["text"], json!("VPS test passed"));

        let recorded = calls.lock().unwrap();
        assert_eq!(recorded.len(), 2);
        assert_eq!(recorded[0].1, "subagent.run");
        assert_eq!(recorded[0].2["workspaceId"], json!("ws-remote-kite"));
        assert!(recorded[0].2.get("cwd").is_none());
        assert_eq!(recorded[1].1, "subagent.wait");
    }
}
