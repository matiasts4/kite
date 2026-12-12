use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::chat::drivers::DriverDeclaration;
pub use crate::chat::persistent::PersistentControls;
use crate::chat::utils::now_ms;

/// How a driver keeps a session alive between turns.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionMode {
    /// One process stays open and receives the next message on it.
    Persistent,
    /// Each turn is a new process, continued through a provider handle.
    Resumable,
    /// Each turn is an independent command with no continuation.
    OneShot,
}

impl SessionMode {
    pub fn keeps_process(self) -> bool {
        matches!(self, SessionMode::Persistent)
    }

    pub fn accepts_another_turn(self) -> bool {
        !matches!(self, SessionMode::OneShot)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            SessionMode::Persistent => "persistent",
            SessionMode::Resumable => "resumable",
            SessionMode::OneShot => "one_shot",
        }
    }
}

/// Lifecycle state of one session. A thread is readable in every state.
pub const DEFAULT_MAX_WARM_SESSIONS: usize = 1;
pub const DEFAULT_MAX_WARM_MULTIPLEXED_SESSIONS: usize = 8;
pub const DEFAULT_IDLE_TIMEOUT_MS: i64 = 5 * 60 * 1000;
pub const DEFAULT_MULTIPLEXED_IDLE_TIMEOUT_MS: i64 = 20 * 60 * 1000;
pub const DEFAULT_MAX_SESSION_EVENTS: usize = 500;
pub const DEFAULT_MAX_COMMAND_RECORDS: usize = 500;
pub const DEFAULT_MAX_TERMINAL_SESSIONS: usize = 64;

/// Returns the effective warm-session limit, honoring `KITE_MAX_WARM_SESSIONS`
/// clamped to `1..=2` when set.
pub fn max_warm_sessions() -> usize {
    std::env::var("KITE_MAX_WARM_SESSIONS")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .map(|n| n.clamp(1, 2))
        .unwrap_or(DEFAULT_MAX_WARM_SESSIONS)
}

/// Parses `KITE_MAX_WARM_MULTIPLEXED_SESSIONS`, clamping valid integers to `1..=32`
/// and falling back to [`DEFAULT_MAX_WARM_MULTIPLEXED_SESSIONS`] (`8`).
pub fn parse_max_warm_multiplexed_sessions(raw: Option<&str>) -> usize {
    raw.and_then(|v| v.trim().parse::<usize>().ok())
        .map(|n| n.clamp(1, 32))
        .unwrap_or(DEFAULT_MAX_WARM_MULTIPLEXED_SESSIONS)
}

/// Returns the effective warm-session limit for lightweight multiplexed transports,
/// honoring `KITE_MAX_WARM_MULTIPLEXED_SESSIONS` clamped to `1..=32` (default `8`).
pub fn max_warm_multiplexed_sessions() -> usize {
    parse_max_warm_multiplexed_sessions(
        std::env::var("KITE_MAX_WARM_MULTIPLEXED_SESSIONS")
            .ok()
            .as_deref(),
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionState {
    /// The binding exists; no process has been started for it yet.
    Prepared,
    Starting,
    Running,
    /// Waiting for the user to answer an approval request.
    Waiting,
    /// Warm process idle and waiting for the next turn.
    Idle,
    Completed,
    Interrupted,
    Failed,
    /// A provider handle exists and the next turn may continue it.
    Resumable,
    /// Process terminated by eviction reaper; resume handle retained.
    Reaped,
    /// Resurrecting from reaped state using provider resume handle.
    Resurrecting,
    /// No live session. The next turn starts a new one.
    Closed,
}

impl SessionState {
    pub fn as_str(self) -> &'static str {
        match self {
            SessionState::Prepared => "prepared",
            SessionState::Starting => "starting",
            SessionState::Running => "running",
            SessionState::Waiting => "waiting",
            SessionState::Idle => "idle",
            SessionState::Completed => "completed",
            SessionState::Interrupted => "interrupted",
            SessionState::Failed => "failed",
            SessionState::Resumable => "resumable",
            SessionState::Reaped => "reaped",
            SessionState::Resurrecting => "resurrecting",
            SessionState::Closed => "closed",
        }
    }
}

/// The recipe an agent thread starts with. It is copied before the process
/// starts and never read from the agent record again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecipeSnapshot {
    pub agent_id: String,
    pub revision: String,
    pub role: String,
    pub memory: String,
    pub user: String,
    pub skills: Vec<String>,
}

