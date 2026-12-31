// Kite Code — Tauri 2 native backend
// Product: Kite Code (dev.kite.code)

#![windows_subsystem = "windows"]
#![recursion_limit = "256"]

use std::sync::OnceLock;

static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();

pub fn get_app_handle() -> Option<&'static tauri::AppHandle> {
    APP_HANDLE.get()
}

pub mod logger;
pub use kite_exec as hidden_exec;
pub mod persist;
pub mod app_lifecycle;
pub mod window;
pub mod session; pub mod session_context_stats;
pub mod session_resolver;
pub mod terminal;
pub use kite_vt as vt_engine;
pub mod agents;
pub mod agent_campaigns;
pub mod agent_groups;
pub mod agent_items;
pub mod agent_mind;
pub mod agent_playbooks;
pub mod agent_reconcile;
pub mod agent_suggestions;
pub mod agent_templates;
pub mod autonomy;
pub mod autonomy_guard;
pub mod estop;
pub mod workspaces;
pub mod workspace_backend;
pub mod chat;
pub mod chat_attachments;
pub mod chat_commands;
pub use kite_browser_core::android_policy;
pub mod android_qa; pub mod mobile_emulator;
pub mod browser; pub mod blood_browser; pub mod browser_approval_hub; pub mod browser_chrome_attach; pub mod browser_discard; pub mod browser_network_filter; pub mod browser_profiles;
pub use kite_browser_core::policy as browser_policy;
pub use kite_browser_core::discovery as browser_discovery;
pub use kite_browser_core::cdp_dom as browser_cdp_dom;
pub mod browser_cdp;
pub mod html_preview_server;
pub mod files;
pub mod routines;
pub mod routines_safety;
pub use kite_cli_core::sensitive_guard;
pub mod notifications;
pub mod dictation;
pub mod local_tasks;
pub mod local_autopilot;
pub mod git;
pub mod git_passive_pool;
pub mod misc;
pub mod usage_ledger;
pub mod tickets;
pub mod quota;
pub mod providers;
pub mod updater;
pub mod local_feed;
pub mod account_switcher;
pub mod handoff;
pub mod system_metrics;
pub mod context_monitor;
#[cfg(test)]
pub mod headroom_monitor;
pub mod acp;
pub mod odd_tasks;
pub mod roadmap;
pub mod show_canvas;
pub mod operator_runtime;
pub mod audio_ducking;
pub mod agent_inbox;
pub mod credentials;
pub mod connections;
pub mod plugins;
pub mod plugin_runtime;
pub mod template_catalog;
pub mod agent_maintenance;
pub mod dispatch;
pub mod dispatch_wire;
pub mod background_tasks;
pub mod subagent_settings;
pub use kite_cli_core::core_wire;
pub mod core_daemon;
pub mod ctx_bridge;
pub use kite_cli_core::user_path;
pub mod voice_audio;
pub mod voice_realtime;
pub mod remote;
pub mod native_agent;
pub mod workspace_mods_ipc; pub mod git_workbench_ipc; pub mod db_explorer_ipc; pub mod services_hub_ipc; pub mod notifications_focus; pub mod android_grpc_stream;
pub mod host_events;
pub mod headless_server;
pub mod mandates;
pub mod argos_brief;
pub mod quick_notes;

use logger::{log_fatal, log_trace};
use tauri::Manager;
use crate::{acp::*, agent_maintenance::*, odd_tasks::*, show_canvas::commands::*, operator_runtime::*};
use crate::{audio_ducking::*, agent_inbox::*, connections::*, credentials::*, mobile_emulator::commands::*};

use account_switcher::*;
use agent_campaigns::*;
use agent_groups::*;
use agent_items::*;
use agent_suggestions::*;
use agent_templates::*;
use agents::*;
use agent_mind::*;
use browser::*;
use browser_cdp::{browser_capture_visual_sight, browser_find_in_page, get_browser_diagnostics};
use chat::*;
use chat_commands::*;
use chat_commands::rewind_thread_transcript;
use dictation::*;
use handoff::*;
use files::*;
use git::*;
use misc::*;
use notifications::*;
use quota::*;
use routines::*;
use session::*;
use system_metrics::*;
use android_qa::{get_android_qa_state, resume_android_qa, takeover_android_qa};
use context_monitor::{
    fetch_context_monitor, get_android_cost_metrics, get_browser_cost_metrics,
    get_ctx_economy_config, refresh_context_monitor, reset_context_monitor, save_model_pricing,
    set_ctx_economy_config,
};
use terminal::*;
use account_switcher::{close_residual_provider_processes, inspect_provider_sessions};
use tickets::*;
use updater::*;
use window::*;
use workspaces::*;
use core_daemon::*;
use usage_ledger::quota_consumption_report;

#[cfg(windows)]
fn register_windows_shutdown_handler() {
    #[link(name = "kernel32")]
    extern "system" {
        fn SetConsoleCtrlHandler(
            handler_routine: Option<unsafe extern "system" fn(u32) -> i32>,
            add: i32,
        ) -> i32;
    }

    unsafe extern "system" fn ctrl_handler(ctrl_type: u32) -> i32 {
        if ctrl_type == 2 || ctrl_type == 5 || ctrl_type == 6 {
            crate::plugin_runtime::shutdown_plugin_runtime(); crate::mobile_emulator::shutdown_all_mobile_emulators();
            crate::terminal::snapshot_and_shutdown_all_terminals("windows_ctrl_shutdown");
            crate::app_lifecycle::crash_and_launch::clear_running_sentinel();
            crate::dispatch_wire::shutdown();
            crate::chat::title_gen::shutdown_warm_title_worker();
            if let Ok(mut manager) = crate::chat::runtime::session_manager().lock() {
                manager.stop_all();
            }
        }
        0
    }

    unsafe {
        let _ = SetConsoleCtrlHandler(Some(ctrl_handler), 1);
    }
}

/// Keeps a visible Kite window painting when a game or another app sits beside it.
///
/// Chromium's native occlusion check treats that arrangement as a covered window
/// and drops `requestAnimationFrame` to about one frame per second. Timer and
/// renderer backgrounding remain enabled so a minimized window can throttle idle work.
#[cfg(windows)]
fn install_webview_runtime_flags() {
    let mut args = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
    for flag in [
        "--disable-backgrounding-occluded-windows",
        "--disable-features=CalculateNativeWinOcclusion",
    ] {
        if args.contains(flag) {
            continue;
        }
        if !args.is_empty() && !args.ends_with(' ') {
            args.push(' ');
        }
        args.push_str(flag);
    }
    std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", args);
}

/// Windows puts a background process into Efficiency Mode while a game is in front.
/// That throttles the PTY reader in this process, and a streaming agent blocks on write.
#[cfg(windows)]
fn opt_out_of_efficiency_mode() {
    use windows::Win32::System::Threading::{
        GetCurrentProcess, ProcessPowerThrottling, SetProcessInformation,
        PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        PROCESS_POWER_THROTTLING_STATE,
    };

    unsafe {
        let mut state = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            StateMask: 0,
        };
        let _ = SetProcessInformation(
            GetCurrentProcess(),
            ProcessPowerThrottling,
            &mut state as *mut _ as *mut core::ffi::c_void,
            std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
        );
    }
}

