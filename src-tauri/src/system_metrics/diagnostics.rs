use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub struct DiagnosticsConfig;

impl DiagnosticsConfig {
    pub const INTERVAL_SECS: u64 = 1;
    pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
    pub const KEEP_FILES: usize = 10;
    pub const CRASH_LOG_MAX_BYTES: u64 = 512 * 1024;
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsProcessSample {
    pub pid: u32,
    pub name: String,
    pub category: String,
    pub rss_bytes: u64,
    pub cpu_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsSample {
    pub timestamp_ms: u64,
    pub app_cpu_pct: f64,
    pub system_cpu_pct: f64,
    pub app_rss_bytes: u64,
    pub system_used_bytes: u64,
    pub active_terminals: usize,
    pub processes: Vec<DiagnosticsProcessSample>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProcessPeakSummary {
    pub pid: u32,
    pub name: String,
    pub category: String,
    pub peak_rss_bytes: u64,
    pub peak_cpu_pct: f64,
    pub samples: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsReport {
    pub sample_count: usize,
    pub duration_secs: f64,
    pub peak_app_cpu_pct: f64,
    pub peak_system_cpu_pct: f64,
    pub peak_app_rss_bytes: u64,
    pub peak_system_used_bytes: u64,
    pub top_cpu_processes: Vec<ProcessPeakSummary>,
    pub top_rss_processes: Vec<ProcessPeakSummary>,
}

pub struct DiagnosticsRecorder {
    file_path: PathBuf,
    writer: BufWriter<File>,
    written_bytes: u64,
    max_file_bytes: u64,
    capped: bool,
}

impl DiagnosticsRecorder {
    pub fn new(dir: &Path, session_label: &str) -> std::io::Result<Self> {
        Self::with_limits(
            dir,
            session_label,
            DiagnosticsConfig::MAX_FILE_BYTES,
            DiagnosticsConfig::KEEP_FILES,
        )
    }

    pub fn with_limits(
        dir: &Path,
        session_label: &str,
        max_file_bytes: u64,
        keep_files: usize,
    ) -> std::io::Result<Self> {
        fs::create_dir_all(dir)?;
        prune_old_diagnostics(dir, keep_files.saturating_sub(1))?;

        let ts_ms = now_unix_ms();
        let pid = std::process::id();
        let mut candidate = dir.join(format!("diagnostics-{ts_ms}-{pid}.jsonl"));
        let mut seq = 1u32;
        while candidate.exists() {
            candidate = dir.join(format!("diagnostics-{ts_ms}-{pid}-{seq}.jsonl"));
            seq += 1;
        }

        let file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&candidate)?;
        let mut writer = BufWriter::new(file);

        let header = serde_json::json!({
            "kind": "header",
            "version": 1,
            "timestampMs": ts_ms,
            "label": session_label,
            "intervalSecs": DiagnosticsConfig::INTERVAL_SECS,
        });
        let mut header_line = serde_json::to_string(&header)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        header_line.push('\n');

        let header_len = header_line.len() as u64;
        let capped = header_len > max_file_bytes;
        let written_bytes = if !capped {
            writer.write_all(header_line.as_bytes())?;
            writer.flush()?;
            header_len
        } else {
            0
        };

        Ok(Self {
            file_path: candidate,
            writer,
            written_bytes,
            max_file_bytes,
            capped,
        })
    }

    pub fn file_path(&self) -> &Path {
        &self.file_path
    }

    pub fn written_bytes(&self) -> u64 {
        self.written_bytes
    }

    pub fn is_capped(&self) -> bool {
        self.capped
    }

    pub fn record_sample(&mut self, sample: &DiagnosticsSample) -> std::io::Result<bool> {
        if self.capped {
            return Ok(false);
        }

        let mut payload = serde_json::to_value(sample)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("kind".to_string(), serde_json::Value::String("sample".to_string()));
        }

        let mut line = serde_json::to_string(&payload)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        line.push('\n');

        let line_len = line.len() as u64;
        if self.written_bytes.saturating_add(line_len) > self.max_file_bytes {
            self.capped = true;
            return Ok(false);
        }

        self.writer.write_all(line.as_bytes())?;
        self.writer.flush()?;
        self.written_bytes = self.written_bytes.saturating_add(line_len);
        Ok(true)
    }
}

pub fn redact_home(text: &str, home: &str) -> String {
    if home.is_empty() {
        return text.to_string();
    }
    text.replace(home, "~")
}

fn prune_old_diagnostics(dir: &Path, max_to_keep: usize) -> std::io::Result<()> {
    let mut files: Vec<(u64, PathBuf)> = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("diagnostics-") || !name.ends_with(".jsonl") {
            continue;
        }
        let mtime = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        files.push((mtime, path));
    }

    if files.len() <= max_to_keep {
        return Ok(());
    }

    // Sort oldest first, tie-breaking by file path so deterministic on fast FS ticks.
    files.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let to_remove = files.len().saturating_sub(max_to_keep);
    for (_, path) in files.into_iter().take(to_remove) {
        let _ = fs::remove_file(path);
    }
    Ok(())
}

pub fn summarize_diagnostics_jsonl(raw: &str) -> DiagnosticsReport {
    let mut sample_count = 0usize;
    let mut first_ts: Option<u64> = None;
    let mut last_ts: Option<u64> = None;
    let mut peak_app_cpu_pct = 0.0f64;
    let mut peak_system_cpu_pct = 0.0f64;
    let mut peak_app_rss_bytes = 0u64;
    let mut peak_system_used_bytes = 0u64;

    let mut proc_peaks: HashMap<(u32, String), ProcessPeakSummary> = HashMap::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        if val.get("kind").and_then(|v| v.as_str()) == Some("header") {
            continue;
        }
        let Ok(sample) = serde_json::from_value::<DiagnosticsSample>(val) else {
            continue;
        };

        sample_count += 1;
        first_ts = Some(first_ts.map_or(sample.timestamp_ms, |t| t.min(sample.timestamp_ms)));
        last_ts = Some(last_ts.map_or(sample.timestamp_ms, |t| t.max(sample.timestamp_ms)));
        peak_app_cpu_pct = peak_app_cpu_pct.max(sample.app_cpu_pct);
        peak_system_cpu_pct = peak_system_cpu_pct.max(sample.system_cpu_pct);
        peak_app_rss_bytes = peak_app_rss_bytes.max(sample.app_rss_bytes);
        peak_system_used_bytes = peak_system_used_bytes.max(sample.system_used_bytes);

        for proc_item in sample.processes {
            let key = (proc_item.pid, proc_item.name.clone());
            let entry = proc_peaks.entry(key).or_insert_with(|| ProcessPeakSummary {
                pid: proc_item.pid,
                name: proc_item.name.clone(),
                category: proc_item.category.clone(),
                peak_rss_bytes: 0,
                peak_cpu_pct: 0.0,
                samples: 0,
            });
            entry.peak_rss_bytes = entry.peak_rss_bytes.max(proc_item.rss_bytes);
            entry.peak_cpu_pct = entry.peak_cpu_pct.max(proc_item.cpu_pct);
            entry.samples += 1;
        }
    }

