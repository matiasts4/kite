use std::collections::{HashSet, VecDeque};
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::chat::persistent::controls::PersistentControls;
use crate::chat::session::{SessionMode, SessionTransport, TransportEvent, TransportSpec};

use super::*;

#[derive(Default)]
struct MemoryPipeBuffer {
    bytes: VecDeque<u8>,
    closed: bool,
}

#[derive(Clone)]
struct MemoryPipeReader {
    inner: Arc<(Mutex<MemoryPipeBuffer>, Condvar)>,
}

#[derive(Clone)]
struct MemoryPipeWriter {
    inner: Arc<(Mutex<MemoryPipeBuffer>, Condvar)>,
}

fn memory_pipe() -> (MemoryPipeWriter, MemoryPipeReader) {
    let inner = Arc::new((Mutex::new(MemoryPipeBuffer::default()), Condvar::new()));
    (
        MemoryPipeWriter {
            inner: Arc::clone(&inner),
        },
        MemoryPipeReader { inner },
    )
}

impl MemoryPipeWriter {
    fn close(&self) {
        let (lock, cv) = &*self.inner;
        if let Ok(mut guard) = lock.lock() {
            guard.closed = true;
            cv.notify_all();
        }
    }
}

impl Write for MemoryPipeWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let (lock, cv) = &*self.inner;
        let mut guard = lock
            .lock()
            .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "pipe lock poisoned"))?;
        if guard.closed {
            return Err(io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"));
        }
        guard.bytes.extend(buf);
        cv.notify_all();
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for MemoryPipeWriter {
    fn drop(&mut self) {
        self.close();
    }
}

impl Read for MemoryPipeReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let (lock, cv) = &*self.inner;
        let mut guard = lock
            .lock()
            .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "pipe lock poisoned"))?;
        loop {
            if !guard.bytes.is_empty() {
                let mut count = 0;
                while count < buf.len() {
                    if let Some(byte) = guard.bytes.pop_front() {
                        buf[count] = byte;
                        count += 1;
                    } else {
                        break;
                    }
                }
                return Ok(count);
            }
            if guard.closed {
                return Ok(0);
            }
            guard = cv
                .wait(guard)
                .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "pipe lock poisoned"))?;
        }
    }
}

#[derive(Clone, Default)]
struct RecordedServerTrace {
    inbound_frames: Arc<Mutex<Vec<Value>>>,
    spawned_args: Arc<Mutex<Vec<Vec<String>>>>,
    spawned_envs: Arc<Mutex<Vec<Vec<(String, String)>>>>,
}

impl RecordedServerTrace {
    fn push_frame(&self, frame: Value) {
        if let Ok(mut guard) = self.inbound_frames.lock() {
            guard.push(frame);
        }
    }

    fn frames(&self) -> Vec<Value> {
        self.inbound_frames
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }
}

type ServerHandler =
    Arc<dyn Fn(Value, &mut MemoryPipeWriter, &RecordedServerTrace) + Send + Sync>;

#[derive(Clone)]
struct MockAcpSpawner {
    spawns: Arc<AtomicUsize>,
    trace: RecordedServerTrace,
    handler: ServerHandler,
}

impl std::fmt::Debug for MockAcpSpawner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MockAcpSpawner")
            .field("spawns", &self.spawns.load(Ordering::SeqCst))
            .finish()
    }
}

impl MockAcpSpawner {
    fn new(handler: ServerHandler) -> Self {
        Self {
            spawns: Arc::new(AtomicUsize::new(0)),
            trace: RecordedServerTrace::default(),
            handler,
        }
    }
}

impl AcpProcessSpawner for MockAcpSpawner {
    fn spawn(
        &self,
        _program: &Path,
        args: &[String],
        _cwd: Option<&Path>,
        extra_env: &[(String, String)],
    ) -> Result<SpawnedAcpProcess, String> {
        self.spawns.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut g) = self.trace.spawned_args.lock() {
            g.push(args.to_vec());
        }
        if let Ok(mut g) = self.trace.spawned_envs.lock() {
            g.push(extra_env.to_vec());
        }

        let (c2s_writer, c2s_reader) = memory_pipe();
        let (mut s2c_writer, s2c_reader) = memory_pipe();
        let kill_writer = s2c_writer.clone();
        let handler = Arc::clone(&self.handler);
        let trace = self.trace.clone();

        std::thread::spawn(move || {
            let mut reader = std::io::BufReader::new(c2s_reader);
            let mut line = String::new();
            loop {
                line.clear();
                match std::io::BufRead::read_line(&mut reader, &mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                            trace.push_frame(val.clone());
                            handler(val, &mut s2c_writer, &trace);
                        }
                    }
                }
            }
            s2c_writer.close();
        });

        Ok(SpawnedAcpProcess {
            stdin: Box::new(c2s_writer),
            stdout: Box::new(s2c_reader),
            stderr: None,
            child: None,
            killer: Some(Box::new(move || {
                kill_writer.close();
            })),
        })
    }
}

fn send_json(writer: &mut MemoryPipeWriter, val: Value) {
    let line = format!("{val}\n");
    let _ = writer.write_all(line.as_bytes());
    let _ = writer.flush();
}

