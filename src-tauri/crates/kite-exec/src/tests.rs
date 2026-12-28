use super::*;
use std::sync::atomic::Ordering;

#[cfg(windows)]
#[test]
fn captures_stdout_and_exit_code_without_a_visible_console() {
    let out = run(
        Path::new("cmd.exe"),
        &["/c", "echo kite-hidden-exec"],
        Duration::from_secs(10),
    )
    .expect("hidden exec should start");
    assert!(out.success(), "unexpected output: {:?}", out);
    assert!(out.stdout_lossy().contains("kite-hidden-exec"));
    assert!(out.stdout_smart().text.contains("kite-hidden-exec"));
}

#[cfg(windows)]
#[test]
fn reports_non_zero_exit_codes() {
    let out = run(
        Path::new("cmd.exe"),
        &["/c", "exit 7"],
        Duration::from_secs(10),
    )
    .expect("hidden exec should start");
    assert_eq!(out.code, Some(7));
    assert!(!out.success());
}

#[cfg(windows)]
#[test]
fn kills_processes_that_run_past_the_timeout() {
    let out = run(
        Path::new("powershell.exe"),
        &["-NoProfile", "-Command", "Start-Sleep -Seconds 30"],
        Duration::from_millis(600),
    )
    .expect("hidden exec should start");
    assert!(out.timed_out);
    assert_eq!(out.code, None);
}

#[cfg(windows)]
#[test]
fn cooperative_cancel_aborts_running_process_promptly() {
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_trigger = Arc::clone(&cancel);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        cancel_trigger.store(true, Ordering::Relaxed);
    });
    let started = std::time::Instant::now();
    let out = run_in_dir_with_env(
        Path::new("powershell.exe"),
        &["-NoProfile", "-Command", "Start-Sleep -Seconds 30"],
        None,
        &[],
        Duration::from_secs(20),
        Some(&cancel),
    )
    .expect("run_in_dir_with_env should start");
    let elapsed = started.elapsed();
    assert_eq!(out.code, None);
    assert!(!out.timed_out);
    assert!(elapsed < Duration::from_secs(4), "took {elapsed:?}");
}

#[cfg(windows)]
#[test]
fn streaming_child_captures_output() {
    use std::io::Read;
    let mut child = spawn_streaming(
        Path::new("cmd.exe"),
        &["/c", "echo streaming-test-ok"],
        None,
    )
    .expect("streaming child should start");
    let mut text = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        stdout.read_to_string(&mut text).unwrap();
    }
    let code = child.wait().unwrap();
    assert_eq!(code, 0);
    assert!(text.contains("streaming-test-ok"));
}

#[cfg(windows)]
#[test]
fn streaming_reap_descendants_prevents_pipe_join_hang() {
    use std::io::Read;
    let mut child = spawn_streaming(
        Path::new("powershell.exe"),
        &[
            "-NoProfile",
            "-Command",
            "Start-Process -FilePath 'cmd.exe' -ArgumentList '/c ping -n 20 127.0.0.1 >nul' -WindowStyle Hidden; Write-Output 'primary-done'",
        ],
        None,
    )
    .expect("streaming powershell should start");
    let mut stdout = child.stdout.take().expect("stdout");
    let reader_thread = std::thread::spawn(move || {
        let mut buf = String::new();
        let _ = stdout.read_to_string(&mut buf);
        buf
    });
    let code = child.wait().expect("wait primary");
    assert_eq!(code, 0);
    let started = std::time::Instant::now();
    child.reap_descendants();
    let text = reader_thread.join().expect("reader thread should join");
    let elapsed = started.elapsed();
    assert!(text.contains("primary-done"), "got: {text:?}");
    assert!(elapsed < Duration::from_secs(3), "join waited {elapsed:?}");
}

