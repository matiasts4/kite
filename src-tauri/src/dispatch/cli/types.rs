use crate::dispatch::policy::ChildrenMode;
use crate::dispatch::presence::PresenceState;
use crate::dispatch::types::{Caller, Family};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SwarmChannelAction {
    Create,
    Subscribe,
    Unsubscribe,
    Archive,
    List,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SwarmCommand {
    Title {
        title: String,
    },
    Add {
        name: String,
        provider: Option<String>,
        model: Option<String>,
        effort: Option<String>,
        workspace: Option<String>,
        channels: Vec<String>,
        fork: Option<String>,
        role: Option<String>,
        title: Option<String>,
        override_stack: bool,
        brief: String,
        count: Option<usize>,
        tasks: Vec<String>,
        system_role: Option<String>,
    },
    Post {
        channel: Option<String>,
        text: String,
    },
    Read {
        since: u64,
        channel: Option<String>,
    },
    Wait {
        since: u64,
        mentions_only: bool,
        timeout_ms: u64,
        wait_for: Vec<String>,
        until: Option<String>,
        channel: Option<String>,
    },
    Status,
    Model {
        name: String,
        provider: Option<String>,
        model: String,
        effort: Option<String>,
        override_stack: bool,
    },
    Kill {
        name: String,
    },
    Merge {
        name: String,
        cleanup: bool,
    },
    Analytics {
        min_count: Option<usize>,
        json: bool,
    },
    Channel {
        action: SwarmChannelAction,
        channel: Option<String>,
        topic: Option<String>,
        member: Option<String>,
    },
    View {
        view_json: Option<String>,
        view_html: Option<String>,
    },
    Radar {
        since_seq: Option<i64>,
        max_tokens: Option<usize>,
        json: bool,
    },
    Claim {
        kind: String,
        target: String,
        mode: String,
        note: Option<String>,
        tx_id: Option<String>,
    },
    InspectPeer {
        tx_id: String,
        mode: String,
        file: Option<String>,
        start_line: Option<usize>,
        end_line: Option<usize>,
        max_bytes: Option<usize>,
    },
    CheckOverlap {
        tx_id: Option<String>,
        paths: Vec<String>,
        pre_land: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Ls,
    Programs,
    Providers {
        refresh: bool,
    },
    Models {
        provider: Option<String>,
        refresh: bool,
    },
    Skill,
    Run {
        via: Family,
        explicit_via: bool,
        engine: Option<String>,
        provider: Option<String>,
        model: Option<String>,
        effort: Option<String>,
        /// Workspace isolation mode (`inherit`, `share`, `branch`).
        workspace: Option<String>,
        /// Optional explicit workspace directory override (`--cwd` / `--workspace-path`).
        cwd: Option<String>,
        /// Optional execution host override (`--host <node-id-or-name>`; omit or `local` for local).
        host: Option<String>,
        override_stack: bool,
        name: Option<String>,
        explicit_name: bool,
        parent: Option<String>,
        outlive: bool,
        /// Set only by `--role`. A positional word is `program`, not a role.
        role: Option<String>,
        explicit_role: bool,
        /// Optional human-facing mission title(s) passed via `--title` (repeatable for batch `--task`).
        titles: Vec<String>,
        file: Option<String>,
        task: Option<String>,
        tasks: Vec<String>,
        count: Option<usize>,
        wait: bool,
        timeout_ms: Option<u64>,
        hidden: bool,
        pane: bool,
        program: Option<String>,
        /// Remaining words after the program. Each word is one argument.
        words: Vec<String>,
    },
    Kill {
        address: String,
    },
    Interrupt {
        address: String,
    },
    Keys {
        address: String,
        keys: Vec<String>,
    },
    Attach {
        address: String,
    },
    Send {
        address: String,
        body: Option<String>,
        file: Option<String>,
        force: bool,
        only_ready: bool,
        allow_queue: bool,
        wait: bool,
        timeout_ms: Option<u64>,
    },
    Wait {
        address: Option<String>,
        until: Vec<PresenceState>,
        children: Option<ChildrenMode>,
        timeout_ms: u64,
    },
    Read {
        address: String,
        lines: usize,
        last_assistant: bool,
    },
    Report {
        to: Option<String>,
        from: Option<String>,
        body: Option<String>,
        file: Option<String>,
    },
    Swarm(SwarmCommand),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentCommand {
    ThreadList {
        workspace_id: Option<String>,
        agent_id: Option<String>,
        cursor: usize,
        limit: usize,
    },
    ThreadSearch {
        query: String,
        workspace_id: Option<String>,
        agent_id: Option<String>,
        cursor: usize,
        limit: usize,
    },
    ThreadRead {
        thread_id: String,
        cursor: Option<usize>,
        limit: usize,
    },
    ThreadLaunch {
        title: Option<String>,
        prompt: String,
        workspace_id: Option<String>,
        host: Option<String>,
        provider: Option<String>,
        model: Option<String>,
        mode: Option<String>,
        effort: Option<String>,
        worktree: bool,
        odd_path: Option<String>,
        open: bool,
        orchestrate: bool,
        watch: Option<bool>,
        wake_policy: Option<String>,
        batch_group: Option<String>,
    },
    ThreadTransfer {
        thread_id: Option<String>,
        host: String,
        target_workspace_id: Option<String>,
        include_dirty: Option<bool>,
        worktree: Option<bool>,
        port_mode: Option<String>,
        kickoff_prompt: Option<String>,
        title: Option<String>,
        watch: Option<bool>,
        wake_policy: Option<String>,
        batch_group: Option<String>,
    },
    ThreadPullBack {
        target: String,
        local_workspace_id: Option<String>,
        include_dirty: Option<bool>,
        create_worktree: Option<bool>,
    },
    ThreadWatch {
        thread_id: String,
        wake_policy: Option<String>,
        batch_group: Option<String>,
        label: Option<String>,
    },
    ThreadUnwatch {
        target: String,
    },
    ThreadWorkspaces,
    ThreadSetWorkspace {
        thread_id: Option<String>,
        workspace_id: String,
    },
    MemoryRead {
        target: String,
        agent_id: Option<String>,
    },
    MemoryAdd {
        text: String,
        target: String,
        agent_id: Option<String>,
    },
    MemorySearch {
        query: String,
        target: String,
        agent_id: Option<String>,
        limit: usize,
    },
    RoutineList {
        agent_id: Option<String>,
    },
    RoutineCreate {
        agent_id: Option<String>,
        name: String,
        prompt: String,
        cadence_seconds: u64,
        workspace_id: Option<String>,
        node_id: Option<String>,
        once: bool,
        deadline_unix_ms: Option<i64>,
        linked_item_id: Option<String>,
        cron_expr: Option<String>,
        event_kind: Option<String>,
        precheck_command: Option<String>,
        precheck_expect: Option<String>,
        routine_mode: Option<String>,
    },
    RoutineToggle {
        agent_id: Option<String>,
        routine_id: String,
        enabled: bool,
    },
    RoutineRun {
        agent_id: Option<String>,
        routine_id: String,
    },
    TeammateList,
    TeammateSend {
        target: String,
        message: String,
        watch: Option<bool>,
    },
    TeammateDelegate {
        target: String,
        task: String,
        wait: bool,
        timeout_ms: Option<u64>,
    },
    BgTaskRun {
        command: String,
        cwd: Option<String>,
        label: Option<String>,
        wake_policy: Option<String>,
        batch_group: Option<String>,
        wait_for: Option<String>,
        wait_ms: Option<u64>,
        timeout_ms: Option<u64>,
        max_chars: Option<usize>,
    },
    BgTaskList {
        scope: Option<String>,
    },
    BgTaskRead {
        task_id: String,
        max_chars: Option<usize>,
        wait_for: Option<String>,
        wait_ms: Option<u64>,
        timeout_ms: Option<u64>,
    },
    BgTaskWrite {
        task_id: String,
        input: String,
        wait_for: Option<String>,
        wait_ms: Option<u64>,
        timeout_ms: Option<u64>,
        max_chars: Option<usize>,
    },
    BgTaskStop {
        task_id: String,
        force: bool,
    },
    BgTaskWatch {
        target: String,
        label: Option<String>,
        wake_policy: Option<String>,
        batch_group: Option<String>,
    },
    BgTaskUnwatch {
        target: String,
    },
    Tool(AgentToolCommand),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentToolCommand {
    TasksList {
        state: Option<String>,
        label: Option<String>,
        project: Option<String>,
        odd_path: Option<String>,
        limit: usize,
    },
    TasksGet {
        id: String,
    },
    TasksCreate {
        title: String,
        description: String,
        state: Option<String>,
        priority: Option<String>,
        labels: Vec<String>,
        project: Option<String>,
        odd_path: Option<String>,
        source_agent: Option<String>,
        source_thread_id: Option<String>,
    },
    TasksUpdate {
        id: String,
        title: Option<String>,
        description: Option<String>,
        state: Option<String>,
        priority: Option<String>,
        labels: Option<Vec<String>>,
        project: Option<String>,
        odd_path: Option<String>,
    },
    TasksMoveState {
        id: String,
        state: String,
    },
    CtxReadCompact {
        path: String,
        mode: String,
    },
    CtxSearch {
        query: String,
        path: Option<String>,
        limit: usize,
    },
    CtxSharePut {
        key: String,
        content: String,
        scope: Option<String>,
        scope_id: Option<String>,
    },
    CtxShareGet {
        key: String,
        scope: Option<String>,
        scope_id: Option<String>,
        full: bool,
    },
    CtxCcrRetrieve {
        hash: String,
        lines: Option<String>,
        search: Option<String>,
    },
    DiffStatus {
        workspace_id: Option<String>,
    },
    DiffFile {
        path: String,
        workspace_id: Option<String>,
        staged: bool,
    },
    Browser {
        payload_json: String,
    },
    Android {
        payload_json: String,
    },
    Show {
        action: String,
        payload_json: String,
    },
    MemorySaveObservation {
        title: Option<String>,
        content: Option<String>,
        obs_type: Option<String>,
        topic_key: Option<String>,
        source_ref: Option<String>,
        pinned: bool,
        project_key: Option<String>,
        session_id: Option<String>,
        agent_id: Option<String>,
    },
    MemorySearchProject {
        query: Option<String>,
        obs_type: Option<String>,
        status: Option<String>,
        include_superseded: bool,
        limit: usize,
        project_key: Option<String>,
    },
    MemoryGetObservation {
        id: i64,
        project_key: Option<String>,
    },
    MemoryProjectContext {
        max_chars: usize,
        project_key: Option<String>,
    },
    MemoryRelate {
        source_id: i64,
        target_id: i64,
        relation: String,
        reason: Option<String>,
        evidence: Option<String>,
        confidence_bits: Option<u64>,
        project_key: Option<String>,
    },
    MemoryPin {
        id: i64,
        pinned: bool,
        project_key: Option<String>,
    },
    MemoryReviewQueue {
        limit: usize,
        project_key: Option<String>,
    },
    MemoryMarkReviewed {
        id: i64,
        project_key: Option<String>,
    },
    MemorySessionSummary {
        session_id: Option<String>,
        title: Option<String>,
        content: String,
        project_key: Option<String>,
        agent_id: Option<String>,
    },
}


pub struct ExecContext<'a> {
    pub id: &'a str,
    pub caller: Caller,
    pub from: &'a str,
    pub now_ms: u64,
    pub config_dir: Option<&'a std::path::Path>,
    pub workspace: Option<&'a std::path::Path>,
    pub mounted: bool,
}
