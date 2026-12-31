//! Cross-process Verification Broker bridge for `kite ctx exec`.
//!
//! Routes eligible hermetic verification commands (`cargo check/test/clippy`,
//! `vitest`, `tsc`, `pytest`, `go test`) through the resident `kite-ctxd` daemon
//! so shell-invoked checks share ONE cross-process `SingleflightHub`,
//! `HermeticCheckCache`, `VerificationGovernor`, and warm runner pool across
//! all parallel agent worktrees.

use std::path::Path;
use std::time::Duration;

use serde_json::json;

/// Environment escape hatch disabling daemon broker routing for isolated tests.
pub const ENV_NO_BROKER: &str = "KITE_CTX_NO_BROKER";

const BROKER_RPC_TIMEOUT: Duration = Duration::from_secs(155);

/// Outcome returned when `kite-ctxd` handled a verification command via `broker_run_check`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerExecOutcome {
    pub exit_code: i32,
    pub output: String,
    pub cache_hit: bool,
    pub elapsed_ms: u64,
    pub timed_out: bool,
}

/// Returns `true` when daemon broker routing is explicitly disabled via env.
pub fn is_broker_disabled() -> bool {
    matches!(
        std::env::var(ENV_NO_BROKER)
            .ok()
            .map(|v| v.trim().to_ascii_lowercase())
            .as_deref(),
        Some("1" | "true" | "yes")
    ) || kite_ctx::daemon::lifecycle::is_daemon_disabled()
}

/// Returns `true` when `command_args` represents a read-only verification command
/// eligible for cross-process broker routing.
pub fn is_broker_eligible(cwd: &Path, command_args: &[String]) -> bool {
    if command_args.is_empty() {
        return false;
    }
    let joined = join_shell_args(command_args);
    kite_ctx::hermetic::parse_hermetic_check_target(cwd, &joined).is_some()
}

/// Attempts to route an eligible verification command through `kite-ctxd`.
///
/// Returns `None` when disabled, ineligible, or daemon unavailable (allowing the
/// caller to fall back cleanly to locally governed execution).
pub fn try_run_via_broker(
    cwd: &Path,
    command_args: &[String],
    session: &str,
    agent: &str,
    provider: &str,
    model: &str,
    fresh: bool,
) -> Option<BrokerExecOutcome> {
    if is_broker_disabled() || !is_broker_eligible(cwd, command_args) {
        return None;
    }
    let joined = join_shell_args(command_args);
    let params = json!({
        "command": joined,
        "cwd": cwd.to_string_lossy(),
        "session_id": session,
        "agent": agent,
        "provider": provider,
        "model": model,
        "fresh": fresh,
        "output_mode": "compact",
    });
    let resp = kite_ctx::daemon::client::try_call_default_with_timeout(
        "broker_run_check",
        params,
        true,
        BROKER_RPC_TIMEOUT,
    )?;
    if !resp.ok {
        return None;
    }
    let result = resp.result?;
    let exit_code = result.get("exit_code")?.as_i64()? as i32;
    let output = result
        .get("output")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let cache_hit = result
        .get("cache_hit")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let elapsed_ms = result
        .get("elapsed_ms")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let timed_out = result
        .get("timed_out")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    Some(BrokerExecOutcome {
        exit_code,
        output,
        cache_hit,
        elapsed_ms,
        timed_out,
    })
}

/// Convenience wrapper for `cmd_exec`: routes eligible checks via `kite-ctxd`,
/// prints output to stdout, and returns the exit code when brokered.
pub fn try_exec_and_print(
    cwd: &Path,
    command_args: &[String],
    session: &str,
    agent: &str,
    provider: &str,
    model: &str,
    fresh: bool,
) -> Option<i32> {
    let outcome = try_run_via_broker(cwd, command_args, session, agent, provider, model, fresh)?;
    if !outcome.output.is_empty() {
        println!("{}", outcome.output);
        let _ = std::io::Write::flush(&mut std::io::stdout());
    }
    Some(outcome.exit_code)
}

fn join_shell_args(args: &[String]) -> String {
    args.iter()
        .map(|arg| {
            if arg.is_empty() || arg.chars().any(char::is_whitespace) {
                format!("\"{}\"", arg.replace('"', "\\\""))
            } else {
                arg.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eligibility_matches_hermetic_verification_commands_only() {
        let dir = std::env::temp_dir();
        assert!(is_broker_eligible(
            &dir,
            &["npx".into(), "vitest".into(), "run".into(), "src/a.test.ts".into()]
        ));
        assert!(is_broker_eligible(
            &dir,
            &["cargo".into(), "check".into(), "-p".into(), "kite-ctx".into()]
        ));
        assert!(is_broker_eligible(
            &dir,
            &["npx".into(), "tsc".into(), "--noEmit".into()]
        ));
        assert!(!is_broker_eligible(
            &dir,
            &["git".into(), "status".into()]
        ));
        assert!(!is_broker_eligible(
            &dir,
            &["npm".into(), "install".into()]
        ));
    }

    #[test]
    fn join_shell_args_preserves_quoted_spaces() {
        let joined = join_shell_args(&[
            "npx".into(),
            "vitest".into(),
            "run".into(),
            "src/my file.test.ts".into(),
        ]);
        assert_eq!(joined, "npx vitest run \"src/my file.test.ts\"");
    }
}
