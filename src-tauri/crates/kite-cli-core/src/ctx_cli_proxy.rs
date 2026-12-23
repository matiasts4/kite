//! CLI handlers for `kite ctx proxy` and `kite ctx wrap`.

use std::time::Duration;

use kite_ctx::wire_proxy::{run_wrapped_command, start_wire_proxy, WireProxyConfig, WrapCommandSpec};
use kite_ctx::ContextEngine;
use serde_json::json;

const PROXY_USAGE: &str = "\
Usage: kite ctx proxy [--port <n>] [--bind <127.0.0.1>] [--anthropic-upstream <url>] \
[--openai-upstream <url>] [--gemini-upstream <url>] [--swarm <id>] [--session <id>] \
[--allow-loopback-upstreams] [--print-env] [--json] [--check-only|--once] [--help]";

const WRAP_USAGE: &str = "\
Usage: kite ctx wrap [--swarm <id>] [--session <id>] [--port <n>] [--bind <127.0.0.1>] \
[--anthropic-upstream <url>] [--openai-upstream <url>] [--gemini-upstream <url>] \
[--allow-loopback-upstreams] [--help] -- <program> [args...]";

#[derive(Debug, Default, PartialEq, Eq)]
struct ProxyArgs {
    config: WireProxyConfig,
    print_env: bool,
    as_json: bool,
    check_only: bool,
    show_help: bool,
}

#[derive(Debug, PartialEq, Eq)]
struct WrapArgs {
    spec: WrapCommandSpec,
    show_help: bool,
}

/// Route `proxy` and `wrap` subcommands for `kite ctx` and standalone `kite-ctx`.
pub fn run_proxy_cli(sub: &str, args: &[String]) -> i32 {
    match sub {
        "proxy" => cmd_proxy(args),
        "wrap" => cmd_wrap(args),
        other => {
            eprintln!("Unknown proxy CLI subcommand: {other}");
            2
        }
    }
}

fn take_value(flag: &str, args: &[String], idx: &mut usize) -> Result<String, String> {
    *idx += 1;
    args.get(*idx).cloned().ok_or_else(|| format!("{flag} requires a value"))
}

fn parse_common_flag(
    flag: &str,
    args: &[String],
    idx: &mut usize,
    cfg: &mut WireProxyConfig,
) -> Result<bool, String> {
    match flag {
        "--port" => {
            let val = take_value(flag, args, idx)?;
            cfg.port = val.parse::<u16>().map_err(|_| format!("Invalid --port value: {val}"))?;
        }
        "--bind" => cfg.bind_host = take_value(flag, args, idx)?,
        "--anthropic-upstream" => cfg.anthropic_upstream = take_value(flag, args, idx)?,
        "--openai-upstream" => cfg.openai_upstream = take_value(flag, args, idx)?,
        "--gemini-upstream" => cfg.gemini_upstream = take_value(flag, args, idx)?,
        "--swarm" => cfg.swarm_id = Some(take_value(flag, args, idx)?),
        "--session" => cfg.session_id = Some(take_value(flag, args, idx)?),
        "--allow-loopback-upstreams" => cfg.allow_loopback_upstreams = true,
        _ => return Ok(false),
    }
    Ok(true)
}

fn parse_proxy_args(args: &[String]) -> Result<ProxyArgs, String> {
    let mut parsed = ProxyArgs { config: WireProxyConfig::default(), ..Default::default() };
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        match arg {
            "-h" | "--help" | "help" => {
                parsed.show_help = true;
                return Ok(parsed);
            }
            "--print-env" => parsed.print_env = true,
            "--json" => parsed.as_json = true,
            "--check-only" | "--once" => parsed.check_only = true,
            _ if parse_common_flag(arg, args, &mut i, &mut parsed.config)? => {}
            other => return Err(format!("Unknown option for `kite ctx proxy`: {other}")),
        }
        i += 1;
    }
    Ok(parsed)
}

fn parse_wrap_args(args: &[String]) -> Result<WrapArgs, String> {
    let mut cfg = WireProxyConfig::default();
    let mut i = 0;
    let mut cmd_start = None;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--" {
            cmd_start = Some(i + 1);
            break;
        }
        if matches!(arg, "-h" | "--help" | "help") {
            return Ok(WrapArgs {
                spec: WrapCommandSpec {
                    program: String::new(),
                    args: Vec::new(),
                    cwd: None,
                    proxy_config: cfg,
                },
                show_help: true,
            });
        }
        if parse_common_flag(arg, args, &mut i, &mut cfg)? {
            i += 1;
            continue;
        }
        if arg.starts_with('-') {
            return Err(format!("Unknown option for `kite ctx wrap`: {arg}"));
        }
        cmd_start = Some(i);
        break;
    }
    let start = cmd_start
        .ok_or_else(|| "Missing command to wrap. Pass `-- <program> [args...]`.".to_string())?;
    let program = args
        .get(start)
        .cloned()
        .ok_or_else(|| "Missing command to wrap after `--`.".to_string())?;
    Ok(WrapArgs {
        spec: WrapCommandSpec { program, args: args[start + 1..].to_vec(), cwd: None, proxy_config: cfg },
        show_help: false,
    })
}