#[cfg(windows)]
#[test]
fn windows_environment_block_overrides_case_insensitively_and_sorts() {
    let base = vec![
        ("Path".to_string(), r"C:\Windows\System32".to_string()),
        ("FOO_BAR".to_string(), "1".to_string()),
        ("FOOBAZ".to_string(), "2".to_string()),
        ("Z_KEEP".to_string(), "1".to_string()),
    ];
    let block = super::windows_impl::build_windows_environment_block(
        base,
        &[
            ("PATH", r"C:\Kite\bin;C:\Windows\System32"),
            ("KITE_DISPATCH", "1"),
        ],
    );
    assert!(block.ends_with(&[0, 0]));
    let decoded = String::from_utf16_lossy(&block);
    let entries: Vec<&str> = decoded
        .split('\0')
        .filter(|entry| !entry.is_empty())
        .collect();
    assert_eq!(
        entries,
        vec![
            "AGY_CLI_DISABLE_AUTO_UPDATE=true",
            "FOOBAZ=2",
            "FOO_BAR=1",
            "KITE_DISPATCH=1",
            r"PATH=C:\Kite\bin;C:\Windows\System32",
            "Z_KEEP=1",
        ]
    );
}

#[cfg(windows)]
#[test]
fn spawn_streaming_with_env_injects_vars_without_mutating_parent_env() {
    use std::io::Read;
    let sentinel_key = "KITE_TEST_CHILD_ONLY_SENTINEL";
    assert!(
        std::env::var_os(sentinel_key).is_none(),
        "test expects sentinel var to be absent in parent"
    );
    let mut child = spawn_streaming_with_env(
        Path::new("cmd.exe"),
        &["/c", "echo %KITE_TEST_CHILD_ONLY_SENTINEL%"],
        None,
        &[(sentinel_key, "child-scoped-value-42")],
    )
    .expect("streaming child with env should start");
    let mut text = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        stdout.read_to_string(&mut text).unwrap();
    }
    let code = child.wait().unwrap();
    assert_eq!(code, 0);
    assert!(text.contains("child-scoped-value-42"), "got stdout: {text:?}");
    assert!(
        std::env::var_os(sentinel_key).is_none(),
        "child extra_env must never mutate parent process environment"
    );
}

#[cfg(windows)]
#[test]
fn job_object_kills_descendant_process_tree_on_kill() {
    use std::io::{BufRead, BufReader};

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> *mut std::ffi::c_void;
    }
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;

    fn is_pid_alive(pid: u32) -> bool {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return false;
            }
            let mut code: u32 = 0;
            let ok = windows_impl::GetExitCodeProcess(h, &mut code);
            windows_impl::close(h);
            ok != 0 && code == STILL_ACTIVE
        }
    }

    let mut child = spawn_streaming(
        Path::new("powershell.exe"),
        &[
            "-NoProfile",
            "-Command",
            "$p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c ping -n 30 127.0.0.1 >nul' -PassThru -WindowStyle Hidden; Write-Output ('CHILD_PID=' + $p.Id); Start-Sleep -Seconds 30",
        ],
        None,
    )
    .expect("streaming powershell should start");

    let stdout = child.stdout.take().expect("stdout pipe");
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    let mut descendant_pid: Option<u32> = None;
    while reader.read_line(&mut line).unwrap_or(0) > 0 {
        if let Some(rest) = line.trim().strip_prefix("CHILD_PID=") {
            descendant_pid = rest.trim().parse::<u32>().ok();
            break;
        }
        line.clear();
    }
    let descendant_pid = descendant_pid.expect("should report spawned descendant PID");
    assert!(is_pid_alive(descendant_pid), "descendant should be alive before kill()");

    child.kill().expect("kill should succeed");
    let _ = child.wait();

    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    while is_pid_alive(descendant_pid) && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        !is_pid_alive(descendant_pid),
        "descendant process (pid {descendant_pid}) survived HiddenChild::kill() — Job Object cleanup missing"
    );
}

