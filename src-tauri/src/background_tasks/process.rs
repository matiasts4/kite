use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use kite_ctx::lossless::strip_ansi_cow;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

pub(crate) const TAIL_BUFFER_BYTES: usize = 1024 * 1024;
const ON_EXIT_TAIL_CHARS: usize = 12_000;
const MAX_STOP_REQUEST_HISTORY: usize = 256;
const MAX_RECENT_EXITED_PROCESSES: usize = 32;
pub const DEFAULT_WAIT_FOR_TIMEOUT_MS: u64 = 10_000;
pub const MAX_WAIT_FOR_TIMEOUT_MS: u64 = 30_000;
pub const MAX_WAIT_MS: u64 = 10_000;
const REGEX_MULTILINE_OVERLAP_BYTES: usize = 16 * 1024;
const TCP_PROBE_TIMEOUT_MS: u64 = 50;
const TCP_PROBE_INTERVAL_MS: u64 = 25;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WaitOutcome {
    pub matched: bool,
    pub timed_out: bool,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub wait_for: Option<String>,
    pub output: String,
}

#[derive(Clone, Copy)]
enum PipeStream {
    Stdout,
    Stderr,
}

enum WaitForSpec {
    Port(u16),
    Regex { pattern: String, regex: Regex },
}

impl WaitForSpec {
    fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if let Some(port_raw) = trimmed.strip_prefix("port:") {
            let port: u16 = port_raw.trim().parse().map_err(|_| {
                format!("Invalid wait_for port specification '{raw}': expected port:<1..=65535>")
            })?;
            if port == 0 {
                return Err(format!(
                    "Invalid wait_for port specification '{raw}': port must be 1..=65535"
                ));
            }
            return Ok(Self::Port(port));
        }

        let regex = RegexBuilder::new(raw)
            .multi_line(true)
            .crlf(true)
            .build()
            .map_err(|e| format!("Invalid wait_for regex '{raw}': {e}"))?;
        Ok(Self::Regex {
            pattern: raw.to_string(),
            regex,
        })
    }
}

pub(crate) struct ProcessOutputState {
    buf: VecDeque<u8>,
    base_offset: u64,
    exited: bool,
    exit_code: Option<i32>,
    stdout_eof: bool,
    stderr_eof: bool,
    generation: u64,
    stop_requested: bool,
    consumer_queue: VecDeque<u64>,
    next_consumer_id: u64,
}

impl ProcessOutputState {
    pub(crate) fn new(stdout_eof: bool, stderr_eof: bool) -> Self {
        Self {
            buf: VecDeque::new(),
            base_offset: 0,
            exited: false,
            exit_code: None,
            stdout_eof,
            stderr_eof,
            generation: 0,
            stop_requested: false,
            consumer_queue: VecDeque::new(),
            next_consumer_id: 0,
        }
    }

    pub(crate) fn end_offset(&self) -> u64 {
        self.base_offset + self.buf.len() as u64
    }

    #[cfg(test)]
    pub(crate) fn buffer_len(&self) -> usize {
        self.buf.len()
    }

    #[cfg(test)]
    pub(crate) fn base_offset(&self) -> u64 {
        self.base_offset
    }

    fn is_fully_closed(&self) -> bool {
        (self.exited && self.stdout_eof && self.stderr_eof) || self.stop_requested
    }

    pub(crate) fn append_bytes(&mut self, chunk: &[u8], cap: usize) {
        if chunk.is_empty() || cap == 0 {
            return;
        }
        if chunk.len() >= cap {
            let drop_len = chunk.len() - cap;
            let evicted = (self.buf.len() as u64).saturating_add(drop_len as u64);
            self.buf.clear();
            self.buf.extend(&chunk[drop_len..]);
            self.base_offset = self.base_offset.saturating_add(evicted);
            if drop_len > 0 {
                let trimmed = trim_front_utf8_continuations(&mut self.buf);
                self.base_offset = self.base_offset.saturating_add(trimmed as u64);
            }
            self.generation = self.generation.wrapping_add(1);
            return;
        }
        let overflow = self.buf.len().saturating_add(chunk.len()).saturating_sub(cap);
        if overflow > 0 {
            self.buf.drain(..overflow);
            self.base_offset = self.base_offset.saturating_add(overflow as u64);
        }
        self.buf.extend(chunk);
        if overflow > 0 {
            let trimmed = trim_front_utf8_continuations(&mut self.buf);
            self.base_offset = self.base_offset.saturating_add(trimmed as u64);
        }
        self.generation = self.generation.wrapping_add(1);
    }