fn wait_for_events(
    session: &mut dyn SessionTransport,
    predicate: impl Fn(&[TransportEvent]) -> bool,
) -> Vec<TransportEvent> {
    let mut collected = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        let batch = session.drain();
        collected.extend(batch);
        if predicate(&collected) {
            return collected;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    collected
}

fn test_transport_spec(driver: &str, cwd: Option<&str>, resume_handle: Option<&str>) -> TransportSpec {
    TransportSpec {
        session_id: "sess-test-1".to_string(),
        driver: driver.to_string(),
        working_directory: cwd.map(str::to_string),
        mode: SessionMode::Persistent,
        recipe_revision: None,
        resume_handle: resume_handle.map(str::to_string),
        extra_env: Vec::new(),
    }
}

#[test]
fn registry_contains_all_19_acp_agents_with_exact_specs() {
    let specs = all_acp_specs();
    assert_eq!(specs.len(), 19);

    let expected_ids = [
        "antigravity",
        "grok",
        "cursor",
        "copilot",
        "kimi",
        "droid",
        "opencode",
        "opencode2",
        "kiro",
        "cline",
        "goose",
        "qwen-code",
        "hermes",
        "aug",
        "devin",
        "omp",
        "kilo",
        "mimo-code",
        "codebuddy",
    ];
    let mut seen = HashSet::new();
    for id in expected_ids {
        let spec = acp_spec(id).unwrap_or_else(|| panic!("missing spec {id}"));
        assert!(seen.insert(spec.id), "duplicate spec id {}", spec.id);
        assert!(!spec.display_name.is_empty());
        assert!(!spec.command.is_empty());
        assert!(!spec.acp_args.is_empty());
        assert!(!spec.account_home_var.is_empty());
        assert!(!spec.auth_recovery.is_empty());
        assert!(is_acp_provider(id));
    }
    assert!(acp_spec("  GROK ").is_some());
    assert!(acp_spec("unknown-provider").is_none());

    let agy = acp_spec("antigravity").unwrap();
    assert_eq!(agy.command, "agy");
    assert_eq!(agy.acp_args, &["acp", "--stdio", "--disable-telemetry"]);
    assert_eq!(agy.account_home_var, "GEMINI_HOME");
    assert!(agy.multiplex);
    assert!(agy.supports_session_mode);

    let grok = acp_spec("grok").unwrap();
    assert_eq!(grok.command, "grok");
    assert_eq!(grok.acp_args, &["agent", "stdio"]);
    assert_eq!(grok.permission_mode_flag, Some("--permission-mode"));
    assert!(grok.permission_flag_before_acp_args);
    assert_eq!(grok.min_version, Some("1.0.77"));
    assert_eq!(grok.account_home_var, "GROK_HOME");
    assert!(grok.multiplex);
    assert!(grok.models.wrapped_config_value);
    assert_eq!(
        grok.build_args(Some("fullAccess")),
        vec!["--permission-mode", "bypassPermissions", "agent", "stdio"]
    );
    assert_eq!(
        grok.build_args(Some("readOnly")),
        vec!["--permission-mode", "default", "agent", "stdio"]
    );

    let cursor = acp_spec("cursor").unwrap();
    assert_eq!(cursor.command, "cursor-agent");
    assert_eq!(cursor.acp_args, &["--disable-auto-update", "acp"]);
    assert_eq!(cursor.account_home_var, "CURSOR_CONFIG_DIR");
    assert!(!cursor.multiplex);

    let copilot = acp_spec("copilot").unwrap();
    assert_eq!(copilot.command, "copilot");
    assert_eq!(copilot.acp_args, &["--acp"]);
    assert_eq!(copilot.env_to_strip, &["COPILOT_ALLOW_ALL"]);
    assert_eq!(copilot.min_version, Some("1.0.88"));
    assert_eq!(copilot.account_home_var, "COPILOT_HOME");
    let built_copilot_env = copilot.build_env(&[
        ("COPILOT_ALLOW_ALL".to_string(), "1".to_string()),
        ("COPILOT_HOME".to_string(), "/tmp/cop".to_string()),
    ]);
    assert!(!built_copilot_env.iter().any(|(k, _)| k == "COPILOT_ALLOW_ALL"));
    assert!(built_copilot_env
        .iter()
        .any(|(k, v)| k == "COPILOT_HOME" && v == "/tmp/cop"));

    let kimi = acp_spec("kimi").unwrap();
    assert_eq!(kimi.command, "kimi");
    assert_eq!(kimi.acp_args, &["acp"]);
    assert_eq!(kimi.min_version, Some("2.5.0"));
    assert_eq!(kimi.account_home_var, "KIMI_CODE_HOME");
    assert!(!kimi.supports_session_mode);

    let droid = acp_spec("droid").unwrap();
    assert_eq!(droid.command, "droid");
    assert_eq!(droid.acp_args, &["exec", "--output-format", "acp"]);
    assert_eq!(droid.min_version, Some("0.236.0"));
    assert_eq!(droid.account_home_var, "FACTORY_HOME_OVERRIDE");

    let opencode = acp_spec("opencode").unwrap();
    assert_eq!(opencode.command, "opencode");
    assert_eq!(opencode.acp_args, &["acp"]);
    assert_eq!(opencode.account_home_var, "XDG_DATA_HOME");

    let opencode2 = acp_spec("opencode2").unwrap();
    assert_eq!(opencode2.command, "opencode2");
    assert_eq!(opencode2.acp_args, &["acp"]);
    assert_eq!(opencode2.account_home_var, "XDG_DATA_HOME");

    let kiro = acp_spec("kiro").unwrap();
    assert_eq!(kiro.command, "kiro-cli");
    assert_eq!(kiro.acp_args, &["acp", "--agent-engine", "v3", "--auth-method", "cli"]);
    assert_eq!(kiro.min_version, Some("3.1.0"));
    assert_eq!(kiro.account_home_var, "KIRO_HOME");

    let cline = acp_spec("cline").unwrap();
    assert_eq!(cline.command, "cline");
    assert_eq!(cline.acp_args, &["--acp"]);
    assert_eq!(cline.env, &[("CLINE_SESSION_BACKEND_MODE", "local")]);
    assert_eq!(cline.min_version, Some("3.0.66"));
    assert_eq!(cline.account_home_var, "CLINE_DIR");

    let goose = acp_spec("goose").unwrap();
    assert_eq!(goose.command, "goose");
    assert_eq!(goose.acp_args, &["acp"]);
    assert_eq!(goose.min_version, Some("1.42.0"));
    assert_eq!(goose.account_home_var, "GOOSE_PATH_ROOT");

    let qwen = acp_spec("qwen-code").unwrap();
    assert_eq!(qwen.command, "qwen");
    assert_eq!(qwen.acp_args, &["--acp"]);
    assert_eq!(qwen.min_version, Some("0.16.0"));
    assert_eq!(qwen.account_home_var, "QWEN_HOME");

    let hermes = acp_spec("hermes").unwrap();
    assert_eq!(hermes.command, "hermes");
    assert_eq!(hermes.acp_args, &["acp"]);
    assert_eq!(hermes.version_args, &["acp"]);
    assert_eq!(hermes.min_version, Some("0.23.0"));
    assert_eq!(hermes.account_home_var, "HERMES_HOME");

    let aug = acp_spec("aug").unwrap();
    assert_eq!(aug.command, "auggie");
    assert_eq!(aug.acp_args, &["--acp"]);
    assert_eq!(aug.min_version, Some("1.2.0"));
    assert_eq!(aug.account_home_var, "AUGMENT_CACHE_DIR");

    let devin = acp_spec("devin").unwrap();
    assert_eq!(devin.command, "devin");
    assert_eq!(devin.acp_args, &["acp", "--process-model", "in-process"]);
    assert_eq!(devin.min_version, Some("3000.14.30821"));
    assert_eq!(devin.account_home_var, "APPDATA");
    assert_eq!(devin.auth.account_home_var_unix, Some("XDG_DATA_HOME"));

    let omp = acp_spec("omp").unwrap();
    assert_eq!(omp.command, "omp");
    assert_eq!(omp.acp_args, &["acp"]);
    assert_eq!(omp.env, &[("PI_NO_PTY", "1")]);
    assert_eq!(omp.min_version, Some("17.0.5"));
    assert_eq!(omp.account_home_var, "PI_CODING_AGENT_DIR");

    let kilo = acp_spec("kilo").unwrap();
    assert_eq!(kilo.command, "kilo");
    assert_eq!(kilo.acp_args, &["acp"]);
    assert_eq!(kilo.env, &[("KILO_ENABLE_QUESTION_TOOL", "false")]);
    assert_eq!(kilo.permission_modes.resolve(Some("default")), Some("code"));
    assert_eq!(kilo.permission_modes.resolve(Some("readOnly")), Some("plan"));

    let mimo = acp_spec("mimo-code").unwrap();
    assert_eq!(mimo.command, "mimo");
    assert_eq!(mimo.acp_args, &["acp"]);
    assert_eq!(mimo.env, &[("MIMOCODE_ENABLE_QUESTION_TOOL", "false")]);
    assert_eq!(mimo.permission_modes.resolve(Some("default")), Some("code"));
    assert_eq!(mimo.permission_modes.resolve(Some("plan")), Some("plan"));

    let codebuddy = acp_spec("codebuddy").unwrap();
    assert_eq!(codebuddy.command, "codebuddy");
    assert_eq!(codebuddy.acp_args, &["--acp"]);
    assert_eq!(codebuddy.min_version, Some("2.121.0"));
    assert_eq!(codebuddy.account_home_var, "CODEBUDDY_CONFIG_DIR");
}

#[test]
fn dialect_client_capabilities_default_empty_unless_opted_in() {
    assert_eq!(AcpDialectId::Base.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::Antigravity.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::Grok.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::Cursor.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::Copilot.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::OpenCode.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::Cline.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::Goose.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::QwenCode.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::Hermes.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::Aug.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::Omp.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::Kilo.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::MimoCode.client_capabilities(), json!({}));
    assert_eq!(AcpDialectId::CodeBuddy.client_capabilities(), json!({}));

    assert_eq!(
        AcpDialectId::Kimi.client_capabilities(),
        json!({ "elicitation": { "form": {} } })
    );
    assert_eq!(
        AcpDialectId::Droid.client_capabilities(),
        json!({ "elicitation": { "form": {} } })
    );
    assert_eq!(
        AcpDialectId::Devin.client_capabilities(),
        json!({ "elicitation": { "form": {} } })
    );
    assert_eq!(
        AcpDialectId::Kiro.client_capabilities(),
        json!({ "_meta": { "kiro": { "hooks": true } } })
    );
}

#[test]
fn dialect_tool_update_normalizers_cover_all_provider_quirks() {
    // Copilot shell_exit trailer
    let copilot = AcpDialectId::Copilot.normalize_tool_update(&json!({
        "sessionUpdate": "tool_call_update",
        "status": "completed",
        "output": "fatal: bad\nshell_exit: 2"
    }));
    assert_eq!(copilot["exitCode"], json!(2));
    assert_eq!(copilot["status"], json!("failed"));

    // Droid [Process exited with code N]
    let droid = AcpDialectId::Droid.normalize_tool_update(&json!({
        "sessionUpdate": "tool_call_update",
        "status": "completed",
        "text": "tests failed\n[Process exited with code 1]"
    }));
    assert_eq!(droid["exitCode"], json!(1));
    assert_eq!(droid["status"], json!("failed"));

    // Hermes terminal result + **exit_code:**
    let hermes = AcpDialectId::Hermes.normalize_tool_update(&json!({
        "sessionUpdate": "tool_call_update",
        "status": "completed",
        "text": "terminal result\n- **exit_code:** 127"
    }));
    assert_eq!(hermes["exitCode"], json!(127));
    assert_eq!(hermes["status"], json!("failed"));

    // Aug Command exited with code N
    let aug = AcpDialectId::Aug.normalize_tool_update(&json!({
        "sessionUpdate": "tool_call_update",
        "status": "completed",
        "text": "Command exited with code 3"
    }));
    assert_eq!(aug["exitCode"], json!(3));
    assert_eq!(aug["status"], json!("failed"));

    // CodeBuddy _meta['codebuddy.ai/toolName'] & structured shell output
    let cb_in = json!({
        "sessionUpdate": "tool_call_update",
        "_meta": { "codebuddy.ai/toolName": "Bash" },
        "text": "Stdout: ok\nStderr: err line\nExit Code: 1\nSignal: SIGTERM"
    });
    assert_eq!(
        AcpDialectId::CodeBuddy.tool_name(&cb_in).as_deref(),
        Some("Bash")
    );
    let cb = AcpDialectId::CodeBuddy.normalize_tool_update(&cb_in);
    assert_eq!(cb["toolName"], json!("Bash"));
    assert_eq!(cb["stdout"], json!("ok"));
    assert_eq!(cb["stderr"], json!("err line"));
    assert_eq!(cb["exitCode"], json!(1));
    assert_eq!(cb["signal"], json!("SIGTERM"));
    assert_eq!(cb["status"], json!("failed"));

    // Kiro file:// URI normalization (Windows & Unix)
    let kiro = AcpDialectId::Kiro.normalize_tool_update(&json!({
        "sessionUpdate": "tool_call",
        "locations": [
            { "path": "file:///C:/Users/Test%20User/repo/main.rs" },
            { "uri": "file:///home/dev/app.ts" }
        ]
    }));
    assert_eq!(
        kiro["locations"][0]["path"],
        json!("C:/Users/Test User/repo/main.rs")
    );
    assert_eq!(kiro["locations"][1]["uri"], json!("/home/dev/app.ts"));

    // Cline JSON batch result unpacking
    let cline = AcpDialectId::Cline.normalize_tool_update(&json!({
        "sessionUpdate": "tool_call_update",
        "result": "[{\"file\":\"a.rs\",\"ok\":true}]"
    }));
    assert_eq!(cline["rawOutput"][0]["file"], json!("a.rs"));

    // Goose exit_code & allow_once labels
    let goose = AcpDialectId::Goose.normalize_tool_update(&json!({
        "sessionUpdate": "tool_call_update",
        "exit_code": 0,
        "options": [
            { "optionId": "allow_once" },
            { "optionId": "allow_always" }
        ]
    }));
    assert_eq!(goose["exitCode"], json!(0));
    assert_eq!(goose["options"][0]["name"], json!("Allow once"));
    assert_eq!(goose["options"][1]["name"], json!("Always allow"));

    // QwenCode shell_result object
    let qwen = AcpDialectId::QwenCode.normalize_tool_update(&json!({
        "sessionUpdate": "tool_call_update",
        "shell_result": { "exit_code": 5, "stdout": "hi", "stderr": "boom" }
    }));
    assert_eq!(qwen["exitCode"], json!(5));
    assert_eq!(qwen["stdout"], json!("hi"));
    assert_eq!(qwen["stderr"], json!("boom"));
    assert_eq!(qwen["status"], json!("failed"));

    // OMP $ <cmd> echo strip
    let omp = AcpDialectId::Omp.normalize_tool_update(&json!({
        "sessionUpdate": "tool_call_update",
        "text": "$ cargo test\nrunning 4 tests"
    }));
    assert_eq!(omp["text"], json!("running 4 tests"));

    // Kimi approval action parse
    let kimi_in = json!({
        "sessionUpdate": "tool_call",
        "text": "Requesting approval to delete temp directory."
    });
    let kimi = AcpDialectId::Kimi.normalize_tool_update(&kimi_in);
    assert_eq!(kimi["approvalAction"], json!("delete temp directory"));
    assert_eq!(
        AcpDialectId::Kimi.tool_name(&kimi_in).as_deref(),
        Some("approval")
    );

    // Antigravity security warning & OpenCode quota classification
    let agy = AcpDialectId::Antigravity.normalize_tool_update(&json!({
        "_meta": { "agy.security.warning": "Writes outside workspace" }
    }));
    assert_eq!(agy["securityWarning"], json!("Writes outside workspace"));

    let opencode = AcpDialectId::OpenCode.normalize_tool_update(&json!({
        "status": "failed",
        "error": "provider.quota exceeded for model"
    }));
    assert_eq!(opencode["errorKind"], json!("quota"));
}

#[test]
fn dialect_requests_withheld_commands_auth_and_flags() {
    // Antigravity interaction_ question filter vs security warning
    assert_eq!(
        AcpDialectId::Antigravity.request_presentation(
            "session/request_permission",
            &json!({ "toolCallId": "interaction_42" })
        ),
        AcpRequestPresentation::Question {
            normalized_method: "ask_user_question",
            skip_sentinel: None,
        }
    );
    assert_eq!(
        AcpDialectId::Antigravity.request_presentation(
            "session/request_permission",
            &json!({ "toolCallId": "exec_1", "_meta": { "agy.security.warning": "Network call" } })
        ),
        AcpRequestPresentation::Approval {
            normalized_method: "session/request_permission",
            warning: Some("Network call".to_string()),
        }
    );

    // Grok x.ai/* requests & session_notification auto-ack
    assert_eq!(
        AcpDialectId::Grok.request_presentation("x.ai/ask_user_question", &json!({})),
        AcpRequestPresentation::Question {
            normalized_method: "x.ai/ask_user_question",
            skip_sentinel: None,
        }
    );
    assert_eq!(
        AcpDialectId::Grok.request_presentation("x.ai/exit_plan_mode", &json!({})),
        AcpRequestPresentation::Plan {
            normalized_method: "x.ai/exit_plan_mode",
        }
    );
    assert_eq!(
        AcpDialectId::Grok.request_presentation("x.ai/session_notification", &json!({})),
        AcpRequestPresentation::AutoAck { result: json!({}) }
    );

    // Cursor ask_question skip sentinel & create_plan
    assert_eq!(
        AcpDialectId::Cursor.request_presentation("cursor/ask_question", &json!({})),
        AcpRequestPresentation::Question {
            normalized_method: "cursor/ask_question",
            skip_sentinel: Some("__ask_question_skip__"),
        }
    );
    assert_eq!(
        AcpDialectId::Cursor.settle_request("cursor/ask_question"),
        AcpRequestSettlement::QuestionAnswer {
            skip_sentinel: Some("__ask_question_skip__"),
        }
    );

    // QwenCode auto-acks
    assert_eq!(
        AcpDialectId::QwenCode.request_presentation("craft/drainMidTurnQueue", &json!({})),
        AcpRequestPresentation::AutoAck { result: json!({}) }
    );
    assert_eq!(
        AcpDialectId::QwenCode.request_presentation("_qwencode/start_turn", &json!({})),
        AcpRequestPresentation::AutoAck {
            result: json!({ "ok": true }),
        }
    );

    // Hermes clarify- / model-confirm- question filter
    assert_eq!(
        AcpDialectId::Hermes.request_presentation(
            "session/request_permission",
            &json!({ "toolCallId": "clarify-1" })
        ),
        AcpRequestPresentation::Question {
            normalized_method: "ask_user_question",
            skip_sentinel: None,
        }
    );
    assert_eq!(
        AcpDialectId::Hermes.request_presentation(
            "session/request_permission",
            &json!({ "toolCallId": "model-confirm-2" })
        ),
        AcpRequestPresentation::Question {
            normalized_method: "ask_user_question",
            skip_sentinel: None,
        }
    );

    // Devin elicitation gating on cognition.ai/allowOther & blocking cloudSetup
    assert!(matches!(
        AcpDialectId::Devin.request_presentation(
            "elicitation/create",
            &json!({ "_meta": { "cognition.ai/kind": "cloudSetup", "cognition.ai/allowOther": true } })
        ),
        AcpRequestPresentation::AutoReject { code: -32601, .. }
    ));
    assert_eq!(
        AcpDialectId::Devin.request_presentation(
            "elicitation/create",
            &json!({ "_meta": { "cognition.ai/allowOther": true } })
        ),
        AcpRequestPresentation::Elicitation { allow_other: true }
    );
    assert!(matches!(
        AcpDialectId::Devin.request_presentation("elicitation/create", &json!({})),
        AcpRequestPresentation::AutoReject { code: -32601, .. }
    ));

    // Auth / signed-out detection
    assert!(AcpDialectId::Goose.detect_signed_out("Error: Missing config for default provider"));
    assert!(AcpDialectId::Aug.detect_signed_out("No API key found in environment"));
    assert!(AcpDialectId::Omp.detect_signed_out("No API key found for anthropic"));
    assert!(AcpDialectId::Antigravity.detect_signed_out("Not authenticated; please run agy login"));
    assert!(!AcpDialectId::Base.detect_signed_out("compilation succeeded"));

    // Compaction, withheld commands, image drop, reactive wakeups, interaction modes
    assert_eq!(AcpDialectId::Hermes.compact_command(), Some("/compress"));
    assert_eq!(AcpDialectId::Omp.compact_command(), Some("/compact"));
    assert_eq!(AcpDialectId::Grok.compact_command(), None);
    assert_eq!(
        AcpDialectId::Copilot.withheld_commands(),
        &["allow-all", "permissions", "autopilot"]
    );
    assert!(AcpDialectId::Base.withheld_commands().is_empty());
    assert!(AcpDialectId::Cline.drops_prompt_images());
    assert!(!AcpDialectId::Grok.drops_prompt_images());
    assert!(AcpDialectId::Antigravity.reactive_wakeups());
    assert!(!AcpDialectId::Cursor.reactive_wakeups());
    assert_eq!(AcpDialectId::Kilo.interaction_modes(), &["code", "plan"]);
    assert_eq!(AcpDialectId::MimoCode.interaction_modes(), &["code", "plan"]);
}

#[test]
fn json_rpc_id_type_is_preserved_across_parsing_and_write_frame() {
    // Pure RpcId & reply formatting checks
    assert_eq!(
        RpcId::from_value(&json!({ "id": "42" })),
        Some(RpcId::String("42".to_string()))
    );
    assert_eq!(
        RpcId::from_value(&json!({ "id": 42 })),
        Some(RpcId::Unsigned(42))
    );
    assert_eq!(
        RpcId::from_value(&json!({ "id": -7 })),
        Some(RpcId::Signed(-7))
    );
    assert_eq!(RpcId::from_value(&json!({ "id": null })), None);

    let str_reply: Value = serde_json::from_str(&format_permission_reply(
        &RpcId::String("42".to_string()),
        Some("allow_once"),
    ))
    .unwrap();
    assert!(str_reply["id"].is_string());
    assert_eq!(str_reply["id"], json!("42"));

    let num_reply: Value =
        serde_json::from_str(&format_permission_reply(&RpcId::Unsigned(42), Some("allow_once")))
            .unwrap();
    assert!(num_reply["id"].is_u64());
    assert_eq!(num_reply["id"], json!(42));

    // End-to-end GenericAcpSession roundtrip verifying both string "99" and numeric 7 ids stay exact
    let spawner = Arc::new(MockAcpSpawner::new(Arc::new(|frame, writer, _| {
        let method = frame.get("method").and_then(Value::as_str);
        let id = frame.get("id").cloned().unwrap_or(Value::Null);
        match method {
            Some("initialize") => send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} })),
            Some("session/new") => send_json(
                writer,
                json!({ "jsonrpc": "2.0", "id": id, "result": { "sessionId": "sid-id-test" } }),
            ),
            Some("session/prompt") => {
                // Reverse permission request #1 with STRING id "99"
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "id": "99",
                        "method": "session/request_permission",
                        "params": { "sessionId": "sid-id-test", "toolCall": { "kind": "execute" } }
                    }),
                );
                // Reverse permission request #2 with NUMBER id 7
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "id": 7,
                        "method": "session/request_permission",
                        "params": { "sessionId": "sid-id-test", "toolCall": { "kind": "edit" } }
                    }),
                );
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": { "stopReason": "end_turn" } }));
            }
            _ => {}
        }
    })));

    let spec = acp_spec("copilot").unwrap();
    let mut session = GenericAcpSession::with_spawner(
        spec,
        PersistentControls::default(),
        Some(std::path::PathBuf::from("mock-copilot")),
        spawner.clone(),
    );
    session
        .spawn(&test_transport_spec("copilot", Some("/tmp/work"), None))
        .unwrap();
    session.write_turn("run tool").unwrap();

    let events = wait_for_events(&mut session, |evs| {
        evs.iter().any(|e| matches!(e, TransportEvent::TurnEnded))
    });
    assert!(events
        .iter()
        .any(|e| matches!(e, TransportEvent::Activity(raw) if raw.contains("\"id\":\"99\""))));
    assert!(events
        .iter()
        .any(|e| matches!(e, TransportEvent::Activity(raw) if raw.contains("\"id\":7"))));

    // Even if a caller accidentally passes numeric 99 or string "7", normalize_reply_frame_id
    // restores the exact wire JSON id type recorded from the reverse request!
    session
        .write_frame(
            &json!({
                "jsonrpc": "2.0",
                "id": 99,
                "result": { "outcome": { "outcome": "selected", "optionId": "allow_once" } }
            })
            .to_string(),
        )
        .unwrap();
    session
        .write_frame(
            &json!({
                "jsonrpc": "2.0",
                "id": "7",
                "result": { "outcome": { "outcome": "selected", "optionId": "allow_once" } }
            })
            .to_string(),
        )
        .unwrap();

    std::thread::sleep(Duration::from_millis(50));
    let frames = spawner.trace.frames();
    let reply_99 = frames
        .iter()
        .find(|f| f.get("method").is_none() && f.get("result").and_then(|r| r.get("outcome")).is_some() && f.get("id") == Some(&json!("99")))
        .expect("reply for id \"99\" must preserve JSON string type");
    assert!(reply_99["id"].is_string());

    let reply_7 = frames
        .iter()
        .find(|f| f.get("method").is_none() && f.get("result").and_then(|r| r.get("outcome")).is_some() && f.get("id") == Some(&json!(7)))
        .expect("reply for id 7 must preserve JSON number type");
    assert!(reply_7["id"].is_u64());

    session.stop().unwrap();
}