#[cfg(windows)]
#[test]
fn run_kills_leaked_descendant_holding_stdout_pipe_on_exit() {
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> *mut std::ffi::c_void;
    }
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;

    fn is_pid_alive(pid: u32) -> bool {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return false;
            }
            let mut code: u32 = 0;
            let ok = windows_impl::GetExitCodeProcess(h, &mut code);
            windows_impl::close(h);
            ok != 0 && code == STILL_ACTIVE
        }
    }

    let started = std::time::Instant::now();
    let out = run(
        Path::new("powershell.exe"),
        &[
            "-NoProfile",
            "-Command",
            "$p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c ping -n 10 127.0.0.1 >nul' -PassThru -WindowStyle Hidden; Write-Output ('CHILD_PID=' + $p.Id)",
        ],
        Duration::from_secs(15),
    )
    .expect("hidden_exec::run should succeed");
    let elapsed = started.elapsed();

    let stdout = out.stdout_lossy();
    let descendant_pid = stdout
        .lines()
        .find_map(|line| line.trim().strip_prefix("CHILD_PID="))
        .and_then(|v| v.trim().parse::<u32>().ok())
        .expect("should report spawned descendant PID");

    assert!(out.success(), "main powershell exited cleanly: {out:?}");
    assert!(
        out.reaped_helpers > 0,
        "expected reaped_helpers > 0, got {:?}",
        out
    );
    assert!(
        elapsed < Duration::from_secs(6),
        "hidden_exec::run waited {elapsed:?} for leaked descendant (pid {descendant_pid})"
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(2);
    while is_pid_alive(descendant_pid) && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        !is_pid_alive(descendant_pid),
        "leaked descendant (pid {descendant_pid}) survived hidden_exec::run()"
    );
}

#[cfg(windows)]
#[test]
fn run_in_dir_uses_requested_working_directory_and_wraps_batch_or_npm_commands() {
    let unique_suffix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "kite-hidden-cwd-{}-{}",
        std::process::id(),
        unique_suffix
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let out = run_in_dir(
        Path::new("cmd.exe"),
        &["/c", "cd"],
        Some(&dir),
        Duration::from_secs(10),
    )
    .expect("run_in_dir should succeed");
    assert!(out.success());
    let reported = out.stdout_lossy().trim().to_string();
    let canon_dir = dir.canonicalize().unwrap_or_else(|_| dir.clone());
    let canon_rep = Path::new(&reported)
        .canonicalize()
        .unwrap_or_else(|_| std::path::PathBuf::from(&reported));
    assert_eq!(canon_rep, canon_dir);
    let _ = std::fs::remove_dir_all(&dir);

    assert!(windows_impl::needs_cmd_wrapper(Path::new("npx")));
    assert!(windows_impl::needs_cmd_wrapper(Path::new("npm")));
    assert!(windows_impl::needs_cmd_wrapper(Path::new("C:\\tools\\claude.cmd")));
    assert!(windows_impl::needs_cmd_wrapper(Path::new("script.BAT")));
    assert!(!windows_impl::needs_cmd_wrapper(Path::new("git.exe")));
    assert!(!windows_impl::needs_cmd_wrapper(Path::new("cargo")));

    let cmd_utf16 = windows_impl::command_line(Path::new("npx"), &["tsc", "--noEmit"]);
    let decoded = String::from_utf16_lossy(&cmd_utf16);
    assert!(
        decoded.starts_with("cmd.exe /d /s /c \"npx tsc --noEmit\""),
        "got: {decoded}"
    );
}