    pub(crate) fn collect_all_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.buf.len());
        let (front, back) = self.buf.as_slices();
        out.extend_from_slice(front);
        out.extend_from_slice(back);
        out
    }

    fn collect_bytes_from(&self, min_offset: u64) -> Vec<u8> {
        let skip = min_offset.saturating_sub(self.base_offset) as usize;
        if skip >= self.buf.len() {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(self.buf.len() - skip);
        let (front, back) = self.buf.as_slices();
        if skip < front.len() {
            out.extend_from_slice(&front[skip..]);
            out.extend_from_slice(back);
        } else {
            let back_skip = skip - front.len();
            out.extend_from_slice(&back[back_skip..]);
        }
        out
    }
}

fn trim_front_utf8_continuations(buf: &mut VecDeque<u8>) -> usize {
    // Skip at most 3 orphaned UTF-8 continuation bytes when the front of the ring buffer wraps mid-codepoint.
    let mut trimmed = 0usize;
    while trimmed < 3 {
        let Some(&front) = buf.front() else {
            break;
        };
        if (front & 0b1100_0000) == 0b1000_0000 {
            buf.pop_front();
            trimmed += 1;
        } else {
            break;
        }
    }
    trimmed
}

struct ConsumerTicketGuard {
    output: Arc<(Mutex<ProcessOutputState>, Condvar)>,
    ticket_id: u64,
}

impl ConsumerTicketGuard {
    fn acquire(
        output: &Arc<(Mutex<ProcessOutputState>, Condvar)>,
        deadline: Option<Instant>,
    ) -> Result<(Self, bool), String> {
        let (lock, cvar) = &**output;
        let mut state = lock
            .lock()
            .map_err(|_| "process output lock poisoned".to_string())?;
        let ticket_id = state.next_consumer_id;
        state.next_consumer_id = state.next_consumer_id.wrapping_add(1);
        state.consumer_queue.push_back(ticket_id);
        let guard = Self {
            output: Arc::clone(output),
            ticket_id,
        };

        loop {
            if state.consumer_queue.front() == Some(&ticket_id) || state.stop_requested {
                return Ok((guard, false));
            }
            if let Some(dl) = deadline {
                let now = Instant::now();
                if now >= dl {
                    return Ok((guard, true));
                }
                let remaining = dl.saturating_duration_since(now);
                let (next_state, wait_res) = cvar
                    .wait_timeout(state, remaining)
                    .map_err(|_| "process output lock poisoned".to_string())?;
                state = next_state;
                if wait_res.timed_out() && state.consumer_queue.front() != Some(&ticket_id) {
                    return Ok((guard, true));
                }
            } else {
                state = cvar
                    .wait(state)
                    .map_err(|_| "process output lock poisoned".to_string())?;
            }
        }
    }
}

impl Drop for ConsumerTicketGuard {
    fn drop(&mut self) {
        let (lock, cvar) = &*self.output;
        if let Ok(mut state) = lock.lock() {
            if let Some(pos) = state
                .consumer_queue
                .iter()
                .position(|&id| id == self.ticket_id)
            {
                state.consumer_queue.remove(pos);
            }
            cvar.notify_all();
        }
    }
}

struct ManagedProcessEntry {
    pid: u32,
    output: Arc<(Mutex<ProcessOutputState>, Condvar)>,
    stdin: Arc<Mutex<Option<Box<dyn Write + Send>>>>,
    stop_requested: Arc<AtomicBool>,
}