#[test]
fn session_load_suppresses_historical_replay_outside_in_flight_prompt_in_session_and_pool() {
    let handler: ServerHandler = Arc::new(|frame, writer, _| {
        let method = frame.get("method").and_then(Value::as_str);
        let id = frame.get("id").cloned().unwrap_or(Value::Null);
        match method {
            Some("initialize") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            Some("session/load") => {
                let sid = frame
                    .pointer("/params/sessionId")
                    .and_then(Value::as_str)
                    .unwrap_or("resumed-1");
                // Replay historical conversation before answering session/load
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": sid,
                            "update": { "sessionUpdate": "user_message_chunk", "content": { "text": "Old Q1" } }
                        }
                    }),
                );
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": sid,
                            "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "Old A1" } }
                        }
                    }),
                );
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": sid,
                            "update": { "sessionUpdate": "agent_thought_chunk", "content": { "text": "Old thought" } }
                        }
                    }),
                );
                send_json(
                    writer,
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "sessionId": sid } }),
                );
            }
            Some("session/prompt") => {
                let sid = frame
                    .pointer("/params/sessionId")
                    .and_then(Value::as_str)
                    .unwrap_or("resumed-1");
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": sid,
                            "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "Live Turn 2" } }
                        }
                    }),
                );
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": sid,
                            "update": { "sessionUpdate": "turn_completed" }
                        }
                    }),
                );
                // Trailing stale update after turn_completed must also be ignored
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": sid,
                            "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "Trailing stale" } }
                        }
                    }),
                );
            }
            Some("session/close") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            _ => {}
        }
    });

    // 1) Isolated GenericAcpSession
    let spawner = Arc::new(MockAcpSpawner::new(Arc::clone(&handler)));
    let mut isolated = GenericAcpSession::with_spawner(
        acp_spec("cursor").unwrap(),
        PersistentControls::default(),
        Some(std::path::PathBuf::from("mock-cursor")),
        spawner,
    );
    isolated
        .spawn(&test_transport_spec("cursor", Some("/repo"), Some("hist-1")))
        .unwrap();
    std::thread::sleep(Duration::from_millis(30));
    assert!(
        isolated.drain().is_empty(),
        "session/load history replay must not leak into isolated session events"
    );

    isolated.write_turn("turn 2").unwrap();
    let live_events = wait_for_events(&mut isolated, |evs| {
        evs.iter().any(|e| matches!(e, TransportEvent::TurnEnded))
    });
    std::thread::sleep(Duration::from_millis(30));
    let trailing = isolated.drain();
    assert!(trailing.is_empty());
    assert_eq!(
        live_events,
        vec![
            TransportEvent::Text("Live Turn 2".to_string()),
            TransportEvent::TurnEnded
        ]
    );
    isolated.stop().unwrap();

    // 2) Multiplexed PooledAcpSessionHandle
    let pool = Arc::new(Mutex::new(GenericAcpDaemonPool::with_spawner(Arc::new(
        MockAcpSpawner::new(handler),
    ))));
    let mut pooled = PooledAcpSessionHandle::with_pool(
        acp_spec("grok").unwrap(),
        PersistentControls::default(),
        Arc::clone(&pool),
        Some(std::path::PathBuf::from("mock-grok")),
    );
    pooled
        .spawn(&test_transport_spec("grok", Some("/repo"), Some("hist-pool-1")))
        .unwrap();
    std::thread::sleep(Duration::from_millis(30));
    assert!(
        pooled.drain().is_empty(),
        "session/load history replay must not leak into pooled session mailbox"
    );
    pooled.write_turn("turn 2").unwrap();
    let pool_events = wait_for_events(&mut pooled, |evs| {
        evs.iter().any(|e| matches!(e, TransportEvent::TurnEnded))
    });
    assert_eq!(
        pool_events,
        vec![
            TransportEvent::Text("Live Turn 2".to_string()),
            TransportEvent::TurnEnded
        ]
    );
    pooled.stop().unwrap();
    pool.lock().unwrap().shutdown_all();
}