impl RecipeSnapshot {
    /// Compiles complete agent instructions at a custom agents root directory,
    /// preserving snapshot isolation (using frozen role, memory, and user from the snapshot)
    /// while listing active skills via progressive disclosure.
    pub fn compile_instructions_at(&self, root: &std::path::Path) -> String {
        crate::agent_mind::memory::compile_snapshot_instructions_at(
            root,
            &self.agent_id,
            &self.role,
            &self.memory,
            &self.user,
            &self.skills,
        )
    }

    /// Compiles complete agent instructions against the canonical agents root directory.
    pub fn compile_instructions(&self) -> String {
        let root = crate::agent_mind::agents_root();
        self.compile_instructions_at(&root)
    }

    /// Compiles split `(stable_prefix, volatile_suffix)` envelope for KV-cache preservation.
    pub fn compile_envelope_at(
        &self,
        root: &std::path::Path,
    ) -> crate::agent_mind::types::CompiledAgentEnvelope {
        crate::agent_mind::memory::compile_snapshot_envelope_at(
            root,
            &self.agent_id,
            &self.role,
            &self.memory,
            &self.user,
            &self.skills,
        )
    }

    /// Compiles split envelope against the canonical agents root directory.
    pub fn compile_envelope(&self) -> crate::agent_mind::types::CompiledAgentEnvelope {
        let root = crate::agent_mind::agents_root();
        self.compile_envelope_at(&root)
    }
}

/// What a thread asks for when it prepares a session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSpec {
    pub thread_id: String,
    pub driver: String,
    pub connection_id: Option<String>,
    pub working_directory: Option<String>,
    pub mode: SessionMode,
    /// Present only for an agent thread. A loose chat starts from the CLI's
    /// own account and configuration.
    pub recipe: Option<RecipeSnapshot>,
    pub resume_handle: Option<String>,
    pub extra_env: Vec<(String, String)>,
}

impl SessionSpec {
    /// Chooses the mode from the driver declaration instead of copying it
    /// from a driver id. A persistent declaration is honored only with the
    /// explicit opt-in; every other case keeps one command per turn.
    pub fn with_declared_mode(
        mut self,
        declaration: &DriverDeclaration,
        persistent_enabled: bool,
    ) -> Self {
        self.mode = declared_session_mode(declaration, persistent_enabled);
        self
    }

    pub fn with_resume_handle(mut self, resume_handle: Option<String>) -> Self {
        self.resume_handle = resume_handle;
        self
    }

    pub fn with_extra_env(mut self, extra_env: Vec<(String, String)>) -> Self {
        self.extra_env = extra_env;
        self
    }
}

/// The contract mode a declaration allows in this build.
///
/// `OneShot` here means today's one-command path, not a claim about the
/// driver: a resumable declaration has no provider handle wired yet, and an
/// unobserved driver is never classified as persistent.
pub fn declared_session_mode(
    declaration: &DriverDeclaration,
    persistent_enabled: bool,
) -> SessionMode {
    match declaration.session_mode {
        Some(SessionMode::Persistent) if persistent_enabled => SessionMode::Persistent,
        _ => SessionMode::OneShot,
    }
}

/// Durable view of the session bound to one thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRecord {
    pub thread_id: String,
    /// Internal identity of this generation. Never a provider handle.
    pub session_id: String,
    pub generation: u64,
    pub driver: String,
    pub connection_id: Option<String>,
    pub working_directory: Option<String>,
    pub mode: SessionMode,
    pub state: SessionState,
    pub recipe: Option<RecipeSnapshot>,
    /// Only ever set from a value the provider returned.
    pub resume_handle: Option<String>,
    pub extra_env: Vec<(String, String)>,
    pub started_at_ms: i64,
    pub last_active_at_ms: i64,
    pub next_sequence: u64,
    pub pending_approvals: Vec<String>,
}

impl SessionRecord {
    /// A provider handle is the only thing that makes a session continuable.
    pub fn can_resume(&self) -> bool {
        self.accepts_another_turn() && self.resume_handle.is_some()
    }

    pub fn is_warm(&self) -> bool {
        matches!(
            self.state,
            SessionState::Running | SessionState::Waiting | SessionState::Idle
        )
    }

    pub fn is_idle(&self) -> bool {
        self.state == SessionState::Idle
    }

    fn accepts_another_turn(&self) -> bool {
        self.mode.accepts_another_turn()
    }
}

/// One ordered, durable projection of provider output.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionEvent {
    pub sequence: u64,
    pub kind: String,
    pub payload: Value,
}

