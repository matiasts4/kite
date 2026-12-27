//! Console CLI companion binary (`SUBSYSTEM:CONSOLE`) for Kite Code.
//! Ensures synchronous terminal execution, clean UTF-8 stdout, and exact exit codes.

#![recursion_limit = "256"]

#[allow(dead_code, unused_imports)]
#[path = "../../../src/dispatch/cli_wire.rs"]
mod cli_wire;
pub use kite_cli_core::audit_telemetry;
pub use kite_cli_core::ctx_cli;
pub use kite_cli_core::harness_cli;
pub use kite_exec as hidden_exec;
#[allow(dead_code, unused_imports)]
#[path = "../../../src/dispatch/mcp_proxy_stdio.rs"]
mod mcp_proxy_stdio;
pub use kite_cli_core::sensitive_guard;
pub use kite_cli_core::user_path;

mod persist {
    use std::path::PathBuf;

    #[allow(dead_code)]
    pub fn app_data_folder() -> &'static str {
        crate::user_path::app_data_folder_name(cfg!(windows), cfg!(debug_assertions))
    }

    pub fn roaming_app_dir() -> PathBuf {
        crate::user_path::kite_app_data_dir(cfg!(debug_assertions))
    }
}

pub use kite_tickets as tickets;

#[allow(dead_code)]
mod host_events {
    pub fn emit_gui_and_remote_event<T: serde::Serialize>(
        _gui_event: &str,
        _remote_event: &str,
        _payload: &T,
    ) -> bool {
        false
    }
}

#[allow(dead_code)]
#[path = "../../../src/quick_notes"]
mod quick_notes {
    pub mod store;
    pub mod mcp;
}

#[allow(dead_code)]
mod show_canvas {
    pub use kite_show::validation;

    pub mod store {
        use std::path::PathBuf;

        pub use kite_show::store::*;

        pub fn default_show_root() -> PathBuf {
            crate::persist::roaming_app_dir().join("show")
        }

        pub fn read_agent_ui_mode() -> kite_show::surface::mode::AgentUiMode {
            kite_show::surface::mode::read_agent_ui_mode_in(&default_show_root())
        }
    }
}

#[allow(dead_code)]
mod agent_items {
    use serde_json::Value;
    use std::path::Path;

    const UNSUPPORTED: &str = "kite_agent_items requires the Kite Code desktop runtime.";

    pub fn list_agent_work_items_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn create_agent_work_item_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn update_agent_work_item_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn answer_agent_work_item_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn list_agent_work_links_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
}

#[allow(dead_code)]
mod agent_suggestions {
    use serde_json::Value;
    use std::path::Path;

    const UNSUPPORTED: &str = "kite_agent_suggest requires the Kite Code desktop runtime.";

    pub fn list_agent_suggestions_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn create_agent_suggestion_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn update_agent_suggestion_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn resolve_agent_suggestion_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn delete_agent_suggestion_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn dismiss_agent_suggestion_at(_root: &Path, _req: &Value) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
}

#[allow(dead_code)]
mod agent_campaigns {
    use serde_json::Value;

    const UNSUPPORTED: &str = "kite_campaign requires the Kite Code desktop runtime.";