#[test]
fn shared_daemon_env_scrubs_per_thread_identity_and_fingerprint_isolates_pool() {
    let thread1_env = vec![
        ("KITE_ADDRESS".to_string(), "thread:t-1".to_string()),
        ("KITE_THREAD_ID".to_string(), "t-1".to_string()),
        ("KITE_SESSION_ID".to_string(), "s-1".to_string()),
        ("KITE_MODEL".to_string(), "grok-4".to_string()),
        ("KITE_AGENT_NAME".to_string(), "explore".to_string()),
        ("GROK_HOME".to_string(), "/accounts/a".to_string()),
        ("KITE_CONNECTION_ID".to_string(), "conn-1".to_string()),
    ];
    let thread2_env = vec![
        ("KITE_ADDRESS".to_string(), "thread:t-2".to_string()),
        ("KITE_THREAD_ID".to_string(), "t-2".to_string()),
        ("KITE_SESSION_ID".to_string(), "s-2".to_string()),
        ("KITE_MODEL".to_string(), "grok-4-fast".to_string()),
        ("KITE_AGENT_NAME".to_string(), "review".to_string()),
        ("KITE_CONNECTION_ID".to_string(), "conn-1".to_string()),
        ("GROK_HOME".to_string(), "/accounts/a".to_string()),
    ];

    assert!(
        pool::SHARED_DAEMON_STRIP_ENV_KEYS
            .iter()
            .any(|k| k.eq_ignore_ascii_case("KITE_AGENT_NAME")),
        "SHARED_DAEMON_STRIP_ENV_KEYS must strip KITE_AGENT_NAME"
    );

    let scrubbed = shared_daemon_env(&thread1_env);
    for forbidden in [
        "KITE_ADDRESS",
        "KITE_THREAD_ID",
        "KITE_SESSION_ID",
        "KITE_MODEL",
        "KITE_AGENT_NAME",
    ] {
        assert!(
            !scrubbed.iter().any(|(k, _)| k.eq_ignore_ascii_case(forbidden)),
            "{forbidden} must be stripped from shared daemon env"
        );
    }
    assert!(scrubbed
        .iter()
        .any(|(k, v)| k == "KITE_THREAD_MODE" && v == "1"));
    assert!(scrubbed
        .iter()
        .any(|(k, v)| k == "KITE_MULTIPLEXED_DAEMON" && v == "1"));
    assert!(scrubbed
        .iter()
        .any(|(k, v)| k == "GROK_HOME" && v == "/accounts/a"));

    // Fingerprints match across threads when only per-thread identity vars differ
    assert_eq!(
        compute_env_fingerprint(&thread1_env),
        compute_env_fingerprint(&thread2_env)
    );
    // Changing account home or connection diverges fingerprint
    let other_account_env = vec![
        ("GROK_HOME".to_string(), "/accounts/b".to_string()),
        ("KITE_CONNECTION_ID".to_string(), "conn-1".to_string()),
    ];
    assert_ne!(
        compute_env_fingerprint(&thread1_env),
        compute_env_fingerprint(&other_account_env)
    );

    // Multiplexing + pool key isolation + idle reaping
    let session_counter = Arc::new(AtomicUsize::new(0));
    let counter_ref = Arc::clone(&session_counter);
    let spawner = Arc::new(MockAcpSpawner::new(Arc::new(move |frame, writer, _| {
        let method = frame.get("method").and_then(Value::as_str);
        let id = frame.get("id").cloned().unwrap_or(Value::Null);
        match method {
            Some("initialize") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            Some("session/new") => {
                let n = counter_ref.fetch_add(1, Ordering::SeqCst) + 1;
                send_json(
                    writer,
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "sessionId": format!("mux-s-{n}") } }),
                );
            }
            Some("session/close") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            _ => {}
        }
    })));

    let pool = Arc::new(Mutex::new(GenericAcpDaemonPool::with_spawner(spawner.clone())));
    let agy_spec = acp_spec("antigravity").unwrap();
    let grok_spec = acp_spec("grok").unwrap();

    // Two threads on same (antigravity, /repo-a, thread_env) share 1 daemon
    let mut s1 = PooledAcpSessionHandle::with_pool(
        agy_spec,
        PersistentControls::default(),
        Arc::clone(&pool),
        Some(std::path::PathBuf::from("mock-agy")),
    );
    let mut s2 = PooledAcpSessionHandle::with_pool(
        agy_spec,
        PersistentControls::default(),
        Arc::clone(&pool),
        Some(std::path::PathBuf::from("mock-agy")),
    );
    let mut spec1 = test_transport_spec("antigravity", Some("/repo-a"), None);
    spec1.extra_env = thread1_env.clone();
    let mut spec2 = test_transport_spec("antigravity", Some("/repo-a"), None);
    spec2.extra_env = thread2_env.clone();

    s1.spawn(&spec1).unwrap();
    s2.spawn(&spec2).unwrap();
    assert_eq!(pool.lock().unwrap().stats(), (1, 2));
    assert_eq!(spawner.spawns.load(Ordering::SeqCst), 1);

    // Different cwd spawns a 2nd daemon
    let mut s3 = PooledAcpSessionHandle::with_pool(
        agy_spec,
        PersistentControls::default(),
        Arc::clone(&pool),
        Some(std::path::PathBuf::from("mock-agy")),
    );
    let mut spec3 = test_transport_spec("antigravity", Some("/repo-b"), None);
    spec3.extra_env = thread1_env.clone();
    s3.spawn(&spec3).unwrap();
    assert_eq!(pool.lock().unwrap().stats(), (2, 3));

    // Different provider (grok) spawns a 3rd daemon; differing CLI permission mode spawns a 4th
    let mut g1 = PooledAcpSessionHandle::with_pool(
        grok_spec,
        PersistentControls {
            permission_mode: Some("default".to_string()),
            ..Default::default()
        },
        Arc::clone(&pool),
        Some(std::path::PathBuf::from("mock-grok")),
    );
    let mut g2 = PooledAcpSessionHandle::with_pool(
        grok_spec,
        PersistentControls {
            permission_mode: Some("fullAccess".to_string()),
            ..Default::default()
        },
        Arc::clone(&pool),
        Some(std::path::PathBuf::from("mock-grok")),
    );
    g1.spawn(&test_transport_spec("grok", Some("/repo-a"), None))
        .unwrap();
    g2.spawn(&test_transport_spec("grok", Some("/repo-a"), None))
        .unwrap();
    assert_eq!(pool.lock().unwrap().stats(), (4, 5));

    // Verify spawned daemon env had per-thread vars scrubbed
    let spawned_envs = spawner.trace.spawned_envs.lock().unwrap();
    for env in spawned_envs.iter() {
        assert!(!env.iter().any(|(k, _)| k == "KITE_THREAD_ID"));
        assert!(!env.iter().any(|(k, _)| k == "KITE_ADDRESS"));
        assert!(!env.iter().any(|(k, _)| k == "KITE_AGENT_NAME"));
        assert!(env.iter().any(|(k, v)| k == "KITE_MULTIPLEXED_DAEMON" && v == "1"));
    }
    drop(spawned_envs);

    // Reap idle daemons after closing sessions on /repo-b
    s3.stop().unwrap();
    assert_eq!(pool.lock().unwrap().reap_idle_daemons(Duration::from_secs(60)), 0);
    let key_repo_b = pool_key_for("antigravity", Some("/repo-b"), &thread1_env);
    pool.lock()
        .unwrap()
        .age_daemon_idle_for_test(&key_repo_b, Duration::from_secs(120));
    assert_eq!(pool.lock().unwrap().reap_idle_daemons(Duration::from_secs(60)), 1);
    assert_eq!(pool.lock().unwrap().stats(), (3, 4));

    s1.stop().unwrap();
    s2.stop().unwrap();
    g1.stop().unwrap();
    g2.stop().unwrap();
    pool.lock().unwrap().shutdown_all();
}

