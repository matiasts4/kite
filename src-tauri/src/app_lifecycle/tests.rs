use super::autostart::{
    build_linux_systemd_unit, build_macos_launch_agent_plist, build_windows_reg_command_value,
};
use super::crash_and_launch::{
    clear_running_sentinel_in, init_running_sentinel_in, parse_single_instance_intent,
    redact_home_paths, RunningSentinel,
};
use super::{
    build_quit_summary, load_settings_from, save_settings_to, AppLifecycleSettings, CloseBehavior,
};
use std::fs;
use std::path::{Path, PathBuf};

fn temp_test_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "kite-app-lifecycle-test-{label}-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

#[test]
fn close_behavior_serde_and_parse() {
    assert_eq!(CloseBehavior::default(), CloseBehavior::Tray);
    assert_eq!(CloseBehavior::parse("TRAY").unwrap(), CloseBehavior::Tray);
    assert_eq!(CloseBehavior::parse("quit").unwrap(), CloseBehavior::Quit);
    assert_eq!(CloseBehavior::parse("Ask").unwrap(), CloseBehavior::Ask);
    assert!(CloseBehavior::parse("invalid").is_err());

    let serialized = serde_json::to_string(&CloseBehavior::Ask).unwrap();
    assert_eq!(serialized, "\"ask\"");
}

#[test]
fn app_lifecycle_settings_round_trip() {
    let dir = temp_test_dir("settings");
    let path = dir.join("app-lifecycle.json");

    let defaults = load_settings_from(&path);
    assert_eq!(defaults, AppLifecycleSettings::default());
    assert_eq!(defaults.close_behavior, CloseBehavior::Tray);
    assert!(!defaults.launch_daemon_on_login);
    assert!(defaults.pause_on_battery);
    assert!(defaults.throttle_when_hidden);

    let updated = AppLifecycleSettings {
        close_behavior: CloseBehavior::Ask,
        launch_daemon_on_login: true,
        pause_on_battery: false,
        throttle_when_hidden: false,
    };
    save_settings_to(&path, &updated).expect("save settings");
    let loaded = load_settings_from(&path);
    assert_eq!(loaded, updated);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn build_quit_summary_counts_and_confirmation() {
    let safe_quit = build_quit_summary(2, true, 0, 0);
    assert_eq!(safe_quit.continues_in_daemon_count, 3);
    assert_eq!(safe_quit.stops_locally_count, 0);
    assert!(!safe_quit.should_confirm);
    assert_eq!(
        safe_quit.continues_in_daemon_labels,
        vec![
            "2 daemon terminals".to_string(),
            "Remote control gateway".to_string()
        ]
    );
    assert!(safe_quit.stops_locally_labels.is_empty());

    let confirm_quit = build_quit_summary(1, false, 1, 2);
    assert_eq!(confirm_quit.continues_in_daemon_count, 1);
    assert_eq!(confirm_quit.stops_locally_count, 3);
    assert!(confirm_quit.should_confirm);
    assert_eq!(
        confirm_quit.stops_locally_labels,
        vec![
            "1 active agent turn".to_string(),
            "2 managed services".to_string()
        ]
    );
}

#[test]
fn autostart_builders_and_sanitization() {
    let win_val = build_windows_reg_command_value(Path::new(r"C:\Program Files\Kite\kite.exe"))
        .expect("windows reg value");
    assert_eq!(win_val, "\"C:\\Program Files\\Kite\\kite.exe\" --core-daemon");
    assert!(build_windows_reg_command_value(Path::new("bad\"path.exe")).is_err());

    let plist = build_macos_launch_agent_plist(Path::new("/Applications/Kite & Co/kite"))
        .expect("macos plist");
    assert!(plist.contains("<string>dev.kite.core-daemon</string>"));
    assert!(plist.contains("<string>/Applications/Kite &amp; Co/kite</string>"));
    assert!(plist.contains("<key>RunAtLoad</key>"));

    let unit = build_linux_systemd_unit(
        Path::new("/opt/kite%20/kite"),
        "/usr/local/bin:relative/bin:/bin\nrm -rf /:/usr/bin",
    )
    .expect("linux unit");
    assert!(unit.contains("Environment=\"PATH=/usr/local/bin:/usr/bin\""));
    assert!(unit.contains("ExecStart=\"/opt/kite%%20/kite\" --core-daemon"));
    assert!(!unit.contains("relative/bin"));
    assert!(!unit.contains("rm -rf"));
}

#[test]
fn running_sentinel_detects_unclean_exit_and_redacts_home_paths() {
    let dir = temp_test_dir("sentinel");
    let sentinel_path = dir.join("running.json");
    let crash_log_path = dir.join("crash.log");

    let first = init_running_sentinel_in(&sentinel_path, &crash_log_path, 1000, 42, "0.1.0");
    assert!(first.is_none());
    assert!(sentinel_path.exists());

    let prev: RunningSentinel =
        serde_json::from_str(&fs::read_to_string(&sentinel_path).unwrap()).unwrap();
    assert_eq!(prev.pid, 42);

    let home_sample = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| "/home/tester".to_string());
    fs::write(&crash_log_path, format!("panic at {home_sample}/secret/file.rs")).unwrap();

    let second = init_running_sentinel_in(&sentinel_path, &crash_log_path, 2000, 99, "0.1.1")
        .expect("should detect previous unclean exit");
    assert_eq!(second.previous_pid, 42);
    assert_eq!(second.previous_version, "0.1.0");
    assert_eq!(second.previous_started_at_ms, 1000);
    assert_eq!(second.detected_at_ms, 2000);
    assert!(!second.crash_log_tail.contains(&home_sample));
    assert!(second.crash_log_tail.contains('~'));

    let redacted = redact_home_paths(&format!("path={home_sample}/work"));
    assert!(!redacted.contains(&home_sample));

    // Clearing sentinel on planned restart/update/shutdown prevents false-positive crash report on next boot.
    clear_running_sentinel_in(&sentinel_path);
    assert!(!sentinel_path.exists());
    let after_clean_restart =
        init_running_sentinel_in(&sentinel_path, &crash_log_path, 3000, 100, "0.1.2");
    assert!(
        after_clean_restart.is_none(),
        "planned restart/update after clear_running_sentinel_in must not raise a crash report"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn parse_single_instance_intent_handles_thread_url_and_workspace() {
    let dir = temp_test_dir("intent");
    let sub = dir.join("workspace");
    fs::create_dir_all(&sub).unwrap();

    let args = vec![
        "kite-code.exe".to_string(),
        "--daemon".to_string(),
        "--thread".to_string(),
        "thr-123".to_string(),
        "kite://open?panel=agents".to_string(),
        "workspace".to_string(),
    ];
    let intent = parse_single_instance_intent(&args, dir.to_str().unwrap(), 5555)
        .expect("expected launch intent");
    assert_eq!(intent.thread_id.as_deref(), Some("thr-123"));
    assert_eq!(
        intent.deep_link_url.as_deref(),
        Some("kite://open?panel=agents")
    );
    assert!(intent.workspace_path.is_some());
    assert_eq!(intent.received_at_ms, 5555);

    let eq_args = vec!["kite".to_string(), "--thread=thr-456".to_string()];
    let eq_intent = parse_single_instance_intent(&eq_args, "", 7777).expect("thread= intent");
    assert_eq!(eq_intent.thread_id.as_deref(), Some("thr-456"));
    assert!(eq_intent.workspace_path.is_none());

    let empty = parse_single_instance_intent(&["kite".to_string(), "--daemon".to_string()], "", 1);
    assert!(empty.is_none());

    let _ = fs::remove_dir_all(&dir);
}
