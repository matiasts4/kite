use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// Maximum bytes buffered for a single OSC or APC control sequence before dropping it.
pub const MAX_CONTROL_SEQ_BYTES: usize = 4096;

/// Maximum UTF-8/ANSI-safe replay scrollback retained per remote terminal session.
pub const REPLAY_RING_CAPACITY: usize = 64 * 1024;

pub const CWD_MIN_INTERVAL: Duration = Duration::from_secs(1);
pub const CWD_MAX_INTERVAL: Duration = Duration::from_secs(30);

/// Maximum bytes discarded while draining an oversized OSC/APC sequence to its terminator.
const MAX_DRAIN_SEQ_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
enum SanitizerState {
    Normal,
    Esc,
    Osc { buf: Vec<u8>, esc_seen: bool },
    Apc { buf: Vec<u8>, esc_seen: bool },
    Drain { is_osc: bool, esc_seen: bool, dropped: usize },
}

/// Stateful byte-level PTY output sanitizer that strips dangerous OSC 52 clipboard
/// sequences and non-inline Kitty graphics APC transfers across arbitrary chunk splits.
#[derive(Debug, Clone)]
pub struct TerminalOutputSanitizer {
    state: SanitizerState,
}

impl Default for TerminalOutputSanitizer {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalOutputSanitizer {
    pub fn new() -> Self {
        Self {
            state: SanitizerState::Normal,
        }
    }