#[test]
fn pre_turn_available_commands_update_is_buffered_for_isolated_and_pooled_acp_sessions() {
    use crate::chat::session::SlashCommandInfo;

    let handler: ServerHandler = Arc::new(|req, writer, _trace| {
        let method = req.get("method").and_then(Value::as_str).unwrap_or("");
        let id = req.get("id").cloned().unwrap_or(json!(0));
        match method {
            "initialize" => {
                let line = json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "protocolVersion": 1 }
                })
                .to_string()
                    + "\n";
                let _ = writer.write_all(line.as_bytes());
            }
            "session/new" => {
                let cmd_line = json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-cmd-1",
                        "update": {
                            "sessionUpdate": "available_commands_update",
                            "availableCommands": [
                                { "name": "review", "description": "Review changes", "input": { "hint": "target" } }
                            ]
                        }
                    }
                })
                .to_string()
                    + "\n";
                let _ = writer.write_all(cmd_line.as_bytes());
                let resp = json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "sessionId": "acp-cmd-1" }
                })
                .to_string()
                    + "\n";
                let _ = writer.write_all(resp.as_bytes());
            }
            "session/prompt" => {
                let resp = json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "stopReason": "end_turn" }
                })
                .to_string()
                    + "\n";
                let _ = writer.write_all(resp.as_bytes());
            }
            _ => {
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": {} }).to_string() + "\n";
                let _ = writer.write_all(resp.as_bytes());
            }
        }
    });

    let expected = vec![SlashCommandInfo {
        name: "/review".to_string(),
        description: Some("Review changes".to_string()),
        input_hint: Some("target".to_string()),
    }];

    // 1) Isolated GenericAcpSession
    let mut isolated = GenericAcpSession::with_spawner(
        acp_spec("grok").unwrap(),
        PersistentControls::default(),
        Some(std::path::PathBuf::from("mock-grok")),
        Arc::new(MockAcpSpawner::new(Arc::clone(&handler))),
    );
    isolated
        .spawn(&test_transport_spec("grok", Some("/repo"), None))
        .unwrap();
    isolated.write_turn("hi").unwrap();
    let iso_events = wait_for_events(&mut isolated, |evs| {
        evs.iter().any(|e| matches!(e, TransportEvent::TurnEnded))
    });
    assert!(
        iso_events.contains(&TransportEvent::AvailableCommands(expected.clone())),
        "isolated ACP session must deliver pre-turn available_commands_update: {iso_events:?}"
    );
    isolated.stop().unwrap();

    // 2) Multiplexed PooledAcpSessionHandle
    let pool = Arc::new(Mutex::new(GenericAcpDaemonPool::with_spawner(Arc::new(
        MockAcpSpawner::new(handler),
    ))));
    let mut pooled = PooledAcpSessionHandle::with_pool(
        acp_spec("grok").unwrap(),
        PersistentControls::default(),
        Arc::clone(&pool),
        Some(std::path::PathBuf::from("mock-grok")),
    );
    pooled
        .spawn(&test_transport_spec("grok", Some("/repo"), None))
        .unwrap();
    pooled.write_turn("hi").unwrap();
    let pool_events = wait_for_events(&mut pooled, |evs| {
        evs.iter().any(|e| matches!(e, TransportEvent::TurnEnded))
    });
    assert!(
        pool_events.contains(&TransportEvent::AvailableCommands(expected)),
        "pooled ACP session must deliver pre-turn available_commands_update: {pool_events:?}"
    );
    pooled.stop().unwrap();
    pool.lock().unwrap().shutdown_all();
}