fn cmd_proxy(args: &[String]) -> i32 {
    let parsed = match parse_proxy_args(args) {
        Ok(p) => p,
        Err(err) => {
            eprintln!("{err}\n{PROXY_USAGE}");
            return 2;
        }
    };
    if parsed.show_help {
        println!("{PROXY_USAGE}");
        return 0;
    }
    if let Err(err) = parsed.config.validate() {
        eprintln!("Invalid proxy config: {err}");
        return 2;
    }
    let engine = match ContextEngine::open_default() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("failed to open context store: {err}");
            return 1;
        }
    };
    let mut handle = match start_wire_proxy(parsed.config, engine) {
        Ok(h) => h,
        Err(err) => {
            eprintln!("failed to start wire proxy: {err}");
            return 1;
        }
    };

    let (addr, anthropic, openai, gemini) = (
        handle.bind_addr(),
        handle.anthropic_base_url(),
        handle.openai_base_url(),
        handle.gemini_base_url(),
    );
    if parsed.as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({
                "ok": true,
                "bind_addr": addr.to_string(),
                "base_url": handle.base_url(),
                "ANTHROPIC_BASE_URL": anthropic,
                "OPENAI_BASE_URL": openai,
                "GEMINI_API_BASE_URL": gemini,
                "check_only": parsed.check_only,
            }))
            .unwrap_or_default()
        );
    } else if parsed.print_env {
        println!("ANTHROPIC_BASE_URL={anthropic}\nOPENAI_BASE_URL={openai}\nGEMINI_API_BASE_URL={gemini}");
    } else {
        println!(
            "kite-ctx wire proxy listening on http://{addr}\nANTHROPIC_BASE_URL={anthropic}\nOPENAI_BASE_URL={openai}\nGEMINI_API_BASE_URL={gemini}"
        );
    }

    if parsed.check_only {
        handle.shutdown();
        return 0;
    }
    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}

fn cmd_wrap(args: &[String]) -> i32 {
    let parsed = match parse_wrap_args(args) {
        Ok(p) => p,
        Err(err) => {
            eprintln!("{err}\n{WRAP_USAGE}");
            return 2;
        }
    };
    if parsed.show_help {
        println!("{WRAP_USAGE}");
        return 0;
    }
    if let Err(err) = parsed.spec.proxy_config.validate() {
        eprintln!("Invalid proxy config: {err}");
        return 2;
    }
    let engine = match ContextEngine::open_default() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("failed to open context store: {err}");
            return 1;
        }
    };
    match run_wrapped_command(&parsed.spec, engine) {
        Ok(code) => code,
        Err(err) => {
            eprintln!("kite ctx wrap failed: {err}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(items: &[&str]) -> Vec<String> {
        items.iter().map(|v| (*v).to_string()).collect()
    }

    #[test]
    fn help_returns_zero_for_proxy_and_wrap() {
        assert_eq!(run_proxy_cli("proxy", &s(&["--help"])), 0);
        assert_eq!(run_proxy_cli("wrap", &s(&["--help"])), 0);
    }

    #[test]
    fn rejects_non_loopback_bind_with_exit_2() {
        assert_eq!(run_proxy_cli("proxy", &s(&["--bind", "0.0.0.0"])), 2);
        assert_eq!(run_proxy_cli("wrap", &s(&["--bind", "0.0.0.0", "--", "echo", "hi"])), 2);
    }

    #[test]
    fn missing_command_in_wrap_returns_exit_2() {
        assert_eq!(run_proxy_cli("wrap", &s(&[])), 2);
        assert_eq!(run_proxy_cli("wrap", &s(&["--"])), 2);
        assert_eq!(run_proxy_cli("wrap", &s(&["--swarm", "sw-1"])), 2);
    }

    #[test]
    fn parses_proxy_flags() {
        let p = parse_proxy_args(&s(&[
            "--port", "8787", "--bind", "127.0.0.1", "--swarm", "sw-1", "--session", "ses-1",
            "--allow-loopback-upstreams", "--print-env", "--json", "--once",
        ]))
        .unwrap();
        assert_eq!(p.config.port, 8787);
        assert_eq!(p.config.bind_host, "127.0.0.1");
        assert_eq!(p.config.swarm_id.as_deref(), Some("sw-1"));
        assert_eq!(p.config.session_id.as_deref(), Some("ses-1"));
        assert!(p.config.allow_loopback_upstreams);
        assert!(p.print_env && p.as_json && p.check_only);
    }

    #[test]
    fn parses_wrap_with_and_without_separator() {
        let with_sep = parse_wrap_args(&s(&["--port", "0", "--", "claude", "--help"])).unwrap();
        assert_eq!(with_sep.spec.program, "claude");
        assert_eq!(with_sep.spec.args, s(&["--help"]));
        assert_eq!(with_sep.spec.proxy_config.port, 0);

        let without_sep = parse_wrap_args(&s(&["codex", "exec", "status"])).unwrap();
        assert_eq!(without_sep.spec.program, "codex");
        assert_eq!(without_sep.spec.args, s(&["exec", "status"]));
    }
}