    let duration_secs = match (first_ts, last_ts) {
        (Some(f), Some(l)) if l >= f => (l - f) as f64 / 1000.0,
        _ => 0.0,
    };

    let mut top_cpu_processes: Vec<ProcessPeakSummary> = proc_peaks.values().cloned().collect();
    top_cpu_processes.sort_by(|a, b| {
        b.peak_cpu_pct
            .total_cmp(&a.peak_cpu_pct)
            .then_with(|| b.peak_rss_bytes.cmp(&a.peak_rss_bytes))
    });
    top_cpu_processes.truncate(5);

    let mut top_rss_processes: Vec<ProcessPeakSummary> = proc_peaks.into_values().collect();
    top_rss_processes.sort_by(|a, b| {
        b.peak_rss_bytes
            .cmp(&a.peak_rss_bytes)
            .then_with(|| b.peak_cpu_pct.total_cmp(&a.peak_cpu_pct))
    });
    top_rss_processes.truncate(5);

    DiagnosticsReport {
        sample_count,
        duration_secs,
        peak_app_cpu_pct,
        peak_system_cpu_pct,
        peak_app_rss_bytes,
        peak_system_used_bytes,
        top_cpu_processes,
        top_rss_processes,
    }
}

fn truncate_utf8(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

pub fn format_crash_entry(
    message: &str,
    location: Option<&str>,
    backtrace: &str,
    home_dir: Option<&str>,
) -> String {
    let ts = now_unix_ms();
    let msg_redacted = match home_dir {
        Some(h) => redact_home(message, h),
        None => message.to_string(),
    };
    let msg_trunc = truncate_utf8(&msg_redacted, 4096);

    let loc_str = match location {
        Some(loc) => match home_dir {
            Some(h) => redact_home(loc, h),
            None => loc.to_string(),
        },
        None => "unknown".to_string(),
    };

    let bt_str = match home_dir {
        Some(h) => redact_home(backtrace, h),
        None => backtrace.to_string(),
    };

    format!(
        "=== CRASH {ts} ===\nlocation: {loc_str}\nmessage: {msg_trunc}\nbacktrace:\n{bt_str}\n"
    )
}

pub fn append_crash_log(dir: &Path, entry: &str) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let log_path = dir.join("crash.log");
    let old_path = dir.join("crash.old.log");

    if let Ok(meta) = fs::metadata(&log_path) {
        if meta.len().saturating_add(entry.len() as u64) > DiagnosticsConfig::CRASH_LOG_MAX_BYTES {
            if old_path.exists() {
                let _ = fs::remove_file(&old_path);
            }
            fs::rename(&log_path, &old_path)?;
        }
    }

    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)?;
    file.write_all(entry.as_bytes())?;
    if !entry.ends_with('\n') {
        file.write_all(b"\n")?;
    }
    file.flush()
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