#[cfg(windows)]
#[test]
fn cmd_shim_escapes_percent_vars_and_path_cache_tracks_shadowing() {
    let unique_suffix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let root = std::env::temp_dir().join(format!(
        "kite-exec-path-cmd-{}-{}",
        std::process::id(),
        unique_suffix
    ));
    let dir_a = root.join("a");
    let dir_b = root.join("b");
    std::fs::create_dir_all(&dir_a).unwrap();
    std::fs::create_dir_all(&dir_b).unwrap();

    let cmd_b = dir_b.join("echo-raw.cmd");
    std::fs::write(&cmd_b, "@echo off\r\necho %~1\r\n").unwrap();

    let path_val = format!("{};{}", dir_a.display(), dir_b.display());
    let resolved_first = windows_impl::resolve_program_cached(
        Path::new("echo-raw"),
        &[("PATH", path_val.as_str())],
    );
    assert!(
        resolved_first
            .to_string_lossy()
            .eq_ignore_ascii_case(&cmd_b.to_string_lossy()),
        "expected {:?} to match {:?}",
        resolved_first,
        cmd_b
    );

    // Execute the .cmd shim with a literal %PATH% argument and verify it is NOT expanded.
    let out = run_in_dir_with_env(
        Path::new("echo-raw"),
        &["%PATH%"],
        Some(&root),
        &[("PATH", path_val.as_str())],
        Duration::from_secs(10),
        None,
    )
    .expect("cmd shim run should succeed");
    assert!(out.success(), "cmd shim failed: {:?}", out);
    assert_eq!(out.stdout_lossy().trim(), "%PATH%");

    // Now drop a shadowing binary in `dir_a` and verify `PATH_CACHE` invalidates via mtime.
    std::thread::sleep(Duration::from_millis(25));
    let cmd_a = dir_a.join("echo-raw.cmd");
    std::fs::write(&cmd_a, "@echo off\r\necho shadowed\r\n").unwrap();
    let resolved_second = windows_impl::resolve_program_cached(
        Path::new("echo-raw"),
        &[("PATH", path_val.as_str())],
    );
    assert!(
        resolved_second
            .to_string_lossy()
            .eq_ignore_ascii_case(&cmd_a.to_string_lossy()),
        "expected {:?} to match {:?}",
        resolved_second,
        cmd_a
    );

    let _ = std::fs::remove_dir_all(&root);
}

#[cfg(windows)]
#[test]
fn detect_volume_fs_returns_filesystem_for_workspace_path() {
    let fs = detect_volume_fs(&std::env::temp_dir());
    assert!(fs.is_some(), "expected detected filesystem name on Windows");
}

#[cfg(windows)]
#[test]
fn run_shell_command_with_env_executes_and_passes_env() {
    let out = run_shell_command_with_env(
        "echo %KITE_SHELL_TEST_ENV%",
        None,
        &[("KITE_SHELL_TEST_ENV", "shell-ok-99")],
        Duration::from_secs(10),
        None,
    )
    .expect("shell command should run");
    assert!(out.success(), "unexpected output: {:?}", out);
    assert_eq!(out.stdout_lossy().trim(), "shell-ok-99");
}

#[cfg(windows)]
#[test]
fn cmd_wrapper_quotes_metacharacters_and_neutralizes_newlines() {
    let cmd_u16 = windows_impl::command_line(
        Path::new("npx.cmd"),
        &["foo&calc.exe", "foo|whoami", "foo>out.txt", "a\nb"],
    );
    let cmd_str = String::from_utf16_lossy(&cmd_u16[..cmd_u16.len() - 1]);
    assert!(cmd_str.contains("\"foo&calc.exe\""), "got: {cmd_str}");
    assert!(cmd_str.contains("\"foo|whoami\""), "got: {cmd_str}");
    assert!(cmd_str.contains("\"foo>out.txt\""), "got: {cmd_str}");
    assert!(!cmd_str.contains('\n'), "newline must be stripped: {cmd_str}");
    assert!(!cmd_str.contains('\r'), "cr must be stripped: {cmd_str}");

    let err = run_in_dir(
        Path::new("npx.cmd"),
        &["ok", "bad\narg"],
        None,
        Duration::from_secs(5),
    )
    .expect_err("newline in .cmd arg must fail");
    assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput);
}

#[cfg(unix)]
#[test]
fn unix_shell_timeout_reaps_descendant_process_group_promptly() {
    let started = std::time::Instant::now();
    let out = run_shell_command_with_env(
        "sleep 15",
        None,
        &[],
        Duration::from_millis(500),
        None,
    )
    .expect("unix shell command should start");
    assert!(out.timed_out, "expected timeout, got {out:?}");
    assert_eq!(out.code, None);
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "timed-out shell child held pipes open for {:?}",
        started.elapsed()
    );
}