    pub fn list_agent_campaigns(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn list_agent_campaigns_sync(request: Option<Value>) -> Result<Value, String> {
        list_agent_campaigns(request)
    }
    pub fn start_agent_campaign(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn pause_agent_campaign(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn resume_agent_campaign(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn approve_campaign_proposal(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn list_campaign_slices(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn list_campaign_slices_sync(request: Option<Value>) -> Result<Value, String> {
        list_campaign_slices(request)
    }
    pub fn get_campaign_review_digest(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn accept_campaign_slice(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn reject_campaign_slice(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn save_agent_campaign(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn draft_campaign_from_roadmap(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn upsert_campaign_focus(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn request_campaign_launch(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn accept_all_ready_campaign_slices(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn remove_campaign_focus(_campaign_id: &str, _focus_id: &str) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
}

#[allow(dead_code)]
mod agents {
    use std::path::{Path, PathBuf};

    pub fn resolve_agent_authorized_roots(
        _agent_id: Option<&str>,
        _fallback_workspace: Option<&Path>,
    ) -> Vec<PathBuf> {
        Vec::new()
    }
}

#[allow(dead_code)]
mod agent_playbooks {
    use std::path::PathBuf;

    pub fn resolve_workspace_dir(_workspace_id: Option<&str>) -> Option<PathBuf> {
        None
    }
}

#[allow(dead_code)]
mod agent_mind {
    use std::path::PathBuf;

    pub fn agents_root() -> PathBuf {
        crate::persist::roaming_app_dir().join("agents")
    }

    pub mod home {
        use serde_json::Value;
        use std::path::Path;

        pub struct AgentMindError {
            pub code: &'static str,
            pub message: &'static str,
        }

        const ERR: AgentMindError = AgentMindError {
            code: "unsupported_in_cli",
            message: "This kite_memory action requires the Kite Code desktop runtime.",
        };

        pub fn forget_memory_fact_at(
            _root: &Path,
            _agent_id: &str,
            _query: &str,
        ) -> Result<Value, AgentMindError> {
            Err(ERR)
        }

        pub struct StagedWriteStub {
            pub id: String,
            pub summary: String,
        }

        pub enum AgentTopicWriteOutcome {
            Committed(Value),
            Staged(StagedWriteStub),
        }

        pub fn write_agent_memory_topic_at(
            _root: &Path,
            _agent_id: &str,
            _slug: &str,
            _content: &str,
            _expected_revision: Option<&str>,
        ) -> Result<Value, AgentMindError> {
            Err(ERR)
        }

        pub fn write_agent_memory_topic_from_agent_at(
            _root: &Path,
            _agent_id: &str,
            _slug: &str,
            _content: &str,
        ) -> Result<AgentTopicWriteOutcome, AgentMindError> {
            Err(ERR)
        }

        pub fn list_agent_memory_topics_at(
            _root: &Path,
            _agent_id: &str,
        ) -> Result<Vec<Value>, AgentMindError> {
            Err(ERR)
        }
    }

    pub mod journal {
        use serde::Serialize;
        use std::path::Path;

        #[derive(Serialize)]
        pub struct AgentJournalEntry {
            pub month: String,
        }

        pub struct JournalError {
            pub message: String,
        }

        pub fn list_agent_journal_entries_at(
            _root: &Path,
            _agent_id: &str,
            _limit: usize,
        ) -> Result<Vec<AgentJournalEntry>, JournalError> {
            Err(JournalError {
                message: "kite_agent_items action='list_journal' requires the Kite Code desktop runtime.".to_string(),
            })
        }
    }

    pub mod skills {
        use serde::Serialize;
        use serde_json::Value;
        use std::path::{Path, PathBuf};

        pub struct SkillError {
            pub code: &'static str,
            pub message: &'static str,
        }

        const ERR: SkillError = SkillError {
            code: "unsupported_in_cli",
            message: "This kite_skill action requires the Kite Code desktop runtime.",
        };

        #[derive(Serialize)]
        pub struct LedgerEntryStub {
            pub entry_id: String,
        }

        #[derive(Serialize)]
        pub struct GuardFindingStub {
            pub code: String,
        }

        #[derive(Serialize)]
        pub struct PendingWriteStub {
            pub id: String,
            pub summary: String,
        }

        #[derive(Serialize)]
        #[serde(tag = "status", rename_all = "camelCase")]
        pub enum SkillWriteOutcome {
            Committed {
                skill_id: String,
                summary: Value,
                entry: LedgerEntryStub,
                warnings: Vec<GuardFindingStub>,
            },
            Staged {
                skill_id: String,
                pending: PendingWriteStub,
                warnings: Vec<GuardFindingStub>,
            },
        }

        pub fn agent_skills_dir(root: &Path, agent_id: &str) -> PathBuf {
            root.join(agent_id).join("skills")
        }

        pub fn list_agent_skills_at(_root: &Path, _agent_id: &str) -> Result<Value, SkillError> {
            Err(ERR)
        }

        pub fn view_skill_at(
            _root: &Path,
            _agent_id: &str,
            _skill_id_or_ref: &str,
            _workspace_roots: &[PathBuf],
            _home: &Path,
        ) -> Result<Value, SkillError> {
            Err(ERR)
        }

        pub fn create_skill_package_at(
            _root: &Path,
            _agent_id: &str,
            _skill_id: &str,
            _source: &str,
            _actor: &str,
            _reason: Option<&str>,
        ) -> Result<SkillWriteOutcome, SkillError> {
            Err(ERR)
        }

        pub fn patch_skill_package_at(
            _root: &Path,
            _agent_id: &str,
            _skill_id: &str,
            _new_source: &str,
            _actor: &str,
            _reason: Option<&str>,
        ) -> Result<SkillWriteOutcome, SkillError> {
            Err(ERR)
        }

        pub fn archive_skill_at(
            _root: &Path,
            _agent_id: &str,
            _skill_id: &str,
            _actor: &str,
            _reason: Option<&str>,
        ) -> Result<Value, SkillError> {
            Err(ERR)
        }

        pub fn rollback_skill_ledger_entry_at(
            _root: &Path,
            _agent_id: &str,
            _entry_id: &str,
            _mode: kite_ctx::RollbackMode,
            _actor: &str,
        ) -> Result<Value, SkillError> {
            Err(ERR)
        }

        pub fn record_thread_skill_viewed(_thread_id: &str, _skill_id: &str) {}
    }
}

#[allow(dead_code)]
mod routines {
    use serde_json::Value;
    use std::path::Path;

    const ERR: &str = "This kite_routine notepad action requires the Kite Code desktop runtime.";

    pub fn routine_notepad_get_at(
        _root: &Path,
        _agent_id: &str,
        _routine_id: &str,
        _key: &str,
    ) -> Result<Value, String> {
        Err(ERR.to_string())
    }

    pub fn routine_notepad_set_at(
        _root: &Path,
        _agent_id: &str,
        _routine_id: &str,
        _key: &str,
        _value: &str,
    ) -> Result<Value, String> {
        Err(ERR.to_string())
    }

    pub fn routine_notepad_delete_at(
        _root: &Path,
        _agent_id: &str,
        _routine_id: &str,
        _key: &str,
    ) -> Result<Value, String> {
        Err(ERR.to_string())
    }

    pub fn routine_notepad_list_at(
        _root: &Path,
        _agent_id: &str,
        _routine_id: &str,
    ) -> Result<Value, String> {
        Err(ERR.to_string())
    }

    pub mod pr_watch {
        use serde::Serialize;
        use std::path::Path;

        const PR_ERR: &str = "kite_routine PR watch actions require the Kite Code desktop runtime.";

        #[derive(Serialize)]
        pub struct PrWatchRecord {
            pub id: String,
        }

        pub fn list_pr_watches_at(_root: &Path, _agent_id: Option<&str>) -> Vec<PrWatchRecord> {
            Vec::new()
        }

        pub fn register_pr_watch_at(
            _root: &Path,
            _agent_id: &str,
            _pr_subject: &str,
            _pr_url: Option<&str>,
            _linked_item_id: Option<&str>,
            _now_unix_ms: i64,
        ) -> Result<PrWatchRecord, String> {
            Err(PR_ERR.to_string())
        }

        pub fn pause_pr_watch_at(
            _root: &Path,
            _agent_id: &str,
            _watch_id: &str,
            _reason: &str,
            _now_unix_ms: i64,
        ) -> Result<PrWatchRecord, String> {
            Err(PR_ERR.to_string())
        }
    }
}

#[allow(dead_code)]
mod remote {
    pub fn schedule_context_mirror_sync_debounced() {}
    pub fn schedule_memory_sync_debounced() {}
}

fn sibling_gui_binary() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let parent = exe.parent()?;
    let name = if cfg!(windows) {
        "kite-code.exe"
    } else {
        "kite-code"
    };
    let candidate = parent.join(name);
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("dispatch") {
        let code = cli_wire::run_cli(&args[2..], None);
        std::process::exit(code);
    }
    if args.get(1).map(String::as_str) == Some("agent") {
        if matches!(
            args.get(2).map(String::as_str),
            Some("install-template" | "campaign")
        ) {
            if let Some(gui) = sibling_gui_binary() {
                match hidden_exec::hidden_command(&gui).args(&args[1..]).status() {
                    Ok(status) => std::process::exit(status.code().unwrap_or(1)),
                    Err(err) => {
                        eprintln!("Failed to run Kite Code ({}): {err}", gui.display());
                        std::process::exit(1);
                    }
                }
            }
            eprintln!("Sibling kite-code binary not found for agent subcommand.");
            std::process::exit(1);
        }
        let code = cli_wire::run_cli(&args[1..], None);
        std::process::exit(code);
    }
    if args.get(1).map(String::as_str) == Some("browser") {
        let mut forwarded = Vec::with_capacity(args.len() + 1);
        forwarded.push("agent".to_string());
        forwarded.push("browser".to_string());
        forwarded.extend(args[2..].iter().cloned());
        let code = cli_wire::run_cli(&forwarded, None);
        std::process::exit(code);
    }
    if args.get(1).map(String::as_str) == Some("android") {
        let mut forwarded = Vec::with_capacity(args.len() + 1);
        forwarded.push("agent".to_string());
        forwarded.push("android".to_string());
        forwarded.extend(args[2..].iter().cloned());
        let code = cli_wire::run_cli(&forwarded, None);
        std::process::exit(code);
    }
    if args.get(1).map(String::as_str) == Some("show") {
        let mut forwarded = Vec::with_capacity(args.len() + 2);
        forwarded.push("agent".to_string());
        forwarded.push("show".to_string());
        if args
            .get(2)
            .map(String::as_str)
            .is_none_or(|s| s.starts_with('-'))
        {
            forwarded.push("upsert".to_string());
        }
        forwarded.extend(args[2..].iter().cloned());
        let code = cli_wire::run_cli(&forwarded, None);
        std::process::exit(code);
    }
    if args.get(1).map(String::as_str) == Some("ctx") {
        let code = ctx_cli::run_ctx_cli_with_roaming_dir(&args[2..], &persist::roaming_app_dir());
        std::process::exit(code);
    }
    if args.get(1).map(String::as_str) == Some("audit") {
        let code = audit_telemetry::cli::run_audit_cli(&args[2..]);
        std::process::exit(code);
    }
    if args.get(1).map(String::as_str) == Some("harness") {
        let code = harness_cli::run_harness_cli(&args[2..]);
        std::process::exit(code);
    }
    if args.get(1).map(String::as_str) == Some("plugin") {
        if let Some(gui) = sibling_gui_binary() {
            match hidden_exec::hidden_command(&gui).args(&args[1..]).output() {
                Ok(out) => {
                    use std::io::Write;
                    let _ = std::io::stdout().write_all(&out.stdout);
                    let _ = std::io::stderr().write_all(&out.stderr);
                    std::process::exit(out.status.code().unwrap_or(1));
                }
                Err(err) => {
                    eprintln!("Failed to run Kite Code plugin CLI ({}): {err}", gui.display());
                    std::process::exit(1);
                }
            }
        }
        eprintln!("Sibling kite-code binary not found for plugin CLI.");
        std::process::exit(1);
    }
    if matches!(
        args.get(1).map(String::as_str),
        Some("mcp" | "mcp-tasks" | "kite-tasks")
    ) {
        tickets::mcp::run_mcp_server(&args[1..]);
        return;
    }
    if args.get(1).map(String::as_str) == Some("mcp-proxy") {
        let code = mcp_proxy_stdio::run_mcp_proxy_cli(&args[2..]);
        std::process::exit(code);
    }

    if let Some(gui) = sibling_gui_binary() {
        // kite-design-ok: intentional desktop GUI launch expires=2028-01-01
        let status = std::process::Command::new(&gui).args(&args[1..]).spawn();
        match status {
            Ok(_) => std::process::exit(0),
            Err(err) => {
                eprintln!("Failed to launch Kite Code ({}): {err}", gui.display());
                std::process::exit(1);
            }
        }
    }

    eprintln!("Usage: kite <dispatch|agent|browser|android|ctx|mcp|mcp-proxy> ...");
    std::process::exit(2);
}
