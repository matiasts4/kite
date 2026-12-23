//! Ephemeral wrapper launcher for `kite ctx wrap -- <host-cli> [args...]`.
//!
//! Starts a loopback `WireProxyHandle`, injects provider base URL overrides
//! without TLS MITM or certificate changes, executes the target command via
//! `crate::hidden_command`, propagates its exit code, and shuts down cleanly.

use std::path::PathBuf;
use std::process::Stdio;

use crate::error::{CtxError, Result};
use crate::ContextEngine;

use super::{start_wire_proxy, WireProxyConfig, WireProxyHandle};

/// Specification for a wrapped host CLI execution.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrapCommandSpec {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    pub proxy_config: WireProxyConfig,
}

/// Environment overrides injected into wrapped host processes (zero TLS MITM).
pub fn build_wrap_env(handle: &WireProxyHandle) -> Vec<(String, String)> {
    vec![
        ("ANTHROPIC_BASE_URL".to_string(), handle.anthropic_base_url()),
        ("OPENAI_BASE_URL".to_string(), handle.openai_base_url()),
        ("GEMINI_API_BASE_URL".to_string(), handle.gemini_base_url()),
        ("KITE_CTX_WIRE_PROXY_URL".to_string(), handle.base_url()),
    ]
}

/// Start an ephemeral loopback proxy, execute `spec.program`, and shut down cleanly.
pub fn run_wrapped_command(spec: &WrapCommandSpec, engine: ContextEngine) -> Result<i32> {
    if spec.program.trim().is_empty() {
        return Err(CtxError::InvalidInput(
            "wrap command program must not be empty".to_string(),
        ));
    }

    let mut handle = start_wire_proxy(spec.proxy_config.clone(), engine)?;
    let env_vars = build_wrap_env(&handle);

    let mut cmd = crate::hidden_command(&spec.program);
    cmd.args(&spec.args)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    if let Some(cwd) = &spec.cwd {
        cmd.current_dir(cwd);
    }
    for (key, value) in env_vars {
        cmd.env(key, value);
    }

    let status_res = cmd.status();
    handle.shutdown();

    let status = status_res?;
    Ok(status.code().unwrap_or(1))
}