fn managed_processes() -> &'static Mutex<HashMap<String, ManagedProcessEntry>> {
    static CELL: OnceLock<Mutex<HashMap<String, ManagedProcessEntry>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn recent_exited_processes(
) -> &'static Mutex<VecDeque<(String, Arc<(Mutex<ProcessOutputState>, Condvar)>)>> {
    static CELL: OnceLock<Mutex<VecDeque<(String, Arc<(Mutex<ProcessOutputState>, Condvar)>)>>> =
        OnceLock::new();
    CELL.get_or_init(|| Mutex::new(VecDeque::new()))
}

fn record_recent_exited_process(
    task_id: &str,
    output: Arc<(Mutex<ProcessOutputState>, Condvar)>,
) {
    let Ok(mut recent) = recent_exited_processes().lock() else {
        return;
    };
    if let Some(pos) = recent.iter().position(|(id, _)| id == task_id) {
        recent.remove(pos);
    }
    if recent.len() >= MAX_RECENT_EXITED_PROCESSES {
        recent.pop_front();
    }
    recent.push_back((task_id.to_string(), output));
}

fn clear_recent_exited_process(task_id: &str) {
    if let Ok(mut recent) = recent_exited_processes().lock() {
        recent.retain(|(id, _)| id != task_id);
    }
}

fn lookup_output_state(task_id: &str) -> Option<Arc<(Mutex<ProcessOutputState>, Condvar)>> {
    if let Ok(map) = managed_processes().lock() {
        if let Some(entry) = map.get(task_id) {
            return Some(Arc::clone(&entry.output));
        }
    }
    if let Ok(recent) = recent_exited_processes().lock() {
        if let Some((_, output)) = recent.iter().rev().find(|(id, _)| id == task_id) {
            return Some(Arc::clone(output));
        }
    }
    None
}

fn stop_requested_ids() -> &'static Mutex<VecDeque<String>> {
    static CELL: OnceLock<Mutex<VecDeque<String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(VecDeque::new()))
}

fn record_stop_requested(task_id: &str) {
    let Ok(mut ids) = stop_requested_ids().lock() else {
        return;
    };
    if ids.iter().any(|existing| existing == task_id) {
        return;
    }
    if ids.len() >= MAX_STOP_REQUEST_HISTORY {
        ids.pop_front();
    }
    ids.push_back(task_id.to_string());
}

pub(crate) fn decode_bytes_slice(bytes: &[u8], max_chars: usize) -> String {
    if max_chars == 0 || bytes.is_empty() {
        return String::new();
    }
    let decoded = kite_exec::decode_bytes_smart(bytes, kite_exec::fallback_preference_from_env()).text;
    let total_chars = decoded.chars().count();
    if total_chars <= max_chars {
        return decoded;
    }
    let skip = total_chars - max_chars;
    decoded.chars().skip(skip).collect()
}

fn decode_output_tail(
    output: &Arc<(Mutex<ProcessOutputState>, Condvar)>,
    max_chars: usize,
) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let bytes = {
        let (lock, _) = &**output;
        let Ok(state) = lock.lock() else {
            return String::new();
        };
        state.collect_all_bytes()
    };
    decode_bytes_slice(&bytes, max_chars)
}

fn spawn_pipe_reader(
    stream: Option<Box<dyn Read + Send>>,
    output: Arc<(Mutex<ProcessOutputState>, Condvar)>,
    pipe_kind: PipeStream,
) -> Option<std::thread::JoinHandle<()>> {
    let mut reader = stream?;
    Some(std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let (lock, cvar) = &*output;
                    if let Ok(mut state) = lock.lock() {
                        state.append_bytes(&buf[..n], TAIL_BUFFER_BYTES);
                        cvar.notify_all();
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        let (lock, cvar) = &*output;
        if let Ok(mut state) = lock.lock() {
            match pipe_kind {
                PipeStream::Stdout => state.stdout_eof = true,
                PipeStream::Stderr => state.stderr_eof = true,
            }
            state.generation = state.generation.wrapping_add(1);
            cvar.notify_all();
        }
    }))
}

