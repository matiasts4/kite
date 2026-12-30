//! Headless server mode (`kite-code --server` / `kite-server`) entrypoint.
//!
//! Boots Kite's persistence, background schedulers, loopback dispatch server, and
//! `kite-remote/v1` HTTP+WS gateway without initializing a Tauri GUI window.

use crate::remote::auth::PairingInfo;

/// Parsed CLI and environment configuration for headless server mode.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HeadlessServerOptions {
    pub port: Option<u16>,
    pub bind_mode: Option<String>,
    pub public_url: Option<String>,
    pub tailscale_mode: Option<String>,
    pub pair: bool,
    pub print_status: bool,
    pub help: bool,
    pub no_automations: bool,
    pub hub: bool,
}

fn parse_port(raw: &str, source: &str) -> Result<u16, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{source} must not be empty."));
    }
    let port = trimmed.parse::<u16>().map_err(|_| {
        format!("{source} must be a valid port between 1 and 65535 (got '{trimmed}').")
    })?;
    if port == 0 {
        return Err(format!("{source} must be between 1 and 65535."));
    }
    Ok(port)
}

fn normalize_bind_mode(raw: &str, source: &str) -> Result<String, String> {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "lan" | "loopback" => Ok(norm),
        _ => Err(format!(
            "{source} must be 'lan' or 'loopback' (got '{raw}')."
        )),
    }
}

fn parse_bool_env(raw: &str, source: &str) -> Result<bool, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" => Ok(true),
        "0" | "false" | "no" => Ok(false),
        _ => Err(format!(
            "{source} must be '1', 'true', 'yes', '0', 'false', or 'no' (got '{raw}')."
        )),
    }
}

fn parse_public_url_arg(raw: &str, allow_clear: bool) -> Result<Option<String>, String> {
    if raw.trim().is_empty() {
        return if allow_clear {
            Ok(Some(String::new()))
        } else {
            Ok(None)
        };
    }
    crate::remote::tailscale::validate_public_url(raw)
}

fn take_flag_value<'a>(
    flag: &str,
    inline: Option<&'a str>,
    args: &'a [String],
    idx: &mut usize,
) -> Result<&'a str, String> {
    if let Some(val) = inline {
        return Ok(val);
    }
    let next = args
        .get(*idx + 1)
        .ok_or_else(|| format!("Missing value for {flag}."))?;
    *idx += 1;
    Ok(next.as_str())
}

/// Parses headless server CLI flags with environment variable fallbacks:
/// `KITE_REMOTE_PORT`, `KITE_REMOTE_BIND`, `KITE_REMOTE_PUBLIC_URL`,
/// and `KITE_REMOTE_TAILSCALE_MODE`.
pub fn parse_headless_server_args(args: &[String]) -> Result<HeadlessServerOptions, String> {
    parse_headless_server_args_with_env(args, |key| std::env::var(key).ok())
}