#[test]
fn sibling_subagents_with_distinct_agent_names_share_acp_pool_daemon() {
    let session_counter = Arc::new(AtomicUsize::new(0));
    let counter_ref = Arc::clone(&session_counter);
    let spawner = Arc::new(MockAcpSpawner::new(Arc::new(move |frame, writer, _| {
        let method = frame.get("method").and_then(Value::as_str);
        let id = frame.get("id").cloned().unwrap_or(Value::Null);
        match method {
            Some("initialize") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            Some("session/new") => {
                let n = counter_ref.fetch_add(1, Ordering::SeqCst) + 1;
                send_json(
                    writer,
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "sessionId": format!("sub-{n}") } }),
                );
            }
            Some("session/close") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            _ => {}
        }
    })));

    let pool = Arc::new(Mutex::new(GenericAcpDaemonPool::with_spawner(spawner.clone())));
    let grok_spec = acp_spec("grok").unwrap();

    let env_a = vec![
        ("KITE_AGENT_NAME".to_string(), "researcher".to_string()),
        ("KITE_THREAD_ID".to_string(), "sub-a".to_string()),
    ];
    let env_b = vec![
        ("KITE_AGENT_NAME".to_string(), "reviewer".to_string()),
        ("KITE_THREAD_ID".to_string(), "sub-b".to_string()),
    ];

    assert_eq!(
        pool_key_for_spec(&grok_spec, Some("/repo"), &env_a, Some("default")),
        pool_key_for_spec(&grok_spec, Some("/repo"), &env_b, Some("default"))
    );

    let mut sub_a = PooledAcpSessionHandle::with_pool(
        grok_spec,
        PersistentControls::default(),
        Arc::clone(&pool),
        Some(std::path::PathBuf::from("mock-grok")),
    );
    let mut sub_b = PooledAcpSessionHandle::with_pool(
        grok_spec,
        PersistentControls::default(),
        Arc::clone(&pool),
        Some(std::path::PathBuf::from("mock-grok")),
    );

    let mut spec_a = test_transport_spec("grok", Some("/repo"), None);
    spec_a.extra_env = env_a;
    let mut spec_b = test_transport_spec("grok", Some("/repo"), None);
    spec_b.extra_env = env_b;

    sub_a.spawn(&spec_a).unwrap();
    sub_b.spawn(&spec_b).unwrap();

    assert_eq!(pool.lock().unwrap().stats(), (1, 2));
    assert_eq!(spawner.spawns.load(Ordering::SeqCst), 1);

    sub_a.stop().unwrap();
    sub_b.stop().unwrap();
    pool.lock().unwrap().shutdown_all();
}