pub fn spawn_managed_process<F>(
    task_id: String,
    command: &str,
    cwd: &str,
    on_exit: F,
) -> Result<u32, String>
where
    F: FnOnce(String, i32, String) + Send + 'static,
{
    if task_id.trim().is_empty() {
        return Err("task_id is required".to_string());
    }
    if command.trim().is_empty() {
        return Err("command is required".to_string());
    }

    let trimmed_cwd = cwd.trim();
    let cwd_opt = (!trimmed_cwd.is_empty()).then(|| Path::new(trimmed_cwd));

    #[cfg(windows)]
    let mut child = {
        let program = Path::new("powershell.exe");
        let args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command];
        crate::hidden_exec::spawn_streaming(program, &args, cwd_opt)
            .map_err(|e| format!("Failed to spawn background process: {e}"))?
    };

    #[cfg(not(windows))]
    let mut child = {
        let program = Path::new("sh");
        let args = ["-lc", command];
        crate::hidden_exec::spawn_streaming(program, &args, cwd_opt)
            .map_err(|e| format!("Failed to spawn background process: {e}"))?
    };

    let stdin_arc: Arc<Mutex<Option<Box<dyn Write + Send>>>> =
        Arc::new(Mutex::new(child.stdin.take()));
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let pid = child.id();
    let output_state = Arc::new((
        Mutex::new(ProcessOutputState::new(stdout.is_none(), stderr.is_none())),
        Condvar::new(),
    ));
    let stop_requested = Arc::new(AtomicBool::new(false));

    clear_recent_exited_process(&task_id);
    {
        let mut map = managed_processes()
            .lock()
            .map_err(|_| "managed_processes lock poisoned".to_string())?;
        map.insert(
            task_id.clone(),
            ManagedProcessEntry {
                pid,
                output: Arc::clone(&output_state),
                stdin: Arc::clone(&stdin_arc),
                stop_requested,
            },
        );
    }

    let stdout_handle = spawn_pipe_reader(stdout, Arc::clone(&output_state), PipeStream::Stdout);
    let stderr_handle = spawn_pipe_reader(stderr, Arc::clone(&output_state), PipeStream::Stderr);

    let waiter_id = task_id;
    std::thread::spawn(move || {
        let code = match child.wait() {
            Ok(c) => c,
            Err(_) => -1,
        };
        child.reap_descendants();
        if let Ok(mut guard) = stdin_arc.lock() {
            *guard = None;
        }
        if let Some(handle) = stdout_handle {
            let _ = handle.join();
        }
        if let Some(handle) = stderr_handle {
            let _ = handle.join();
        }
        {
            let (lock, cvar) = &*output_state;
            if let Ok(mut state) = lock.lock() {
                state.exited = true;
                state.exit_code = Some(code);
                state.stdout_eof = true;
                state.stderr_eof = true;
                state.generation = state.generation.wrapping_add(1);
                cvar.notify_all();
            }
        }
        if let Ok(mut map) = managed_processes().lock() {
            map.remove(&waiter_id);
        }
        record_recent_exited_process(&waiter_id, Arc::clone(&output_state));
        let tail_str = decode_output_tail(&output_state, ON_EXIT_TAIL_CHARS);
        on_exit(waiter_id, code, tail_str);
    });

    Ok(pid)
}

pub fn read_process_tail(task_id: &str, max_chars: usize) -> Option<String> {
    let output_arc = {
        let map = managed_processes().lock().ok()?;
        map.get(task_id).map(|entry| Arc::clone(&entry.output))
    }?;
    Some(decode_output_tail(&output_arc, max_chars))
}

pub fn get_process_pid(task_id: &str) -> Option<u32> {
    let map = managed_processes().lock().ok()?;
    map.get(task_id).map(|entry| entry.pid)
}