pub(crate) fn parse_headless_server_args_with_env<F>(
    args: &[String],
    env_get: F,
) -> Result<HeadlessServerOptions, String>
where
    F: Fn(&str) -> Option<String>,
{
    let mut opts = HeadlessServerOptions::default();

    if let Some(raw) = env_get("KITE_REMOTE_PORT").filter(|v| !v.trim().is_empty()) {
        opts.port = Some(parse_port(&raw, "KITE_REMOTE_PORT")?);
    }
    if let Some(raw) = env_get("KITE_REMOTE_BIND").filter(|v| !v.trim().is_empty()) {
        opts.bind_mode = Some(normalize_bind_mode(&raw, "KITE_REMOTE_BIND")?);
    }
    if let Some(raw) = env_get("KITE_REMOTE_PUBLIC_URL").filter(|v| !v.trim().is_empty()) {
        opts.public_url = parse_public_url_arg(&raw, false)?;
    }
    if let Some(raw) = env_get("KITE_REMOTE_TAILSCALE_MODE").filter(|v| !v.trim().is_empty()) {
        opts.tailscale_mode = Some(crate::remote::tailscale::normalize_tailscale_mode(&raw)?);
    }
    if let Some(raw) = env_get("KITE_DISABLE_AUTOMATIONS").filter(|v| !v.trim().is_empty()) {
        opts.no_automations = parse_bool_env(&raw, "KITE_DISABLE_AUTOMATIONS")?;
    }
    if let Some(raw) = env_get("KITE_HUB_MODE").filter(|v| !v.trim().is_empty()) {
        opts.hub = parse_bool_env(&raw, "KITE_HUB_MODE")?;
    }

    let mut idx = 0usize;
    while idx < args.len() {
        let arg = args[idx].as_str();
        if matches!(arg, "-h" | "--help") {
            opts.help = true;
            return Ok(opts);
        }
        if arg == "--pair" {
            opts.pair = true;
            idx += 1;
            continue;
        }
        if arg == "--print-status" {
            opts.print_status = true;
            idx += 1;
            continue;
        }
        if arg == "--no-automations" || arg == "--disable-automations" {
            opts.no_automations = true;
            idx += 1;
            continue;
        }
        if arg == "--hub" {
            opts.hub = true;
            idx += 1;
            continue;
        }

        if arg == "--port" || arg == "-p" {
            let val = take_flag_value(arg, None, args, &mut idx)?;
            opts.port = Some(parse_port(val, "--port")?);
            idx += 1;
            continue;
        }
        if let Some(val) = arg.strip_prefix("--port=") {
            opts.port = Some(parse_port(val, "--port")?);
            idx += 1;
            continue;
        }

        if arg == "--bind" {
            let val = take_flag_value(arg, None, args, &mut idx)?;
            opts.bind_mode = Some(normalize_bind_mode(val, "--bind")?);
            idx += 1;
            continue;
        }
        if let Some(val) = arg.strip_prefix("--bind=") {
            opts.bind_mode = Some(normalize_bind_mode(val, "--bind")?);
            idx += 1;
            continue;
        }

        if arg == "--public-url" {
            let val = take_flag_value(arg, None, args, &mut idx)?;
            opts.public_url = parse_public_url_arg(val, true)?;
            idx += 1;
            continue;
        }
        if let Some(val) = arg.strip_prefix("--public-url=") {
            opts.public_url = parse_public_url_arg(val, true)?;
            idx += 1;
            continue;
        }

        if arg == "--tailscale" {
            let val = take_flag_value(arg, None, args, &mut idx)?;
            opts.tailscale_mode = Some(crate::remote::tailscale::normalize_tailscale_mode(val)?);
            idx += 1;
            continue;
        }
        if let Some(val) = arg.strip_prefix("--tailscale=") {
            opts.tailscale_mode = Some(crate::remote::tailscale::normalize_tailscale_mode(val)?);
            idx += 1;
            continue;
        }

        return Err(format!(
            "Unknown option '{arg}'. Run with --help for usage."
        ));
    }

    Ok(opts)
}

fn print_usage() {
    println!(
        "\
kite-server — Headless Kite remote daemon (protocol: kite-remote/v1)

USAGE:
  kite-code --server [OPTIONS]

OPTIONS:
  -p, --port <1-65535>               Listen port (env: KITE_REMOTE_PORT, default: 17420)
      --bind <lan|loopback>          Bind mode (env: KITE_REMOTE_BIND, default: lan)
      --public-url <url>             Public origin URL (env: KITE_REMOTE_PUBLIC_URL)
      --tailscale <off|serve|funnel> Tailscale mode (env: KITE_REMOTE_TAILSCALE_MODE)
      --pair                         Mint and print a one-time pairing session on startup
      --print-status                 Print remote gateway status JSON and exit
      --no-automations               Disable background routines and campaigns (env: KITE_DISABLE_AUTOMATIONS)
      --hub                          Promote this server to always-on Hub role (env: KITE_HUB_MODE)
  -h, --help                         Show this help message"
    );
}

fn print_pairing_banner(info: &PairingInfo) {
    let primary_url = info
        .candidate_urls
        .first()
        .cloned()
        .unwrap_or_else(|| format!("http://{}:{}", info.host, info.port));
    println!("=== Kite Remote Pairing Session ===");
    println!("Host:         {}", info.host_name);
    println!("URL:          {}", primary_url);
    if !info.candidate_urls.is_empty() {
        println!("All URLs:     {}", info.candidate_urls.join(", "));
    }
    println!("Pairing URI:  {}", info.uri);
    println!("6-digit Code: {}", info.code);
    println!("Secret:       {}", info.secret);
    println!("Expires TTL:  {}s", info.ttl_secs);
    println!("===================================");
}