#[test]
fn generic_acp_pool_shards_overflow_drains_and_wakes_via_notify() {
    let session_counter = Arc::new(AtomicUsize::new(0));
    let counter_ref = Arc::clone(&session_counter);
    let spawner = Arc::new(MockAcpSpawner::new(Arc::new(move |frame, writer, _| {
        let method = frame.get("method").and_then(Value::as_str);
        let id = frame.get("id").cloned().unwrap_or(Value::Null);
        match method {
            Some("initialize") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            Some("session/new") => {
                let n = counter_ref.fetch_add(1, Ordering::SeqCst) + 1;
                send_json(
                    writer,
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "sessionId": format!("shard-s-{n}") } }),
                );
            }
            Some("session/prompt") => {
                let sid = frame
                    .pointer("/params/sessionId")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                std::thread::sleep(Duration::from_millis(25));
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": sid,
                            "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": format!("ok:{sid}") } }
                        }
                    }),
                );
                send_json(
                    writer,
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "stopReason": "end_turn" } }),
                );
            }
            Some("session/close") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            _ => {}
        }
    })));

    // 1. Overflow: 7 sessions with max_sessions_per_shard = 4 spill into 2 shards (4 + 3).
    let pool = Arc::new(Mutex::new(
        GenericAcpDaemonPool::with_max_sessions_per_shard(spawner.clone(), 4),
    ));
    let grok_spec = acp_spec("grok").unwrap();
    let mut handles: Vec<PooledAcpSessionHandle> = (0..7)
        .map(|i| {
            let mut h = PooledAcpSessionHandle::with_pool(
                grok_spec,
                PersistentControls::default(),
                Arc::clone(&pool),
                Some(std::path::PathBuf::from("mock-grok")),
            );
            let spec = test_transport_spec("grok", Some("/repo-shard"), None);
            h.spawn(&spec).unwrap_or_else(|e| panic!("spawn {i}: {e}"));
            h
        })
        .collect();
    assert_eq!(spawner.spawns.load(Ordering::SeqCst), 2);
    assert_eq!(pool.lock().unwrap().stats(), (2, 7));

    // Verify wait_for_events_notify wakes up promptly when events arrive.
    handles[0].write_turn("ping").unwrap();
    let start = Instant::now();
    let mut saw_end = false;
    while start.elapsed() < Duration::from_secs(2) {
        handles[0].wait_for_events_notify(Duration::from_secs(2));
        if handles[0]
            .drain()
            .iter()
            .any(|ev| matches!(ev, TransportEvent::TurnEnded))
        {
            saw_end = true;
            break;
        }
    }
    assert!(saw_end);
    assert!(start.elapsed() < Duration::from_secs(1));

    for mut h in handles {
        h.stop().unwrap();
    }
    pool.lock().unwrap().shutdown_all();

    // 2. Draining shard keeps active sibling alive and reaps immediately at leases == 0.
    let drain_spawner = Arc::new(MockAcpSpawner::new(Arc::new(|frame, writer, _| {
        let method = frame.get("method").and_then(Value::as_str);
        let id = frame.get("id").cloned().unwrap_or(Value::Null);
        match method {
            Some("initialize") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            Some("session/new") => {
                send_json(
                    writer,
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "sessionId": "drain-s" } }),
                );
            }
            Some("session/close") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            _ => {}
        }
    })));
    let drain_pool = Arc::new(Mutex::new(
        GenericAcpDaemonPool::with_max_sessions_per_shard(drain_spawner.clone(), 4),
    ));
    let mut s1 = PooledAcpSessionHandle::with_pool(
        grok_spec,
        PersistentControls::default(),
        Arc::clone(&drain_pool),
        Some(std::path::PathBuf::from("mock-grok")),
    );
    s1.spawn(&test_transport_spec("grok", Some("/repo-drain"), None))
        .unwrap();
    let key = pool_key_for_spec(grok_spec, Some("/repo-drain"), &[], None);
    drain_pool.lock().unwrap().mark_draining_for_test(&key);

    // Next session spills onto fresh shard 2 instead of draining shard 1.
    let mut s2 = PooledAcpSessionHandle::with_pool(
        grok_spec,
        PersistentControls::default(),
        Arc::clone(&drain_pool),
        Some(std::path::PathBuf::from("mock-grok")),
    );
    s2.spawn(&test_transport_spec("grok", Some("/repo-drain"), None))
        .unwrap();
    assert_eq!(drain_spawner.spawns.load(Ordering::SeqCst), 2);
    assert_eq!(drain_pool.lock().unwrap().stats(), (2, 2));

    // Active sibling on draining shard blocks reap; once stopped, draining shard reaps immediately even with 1h TTL.
    assert_eq!(
        drain_pool
            .lock()
            .unwrap()
            .reap_idle_daemons(Duration::from_secs(3600)),
        0
    );
    s1.stop().unwrap();
    assert_eq!(
        drain_pool
            .lock()
            .unwrap()
            .reap_idle_daemons(Duration::from_secs(3600)),
        1
    );
    assert_eq!(drain_pool.lock().unwrap().stats(), (1, 1));
    s2.stop().unwrap();
    drain_pool.lock().unwrap().shutdown_all();
}