/// The approval vocabulary every adapter maps onto its driver.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalDecision {
    AllowOnce,
    AllowForSession,
    AllowRiskyCommandsForSession,
    AlwaysAllow,
    Deny,
    DenyAndStop,
}

impl ApprovalDecision {
    pub fn as_str(self) -> &'static str {
        match self {
            ApprovalDecision::AllowOnce => "allowOnce",
            ApprovalDecision::AllowForSession => "allowForSession",
            ApprovalDecision::AllowRiskyCommandsForSession => "allowRiskyCommandsForSession",
            ApprovalDecision::AlwaysAllow => "alwaysAllow",
            ApprovalDecision::Deny => "deny",
            ApprovalDecision::DenyAndStop => "denyAndStop",
        }
    }
}

/// Context captured when resuming a provider session handle fails and
/// `SessionManager` falls back to spawning a fresh session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResumeFallbackInfo {
    pub prior_handle: String,
    pub reason: String,
}

/// Prompt variants supplied to [`send_turn_lockfree_with_delivery`] so the
/// manager selects the right payload once it knows whether the turn hit a
/// warm process, a cleanly resumed session, or a fresh cold session.
#[derive(Debug, Clone, Copy)]
pub struct TurnPromptDelivery<'a> {
    /// Bare user delta for an already-warm persistent session (preserves KV cache).
    pub warm_prompt: &'a str,
    /// Prompt for a reaped/persisted session whose provider handle cleanly resumed.
    pub resumed_prompt: &'a str,
    /// Full reconstructed context prompt for fresh cold starts and failed-resume fallbacks.
    pub cold_prompt: &'a str,
}

/// The stable receipt of one thread command. Replaying the same id returns the
/// same receipt and never writes twice.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SendReceipt {
    pub command_id: String,
    pub thread_id: String,
    pub generation: u64,
    pub accepted: bool,
    pub duplicate: bool,
    pub resume_fallback: Option<ResumeFallbackInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AttachOutcome {
    Attached { generation: u64 },
    AlreadyAttached { generation: u64, state: SessionState },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionError {
    NotAttached(String),
    InvalidDriver,
    EmptyPrompt,
    /// The command id was already used with a different prompt.
    CommandConflict(String),
    NotResumable(String),
    NoResumeHandle(String),
    UnknownApproval(String),
    SpawnFailed(String),
    Transport(String),
}

impl fmt::Display for SessionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SessionError::NotAttached(thread) => {
                write!(formatter, "thread {thread} has no provider session")
            }
            SessionError::InvalidDriver => write!(formatter, "a session needs a driver"),
            SessionError::EmptyPrompt => write!(formatter, "a turn needs a message"),
            SessionError::CommandConflict(id) => {
                write!(formatter, "command {id} was already used with a different payload")
            }
            SessionError::NotResumable(thread) => {
                write!(formatter, "thread {thread} has no resumable session")
            }
            SessionError::NoResumeHandle(thread) => {
                write!(formatter, "thread {thread} has no provider-issued resume handle")
            }
            SessionError::UnknownApproval(id) => {
                write!(formatter, "approval request {id} is unknown or already settled")
            }
            SessionError::SpawnFailed(reason) => write!(formatter, "session failed to start: {reason}"),
            SessionError::Transport(reason) => write!(formatter, "session transport error: {reason}"),
        }
    }
}

impl std::error::Error for SessionError {}

/// Phase-aware failure returned by [`send_turn_lockfree`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LockfreeSendError {
    /// Preparation failed before any session was attached or started.
    Prepare(String),
    /// Session attachment or process start failed before any turn was written.
    Start(SessionError),
    /// Session started, then refused or failed to write the turn.
    Turn(SessionError),
}

impl LockfreeSendError {
    pub fn reason(&self) -> String {
        match self {
            LockfreeSendError::Prepare(reason) => reason.clone(),
            LockfreeSendError::Start(err) | LockfreeSendError::Turn(err) => err.to_string(),
        }
    }

    pub fn before_turn(&self) -> bool {
        matches!(self, LockfreeSendError::Start(_))
    }
}

impl fmt::Display for LockfreeSendError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LockfreeSendError::Prepare(reason) => write!(formatter, "{reason}"),
            LockfreeSendError::Start(err) | LockfreeSendError::Turn(err) => {
                fmt::Display::fmt(err, formatter)
            }
        }
    }
}

impl std::error::Error for LockfreeSendError {}

