use super::*;
use uuid::Uuid;

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "kite-services-hub-{label}-{}-{}",
            std::process::id(),
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self { path: dir }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn enforces_runner_allowlist_and_blocks_shell_injection() {
    for allowed in ["npm", "pnpm", "yarn", "bun", "cargo", "make", "node", "python"] {
        assert!(validate_runner(allowed).is_ok());
    }
    for blocked in ["sh", "bash", "cmd", "powershell", "pwsh", "rm", ""] {
        assert!(validate_runner(blocked).is_err());
    }

    assert_eq!(
        parse_runner_args("npm", "npm run dev").unwrap(),
        vec!["run", "dev"]
    );
    assert_eq!(
        parse_runner_args("node", "node -e \"console.log('hi')\"").unwrap(),
        vec!["-e", "console.log('hi')"]
    );

    assert!(parse_runner_args("npm", "npm run dev && calc").is_err());
    assert!(parse_runner_args("node", "node app.js; rm -rf /").is_err());
    assert!(parse_runner_args("python", "python -c 'x' | cat").is_err());
    assert!(parse_runner_args("cargo", "cargo test > out.txt").is_err());

    // Quoted metacharacters must be rejected for .cmd-wrapped runners.
    assert!(parse_runner_args("npm", "npm run \"dev & calc\"").is_err());
    assert!(parse_runner_args("pnpm", "pnpm test 'a|b'").is_err());
    assert!(parse_runner_args("yarn", "yarn run \"a%PATH%\"").is_err());
    assert!(parse_runner_args("bun", "bun run \"a^b(c)!d\"").is_err());

    // UNC workspace paths must be rejected before canonicalize.
    assert!(validate_workspace_dir("\\\\attacker.example\\share\\ws").is_err());
    assert!(validate_workspace_dir("//attacker.example/share/ws").is_err());
}

#[test]
fn detects_localhost_ports_from_service_log_lines() {
    assert_eq!(
        extract_localhost_ports("  ➜  Local:   http://localhost:5173/"),
        vec![5173]
    );
    assert_eq!(
        extract_localhost_ports("Server listening on 127.0.0.1:8080 and 0.0.0.0:9090"),
        vec![8080, 9090]
    );
    assert_eq!(extract_localhost_ports("Listening on :3000"), vec![3000]);
    assert!(extract_localhost_ports("2026-12-16 12:34:56 INFO ready").is_empty());
}

#[test]
fn bounds_log_ring_buffer_to_500_lines() {
    let mut state = ServiceRuntimeState {
        id: "test:ring".to_string(),
        workspace_key: "ws".to_string(),
        name: "ring".to_string(),
        command: "node -v".to_string(),
        runner: "node".to_string(),
        status: "running".to_string(),
        pid: Some(1234),
        exit_code: None,
        detected_ports: Vec::new(),
        started_at_ms: Some(1),
        stop_requested: false,
        logs: VecDeque::new(),
    };

    for idx in 0..650 {
        state.push_log("stdout", format!("line-{idx}"));
    }

    assert_eq!(state.logs.len(), MAX_LOG_LINES);
    assert_eq!(state.logs.front().unwrap().text, "line-150");
    assert_eq!(state.logs.back().unwrap().text, "line-649");
}

#[test]
fn lists_discovered_scripts_and_merges_managed_service_lifecycle() {
    let tmp = TempDirGuard::new("lifecycle");
    fs::write(
        tmp.path.join("package.json"),
        r#"{ "name": "svc-demo", "scripts": { "dev": "vite", "test": "vitest run" } }"#,
    )
    .unwrap();
    let ws = tmp.path.to_string_lossy().into_owned();

    let snapshot = services_hub_list_sync(&ws).expect("list services hub");
    assert!(snapshot.services.iter().any(|s| s.id == "npm:dev" && s.status == "stopped"));
    assert!(snapshot.services.iter().any(|s| s.id == "npm:test" && s.status == "stopped"));

    // Spawn a short-lived node process if node is installed in the test environment.
    if let Ok(started) = services_hub_start_sync(
        &ws,
        "custom:echo",
        "Echo Probe",
        "node -e \"console.log('ready http://localhost:4321'); setTimeout(() => {}, 3000)\"",
        "node",
    ) {
        assert_eq!(started.status, "running");
        assert!(started.pid.is_some());

        std::thread::sleep(Duration::from_millis(250));
        let logs = services_hub_logs_sync(&ws, "custom:echo", Some(50)).expect("read logs");
        assert!(logs.total_lines >= 1);

        let stopped = services_hub_stop_sync(&ws, "custom:echo").expect("stop service");
        assert_eq!(stopped.status, "stopped");
        assert_eq!(stopped.pid, None);
    }

    shutdown_all_managed_services();
}