/// Dev WebView loads http://127.0.0.1:1420. If Vite is still coming up, Edge
/// paints ERR_CONNECTION_REFUSED and never retries. Reload once the port opens.
#[cfg(debug_assertions)]
fn reload_main_when_vite_is_up(handle: tauri::AppHandle) {
    std::thread::spawn(move || {
        use std::net::TcpStream;
        use std::time::Duration;
        let addr = match "127.0.0.1:1420".parse() {
            Ok(addr) => addr,
            Err(_) => return,
        };
        for _ in 0..60 {
            std::thread::sleep(Duration::from_millis(500));
            if TcpStream::connect_timeout(&addr, Duration::from_millis(400)).is_err() {
                continue;
            }
            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.eval(
                    r#"(function () {
  var t = (document.body && document.body.innerText) || '';
  if (
    t.indexOf('ERR_CONNECTION_REFUSED') !== -1 ||
    t.indexOf('rechazó la conexión') !== -1 ||
    t.indexOf("This site can't be reached") !== -1
  ) {
    location.reload();
  }
})()"#,
                );
            }
            break;
        }
    });
}

fn run_install_agent_template_cli(args: &[String]) -> i32 {
    let mut template_id: Option<String> = None;
    let mut workspace: Option<String> = None;
    let mut places: Vec<String> = Vec::new();
    let mut out_path: Option<String> = None;
    let mut i = 0usize;
    while i < args.len() {
        let arg = args[i].as_str();
        if (arg == "--workspace" || arg == "-w") && i + 1 < args.len() {
            workspace = Some(args[i + 1].clone());
            i += 2;
            continue;
        }
        if (arg == "--place" || arg == "-p") && i + 1 < args.len() {
            places.push(args[i + 1].clone());
            i += 2;
            continue;
        }
        if (arg == "--out" || arg == "-o") && i + 1 < args.len() {
            out_path = Some(args[i + 1].clone());
            i += 2;
            continue;
        }
        if !arg.starts_with('-') && template_id.is_none() {
            template_id = Some(arg.to_string());
        }
        i += 1;
    }
    let Some(tpl_id) = template_id.filter(|s| !s.trim().is_empty()) else {
        eprintln!("Usage: kite agent install-template <template-id> [--workspace <path>] [--place <path>] [--out <path>]");
        return 2;
    };
    match crate::agents::install_curated_agent_template_core(&tpl_id, workspace.as_deref(), &places) {
        Ok(result) => {
            let text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
            if let Some(ref p) = out_path {
                if let Err(err) = std::fs::write(p, &text) {
                    eprintln!("Failed to write output file {p}: {err}");
                    return 1;
                }
            }
            println!("{text}");
            0
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn run_agent_campaign_cli(args: &[String]) -> i32 {
    let parsed = match crate::dispatch::cli::parse_campaign_cli_args(args) {
        Ok(req) => req,
        Err(err) => {
            eprintln!("{err}");
            return 2;
        }
    };
    let cid = parsed.campaign_id.as_deref();
    let sid = parsed.slice_id.as_deref();
    let res = match parsed.action.as_str() {
        "list" => crate::agent_campaigns::list_agent_campaigns_sync(Some(serde_json::json!({
            "request": { "agentId": parsed.agent_id }
        }))),
        "status" => {
            let id = cid.unwrap_or_default();
            crate::agent_campaigns::list_agent_campaigns_sync(None).map(|v| {
                let found = v
                    .get("campaigns")
                    .and_then(serde_json::Value::as_array)
                    .and_then(|arr| {
                        arr.iter()
                            .find(|c| c.get("id").and_then(serde_json::Value::as_str) == Some(id))
                    })
                    .cloned()
                    .unwrap_or(serde_json::Value::Null);
                serde_json::json!({ "campaign": found })
            })
        }
        "digest" => crate::agent_campaigns::get_campaign_review_digest(Some(serde_json::json!({
            "request": { "campaignId": cid }
        }))),
        "start" => crate::agent_campaigns::start_agent_campaign(Some(serde_json::json!({
            "request": { "campaignId": cid }
        }))),
        "pause" => crate::agent_campaigns::pause_agent_campaign(Some(serde_json::json!({
            "request": { "campaignId": cid }
        }))),
        "resume" => crate::agent_campaigns::resume_agent_campaign(Some(serde_json::json!({
            "request": {
                "campaignId": cid,
                "addQuotaBudgetPercent": parsed.add_quota_budget_percent.unwrap_or(0.0)
            }
        }))),
        "approve-proposal" => {
            crate::agent_campaigns::approve_campaign_proposal(Some(serde_json::json!({
                "request": { "sliceId": sid, "autoStart": parsed.auto_start }
            })))
        }
        "accept-slice" => crate::agent_campaigns::accept_campaign_slice(Some(serde_json::json!({
            "request": { "sliceId": sid }
        }))),
        "reject-slice" => crate::agent_campaigns::reject_campaign_slice(Some(serde_json::json!({
            "request": { "sliceId": sid, "reason": parsed.reason }
        }))),
        "create" => crate::agent_campaigns::save_agent_campaign(Some(serde_json::json!({
            "request": {
                "name": parsed.name,
                "goal": parsed.goal,
                "agentId": parsed.agent_id,
                "workspaceId": parsed.workspace_id,
                "nodeId": parsed.node_id,
                "executionMode": parsed.execution_mode,
                "debateMode": parsed.debate_mode,
                "requireVisualPair": parsed.require_visual_pair,
            }
        }))),
        "draft-from-roadmap" => crate::agent_campaigns::draft_campaign_from_roadmap(Some(serde_json::json!({
            "request": {
                "workspaceId": parsed.workspace_id,
                "moduleSlug": parsed.module_slug,
                "agentId": parsed.agent_id,
                "executionMode": parsed.execution_mode,
                "autoStart": parsed.auto_start,
                "requestApproval": parsed.request_approval,
            }
        }))),
        "upsert-focus" => crate::agent_campaigns::upsert_campaign_focus(Some(serde_json::json!({
            "request": {
                "campaignId": cid,
                "focus": {
                    "id": parsed.focus_id.unwrap_or_default(),
                    "title": parsed.title.clone().or_else(|| parsed.goal.clone()).unwrap_or_default(),
                    "goal": parsed.goal.or(parsed.title).unwrap_or_default(),
                    "oddFilters": parsed.odd_filters,
                    "scopePaths": parsed.scope_paths,
                }
            }
        }))),
        "request-launch" => crate::agent_campaigns::request_campaign_launch(Some(serde_json::json!({
            "request": {
                "campaignId": cid,
                "agentId": parsed.agent_id,
                "message": parsed.message,
            }
        }))),
        "accept-all-ready" => crate::agent_campaigns::accept_all_ready_campaign_slices(Some(serde_json::json!({
            "request": { "campaignId": cid }
        }))),
        other => Err(format!("Unsupported campaign action '{other}'.")),
    };
    match res {
        Ok(val) => {
            println!(
                "{}",
                serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string())
            );
            0
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn main() {
    // Load local .env file in development if present
    dotenvy::dotenv().ok();

    // Suppress background auto-updater in Antigravity CLI (`agy.exe`).
    //
    // Root cause analysis (2026-10-18):
    // When `agy` runs (quota check `/usage`, model discovery, etc.), it forks a
    // detached background daemon: `agy.exe --bg-updater`. That daemon in turn calls
    // `agy.exe --version` via standard Go `exec.Command` without `CREATE_NO_WINDOW`
    // (0x08000000). On Windows 11 (22H2+), launching a console subsystem binary from a
    // detached daemon triggers Windows Console Delegation, causing visible terminal/OpenConsole
    // windows to flash on screen.
    //
    // Setting `AGY_CLI_DISABLE_AUTO_UPDATE=true` instructs `agy` to completely bypass
    // the auto-updater check (Go compares `os.Getenv("AGY_CLI_DISABLE_AUTO_UPDATE") == "true"`),
    // eliminating `--bg-updater` and `agy.exe --version` invocations.
    std::env::set_var("AGY_CLI_DISABLE_AUTO_UPDATE", "true");

    #[cfg(target_os = "windows")]
    {
        // Runs for the window and for `kite-core`, before either path returns.
        opt_out_of_efficiency_mode();
        install_webview_runtime_flags();
    }

    let args: Vec<String> = std::env::args().collect();
    if args.len() >= 2 && (args[1] == "daemon" || args[1] == "--daemon" || args[1] == "kite-core") {
        crate::core_daemon::run_core_daemon_main();
        return;
    }
    if args.len() >= 2
        && (args[1] == "--server" || args[1] == "server" || args[1] == "kite-server")
    {
        let code = crate::headless_server::run_headless_server_main(&args[2..]);
        std::process::exit(code);
    }
    if args.len() >= 2 && (args[1] == "mcp" || args[1] == "mcp-tasks" || args[1] == "kite-tasks") {
        crate::tickets::run_mcp_server(&args[1..]);
        return;
    }
    if args.len() >= 2 && args[1] == "mcp-proxy" {
        let code = crate::dispatch::mcp_proxy_stdio::run_mcp_proxy_cli(&args[2..]);
        std::process::exit(code);
    }
    if args.len() >= 2 && args[1] == "dispatch" {
        let code = crate::dispatch_wire::run_dispatch_cli(&args[2..]);
        std::process::exit(code);
    }
    if args.len() >= 2 && args[1] == "agent" {
        if args.get(2).map(String::as_str) == Some("install-template") {
            let code = run_install_agent_template_cli(&args[3..]);
            std::process::exit(code);
        }
        if args.get(2).map(String::as_str) == Some("campaign") {
            let code = run_agent_campaign_cli(&args[3..]);
            std::process::exit(code);
        }
        let code = crate::dispatch_wire::run_dispatch_cli(&args[1..]);
        std::process::exit(code);
    }
    if args.len() >= 2 && args[1] == "plugin" {
        let code = crate::plugin_runtime::cli::run_plugin_cli(&args[2..]);
        std::process::exit(code);
    }

    let mut ondemand_panel: Option<String> = None;
    for idx in 1..args.len() {
        if args[idx] == "--panel" {
            if let Some(panel) = args.get(idx + 1) {
                let normalized = panel.trim().to_ascii_lowercase();
                if matches!(normalized.as_str(), "settings" | "browser" | "account") {
                    std::env::set_var("KITE_ONDEMAND_PANEL", &normalized);
                    ondemand_panel = Some(normalized);
                }
            }
        }
    }

    std::panic::set_hook(Box::new(|info| {
        let payload = match info.payload().downcast_ref::<&str>() {
            Some(s) => (*s).to_string(),
            None => match info.payload().downcast_ref::<String>() {
                Some(s) => s.clone(),
                None => format!("{:?}", info.payload()),
            },
        };
        log_fatal(&format!("PANIC: {} at {:?}", payload, info.location()));
    }));

    #[cfg(windows)]
    register_windows_shutdown_handler();

    let pid = std::process::id();
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    log_trace(&format!(
        "{} (PID: {}, EXE: {}) main starting",
        if cfg!(debug_assertions) { "Kite Code (Dev)" } else { "Kite Code" },
        pid,
        exe
    ));

    // Ensure dev and release instances NEVER collide on the same WebView2 user data folder
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let identifier = if cfg!(debug_assertions) {
            "dev.kite.code.dev"
        } else {
            "dev.kite.code"
        };
        let webview_dir = std::path::PathBuf::from(&local_app_data)
            .join(identifier)
            .join("EBWebView");

        // Explicitly isolate WebView2 User Data Folder so Dev and Installed never freeze or conflict
        if cfg!(debug_assertions) || std::env::var("WEBVIEW2_USER_DATA_FOLDER").is_err() {
            std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);
        }
        log_trace(&format!(
            "[PID {}] WEBVIEW2_USER_DATA_FOLDER = {:?}",
            pid,
            std::env::var("WEBVIEW2_USER_DATA_FOLDER").unwrap_or_default()
        ));

        // Idempotent. The early windows block already merged these flags, including
        // the occlusion opt-out. Log the value the WebView will actually see.
        #[cfg(windows)]
        {
            install_webview_runtime_flags();
            log_trace(&format!(
                "[PID {}] WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = {:?}",
                pid,
                std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default()
            ));
        }

        let lock_path = webview_dir.join("Default").join("LOCK");
        if lock_path.exists() {
            // Attempt to remove stale lock only if not held by an active running process
            if let Ok(file) = std::fs::OpenOptions::new().write(true).open(&lock_path) {
                drop(file);
                let res = std::fs::remove_file(&lock_path);
                log_trace(&format!("[PID {}] Removed stale lock {:?}: {:?}", pid, lock_path, res));
            } else {
                log_trace(&format!("[PID {}] Lock {:?} is actively held by a running process", pid, lock_path));
            }
        }
    }

    // The installed and dev builds share one connection registry. Whichever
    // opens first imports the per-install vaults and account profiles once.
    let startup_t0 = std::time::Instant::now();
    std::thread::spawn(|| {
        crate::connections::ensure_shared_registry();
    });

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    #[cfg(not(debug_assertions))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            log_trace("Single instance hook triggered: focusing main window");
            crate::app_lifecycle::crash_and_launch::record_and_emit_launch_intent(app, &args, &cwd);
            if let Some(w) = app.get_webview_window("main") {
                crate::window::present_main_window(&w, false);
            }
        }));
    }

    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .register_asynchronous_uri_scheme_protocol("kite-media", |_ctx, request, responder| {
            std::thread::spawn(move || {
                let response = crate::files::handle_media_protocol_request(request);
                responder.respond(response);
            });
        })
        .register_asynchronous_uri_scheme_protocol(
            "kite-campaign-media",
            |_ctx, request, responder| {
                std::thread::spawn(move || {
                    let response =
                        crate::agent_campaigns::media::handle_campaign_media_protocol_request(
                            request,
                        );
                    responder.respond(response);
                });
            },
        )
        .register_asynchronous_uri_scheme_protocol(
            "kite-char-pack",
            |_ctx, request, responder| {
                std::thread::spawn(move || {
                    let response =
                        crate::template_catalog::character_commands::handle_character_pack_protocol_request(
                            request,
                        );
                    responder.respond(response);
                });
            },
        )
        .register_asynchronous_uri_scheme_protocol(
            "kite-wallpaper",
            |_ctx, request, responder| {
                std::thread::spawn(move || {
                    let response =
                        crate::template_catalog::wallpaper_commands::handle_wallpaper_protocol_request(
                            request,
                        );
                    responder.respond(response);
                });
            },
        )
        .setup(move |app| {
            let _ = APP_HANDLE.set(app.handle().clone()); crate::browser_discard::sanitize_env_for_isolated_browser_surfaces();
            chat::runtime::context_pipeline::start_idle_compaction_watcher(); chat::runtime::auto_archive::start_auto_archive_watcher();
            log_trace(&format!(
                "Setup hook running (setup_start: {}ms)",
                startup_t0.elapsed().as_millis()
            ));
            if let Some(w) = app.get_webview_window("main") {
                if let Some(panel) = ondemand_panel.as_deref() {
                    let _ = w.set_title(&format!("Kite Code — {}", panel));
                } else if cfg!(debug_assertions) {
                    let _ = w.set_title("Kite Code (Dev)");
                }
                let initial_appearance = session::resolve_persisted_appearance_mode();
                session::apply_native_window_theme(&w, &initial_appearance);
                if crate::window::is_background_window_mode() {
                    let _ = crate::window::reveal_main_window_once(&w);
                }
            }
            let reveal_handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(550));
                if let Some(w) = reveal_handle.get_webview_window("main") {
                    if crate::window::reveal_main_window_once(&w) {
                        log_trace("Main window revealed via 550ms safety fallback");
                    }
                }
            });
            #[cfg(debug_assertions)]
            reload_main_when_vite_is_up(app.handle().clone());
            if !cfg!(debug_assertions) {
                updater::spawn_startup_check(app.handle().clone());
            }
            let _ = crate::chat::subagents::app_session_started_at_ms();
            std::thread::spawn(|| {
                let _ = crate::persist::initial_state();
                crate::estop::hydrate_estop_from_store();
                crate::agent_reconcile::reconcile_on_startup_if_needed();
                crate::background_tasks::reconcile_on_startup();
            });
            std::thread::spawn(|| {
                crate::chat::session::global_process_governor().set_heavy_limit(
                    crate::native_agent::load_runtime_resource_settings().max_heavy_processes,
                );
            });
            crate::chat::persistent::start_idle_reaper();
            crate::routines::start_routine_scheduler();
            std::thread::spawn(|| {
                crate::notifications::init_os_notifications();
                crate::agent_campaigns::reconcile_interrupted_campaigns();
            });
            std::thread::spawn(|| {
                crate::dispatch_wire::start_gui_background();
            });
            crate::core_daemon::mark_core_daemon_startup_pending();
            std::thread::spawn(|| {
                let startup_guard = crate::core_daemon::CoreDaemonStartupGuard::new();
                let external_owner = crate::core_daemon::ensure_core_daemon_started();
                drop(startup_guard);
                if external_owner {
                    let _ = crate::core_daemon::CoreConnection::get();
                } else {
                    crate::dispatch_wire::start_background();
                }
                let force_gui = std::env::var("KITE_GUI_HOST_REMOTE_GATEWAY").is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
                if crate::core_daemon::lifecycle::should_gui_host_remote_gateway(external_owner, force_gui) {
                    crate::remote::start_remote_gateway_if_enabled();
                }
            });
            crate::system_metrics::init_benchmark_from_env();
            let shortcut_handle = app.handle().clone();
            std::thread::spawn(move || {
                crate::window::init_companion_global_shortcut(shortcut_handle);
                crate::remote::start_auto_connect_remote_nodes();
            });
            crate::app_lifecycle::init_app_lifecycle_on_setup(app.handle());
            crate::plugin_runtime::init_plugin_runtime_background();
            let windows = app.webview_windows();
            log_trace(&format!("Setup finished: windows={}, setup_done={}ms", windows.len(), startup_t0.elapsed().as_millis()));
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        if !crate::app_lifecycle::tray::handle_main_window_close_requested(window, api) {
                            crate::core_daemon::on_client_window_close();
                        }
                    }
                    tauri::WindowEvent::Destroyed => { crate::core_daemon::on_client_window_close(); }
                    tauri::WindowEvent::Focused(focused) => {
                        use tauri::Emitter;
                        let minimized = window.is_minimized().unwrap_or(false);
                        let visible = window.is_visible().unwrap_or(true);
                        let _ = window.emit(
                            "kite:window-state",
                            crate::window::build_window_state_payload(visible, minimized, *focused, None),
                        );
                    }
                    tauri::WindowEvent::Resized(_) => {
                        use tauri::Emitter;
                        let _ = crate::browser::refresh_main_window_scale_factor(Some(window.app_handle()));
                        let minimized = window.is_minimized().unwrap_or(false);
                        let visible = window.is_visible().unwrap_or(true);
                        let focused = window.is_focused().unwrap_or(!minimized);
                        let _ = window.emit(
                            "kite:window-state",
                            crate::window::build_window_state_payload(visible, minimized, focused, None),
                        );
                    }
                    tauri::WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                        use tauri::Emitter;
                        crate::browser::handle_main_window_scale_factor_changed(window.app_handle(), *scale_factor);
                        let minimized = window.is_minimized().unwrap_or(false);
                        let visible = window.is_visible().unwrap_or(true);
                        let focused = window.is_focused().unwrap_or(!minimized);
                        let _ = window.emit(
                            "kite:window-state",
                            crate::window::build_window_state_payload(visible, minimized, focused, Some(*scale_factor)),
                        );
                    }
                    _ => {}
                }
            }
        })
        .on_page_load(|webview, payload| {
            log_trace(&format!("Page load on {}: {:?} -> {}", webview.label(), payload.event(), payload.url()));
        })
        .invoke_handler(tauri::generate_handler![
            abandon_agent_draft,
            accept_agent_draft,
            add_workspace,
            add_workspace_by_path,
            agent_install_open_docs,
            agent_message_inbox,
            agent_messaging_preference,
            set_agent_messaging_preference,
            send_agent_message,
            agent_pane_history,
            agent_pane_resume_choice,
            agent_resume_preferences_get,
            agent_resume_preferences_set,
            agent_usage_save_card,
            agent_usage_snapshot,
            quota_consumption_report,
            app_window_close,
            app_window_is_maximized,
            app_window_minimize,
            app_window_ready,
            app_window_start_dragging,
            app_window_toggle_maximize,
            register_companion_global_shortcut,
            unregister_companion_global_shortcut,
            get_companion_global_shortcut,
            apply_voice_import,
            archive_agent_chat_thread,
            archive_chat_thread,
            attach_terminal,
            auth_begin_sign_in,
            auth_bootstrap,
            auth_cancel_sign_in,
            auth_open_privacy,
            auth_open_signup,
            auth_open_terms,
            auth_open_upgrade,
            auth_prewarm_sign_in,
            auth_reopen_sign_in,
            auth_retry_entitlement,
            auth_sign_in_diagnostics,
            auth_sign_out,
            auth_snapshot,
            autopilot_next,
            local_autopilot::run_autopilot_verification_gates,
            bootstrap,
            zed_memory_reveal,
            cancel_agent_chat_turn,
            cancel_agent_draft,
            cancel_agent_voice_create,
            cancel_autopilot,
            cancel_chat_turn,
            cancel_dictation,
            cancel_transcript_search,
            close_browser_surface,
            resize_browser_surface_bounds,
            set_browser_drag_passthrough,
            browser_find_in_page,
            browser_capture_visual_sight,
            get_browser_diagnostics,
            list_browser_surfaces,
            takeover_browser_surface,
            resume_browser_surface,
            discover_browser_servers,
            capture_browser_surface_screenshot,
            browser_agent_action,
            list_browser_approvals,
            resolve_browser_approval,
            get_browser_policy,
            update_browser_policy,
            blood_browser::ipc::get_browser_engine_status, blood_browser::ipc::set_browser_engine_mode, blood_browser::ipc::install_blood_browser_runtime, blood_browser::ipc::start_blood_browser_runtime, blood_browser::ipc::stop_blood_browser_runtime, blood_browser::ipc::dispatch_blood_browser_input, blood_browser::ipc::capture_blood_browser_frame, browser_chrome_attach::discover_local_chrome_profiles, browser_chrome_attach::connect_local_chrome_browser, browser_chrome_attach::disconnect_local_chrome_browser,
            clear_browser_session_data,
            browser_profiles::list_browser_profiles,
            browser_profiles::register_browser_profile,
            browser_profiles::resolve_browser_profile,
            browser_profiles::remove_browser_profile,
            close_files_resource,
            complete_agent_inbox,
            complete_agent_install,
            commit_workspace_changes,
            connect_ssh_workspace,
            control_browser_surface,
            html_preview_server::start_local_html_preview,
            html_preview_server::stop_local_html_preview,
            copy_workspace_path,
            create_agent,
            create_agent_chat,
            create_browser_surface,
            create_general_chat,
            create_routine,
            credits_balance,
            delete_agent_chat_thread,
            delete_agent_profile,
            delete_chat_thread,
            delete_launch_preset,
            delete_routine,
            discard_workspace_changes,
            draft_agent_with_ai,
            ensure_files_resource,
            get_agent_availability,
            agents::get_agent_calibration,
            agents::save_agent_calibration,
            get_chat_session_status,
            get_subscription_quotas,
            get_thread_orchestration_snapshot,
            get_thread_subagent_detail,
            list_all_subagent_runs,
            get_thread_swarm_state,
            chat_get_thread_native_swarm_info,
            chat_open_native_swarm_conversation,
            send_subagent_message,
            stop_subagent_run,
            list_thread_background_tasks,
            stop_background_task,
            unwatch_background_task,
            clear_completed_background_tasks,
            swarm_post_from_ui,
            swarm_switch_worker_model,
            swarm_kill_worker_from_ui,
            swarm_mark_read_from_ui,
            swarm_channel_action_from_ui,
            swarm_save_overview_from_ui,
            swarm_get_role_analytics,
            get_subagent_settings,
            save_subagent_settings,
            workspace_backend::ipc::get_workspace_backend_status, workspace_backend::ipc::set_workspace_backend, workspace_backend::ipc::get_workspace_peer_radar, workspace_backend::ipc::prune_workspace_slots, workspace_backend::spaces_ipc::list_workspace_spaces, workspace_backend::spaces_ipc::begin_workspace_space, workspace_backend::spaces_ipc::land_workspace_space, workspace_backend::spaces_ipc::abort_workspace_space, workspace_backend::spaces_ipc::warm_workspace_slots, workspace_backend::spaces_ipc::inspect_workspace_space_diff,
            autonomy::get_autonomy_gate_diagnostics,
            autonomy::get_workspace_autonomy_policies,
            autonomy::set_workspace_routine_auto_commit,
            list_subagent_roles,
            save_subagent_role,
            delete_subagent_role,
            opencode_go_credential_status,
            save_opencode_api_key,
            clear_opencode_api_key,
            insert_terminal_drop_paths,
            insert_terminal_files_entry,
            install_agent_starter,
            launch_workspace_terminals,
            legacy_agent_sessions,
            list_agent_arrangement,
            list_agent_chat_summaries,
            list_agent_profiles,
            list_agent_rail_activity,
            mark_chat_thread_read,
            inspect_chat_thread_compact,
            agent_playbooks::list_agent_playbooks,
            agent_playbooks::save_agent_playbook,
            agent_playbooks::delete_agent_playbook,
            agent_playbooks::run_agent_playbook,
            agent_playbooks::list_playbook_runs,
            agent_playbooks::retry_playbook_stage,
            list_agent_audit_log,
            dry_run_agent_eval,
            export_agent_bundle,
            import_agent_bundle,
            list_curated_agent_templates,
            install_curated_agent_template,
            list_discoverable_skills,
            set_agent_linked_skills,
            capture_agent_skill_from_chat,
            get_agent_autonomy_summary,
            list_agent_starters,
            list_workspace_branches,
            switch_workspace_branch,
            create_workspace_branch,
            list_archived_chats,
            list_chat_provider_models,
            list_chat_providers,
            list_chat_summaries,
            list_connections,
            list_dictation_input_devices,
            list_files_directory,
            list_workspace_entries,
            list_launch_presets,
            list_live_chat_runs,
            list_prompts,
            list_provider_mcp_servers,
            list_provider_agents,
            list_routines,
            routines::list_routine_runs, routines::dispatch_routine_event, routines::list_pr_watches, routines::start_pr_watch, routines::pause_pr_watch,
            list_terminal_profiles,
            load_agent_chat_thread,
            load_agent_mind,
            list_agent_knowledge_packs,
            save_agent_knowledge_pack,
            delete_agent_knowledge_pack,
            reindex_agent_knowledge_packs,
            search_agent_knowledge_packs,
            update_agent_memory_meta,
            check_memory_duplicate,
            load_agent_profile,
            load_agent_skill,
            load_chat_thread,
            load_thread_grid,
            load_workspace_layout,
            log_client_message,
            move_agent,
            move_workspace,
            navigate_browser_surface,
            notifications_mark_all_read,
            notifications_mark_read,
            notifications_mark_reviewed,
            notifications_open_system_settings,
            notifications_play_sample,
            notifications_poll,
            notifications_refresh_authorization,
            notifications_report_attention,
            notifications_request_authorization,
            notifications_send_os,
            notifications_set_preferences,
            notifications_snapshot,
            open_external_link,
            pick_agent_place_folder,
            pick_chat_attachments,
            preview_voice_import,
            poll_agent_inbox,
            probe_agent_availability,
            purge_archived_chat,
            pull_workspace_changes,
            push_workspace_changes,
            read_agent_chat_turn_updates,
            read_agent_voice_create,
            read_agent_voice_input_availability,
            read_browser_surface,
            read_chat_turn_updates,
            read_cwd_relative_text,
            read_dictation,
            read_dictation_availability,
            read_dictation_settings,
            read_files_media_info,
            read_files_preview,
            read_files_text,
            create_files_entry,
            rename_files_entry,
            delete_files_entry,
            read_terminal_output,
            terminal::commands::read_terminal_transcript,
            poll_terminal_snapshot,
            set_terminal_presentation,
            scroll_terminal_viewport,
            scroll_terminal_viewport_bin,
            find_terminal_text,
            get_terminal_selection_text,
            dump_terminal_diagnostics,
            clear_terminal_vt,
            read_workspace_changes,
            read_workspace_diff_file_contents,
            read_workspace_file_diff,
            reconnect_ssh_workspace,
            recover_chat_thread,
            regenerate_chat_thread_title,
            release_chat_attachment,
            remove_agent_skill,
            remove_workspace_from_list,
            rename_agent_chat_thread,
            rename_chat_thread,
            rename_workspace,
            reorder_agent_chat_tabs,
            reprobe_agent_availability,
            request_agent_voice_input_permission,
            request_dictation_permission,
            resize_terminal,
            report_terminal_agent_detected,
            probe_terminal_child_agent,
            resolve_file_link,
            respond_chat_approval,
            respond_chat_user_input,
            restart_agent_terminal_for_autopilot,
            restore_archived_chat,
            restore_thread_checkpoint,
            undo_autonomous_action,
            rewind_thread_transcript,
            resume_prompt_get,
            resume_prompt_answer,
            retry_agent_draft_cleanup,
            reveal_workspace,
            reveal_file,
            open_file_default,
            run_routine_now,
            save_files_text,
            save_launch_preset,
            save_shell_state,
            save_theme_preferences,
            save_thread_grid,
            save_workspace_layout,
            search_chat_threads,
            search_transcripts,
            select_dictation_whisper_model,
            set_agent_chat_model,
            set_agent_chat_plan,
            set_agent_pinned,
            set_app_menu_state,
            set_browser_global_occlusion,
            set_chat_thread_pinned,
            pin_thread_item,
            ask_thread_side_question,
            set_routine_enabled,
            set_workspace_pinned,
            stage_all_workspace_changes,
            stage_chat_blob,
            stage_dropped_chat_attachments,
            read_chat_attachment_preview,
            stage_terminal_clipboard_image,
            stage_workspace_changes,
            start_agent_chat_turn,
            sync_voice_turn_to_thread,
            get_agent_voice_context,
            start_agent_install,
            start_agent_voice_create,
            start_chat_turn,
            start_dictation,
            start_terminal,
            stop_agent_voice_create,
            stop_dictation,
            task_control,
            task_execute,
            task_execution_clear_error,
            task_execution_refresh,
            task_execution_snapshot,
            task_validate_selection,
            telemetry_identity,
            telemetry_preferences,
            terminal_host_status,
            terminal_host_sessions_list,
            terminal_host_session_kill,
            terminal_host_restart,
            terminal_host_set_persistence,
            terminal_host_set_keep_agents_running,
            terminal_host_clear_scrollback,
            terminate_terminal,
            shutdown_core_daemon,
            poll_terminal_snapshot_bin,
            replenish_terminal_credit,
            ticket_call,
            ticket_snapshot,
            ticket_connect,
            ticket_configuration,
            ticket_revoke,
            ticket_recover,
            unstage_workspace_changes,
            update_agent_profile,
            update_browser_surface_presentation,
            update_chat_configuration,
            update_check,
            update_configure,
            update_dictation_settings,
            update_routine,
            voice_assistant_prompt,
            voice_context_read,
            voice_live_close,
            voice_live_connect,
            voice_live_send,
            voice_live_session,
            voice_resolve_work,
            write_agent_memory,
            write_agent_skill,
            set_agent_skill_enabled,
            write_terminal,
            updater_check,
            updater_install,
            updater_restart,
            updater_update_and_restart,
            get_app_version,
            list_saved_accounts,
            list_detected_cli_accounts,
            save_current_account_profile,
            switch_account_profile,
            inspect_provider_sessions,
            close_residual_provider_processes,
            get_auto_switch_policy,
            save_auto_switch_policy,
            resume_auto_switch,
            list_pending_auto_switches,
            confirm_pending_auto_switch,
            dismiss_pending_auto_switch,
            prepare_new_account_login,
            start_account_login_flow,
            cancel_account_login_flow,
            probe_live_account_login_status,
            delete_account_profile,
            rename_account_profile,
            get_active_account_profile,
            recommend_continuation_targets,
            get_handoff_preview,
            get_system_metrics,
            fetch_context_monitor, session_context_stats::fetch_session_context_stats, chat::runtime::thread_compaction_ipc::compact_thread_context, chat::runtime::compaction_settings::get_compaction_settings, chat::runtime::compaction_settings::set_compaction_settings, chat::runtime::auto_archive::get_chat_auto_archive_settings, chat::runtime::auto_archive::set_chat_auto_archive_settings, chat::runtime::auto_archive::preview_chat_auto_archive, chat::runtime::auto_archive::run_chat_auto_archive_now, chat::runtime::auto_archive::set_chat_auto_archive_active_threads,
            refresh_context_monitor,
            reset_context_monitor,
            get_browser_cost_metrics,
            get_android_cost_metrics, mobile_emulator_availability, mobile_emulator_list_devices, mobile_emulator_attach, mobile_emulator_detach, mobile_emulator_shutdown, mobile_emulator_action, mobile_emulator_get_settings, mobile_emulator_save_settings,
            get_ctx_economy_config,
            set_ctx_economy_config,
            workspace_mods_ipc::list_workspace_scripts, workspace_mods_ipc::list_git_timeline_snapshot,
            git_workbench_ipc::git_workbench_commit_detail, git_workbench_ipc::git_workbench_worktree_diff, git_workbench_ipc::git_workbench_run_action, git_workbench_ipc::git_workbench_pr_summary, db_explorer_ipc::db_explorer_discover, db_explorer_ipc::db_explorer_sqlite_schema, db_explorer_ipc::db_explorer_sqlite_query, services_hub_ipc::services_hub_list, services_hub_ipc::services_hub_start, services_hub_ipc::services_hub_stop, services_hub_ipc::services_hub_logs, notifications_focus::notification_focus_target, android_grpc_stream::android_stream_start, android_grpc_stream::android_stream_stop, android_grpc_stream::android_stream_status,
            get_android_qa_state,
            takeover_android_qa,
            resume_android_qa,
            save_model_pricing,
            start_terminal_benchmark,
            stop_terminal_benchmark,
            get_terminal_benchmark_sample,
            report_terminal_frontend_metrics,
            continue_turn_with_handoff,
            create_odd_task_file,
            list_odd_task_files,
            update_odd_task_status,
            get_odd_task_content,
            odd_tasks::scan_odd_specs,
            roadmap::scan_project_roadmap,
            show_list_views,
            show_get_view,
            show_canvas::commands::show_list_versions,
            show_canvas::commands::show_get_version,
            show_upsert_view,
            show_delete_view,
            show_submit_answer,
            show_run_log_command,
            show_export_browser_page,
            show_read_local_image,
            show_read_local_html,
            show_submit_surface_event,
            show_get_agent_ui_mode,
            show_set_agent_ui_mode,
            show_save_export_file,
            query_operator_agent,
            prewarm_operator_agent,
            proxy_operator_http,
            proxy_operator_http_bytes,
            proxy_operator_http_stream,
            cancel_operator_http_stream,
            operator_memory_load,
            operator_memory_save,
            operator_trace_path,
            operator_trace_reveal,
            operator_trace_append,
            operator_duck_audio,
            operator_restore_audio,
            operator_play_cue_sound,
            operator_on_recording_state_change,
            audio_ducking::operator_get_ducking_state,
            audio_ducking::operator_set_audio_ducking_enabled,
            get_provider_credentials,
            providers::list_provider_descriptors,
            get_active_provider_key,
            save_provider_credential,
            delete_provider_credential,
            migrate_localstorage_credentials,
            plugins::plugin_connections,
            plugins::plugin_connection_action,
            plugins::get_plugin_config,
            plugins::save_plugin_config,
            plugin_runtime::commands::plugin_runtime_list,
            plugin_runtime::commands::plugin_runtime_list_core_modules,
            plugin_runtime::commands::plugin_runtime_refresh,
            plugin_runtime::commands::plugin_runtime_get_settings,
            plugin_runtime::commands::plugin_runtime_save_settings, plugin_runtime::commands::plugin_runtime_get_config,
            plugin_runtime::commands::plugin_runtime_save_config,
            plugin_runtime::commands::plugin_runtime_audit_manifest, plugin_runtime::commands::plugin_runtime_test_mcp_server,
            plugin_runtime::commands::plugin_runtime_set_enabled,
            plugin_runtime::commands::plugin_runtime_install_folder,
            plugin_runtime::commands::plugin_runtime_install_git,
            plugin_runtime::commands::plugin_runtime_install_archive,
            plugin_runtime::commands::plugin_runtime_install_custom_mcp,
            plugin_runtime::commands::plugin_runtime_uninstall,
            plugin_runtime::commands::plugin_runtime_pick_folder,
            plugin_runtime::commands::plugin_runtime_sidecar_action,
            plugin_runtime::commands::plugin_runtime_sidecar_logs,
            plugin_runtime::commands::plugin_runtime_list_sidecars, plugin_runtime::commands::plugin_runtime_diagnose_sidecar, plugin_runtime::commands::plugin_runtime_preview_shared_roots,
            plugin_runtime::commands::plugin_mcp_app_list_entrypoints,
            plugin_runtime::commands::plugin_mcp_app_read_resource,
            plugin_runtime::commands::plugin_mcp_app_call_tool,
            plugin_runtime::commands::plugin_catalog_list_sources,
            plugin_runtime::commands::plugin_catalog_save_sources,
            plugin_runtime::commands::plugin_catalog_fetch,
            plugin_runtime::commands::plugin_catalog_install,
            plugin_runtime::commands::plugin_scheduled_sidecars_status,
            plugin_runtime::v2_commands::validate_plugin_v2_manifest, plugin_runtime::v2_commands::inspect_plugin_v2_capabilities, plugin_runtime::v2_commands::stage_activate_plugin_v2, plugin_runtime::v2_commands::rollback_plugin_v2, plugin_runtime::v2_commands::get_plugin_v2_install_state,
            template_catalog::commands::list_template_catalog,
            template_catalog::commands::list_installed_templates,
            template_catalog::commands::install_template_pack,
            template_catalog::commands::uninstall_template_pack,
            template_catalog::commands::read_installed_template_manifest,
            template_catalog::commands::get_active_template_id,
            template_catalog::commands::set_active_template_id,
            template_catalog::commands::read_gallery_preview_image,
            template_catalog::mod_commands::list_mod_catalog,
            template_catalog::mod_commands::list_installed_mods,
            template_catalog::mod_commands::list_installed_mods_with_warnings,
            template_catalog::mod_commands::install_mod_pack,
            template_catalog::mod_commands::uninstall_mod_pack,
            template_catalog::mod_commands::read_installed_mod_manifest,
            template_catalog::mod_commands::read_mod_state,
            template_catalog::mod_commands::write_mod_state,
            template_catalog::mod_commands::delete_mod_state,
            template_catalog::mod_commands::sideload_local_mod_pack,
            quick_notes::commands::list_quick_notes,
            quick_notes::commands::create_quick_note,
            quick_notes::commands::update_quick_note,
            quick_notes::commands::delete_quick_note,
            quick_notes::commands::dispatch_quick_note,
            template_catalog::character_commands::list_character_pack_catalog,
            template_catalog::character_commands::list_installed_character_packs,
            template_catalog::character_commands::install_character_pack,
            template_catalog::character_commands::uninstall_character_pack,
            template_catalog::character_commands::sideload_local_character_pack,
            template_catalog::character_commands::read_installed_character_pack,
            template_catalog::wallpaper_commands::list_wallpaper_catalog,
            template_catalog::wallpaper_commands::list_installed_wallpapers,
            template_catalog::wallpaper_commands::install_wallpaper_pack,
            template_catalog::wallpaper_commands::uninstall_wallpaper_pack,
            template_catalog::wallpaper_commands::sideload_local_wallpaper_pack,
            get_agent_updates_summary,
            start_agent_tool_job,
            get_active_agent_tool_jobs,
            cancel_agent_tool_job,
            dispatch_wire::dispatch_send,
            dispatch_wire::dispatch_publish,
            dispatch_wire::dispatch_osc,
            dispatch_wire::dispatch_ls,
            dispatch_wire::dispatch_run,
            dispatch_wire::dispatch_wait,
            dispatch_wire::dispatch_read,
            dispatch_wire::dispatch_report,
            dispatch_wire::dispatch_skill,
            dispatch_wire::dispatch_pane_shown,
            dispatch_wire::dispatch_kill,
            dispatch_wire::dispatch_interrupt,
            dispatch_wire::dispatch_keys,
            dispatch_wire::dispatch_attach,
            ctx_bridge::ctx_pack_voice_context,
            ctx_bridge::ctx_kv_plan,
            ctx_bridge::ctx_share_put,
            ctx_bridge::ctx_share_get,
            ctx_bridge::ctx_ccr_retrieve,
            ctx_bridge::ctx_read_compact,
            ctx_bridge::ctx_outline_slices,
            ctx_bridge::ctx_search,
            ctx_bridge::ctx_project_pulse,
            ctx_bridge::ctx_exec,
            ctx_bridge::project_memory_context,
            ctx_bridge::project_memory_search,
            ctx_bridge::project_memory_get,
            ctx_bridge::project_memory_save,
            ctx_bridge::project_memory_relate,
            ctx_bridge::project_memory_pin,
            ctx_bridge::project_memory_review_list,
            ctx_bridge::project_memory_mark_reviewed,
            ctx_bridge::project_memory_sync_odds,
            ctx_bridge::project_memory_import_db,
            ctx_bridge::project_memory_resolve_project,
            ctx_bridge::project_memory_search_filtered,
            ctx_bridge::project_memory_update,
            ctx_bridge::project_memory_timeline,
            ctx_bridge::project_memory_list_conflicts,
            ctx_bridge::project_memory_judge,
            ctx_bridge::project_memory_compare,
            ctx_bridge::project_memory_consolidate,
            ctx_bridge::project_memory_list_projects,
            ctx_bridge::project_memory_git_sync,
            ctx_bridge::project_memory_doctor,
            ctx_bridge::harness_plan,
            ctx_bridge::harness_apply,
            ctx_bridge::harness_sync,
            ctx_bridge::harness_list_backups,
            ctx_bridge::harness_rollback,
            ctx_bridge::harness_doctor,
            ctx_bridge::harness_set_profile,
            ctx_bridge::harness_cutover_preflight,
            ctx_bridge::harness_migrate_memory,
            audio_ducking::probe_microphone_privacy_status,
            voice_audio::voice_audio_list_devices,
            voice_audio::voice_audio_start_capture,
            voice_audio::voice_audio_mark_speech_start,
            voice_audio::voice_audio_set_muted,
            voice_audio::voice_audio_stop_capture,
            voice_audio::voice_audio_snapshot_wav,
            voice_audio::voice_audio_status,
            voice_audio::voice_audio_inject_wav,
            voice_audio::voice_audio_local_stt_status,
            voice_audio::voice_audio_transcribe_local_wav,
            voice_realtime::voice_realtime_connect,
            voice_realtime::voice_realtime_disconnect,
            voice_realtime::voice_realtime_send_audio,
            voice_realtime::voice_realtime_truncate,
            voice_realtime::voice_realtime_submit_tool_result,
            voice_realtime::voice_realtime_status,
            voice_realtime::voice_realtime_set_muted,
            voice_realtime::voice_realtime_send_text,
            voice_realtime::voice_realtime_send_image,
            voice_realtime::voice_realtime_update_instructions,
            voice_audio::call_receipts::voice_call_receipt_save,
            voice_audio::call_receipts::voice_call_receipt_list,
            voice_audio::call_receipts::voice_call_receipt_get,
            remote::remote_gateway_status,
            remote::remote_gateway_configure,
            remote::remote_gateway_create_pairing,
            remote::remote_gateway_list_devices,
            remote::remote_gateway_revoke_device,
            remote::remote_argos_turn_reply,
            remote::remote_set_app_locale,
            remote::remote_proactive_resolve_reply,
            remote::remote_publish_proactive_event,
            remote::remote_gateway_tailscale_status,
            remote::remote_gateway_configure_tailscale,
            remote::client::remote_node_list,
            remote::client::remote_node_add,
            remote::client::remote_node_pair,
            remote::client::remote_node_connect,
            remote::client::remote_node_disconnect,
            remote::client::remote_node_remove,
            remote::client::remote_node_bootstrap,
            remote::client::remote_node_set_auto_connect,
            remote::remote_node_set_policy,
            remote::client::remote_node_sync_config,
            remote::client::remote_node_rpc,
            remote::client::remote_node_git_fetch,
            remote::client::remote_node_git_pull,
            remote::client::remote_node_update,
            remote::client::remote_node_transfer_thread,
            remote::client::remote_node_pull_back_thread,
            remote::client::remote_node_clone_workspace,
            remote::client::remote_node_rename_thread,
            remote::client::remote_node_receipts_summary,
            remote::client::remote_node_list_previews,
            remote::client::remote_node_push_context_mirror,
            remote::client::remote_node_context_mirror_status,
            remote::client::remote_node_repo_freshness,
            remote::client::remote_node_fast_forward_workspace,
            remote::client::remote_node_sync_memory,
            remote::client::remote_node_memory_sync_status,
            native_agent::get_runtime_transport_metrics,
            native_agent::save_runtime_resource_settings,
            native_agent::get_runtime_resource_settings,
            load_agent_soul,
            write_agent_soul,
            list_agent_memory_topics,
            read_agent_memory_topic,
            write_agent_memory_topic,
            delete_agent_memory_topic,
            forget_agent_memory_fact,
            compute_agent_mind_turn_delta, record_agent_memory_editor_save, list_agent_journal_entries,
            list_agent_learnings,
            sync_agent_odd_learnings,
            review_agent_learning,
            get_agent_learning_summary,
            get_agent_prompt_footprint,
            list_agent_pending_writes,
            approve_agent_pending_write,
            reject_agent_pending_write,
            batch_review_agent_pending_writes,
            list_skill_ledger,
            diff_skill_ledger_entry,
            rollback_skill_ledger_entry,
            set_agent_skill_flags,
            list_archived_skills,
            restore_archived_skill,
            scan_agent_skill_guard,
            run_agent_skill_curator,
            estop::get_estop_status,
            estop::activate_estop,
            estop::resume_estop,
            list_agent_template_catalog,
            install_agent_template_with_parts,
            agent_reconcile::inspect_agent_reconciliation,
            agent_reconcile::run_agent_reconciliation,
            list_agent_work_items, create_agent_work_item, update_agent_work_item, answer_agent_work_item, delete_agent_work_item, agent_cockpit_summary, list_agent_work_links,
            list_agent_suggestions,
            create_agent_suggestion,
            update_agent_suggestion,
            resolve_agent_suggestion,
            delete_agent_suggestion,
            accept_agent_suggestion,
            dismiss_agent_suggestion,
            clear_dismissed_suggestions,
            list_agent_groups,
            create_agent_group,
            update_agent_group,
            delete_agent_group,
            load_agent_group_messages, post_agent_group_message, stop_agent_group_cascade,
            list_agent_campaigns,
            save_agent_campaign,
            delete_agent_campaign,
            start_agent_campaign,
            pause_agent_campaign,
            resume_agent_campaign,
            approve_campaign_proposal,
            list_campaign_slices,
            accept_campaign_slice,
            accept_all_ready_campaign_slices,
            reject_campaign_slice,
            get_campaign_review_digest,
            draft_campaign_from_roadmap,
            upsert_campaign_focus,
            request_campaign_launch,
            mandates::list_mandates,
            mandates::create_mandate,
            mandates::approve_mandate,
            mandates::reject_mandate,
            mandates::update_mandate_status,
            mandates::record_mandate_spend,
            mandates::classify_work_lane_cmd,
            mandates::get_free_lane_budget,
            mandates::set_free_lane_budget,
            argos_brief::get_argos_brief,
            argos_brief::batch_answer_argos_needs_you, argos_brief::create_argos_reminder, argos_brief::list_argos_reminders,
            argos_brief::cancel_argos_reminder, argos_brief::evaluate_due_argos_reminders,
            app_lifecycle::app_lifecycle_get_settings, app_lifecycle::app_lifecycle_update_settings, app_lifecycle::app_lifecycle_quit_summary, app_lifecycle::app_lifecycle_hide_to_tray, app_lifecycle::app_lifecycle_request_quit,
            app_lifecycle::app_lifecycle_power_state, app_lifecycle::app_lifecycle_crash_report_get, app_lifecycle::app_lifecycle_crash_report_dismiss, app_lifecycle::app_lifecycle_consume_launch_intent, remote::sync_controls::remote_sync_policy_get, remote::sync_controls::remote_sync_policy_set,
        ]);
        let mut context = tauri::generate_context!();
        if cfg!(debug_assertions) { context.config_mut().identifier = "dev.kite.code.dev".to_string(); }
        log_trace(&format!("[PID {}] Building Tauri context id={}", pid, context.config().identifier));
        let app = builder.build(context).expect("error while building Kite Code application");

    log_trace(&format!("[PID {}] Tauri application built successfully, running event loop", pid));

    app.run(|_app_handle, event| {
        match event {
            tauri::RunEvent::ExitRequested { code, .. } => {
                log_trace(&format!("App ExitRequested with code: {:?}, exiting cleanly", code));
                crate::audio_ducking::restore_audio_immediate();
                crate::voice_audio::offline_stt::shutdown_warm_whisper_server();
                crate::browser_cdp::shutdown_managed_headless_chromium(); crate::blood_browser::shutdown_blood_browser_runtime();
                crate::plugin_runtime::shutdown_plugin_runtime(); crate::services_hub_ipc::shutdown_all_managed_services(); crate::android_grpc_stream::shutdown_all_android_streams(); crate::mobile_emulator::shutdown_all_mobile_emulators();
                crate::remote::shutdown_remote_node_sessions();
                crate::remote::shutdown_remote_gateway();
                crate::operator_runtime::shutdown_warm_operator_sessions();
                crate::chat::title_gen::shutdown_warm_title_worker();
                crate::dispatch_wire::shutdown_gui_bridge();
                crate::persist::flush_persist_async();
                crate::app_lifecycle::crash_and_launch::clear_running_sentinel();
                crate::core_daemon::on_client_window_close();
            }
            tauri::RunEvent::Exit => {
                log_trace("App RunEvent::Exit, detaching GUI from persistent core");
                crate::audio_ducking::restore_audio_immediate();
                crate::voice_audio::offline_stt::shutdown_warm_whisper_server();
                crate::browser_cdp::shutdown_managed_headless_chromium(); crate::blood_browser::shutdown_blood_browser_runtime();
                crate::plugin_runtime::shutdown_plugin_runtime(); crate::services_hub_ipc::shutdown_all_managed_services(); crate::android_grpc_stream::shutdown_all_android_streams(); crate::mobile_emulator::shutdown_all_mobile_emulators();
                crate::remote::shutdown_remote_node_sessions();
                crate::remote::shutdown_remote_gateway();
                crate::operator_runtime::shutdown_warm_operator_sessions();
                crate::chat::title_gen::shutdown_warm_title_worker();
                crate::dispatch_wire::shutdown_gui_bridge();
                crate::persist::flush_persist_async();
                crate::app_lifecycle::crash_and_launch::clear_running_sentinel();
                crate::core_daemon::on_client_window_close();
            }
            tauri::RunEvent::MainEventsCleared => {}
            _other => {}
        }
    });
}