pub fn stop_managed_process(task_id: &str) -> Result<bool, String> {
    let (pid, output_arc, stdin_arc) = {
        let mut map = managed_processes()
            .lock()
            .map_err(|_| "managed_processes lock poisoned".to_string())?;
        let Some(entry) = map.remove(task_id) else {
            return Ok(false);
        };
        entry.stop_requested.store(true, Ordering::SeqCst);
        record_stop_requested(task_id);
        (entry.pid, entry.output, entry.stdin)
    };

    if let Ok(mut guard) = stdin_arc.lock() {
        *guard = None;
    }
    {
        let (lock, cvar) = &*output_arc;
        if let Ok(mut state) = lock.lock() {
            state.stop_requested = true;
            state.generation = state.generation.wrapping_add(1);
            cvar.notify_all();
        }
    }
    record_recent_exited_process(task_id, output_arc);

    #[cfg(windows)]
    {
        let pid_str = pid.to_string();
        let _ = crate::hidden_exec::hidden_command("taskkill")
            .args(["/PID", &pid_str, "/T", "/F"])
            .output();
    }

    #[cfg(not(windows))]
    {
        let pid_str = pid.to_string();
        let _ = crate::hidden_exec::hidden_command("kill")
            .args(["-TERM", &pid_str])
            .output();
    }

    Ok(true)
}

pub fn is_process_running(task_id: &str) -> bool {
    managed_processes().lock().is_ok_and(|map| {
        map.get(task_id)
            .is_some_and(|entry| !entry.stop_requested.load(Ordering::SeqCst))
    })
}

pub fn was_stop_requested(task_id: &str) -> bool {
    if managed_processes().lock().is_ok_and(|map| {
        map.get(task_id)
            .is_some_and(|entry| entry.stop_requested.load(Ordering::SeqCst))
    }) {
        return true;
    }
    stop_requested_ids()
        .lock()
        .is_ok_and(|ids| ids.iter().any(|existing| existing == task_id))
}

pub(crate) fn consume_stop_requested(task_id: &str) -> bool {
    let mut found = false;
    if let Ok(map) = managed_processes().lock() {
        if map
            .get(task_id)
            .is_some_and(|entry| entry.stop_requested.load(Ordering::SeqCst))
        {
            found = true;
        }
    }
    if let Ok(mut ids) = stop_requested_ids().lock() {
        if let Some(pos) = ids.iter().position(|existing| existing == task_id) {
            ids.remove(pos);
            found = true;
        }
    }
    found
}

pub(crate) fn validate_wait_for(wait_for: Option<&str>) -> Result<(), String> {
    if let Some(raw) = wait_for.filter(|s| !s.trim().is_empty()) {
        let _ = WaitForSpec::parse(raw)?;
    }
    Ok(())
}

fn parse_optional_wait_for(wait_for: Option<&str>) -> Result<Option<WaitForSpec>, String> {
    match wait_for.filter(|s| !s.trim().is_empty()) {
        Some(raw) => Ok(Some(WaitForSpec::parse(raw)?)),
        None => Ok(None),
    }
}

fn build_outcome_snapshot(
    state: &ProcessOutputState,
    min_offset: Option<u64>,
    max_chars: usize,
    matched: bool,
    timed_out: bool,
    wait_for_label: Option<String>,
) -> WaitOutcome {
    let bytes = match min_offset {
        Some(off) => state.collect_bytes_from(off),
        None => state.collect_all_bytes(),
    };
    WaitOutcome {
        matched,
        timed_out,
        exited: state.exited,
        exit_code: state.exit_code,
        wait_for: wait_for_label,
        output: decode_bytes_slice(&bytes, max_chars),
    }
}

fn snapshot_outcome_locked(
    output: &Arc<(Mutex<ProcessOutputState>, Condvar)>,
    min_offset: Option<u64>,
    max_chars: usize,
    matched: bool,
    timed_out: bool,
    wait_for_label: Option<String>,
) -> Result<WaitOutcome, String> {
    let (lock, _) = &**output;
    let state = lock
        .lock()
        .map_err(|_| "process output lock poisoned".to_string())?;
    Ok(build_outcome_snapshot(
        &state,
        min_offset,
        max_chars,
        matched,
        timed_out,
        wait_for_label,
    ))
}

fn probe_loopback_port(port: u16) -> bool {
    let timeout = Duration::from_millis(TCP_PROBE_TIMEOUT_MS);
    let v4: SocketAddr = ([127, 0, 0, 1], port).into();
    if TcpStream::connect_timeout(&v4, timeout).is_ok() {
        return true;
    }
    let v6: SocketAddr = ([0, 0, 0, 0, 0, 0, 0, 1], port).into();
    TcpStream::connect_timeout(&v6, timeout).is_ok()
}