#[test]
fn pooled_acp_session_load_retries_eof_and_preserves_session_on_non_eof_control_errors() {
    assert_eq!(ACP_SESSION_LOAD_TIMEOUT, Duration::from_secs(45));

    let load_calls = Arc::new(AtomicUsize::new(0));
    let load_calls_cb = Arc::clone(&load_calls);
    let closed_ids: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let closed_ids_cb = Arc::clone(&closed_ids);

    let spawner = Arc::new(MockAcpSpawner::new(Arc::new(move |frame, writer, _| {
        let method = frame.get("method").and_then(Value::as_str);
        let id = frame.get("id").cloned().unwrap_or(Value::Null);
        match method {
            Some("initialize") => {
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            Some("session/load") => {
                let attempt = load_calls_cb.fetch_add(1, Ordering::SeqCst) + 1;
                if attempt == 1 {
                    // Simulate pooled daemon crashing/EOF mid session/load on first attempt.
                    writer.close();
                    return;
                }
                let sid = frame
                    .pointer("/params/sessionId")
                    .and_then(Value::as_str)
                    .unwrap_or("pooled-resumed");
                send_json(
                    writer,
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "sessionId": sid } }),
                );
            }
            Some("session/set_config_option") => {
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": { "code": -32602, "message": "temporary config rejection" }
                    }),
                );
            }
            Some("session/prompt") => {
                let sid = frame
                    .pointer("/params/sessionId")
                    .and_then(Value::as_str)
                    .unwrap_or("pooled-resumed");
                send_json(
                    writer,
                    json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": sid,
                            "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "pooled-ok" } }
                        }
                    }),
                );
                send_json(
                    writer,
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "stopReason": "end_turn" } }),
                );
            }
            Some("session/close") => {
                if let Some(sid) = frame.pointer("/params/sessionId").and_then(Value::as_str) {
                    closed_ids_cb.lock().unwrap().push(sid.to_string());
                }
                send_json(writer, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            _ => {}
        }
    })));
    let pool = Arc::new(Mutex::new(GenericAcpDaemonPool::with_spawner(
        spawner.clone(),
    )));

    let grok_spec = acp_spec("grok").unwrap();
    let mut handle = PooledAcpSessionHandle::with_pool(
        grok_spec,
        PersistentControls {
            model: Some("grok-4".to_string()),
            effort: None,
            permission_mode: None,
            orchestrator: None,
        },
        Arc::clone(&pool),
        Some(std::path::PathBuf::from("mock-grok")),
    );
    handle
        .spawn(&test_transport_spec("grok", Some("/repo-recover"), Some("pooled-resumed")))
        .expect("pooled session/load must retry once on EOF and survive post-load control rejection");
    assert_eq!(spawner.spawns.load(Ordering::SeqCst), 2);
    assert_eq!(load_calls.load(Ordering::SeqCst), 2);
    assert!(handle.is_alive());
    assert_eq!(handle.resume_handle().as_deref(), Some("pooled-resumed"));
    assert!(closed_ids.lock().unwrap().is_empty());

    handle.write_turn("continue").unwrap();
    let evs = wait_for_events(&mut handle, |e| {
        e.iter().any(|ev| matches!(ev, TransportEvent::TurnEnded))
    });
    assert!(
        evs.iter().any(|ev| matches!(ev, TransportEvent::Notice(msg) if msg.contains("continuing with current session controls"))),
        "post-load control notice must reach caller: {evs:?}"
    );
    assert!(
        evs.iter().any(|ev| matches!(ev, TransportEvent::Text(t) if t == "pooled-ok")),
        "turn output must stream cleanly: {evs:?}"
    );

    assert!(
        handle.update_controls(&PersistentControls {
            model: Some("grok-4-fast".to_string()),
            effort: None,
            permission_mode: None,
            orchestrator: None,
        }),
        "non-EOF live control rejection must keep pooled session warm"
    );
    let live_evs = handle.drain();
    assert!(
        live_evs.iter().any(|ev| matches!(ev, TransportEvent::Notice(msg) if msg.contains("keeping warm session active"))),
        "live control rejection must queue visible notice: {live_evs:?}"
    );

    handle.stop().unwrap();
    pool.lock().unwrap().shutdown_all();
}
