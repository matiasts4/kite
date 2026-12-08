//! Console CLI companion binary (`SUBSYSTEM:CONSOLE`) for Kite Code.
//! Ensures synchronous terminal execution, clean UTF-8 stdout, and exact exit codes.

#![recursion_limit = "256"]

#[path = "../dispatch/cli_wire.rs"]
mod cli_wire;
pub use kite_cli_core::ctx_cli;
pub use kite_exec as hidden_exec;
#[path = "../dispatch/mcp_proxy_stdio.rs"]
mod mcp_proxy_stdio;
pub use kite_cli_core::sensitive_guard;
pub use kite_cli_core::user_path;

mod persist {
    use std::path::PathBuf;

    pub fn app_data_folder() -> &'static str {
        if cfg!(debug_assertions) {
            "Kite Code Dev"
        } else {
            "Kite Code"
        }
    }

    pub fn roaming_app_dir() -> PathBuf {
        let base = std::env::var("APPDATA")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                std::env::var("USERPROFILE")
                    .or_else(|_| std::env::var("HOME"))
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .map(|home| PathBuf::from(home).join("AppData").join("Roaming"))
                    .unwrap_or_else(|| std::env::temp_dir().join("kite-appdata"))
            });
        base.join(app_data_folder())
    }
}

pub use kite_tickets as tickets;

#[allow(dead_code)]
pub use kite_show as show_canvas;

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
    pub fn get_campaign_review_digest(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn accept_campaign_slice(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
    }
    pub fn reject_campaign_slice(_request: Option<Value>) -> Result<Value, String> {
        Err(UNSUPPORTED.to_string())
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

        pub fn write_agent_memory_topic_at(
            _root: &Path,
            _agent_id: &str,
            _slug: &str,
            _content: &str,
            _expected_revision: Option<&str>,
        ) -> Result<Value, AgentMindError> {
            Err(ERR)
        }

        pub fn list_agent_memory_topics_at(
            _root: &Path,
            _agent_id: &str,
        ) -> Result<Vec<Value>, AgentMindError> {
            Err(ERR)
        }
    }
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