fn wait_for_port_with_ticket(
    output: &Arc<(Mutex<ProcessOutputState>, Condvar)>,
    port: u16,
    deadline: Instant,
    min_offset: Option<u64>,
    max_chars: usize,
) -> Result<WaitOutcome, String> {
    let wait_label = Some(format!("port:{port}"));
    let poll_interval = Duration::from_millis(TCP_PROBE_INTERVAL_MS);
    let (lock, cvar) = &**output;

    loop {
        {
            let state = lock
                .lock()
                .map_err(|_| "process output lock poisoned".to_string())?;
            if state.is_fully_closed() {
                return Ok(build_outcome_snapshot(
                    &state,
                    min_offset,
                    max_chars,
                    false,
                    false,
                    wait_label,
                ));
            }
        }

        if probe_loopback_port(port) {
            return snapshot_outcome_locked(
                output,
                min_offset,
                max_chars,
                true,
                false,
                wait_label,
            );
        }

        let now = Instant::now();
        if now >= deadline {
            return snapshot_outcome_locked(
                output,
                min_offset,
                max_chars,
                false,
                true,
                wait_label,
            );
        }

        let sleep_for = deadline.saturating_duration_since(now).min(poll_interval);
        let state = lock
            .lock()
            .map_err(|_| "process output lock poisoned".to_string())?;
        let (state, _) = cvar
            .wait_timeout_while(state, sleep_for, |s| !s.is_fully_closed())
            .map_err(|_| "process output lock poisoned".to_string())?;
        if state.is_fully_closed() {
            return Ok(build_outcome_snapshot(
                &state,
                min_offset,
                max_chars,
                false,
                false,
                wait_label,
            ));
        }
    }
}

fn wait_for_regex_with_ticket(
    output: &Arc<(Mutex<ProcessOutputState>, Condvar)>,
    pattern: String,
    regex: Regex,
    deadline: Instant,
    min_offset: Option<u64>,
    max_chars: usize,
) -> Result<WaitOutcome, String> {
    let wait_label = Some(pattern);
    let min_floor = min_offset.unwrap_or(0);
    let mut scan_from_offset = min_floor;
    let mut last_scanned_end = min_floor;
    let (lock, cvar) = &**output;

    loop {
        let (mut chunk_bytes, end_offset, observed_gen, is_closed) = {
            let mut state = lock
                .lock()
                .map_err(|_| "process output lock poisoned".to_string())?;

            loop {
                let end = state.end_offset();
                if end > last_scanned_end {
                    let effective_start = scan_from_offset.max(state.base_offset).max(min_floor);
                    let mut bytes = state.collect_bytes_from(effective_start);
                    if effective_start > state.base_offset && effective_start > min_floor {
                        let mut skip = 0usize;
                        while skip < bytes.len()
                            && skip < 3
                            && (bytes[skip] & 0b1100_0000) == 0b1000_0000
                        {
                            skip += 1;
                        }
                        if skip > 0 {
                            bytes.drain(..skip);
                        }
                    }
                    break (bytes, end, state.generation, state.is_fully_closed());
                }
                if state.is_fully_closed() {
                    return Ok(build_outcome_snapshot(
                        &state,
                        min_offset,
                        max_chars,
                        false,
                        false,
                        wait_label,
                    ));
                }
                let now = Instant::now();
                if now >= deadline {
                    return Ok(build_outcome_snapshot(
                        &state,
                        min_offset,
                        max_chars,
                        false,
                        true,
                        wait_label,
                    ));
                }
                let remaining = deadline.saturating_duration_since(now);
                let prev_gen = state.generation;
                let (next_state, wait_res) = cvar
                    .wait_timeout_while(state, remaining, |s| {
                        s.generation == prev_gen && !s.is_fully_closed()
                    })
                    .map_err(|_| "process output lock poisoned".to_string())?;
                state = next_state;
                if wait_res.timed_out() && state.end_offset() <= last_scanned_end {
                    let timed_out = !state.is_fully_closed();
                    return Ok(build_outcome_snapshot(
                        &state,
                        min_offset,
                        max_chars,
                        false,
                        timed_out,
                        wait_label,
                    ));
                }
            }
        };

        if !is_closed {
            kite_exec::encoding::trim_truncated_utf8_tail(&mut chunk_bytes);
        }
        if !chunk_bytes.is_empty() {
            let decoded =
                kite_exec::decode_bytes_smart(&chunk_bytes, kite_exec::fallback_preference_from_env())
                    .text;
            let stripped = strip_ansi_cow(&decoded);
            if regex.is_match(stripped.as_ref()) {
                return snapshot_outcome_locked(
                    output,
                    min_offset,
                    max_chars,
                    true,
                    false,
                    wait_label,
                );
            }
        }

        last_scanned_end = end_offset;
        let next_overlap_start = end_offset.saturating_sub(REGEX_MULTILINE_OVERLAP_BYTES as u64);
        scan_from_offset = scan_from_offset
            .max(next_overlap_start)
            .max(min_floor);

        // If nothing new arrived since our snapshot and the process is closed or deadline passed, finish now.
        let state = lock
            .lock()
            .map_err(|_| "process output lock poisoned".to_string())?;
        if state.generation == observed_gen {
            if state.is_fully_closed() {
                return Ok(build_outcome_snapshot(
                    &state,
                    min_offset,
                    max_chars,
                    false,
                    false,
                    wait_label,
                ));
            }
            if Instant::now() >= deadline {
                return Ok(build_outcome_snapshot(
                    &state,
                    min_offset,
                    max_chars,
                    false,
                    true,
                    wait_label,
                ));
            }
        }
    }
}