async fn wait_for_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut sigterm = match signal(SignalKind::terminate()) {
            Ok(s) => Some(s),
            Err(err) => {
                crate::logger::log_trace(&format!(
                    "kite-server failed registering SIGTERM handler: {err}"
                ));
                None
            }
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = async {
                if let Some(ref mut s) = sigterm {
                    s.recv().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

fn shutdown_headless_subsystems() {
    crate::browser_cdp::shutdown_managed_headless_chromium();
    crate::blood_browser::shutdown_blood_browser_runtime();
    crate::remote::shutdown_remote_gateway();
    crate::dispatch_wire::shutdown();
    crate::plugin_runtime::shutdown_plugin_runtime();
}

/// Runs Kite in headless server mode without a GUI window, returning the process exit code.
pub fn run_headless_server_main(args: &[String]) -> i32 {
    let opts = match parse_headless_server_args(args) {
        Ok(opts) => opts,
        Err(err) => {
            eprintln!("kite-server error: {err}");
            return 2;
        }
    };
    if opts.help {
        print_usage();
        return 0;
    }

    let rt = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(err) => {
            eprintln!("kite-server failed building Tokio runtime: {err}");
            return 1;
        }
    };

    // Share this multi-threaded Tokio runtime with subsystems calling `tauri::async_runtime`.
    tauri::async_runtime::set(rt.handle().clone());

    if opts.print_status {
        let exit_code = rt.block_on(async {
            let status = crate::remote::remote_gateway_status().await;
            match serde_json::to_string_pretty(&status) {
                Ok(json) => {
                    println!("{json}");
                    0
                }
                Err(err) => {
                    eprintln!("kite-server failed serializing status: {err}");
                    1
                }
            }
        });
        return exit_code;
    }

    let data_dir = crate::persist::roaming_app_dir();
    if let Err(err) = std::fs::create_dir_all(&data_dir) {
        eprintln!(
            "kite-server failed creating app data directory {}: {err}",
            data_dir.display()
        );
        return 1;
    }

    crate::persist::initial_state();
    if let Err(err) = crate::agents::ensure_argos_primary_agent() {
        eprintln!("kite-server warning: failed ensuring primary Argos agent: {err}");
    }
    crate::chat::session::global_process_governor()
        .set_heavy_limit(crate::native_agent::load_runtime_resource_settings().max_heavy_processes);
    crate::chat::persistent::start_idle_reaper();
    crate::background_tasks::reconcile_on_startup();
    crate::agent_campaigns::reconcile_interrupted_campaigns();
    crate::remote::set_automations_disabled(opts.no_automations);
    if opts.no_automations {
        println!("kite-server: background automations disabled (--no-automations)");
    } else {
        crate::routines::start_routine_scheduler();
    }
    if opts.hub {
        match crate::remote::hub::global_hub_store().promote(
            std::env::consts::OS,
            None,
            crate::remote::auth::now_unix_ms(),
        ) {
            Ok(_) => println!("kite-server: promoted to always-on Hub role (--hub)"),
            Err(err) => eprintln!("kite-server warning: cannot enable Hub mode: {}", err.message),
        }
    }
    crate::dispatch_wire::start_background();
    crate::plugin_runtime::init_plugin_runtime_background();

    rt.block_on(async move {
        let status = match crate::remote::remote_gateway_configure(
            Some(true),
            opts.port,
            opts.bind_mode.clone(),
            None,
            opts.public_url.clone(),
            opts.tailscale_mode.clone(),
        )
        .await
        {
            Ok(status) => status,
            Err(err) => {
                eprintln!("kite-server failed starting remote gateway: {err}");
                shutdown_headless_subsystems();
                return 1;
            }
        };

        if !status.running {
            let detail = status
                .last_error
                .as_deref()
                .unwrap_or("remote gateway did not enter running state");
            eprintln!("kite-server failed starting remote gateway: {detail}");
            shutdown_headless_subsystems();
            return 1;
        }

        if opts.pair || status.device_count == 0 {
            match crate::remote::remote_gateway_create_pairing().await {
                Ok(pairing) => print_pairing_banner(&pairing),
                Err(err) => {
                    eprintln!("kite-server warning: failed creating pairing session: {err}");
                }
            }
        }

        let bind_host = if status.bind_mode == "loopback" {
            "127.0.0.1"
        } else {
            "0.0.0.0"
        };
        println!(
            "kite-server ready on {}:{} (protocol: {})",
            bind_host, status.port, status.protocol
        );
        if !status.candidate_urls.is_empty() {
            println!("kite-server urls: {}", status.candidate_urls.join(", "));
        }

        wait_for_shutdown_signal().await;
        println!("kite-server shutting down...");
        shutdown_headless_subsystems();
        0
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn vec_args(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    fn no_env(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn parses_cli_flags_and_equals_syntax() {
        let args = vec_args(&[
            "--port",
            "18420",
            "--bind=LOOPBACK",
            "--public-url",
            "https://vps.example.ts.net/",
            "--tailscale=serve",
            "--pair",
            "--print-status",
        ]);
        let opts = parse_headless_server_args_with_env(&args, no_env).expect("valid args");
        assert_eq!(opts.port, Some(18420));
        assert_eq!(opts.bind_mode.as_deref(), Some("loopback"));
        assert_eq!(
            opts.public_url.as_deref(),
            Some("https://vps.example.ts.net")
        );
        assert_eq!(opts.tailscale_mode.as_deref(), Some("serve"));
        assert!(opts.pair);
        assert!(opts.print_status);
        assert!(!opts.help);
    }

    #[test]
    fn env_vars_provide_defaults_and_cli_flags_override() {
        let mut env = HashMap::new();
        env.insert("KITE_REMOTE_PORT", "19001");
        env.insert("KITE_REMOTE_BIND", "lan");
        env.insert("KITE_REMOTE_PUBLIC_URL", "https://env.example.com");
        env.insert("KITE_REMOTE_TAILSCALE_MODE", "funnel");

        let env_lookup = |k: &str| env.get(k).map(|v| (*v).to_string());

        let from_env = parse_headless_server_args_with_env(&[], env_lookup).expect("env args");
        assert_eq!(from_env.port, Some(19001));
        assert_eq!(from_env.bind_mode.as_deref(), Some("lan"));
        assert_eq!(
            from_env.public_url.as_deref(),
            Some("https://env.example.com")
        );
        assert_eq!(from_env.tailscale_mode.as_deref(), Some("funnel"));

        let args = vec_args(&["-p", "17500", "--bind", "loopback", "--tailscale", "off"]);
        let overridden =
            parse_headless_server_args_with_env(&args, env_lookup).expect("override args");
        assert_eq!(overridden.port, Some(17500));
        assert_eq!(overridden.bind_mode.as_deref(), Some("loopback"));
        assert_eq!(
            overridden.public_url.as_deref(),
            Some("https://env.example.com")
        );
        assert_eq!(overridden.tailscale_mode.as_deref(), Some("off"));
    }

    #[test]
    fn rejects_invalid_port_and_bind_mode() {
        let zero_port = parse_headless_server_args_with_env(&vec_args(&["--port", "0"]), no_env);
        assert!(zero_port.is_err());

        let non_numeric = parse_headless_server_args_with_env(&vec_args(&["--port=abc"]), no_env);
        assert!(non_numeric.is_err());

        let bad_env_port = parse_headless_server_args_with_env(&[], |k| {
            (k == "KITE_REMOTE_PORT").then(|| "70000".to_string())
        });
        assert!(bad_env_port.is_err());

        let bad_bind =
            parse_headless_server_args_with_env(&vec_args(&["--bind", "public"]), no_env);
        assert!(bad_bind.is_err());

        let bad_ts =
            parse_headless_server_args_with_env(&vec_args(&["--tailscale", "relay"]), no_env);
        assert!(bad_ts.is_err());

        let bad_url = parse_headless_server_args_with_env(
            &vec_args(&["--public-url", "ftp://bad.example.com"]),
            no_env,
        );
        assert!(bad_url.is_err());

        let unknown = parse_headless_server_args_with_env(&vec_args(&["--bogus"]), no_env);
        assert!(unknown.is_err());
    }

    #[test]
    fn help_flag_sets_help_and_exits_cleanly() {
        let opts = parse_headless_server_args_with_env(&vec_args(&["--help"]), no_env)
            .expect("help parses");
        assert!(opts.help);
    }

    #[test]
    fn parses_no_automations_flags_and_env() {
        let default_opts = parse_headless_server_args_with_env(&[], no_env).expect("default");
        assert!(!default_opts.no_automations);

        let flag1 =
            parse_headless_server_args_with_env(&vec_args(&["--no-automations"]), no_env)
                .expect("--no-automations");
        assert!(flag1.no_automations);

        let flag2 =
            parse_headless_server_args_with_env(&vec_args(&["--disable-automations"]), no_env)
                .expect("--disable-automations");
        assert!(flag2.no_automations);

        let env_true = parse_headless_server_args_with_env(&[], |k| {
            (k == "KITE_DISABLE_AUTOMATIONS").then(|| "1".to_string())
        })
        .expect("env=1");
        assert!(env_true.no_automations);

        let env_false = parse_headless_server_args_with_env(&[], |k| {
            (k == "KITE_DISABLE_AUTOMATIONS").then(|| "false".to_string())
        })
        .expect("env=false");
        assert!(!env_false.no_automations);
    }

    #[test]
    fn parses_hub_flag_and_env() {
        let default_opts = parse_headless_server_args_with_env(&[], no_env).expect("default");
        assert!(!default_opts.hub);

        let cli_flag =
            parse_headless_server_args_with_env(&vec_args(&["--hub"]), no_env).expect("--hub");
        assert!(cli_flag.hub);

        let env_true = parse_headless_server_args_with_env(&[], |k| {
            (k == "KITE_HUB_MODE").then(|| "1".to_string())
        })
        .expect("env=1");
        assert!(env_true.hub);

        let env_false = parse_headless_server_args_with_env(&[], |k| {
            (k == "KITE_HUB_MODE").then(|| "false".to_string())
        })
        .expect("env=false");
        assert!(!env_false.hub);
    }
}