    pub fn sanitize(&mut self, input: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(input.len());
        for &byte in input {
            match &mut self.state {
                SanitizerState::Normal => {
                    if byte == 0x1b {
                        self.state = SanitizerState::Esc;
                    } else {
                        out.push(byte);
                    }
                }
                SanitizerState::Esc => match byte {
                    b']' => {
                        self.state = SanitizerState::Osc {
                            buf: Vec::new(),
                            esc_seen: false,
                        };
                    }
                    b'_' => {
                        self.state = SanitizerState::Apc {
                            buf: Vec::new(),
                            esc_seen: false,
                        };
                    }
                    0x1b => {
                        out.push(0x1b);
                    }
                    other => {
                        out.push(0x1b);
                        out.push(other);
                        self.state = SanitizerState::Normal;
                    }
                },
                SanitizerState::Osc { buf, esc_seen } => {
                    if *esc_seen {
                        if byte == b'\\' {
                            if !is_blocked_osc(buf) {
                                out.extend_from_slice(b"\x1b]");
                                out.extend_from_slice(buf);
                                out.extend_from_slice(b"\x1b\\");
                            }
                            self.state = SanitizerState::Normal;
                        } else if byte == 0x1b {
                            if buf.len() < MAX_CONTROL_SEQ_BYTES {
                                buf.push(0x1b);
                            }
                            if buf.len() >= MAX_CONTROL_SEQ_BYTES {
                                self.state = SanitizerState::Normal;
                            }
                        } else {
                            *esc_seen = false;
                            if buf.len() + 2 <= MAX_CONTROL_SEQ_BYTES {
                                buf.push(0x1b);
                                buf.push(byte);
                            } else {
                                self.state = SanitizerState::Normal;
                            }
                        }
                    } else if byte == 0x07 {
                        if !is_blocked_osc(buf) {
                            out.extend_from_slice(b"\x1b]");
                            out.extend_from_slice(buf);
                            out.push(0x07);
                        }
                        self.state = SanitizerState::Normal;
                    } else if byte == 0x1b {
                        *esc_seen = true;
                    } else {
                        buf.push(byte);
                        if buf.len() >= MAX_CONTROL_SEQ_BYTES {
                            self.state = SanitizerState::Drain {
                                is_osc: true,
                                esc_seen: false,
                                dropped: 0,
                            };
                        }
                    }
                }
                SanitizerState::Apc { buf, esc_seen } => {
                    if *esc_seen {
                        if byte == b'\\' {
                            if !is_blocked_apc(buf) {
                                out.extend_from_slice(b"\x1b_");
                                out.extend_from_slice(buf);
                                out.extend_from_slice(b"\x1b\\");
                            }
                            self.state = SanitizerState::Normal;
                        } else if byte == 0x1b {
                            if buf.len() < MAX_CONTROL_SEQ_BYTES {
                                buf.push(0x1b);
                            }
                            if buf.len() >= MAX_CONTROL_SEQ_BYTES {
                                self.state = SanitizerState::Drain {
                                    is_osc: false,
                                    esc_seen: false,
                                    dropped: 0,
                                };
                            }
                        } else {
                            *esc_seen = false;
                            if buf.len() + 2 <= MAX_CONTROL_SEQ_BYTES {
                                buf.push(0x1b);
                                buf.push(byte);
                            } else {
                                self.state = SanitizerState::Drain {
                                    is_osc: false,
                                    esc_seen: false,
                                    dropped: 0,
                                };
                            }
                        }
                    } else if byte == 0x1b {
                        *esc_seen = true;
                    } else {
                        buf.push(byte);
                        if buf.len() >= MAX_CONTROL_SEQ_BYTES {
                            self.state = SanitizerState::Drain {
                                is_osc: false,
                                esc_seen: false,
                                dropped: 0,
                            };
                        }
                    }
                }
                SanitizerState::Drain {
                    is_osc,
                    esc_seen,
                    dropped,
                } => {
                    *dropped = dropped.saturating_add(1);
                    if *esc_seen {
                        if byte == b'\\' {
                            self.state = SanitizerState::Normal;
                        } else if byte != 0x1b {
                            *esc_seen = false;
                        }
                    } else if *is_osc && byte == 0x07 {
                        self.state = SanitizerState::Normal;
                    } else if byte == 0x1b {
                        *esc_seen = true;
                    } else if *dropped >= MAX_DRAIN_SEQ_BYTES {
                        self.state = SanitizerState::Normal;
                    }
                }
            }
        }
        out
    }
}

fn is_blocked_osc(payload: &[u8]) -> bool {
    let trimmed = payload.trim_ascii_start();
    let stripped = match trimmed.iter().position(|&b| b != b'0') {
        Some(idx) => &trimmed[idx..],
        None => trimmed,
    };
    stripped == b"52" || stripped.starts_with(b"52;")
}

fn is_blocked_apc(payload: &[u8]) -> bool {
    if !payload.starts_with(b"G") {
        return false;
    }
    let body = &payload[1..];
    let control = match body.iter().position(|&b| b == b';') {
        Some(idx) => &body[..idx],
        None => body,
    };
    control.split(|&b| b == b',').any(|kv| {
        matches!(kv, b"t=f" | b"t=t" | b"t=s")
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScanKind {
    Normal,
    Esc,
    Csi,
    Osc { esc_seen: bool },
    Apc { esc_seen: bool },
}

/// Bounded scrollback ring that preserves UTF-8 character boundaries and skips
/// partial leading ANSI/OSC/APC escape sequences when evicting from the front.
#[derive(Debug, Clone)]
pub struct ReplayRing {
    buf: VecDeque<u8>,
    capacity: usize,
}

impl Default for ReplayRing {
    fn default() -> Self {
        Self::new(REPLAY_RING_CAPACITY)
    }
}

impl ReplayRing {
    pub fn new(capacity: usize) -> Self {
        Self {
            buf: VecDeque::with_capacity(capacity.min(REPLAY_RING_CAPACITY)),
            capacity,
        }
    }

    pub fn len(&self) -> usize {
        self.buf.len()
    }

    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    pub fn push(&mut self, bytes: &[u8]) {
        if self.capacity == 0 || bytes.is_empty() {
            return;
        }
        self.buf.extend(bytes.iter().copied());
        if self.buf.len() <= self.capacity {
            return;
        }
        let excess = self.buf.len() - self.capacity;
        let scan_start = excess.saturating_sub(MAX_CONTROL_SEQ_BYTES);
        let state_at_cut = scan_state_slice(&self.buf, scan_start, excess);
        self.buf.drain(..excess);
        self.skip_partial_escape(state_at_cut);
        self.align_utf8_front();
    }

    pub fn snapshot_utf8(&self) -> String {
        let (front, back) = self.buf.as_slices();
        if back.is_empty() {
            String::from_utf8_lossy(front).into_owned()
        } else {
            let mut combined = Vec::with_capacity(self.buf.len());
            combined.extend_from_slice(front);
            combined.extend_from_slice(back);
            String::from_utf8_lossy(&combined).into_owned()
        }
    }

    fn skip_partial_escape(&mut self, state: ScanKind) {
        match state {
            ScanKind::Normal => {}
            ScanKind::Esc => {
                if let Some(&next) = self.buf.front() {
                    if next == b'[' {
                        self.buf.pop_front();
                        self.skip_partial_escape(ScanKind::Csi);
                    } else if next == b']' {
                        self.buf.pop_front();
                        self.skip_partial_escape(ScanKind::Osc { esc_seen: false });
                    } else if next == b'_' {
                        self.buf.pop_front();
                        self.skip_partial_escape(ScanKind::Apc { esc_seen: false });
                    } else {
                        self.buf.pop_front();
                    }
                }
            }
            ScanKind::Csi => {
                while let Some(b) = self.buf.pop_front() {
                    if (0x40..=0x7e).contains(&b) {
                        break;
                    }
                }
            }
            ScanKind::Osc { mut esc_seen } => {
                while let Some(b) = self.buf.pop_front() {
                    if esc_seen {
                        if b == b'\\' {
                            break;
                        }
                        esc_seen = b == 0x1b;
                    } else if b == 0x07 {
                        break;
                    } else if b == 0x1b {
                        esc_seen = true;
                    }
                }
            }
            ScanKind::Apc { mut esc_seen } => {
                while let Some(b) = self.buf.pop_front() {
                    if esc_seen {
                        if b == b'\\' {
                            break;
                        }
                        esc_seen = b == 0x1b;
                    } else if b == 0x1b {
                        esc_seen = true;
                    }
                }
            }
        }
    }

    fn align_utf8_front(&mut self) {
        while let Some(&b) = self.buf.front() {
            if (b & 0b1100_0000) == 0b1000_0000 {
                self.buf.pop_front();
            } else {
                break;
            }
        }
    }
}

fn scan_state_slice(buf: &VecDeque<u8>, start: usize, end: usize) -> ScanKind {
    let mut state = ScanKind::Normal;
    for idx in start..end {
        let Some(&b) = buf.get(idx) else { break };
        state = match state {
            ScanKind::Normal => {
                if b == 0x1b {
                    ScanKind::Esc
                } else {
                    ScanKind::Normal
                }
            }
            ScanKind::Esc => match b {
                b'[' => ScanKind::Csi,
                b']' => ScanKind::Osc { esc_seen: false },
                b'_' => ScanKind::Apc { esc_seen: false },
                0x1b => ScanKind::Esc,
                _ => ScanKind::Normal,
            },
            ScanKind::Csi => {
                if (0x40..=0x7e).contains(&b) {
                    ScanKind::Normal
                } else {
                    ScanKind::Csi
                }
            }
            ScanKind::Osc { esc_seen } => {
                if esc_seen {
                    if b == b'\\' {
                        ScanKind::Normal
                    } else {
                        ScanKind::Osc { esc_seen: b == 0x1b }
                    }
                } else if b == 0x07 {
                    ScanKind::Normal
                } else {
                    ScanKind::Osc { esc_seen: b == 0x1b }
                }
            }
            ScanKind::Apc { esc_seen } => {
                if esc_seen {
                    if b == b'\\' {
                        ScanKind::Normal
                    } else {
                        ScanKind::Apc { esc_seen: b == 0x1b }
                    }
                } else {
                    ScanKind::Apc { esc_seen: b == 0x1b }
                }
            }
        };
    }
    state
}

/// Adaptive exponential-backoff CWD polling state machine (1s -> 30s).
#[derive(Debug, Clone)]
pub struct AdaptiveCwdPoller {
    last_cwd: String,
    current_interval: Duration,
    last_poll_at: Option<Instant>,
    dirty_since_poll: bool,
    in_flight: bool,
}

impl AdaptiveCwdPoller {
    pub fn new(initial_cwd: String) -> Self {
        Self {
            last_cwd: initial_cwd,
            current_interval: CWD_MIN_INTERVAL,
            last_poll_at: None,
            dirty_since_poll: false,
            in_flight: false,
        }
    }

    pub fn last_cwd(&self) -> &str {
        &self.last_cwd
    }

    pub fn current_interval(&self) -> Duration {
        self.current_interval
    }

    pub fn is_in_flight(&self) -> bool {
        self.in_flight
    }

    pub fn mark_output(&mut self) {
        self.dirty_since_poll = true;
    }

    pub fn on_focus_or_attach(&mut self) {
        self.current_interval = CWD_MIN_INTERVAL;
        self.dirty_since_poll = true;
    }

    pub fn should_poll(&self, now: Instant) -> bool {
        if !self.dirty_since_poll || self.in_flight {
            return false;
        }
        match self.last_poll_at {
            None => true,
            Some(last) => now.saturating_duration_since(last) >= self.current_interval,
        }
    }

    pub fn begin_poll(&mut self, now: Instant) {
        self.in_flight = true;
        self.last_poll_at = Some(now);
        self.dirty_since_poll = false;
    }

    pub fn finish_poll(&mut self, new_cwd: Option<String>) -> bool {
        self.in_flight = false;
        if let Some(cwd) = new_cwd {
            if !cwd.is_empty() && cwd != self.last_cwd {
                self.last_cwd = cwd;
                self.current_interval = CWD_MIN_INTERVAL;
                return true;
            }
        }
        self.current_interval = (self.current_interval * 2).min(CWD_MAX_INTERVAL);
        false
    }
}

/// Fast, non-spawning CWD probe via `/proc/<pid>/cwd` on Linux.
pub fn probe_process_cwd(pid: u32) -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        if pid == 0 {
            return None;
        }
        std::fs::read_link(format!("/proc/{pid}/cwd"))
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
        None
    }
}