fn wait_for_settle_with_ticket(
    output: &Arc<(Mutex<ProcessOutputState>, Condvar)>,
    wait_ms: u64,
    min_offset: Option<u64>,
    max_chars: usize,
) -> Result<WaitOutcome, String> {
    let clamped_ms = wait_ms.min(MAX_WAIT_MS);
    let (lock, cvar) = &**output;
    let mut state = lock
        .lock()
        .map_err(|_| "process output lock poisoned".to_string())?;

    if clamped_ms > 0 {
        let has_output = match min_offset {
            Some(off) => state.end_offset() > off,
            None => !state.buf.is_empty(),
        };
        if !has_output && !state.is_fully_closed() {
            let deadline = Instant::now() + Duration::from_millis(clamped_ms);
            loop {
                let has_new_output = match min_offset {
                    Some(off) => state.end_offset() > off,
                    None => !state.buf.is_empty(),
                };
                if has_new_output || state.is_fully_closed() {
                    break;
                }
                let now = Instant::now();
                if now >= deadline {
                    break;
                }
                let remaining = deadline.saturating_duration_since(now);
                let (next_state, wait_res) = cvar
                    .wait_timeout(state, remaining)
                    .map_err(|_| "process output lock poisoned".to_string())?;
                state = next_state;
                if wait_res.timed_out() {
                    break;
                }
            }
        }
    }

    Ok(build_outcome_snapshot(
        &state,
        min_offset,
        max_chars,
        false,
        false,
        None,
    ))
}

fn wait_for_output_with_ticket(
    output: &Arc<(Mutex<ProcessOutputState>, Condvar)>,
    spec: Option<WaitForSpec>,
    wait_ms: Option<u64>,
    timeout_ms: Option<u64>,
    min_offset: Option<u64>,
    max_chars: usize,
) -> Result<WaitOutcome, String> {
    match spec {
        Some(WaitForSpec::Port(port)) => {
            let effective_timeout = timeout_ms
                .unwrap_or(DEFAULT_WAIT_FOR_TIMEOUT_MS)
                .min(MAX_WAIT_FOR_TIMEOUT_MS);
            let deadline = Instant::now() + Duration::from_millis(effective_timeout);
            wait_for_port_with_ticket(output, port, deadline, min_offset, max_chars)
        }
        Some(WaitForSpec::Regex { pattern, regex }) => {
            let effective_timeout = timeout_ms
                .unwrap_or(DEFAULT_WAIT_FOR_TIMEOUT_MS)
                .min(MAX_WAIT_FOR_TIMEOUT_MS);
            let deadline = Instant::now() + Duration::from_millis(effective_timeout);
            wait_for_regex_with_ticket(output, pattern, regex, deadline, min_offset, max_chars)
        }
        None => wait_for_settle_with_ticket(output, wait_ms.unwrap_or(0), min_offset, max_chars),
    }
}