/// What the transport is told exactly once, before its process starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransportSpec {
    pub session_id: String,
    pub driver: String,
    pub working_directory: Option<String>,
    pub mode: SessionMode,
    /// Proof that the recipe was fixed before the spawn, not after it.
    pub recipe_revision: Option<String>,
    pub resume_handle: Option<String>,
    pub extra_env: Vec<(String, String)>,
}

/// Slash command advertised by an ACP provider via `available_commands_update`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlashCommandInfo {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_hint: Option<String>,
}

/// Parses ACP `available_commands_update` / `commands_update` payloads into normalized
/// [`SlashCommandInfo`] entries. Returns an empty `Vec` when no valid command entries exist.
pub fn parse_available_commands_update(update: &Value) -> Vec<SlashCommandInfo> {
    let Some(entries) = update
        .get("availableCommands")
        .or_else(|| update.get("commands"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for entry in entries {
        let raw_name = entry
            .as_str()
            .or_else(|| entry.get("name").and_then(Value::as_str))
            .or_else(|| entry.get("command").and_then(Value::as_str))
            .map(str::trim)
            .unwrap_or("");
        let stripped = raw_name.trim_start_matches('/').trim();
        if stripped.is_empty() {
            continue;
        }
        let name = format!("/{stripped}");
        if !seen.insert(name.clone()) {
            continue;
        }
        let description = entry
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let input_hint = entry
            .pointer("/input/hint")
            .or_else(|| entry.get("inputHint"))
            .or_else(|| entry.get("input_hint"))
            .or_else(|| entry.get("hint"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        out.push(SlashCommandInfo {
            name,
            description,
            input_hint,
        });
    }
    out
}

/// Raw events a driver normalizes onto [`SessionEvent`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportEvent {
    Text(String),
    Notice(String),
    /// A provider frame the transcript already knows how to draw as an action.
    /// The raw line is kept so the existing row builder can read it.
    Activity(String),
    /// A JSON-RPC request this build does not handle. It still has an id, so
    /// the session must answer or the provider waits forever.
    UnhandledRequest { id: String },
    ApprovalRequest { id: String, kind: String },
    /// The provider finished answering this turn but the process still serves
    /// the session. A later turn writes onto the same process.
    TurnEnded,
    /// The provider reported that this turn failed while its process still
    /// serves the session. The next turn may still be written to it.
    TurnFailed(String),
    /// Native conversation title emitted by the provider transport
    /// (e.g. ACP `session_info_update.title` or Codex `thread/name/updated`).
    TitleUpdated(String),
    /// Slash commands advertised by the provider transport
    /// (e.g. ACP `available_commands_update` or `commands_update`).
    AvailableCommands(Vec<SlashCommandInfo>),
    Exit { code: Option<i32>, error: Option<String> },
}

/// One provider process, or the thing that will become one.
pub trait SessionTransport: fmt::Debug + Send {
    fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String>;
    fn write_turn(&mut self, prompt: &str) -> Result<(), String>;
    fn interrupt(&mut self) -> Result<(), String>;
    fn stop(&mut self) -> Result<(), String>;
    fn spawn_count(&self) -> u32;
    fn resume_handle(&self) -> Option<String>;
    fn drain(&mut self) -> Vec<TransportEvent>;
    /// A client frame for the process that already owns the session.
    /// One-shot runs keep their own stdin; a lasting session must use this.
    fn write_frame(&mut self, _frame: &str) -> Result<(), String> {
        Err("this session has no client frame channel".to_string())
    }
    /// Whether the backing child process or server can still accept turns.
    fn is_alive(&self) -> bool {
        true
    }
    /// Whether this transport multiplexes lightweight sessions over a shared
    /// long-lived daemon rather than owning a dedicated heavy child process.
    fn is_multiplexed(&self) -> bool {
        false
    }
    /// Returns a lock-free waiter closure blocking until new events arrive in
    /// this transport's mailbox or `timeout` elapses, without holding any
    /// `SessionManager` or `ManagedSession` mutex during the wait.
    fn event_waiter(&self) -> Option<Arc<dyn Fn(std::time::Duration) + Send + Sync>> {
        None
    }
    /// Returns the persistent controls configured for this transport, if any.
    fn controls(&self) -> Option<PersistentControls> {
        None
    }
    /// Applies updated controls in-place without respawning when supported.
    /// Returning `false` instructs `SessionManager` to attach and spawn a fresh process.
    fn update_controls(&mut self, _next: &PersistentControls) -> bool {
        true
    }
}
