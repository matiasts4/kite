use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

const TAIL_BUFFER_BYTES: usize = 16_384;
const ON_EXIT_TAIL_CHARS: usize = 12_000;
const MAX_STOP_REQUEST_HISTORY: usize = 256;

struct ManagedProcessEntry {
    pid: u32,
    tail: Arc<Mutex<VecDeque<u8>>>,
    stop_requested: Arc<AtomicBool>,
}

fn managed_processes() -> &'static Mutex<HashMap<String, ManagedProcessEntry>> {
    static CELL: OnceLock<Mutex<HashMap<String, ManagedProcessEntry>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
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

fn append_bounded_bytes(tail: &Mutex<VecDeque<u8>>, chunk: &[u8], cap: usize) {
    if chunk.is_empty() || cap == 0 {
        return;
    }
    let Ok(mut guard) = tail.lock() else {
        return;
    };
    if chunk.len() >= cap {
        guard.clear();
        guard.extend(&chunk[chunk.len() - cap..]);
        return;
    }
    let overflow = guard.len().saturating_add(chunk.len()).saturating_sub(cap);
    if overflow > 0 {
        guard.drain(..overflow);
    }
    guard.extend(chunk);
}

fn decode_tail_string(tail: &Mutex<VecDeque<u8>>, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let bytes: Vec<u8> = {
        let Ok(guard) = tail.lock() else {
            return String::new();
        };
        guard.iter().copied().collect()
    };
    if bytes.is_empty() {
        return String::new();
    }
    // Skip orphaned UTF-8 continuation bytes if the front of the ring buffer wrapped mid-codepoint.
    let mut start = 0usize;
    while start < bytes.len() && start < 3 && (bytes[start] & 0b1100_0000) == 0b1000_0000 {
        start += 1;
    }
    let lossy = String::from_utf8_lossy(&bytes[start..]);
    let total_chars = lossy.chars().count();
    if total_chars <= max_chars {
        return lossy.into_owned();
    }
    let skip = total_chars - max_chars;
    lossy.chars().skip(skip).collect()
}

fn spawn_pipe_reader(
    stream: Option<Box<dyn Read + Send>>,
    tail: Arc<Mutex<VecDeque<u8>>>,
) -> Option<std::thread::JoinHandle<()>> {
    let mut reader = stream?;
    Some(std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => append_bounded_bytes(&tail, &buf[..n], TAIL_BUFFER_BYTES),
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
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

    // Close stdin write-end immediately so commands never stall waiting for interactive input.
    drop(child.stdin.take());
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let pid = child.id();
    let tail_buf = Arc::new(Mutex::new(VecDeque::with_capacity(TAIL_BUFFER_BYTES)));
    let stop_requested = Arc::new(AtomicBool::new(false));

    {
        let mut map = managed_processes()
            .lock()
            .map_err(|_| "managed_processes lock poisoned".to_string())?;
        map.insert(
            task_id.clone(),
            ManagedProcessEntry {
                pid,
                tail: Arc::clone(&tail_buf),
                stop_requested,
            },
        );
    }

    let stdout_handle = spawn_pipe_reader(stdout, Arc::clone(&tail_buf));
    let stderr_handle = spawn_pipe_reader(stderr, Arc::clone(&tail_buf));

    let waiter_id = task_id;
    std::thread::spawn(move || {
        let code = match child.wait() {
            Ok(c) => c,
            Err(_) => -1,
        };
        if let Some(handle) = stdout_handle {
            let _ = handle.join();
        }
        if let Some(handle) = stderr_handle {
            let _ = handle.join();
        }
        if let Ok(mut map) = managed_processes().lock() {
            map.remove(&waiter_id);
        }
        let tail_str = decode_tail_string(&tail_buf, ON_EXIT_TAIL_CHARS);
        on_exit(waiter_id, code, tail_str);
    });

    Ok(pid)
}

pub fn read_process_tail(task_id: &str, max_chars: usize) -> Option<String> {
    let tail_arc = {
        let map = managed_processes().lock().ok()?;
        map.get(task_id).map(|entry| Arc::clone(&entry.tail))
    }?;
    Some(decode_tail_string(&tail_arc, max_chars))
}

pub fn get_process_pid(task_id: &str) -> Option<u32> {
    let map = managed_processes().lock().ok()?;
    map.get(task_id).map(|entry| entry.pid)
}

pub fn stop_managed_process(task_id: &str) -> Result<bool, String> {
    let pid = {
        let mut map = managed_processes()
            .lock()
            .map_err(|_| "managed_processes lock poisoned".to_string())?;
        let Some(entry) = map.get(task_id) else {
            return Ok(false);
        };
        entry.stop_requested.store(true, Ordering::SeqCst);
        let pid = entry.pid;
        record_stop_requested(task_id);
        map.remove(task_id);
        pid
    };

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