pub fn wait_for_process_output(
    task_id: &str,
    wait_for: Option<&str>,
    wait_ms: Option<u64>,
    timeout_ms: Option<u64>,
    min_offset: Option<u64>,
    max_chars: usize,
) -> Result<WaitOutcome, String> {
    let spec = parse_optional_wait_for(wait_for)?;
    let output_arc = lookup_output_state(task_id)
        .ok_or_else(|| format!("Background process '{task_id}' is not running"))?;

    let queue_deadline = if spec.is_some() {
        let ms = timeout_ms
            .unwrap_or(DEFAULT_WAIT_FOR_TIMEOUT_MS)
            .min(MAX_WAIT_FOR_TIMEOUT_MS);
        Some(Instant::now() + Duration::from_millis(ms))
    } else if let Some(ms) = wait_ms.filter(|&w| w > 0) {
        Some(Instant::now() + Duration::from_millis(ms.min(MAX_WAIT_MS)))
    } else {
        Some(Instant::now() + Duration::from_millis(DEFAULT_WAIT_FOR_TIMEOUT_MS))
    };

    let (_ticket, queue_timed_out) = ConsumerTicketGuard::acquire(&output_arc, queue_deadline)?;
    if queue_timed_out {
        let label = match &spec {
            Some(WaitForSpec::Port(p)) => Some(format!("port:{p}")),
            Some(WaitForSpec::Regex { pattern, .. }) => Some(pattern.clone()),
            None => None,
        };
        return snapshot_outcome_locked(
            &output_arc,
            min_offset,
            max_chars,
            false,
            spec.is_some(),
            label,
        );
    }

    wait_for_output_with_ticket(&output_arc, spec, wait_ms, timeout_ms, min_offset, max_chars)
}

pub fn write_process_stdin(
    task_id: &str,
    input: &str,
    wait_for: Option<&str>,
    wait_ms: Option<u64>,
    timeout_ms: Option<u64>,
    max_chars: usize,
) -> Result<WaitOutcome, String> {
    let spec = parse_optional_wait_for(wait_for)?;

    let (output_arc, stdin_arc) = {
        let map = managed_processes()
            .lock()
            .map_err(|_| "managed_processes lock poisoned".to_string())?;
        let entry = map
            .get(task_id)
            .ok_or_else(|| format!("Background process '{task_id}' is not running"))?;
        if entry.stop_requested.load(Ordering::SeqCst) {
            return Err(format!("Background process '{task_id}' is stopping"));
        }
        (Arc::clone(&entry.output), Arc::clone(&entry.stdin))
    };

    let (_ticket, _) = ConsumerTicketGuard::acquire(&output_arc, None)?;

    let pre_write_offset = {
        let (lock, _) = &*output_arc;
        let state = lock
            .lock()
            .map_err(|_| "process output lock poisoned".to_string())?;
        if state.stop_requested {
            return Err(format!("Background process '{task_id}' is stopping"));
        }
        if state.exited {
            return Err(format!("Background process '{task_id}' has already exited"));
        }
        state.end_offset()
    };

    {
        let mut stdin_guard = stdin_arc
            .lock()
            .map_err(|_| "process stdin lock poisoned".to_string())?;
        let writer = stdin_guard
            .as_mut()
            .ok_or_else(|| format!("Stdin is closed for background process '{task_id}'"))?;
        writer
            .write_all(input.as_bytes())
            .map_err(|e| format!("Failed to write to process stdin: {e}"))?;
        writer
            .flush()
            .map_err(|e| format!("Failed to flush process stdin: {e}"))?;
    }

    wait_for_output_with_ticket(
        &output_arc,
        spec,
        wait_ms,
        timeout_ms,
        Some(pre_write_offset),
        max_chars,
    )
}
