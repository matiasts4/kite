//! Per-app Windows WASAPI audio ducking and Zen sound cues for Kite Code Assistant.
//! - Ducks other active application audio sessions (`IAudioSessionManager2` + `ISimpleAudioVolume`)
//!   while excluding Kite Code's own PID and its WebView2 descendant processes so Argos's voice
//!   and chimes play at full clarity.
//! - Coordinates concurrent named duck holds (`mic`, `agent_speaking`, `dictation`, `default`) so
//!   audio restores only once every active hold is released.
//! - Preserves exact per-session original volumes across rapid mute/speech transitions and
//!   restores them immediately on application exit.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::Emitter;

#[cfg(windows)]
use windows::core::Interface;
#[cfg(windows)]
use windows::Win32::Foundation::CloseHandle;
#[cfg(windows)]
use windows::Win32::Media::Audio::{
    eCapture, eMultimedia, eRender, IAudioClient, IAudioSessionControl2, IAudioSessionManager2,
    IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
};
#[cfg(windows)]
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};
#[cfg(windows)]
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};

#[cfg(windows)]
#[link(name = "winmm")]
extern "system" {
    fn PlaySoundW(psz_sound: *const u8, hmod: isize, fdw_sound: u32) -> i32;
}

#[cfg(windows)]
const SND_ASYNC: u32 = 0x0001;
#[cfg(windows)]
const SND_NODEFAULT: u32 = 0x0002;
#[cfg(windows)]
const SND_MEMORY: u32 = 0x0004;

const DEFAULT_DUCK_RATIO: f32 = 0.20;
const MIN_CAPTURE_VOLUME: f32 = 0.02;

static IS_DUCKED: AtomicBool = AtomicBool::new(false);
static AUDIO_DUCKING_ENABLED: AtomicBool = AtomicBool::new(true);
static TRANSITION_GEN: AtomicU32 = AtomicU32::new(0);
static TRANSITION_COUNT: AtomicU32 = AtomicU32::new(0);
static LAST_RECORDING_STATE: AtomicBool = AtomicBool::new(false);

static DUCK_HOLDS: Mutex<Option<DuckHoldRegistry>> = Mutex::new(None);
static ORIGINAL_SESSION_VOLUMES: Mutex<Option<HashMap<String, f32>>> = Mutex::new(None);
static CUE_CACHE: Mutex<Option<HashMap<bool, Vec<u8>>>> = Mutex::new(None);

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDuckingStateSnapshot {
    pub active_holds: Vec<String>,
    pub effective_ratio: Option<f32>,
    pub is_ducked: bool,
    pub dry_run: bool,
    pub enabled: bool,
    pub transition_count: u32,
}

/// Evaluates whether an optional environment variable string enables a boolean gate.
pub fn env_flag_truthy(val: Option<&str>) -> bool {
    let Some(raw) = val else {
        return false;
    };
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

/// Evaluates pure dry-run bypass from environment flags + user setting without global mutation.
pub fn is_audio_ducking_disabled_by_env_values(
    disable_ducking_env: Option<&str>,
    audio_test_mode_env: Option<&str>,
) -> bool {
    if env_flag_truthy(disable_ducking_env) {
        return true;
    }
    matches!(
        audio_test_mode_env
            .map(|v| v.trim().to_ascii_lowercase())
            .as_deref(),
        Some("virtual") | Some("silent")
    )
}

pub fn is_audio_ducking_disabled_by_env() -> bool {
    let disable_env = std::env::var("KITE_DISABLE_AUDIO_DUCKING").ok();
    let mode_env = std::env::var("KITE_AUDIO_TEST_MODE").ok();
    is_audio_ducking_disabled_by_env_values(disable_env.as_deref(), mode_env.as_deref())
}

pub fn should_bypass_os_audio_with(env_disabled: bool, user_enabled: bool) -> bool {
    env_disabled || !user_enabled
}

pub fn should_bypass_os_audio() -> bool {
    should_bypass_os_audio_with(
        is_audio_ducking_disabled_by_env(),
        AUDIO_DUCKING_ENABLED.load(Ordering::SeqCst),
    )
}

pub fn get_ducking_state_snapshot() -> AudioDuckingStateSnapshot {
    let (active_holds, effective_ratio) = {
        let guard = DUCK_HOLDS.lock().unwrap();
        match guard.as_ref() {
            Some(reg) => (reg.active_holds(), reg.effective_ratio()),
            None => (Vec::new(), None),
        }
    };
    AudioDuckingStateSnapshot {
        active_holds,
        effective_ratio,
        is_ducked: IS_DUCKED.load(Ordering::SeqCst),
        dry_run: should_bypass_os_audio(),
        enabled: AUDIO_DUCKING_ENABLED.load(Ordering::SeqCst),
        transition_count: TRANSITION_COUNT.load(Ordering::SeqCst),
    }
}

fn emit_ducking_state_event() {
    if let Some(handle) = crate::get_app_handle() {
        let _ = handle.emit("voice:duck-state", get_ducking_state_snapshot());
    }
}

/// Pure hold-tracking registry supporting overlapping audio ducking consumers
/// (`mic`, `agent_speaking`, `dictation`, `default`).
#[derive(Debug, Default, Clone)]
pub struct DuckHoldRegistry {
    holds: HashMap<String, f32>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum HoldReleaseOutcome {
    /// Another hold is still active; remain ducked at the minimum active ratio.
    StillDucked(f32),
    /// The last active hold cleared; restore external sessions.
    RestoreAll,
    /// No active holds existed prior to release (still safe to attempt idempotent restore).
    AlreadyClear,
}

impl DuckHoldRegistry {
    pub fn new() -> Self {
        Self {
            holds: HashMap::new(),
        }
    }

    pub fn normalize_hold(hold: &str) -> String {
        let trimmed = hold.trim().to_ascii_lowercase();
        if trimmed.is_empty() {
            "default".to_string()
        } else {
            trimmed
        }
    }

    pub fn clamp_ratio(ratio: f32) -> f32 {
        if !ratio.is_finite() {
            return DEFAULT_DUCK_RATIO;
        }
        ratio.clamp(0.05, 0.95)
    }

    /// Acquires or updates a named hold and returns the effective target duck ratio
    /// (the lowest ratio across all currently active holds).
    pub fn acquire(&mut self, hold: &str, ratio: f32) -> f32 {
        let key = Self::normalize_hold(hold);
        let clamped = Self::clamp_ratio(ratio);
        self.holds.insert(key, clamped);
        self.effective_ratio().unwrap_or(clamped)
    }

    /// Releases a named hold and returns whether other holds keep ducking active.
    pub fn release(&mut self, hold: &str) -> HoldReleaseOutcome {
        let key = Self::normalize_hold(hold);
        let had_any = !self.holds.is_empty();
        self.holds.remove(&key);
        if let Some(ratio) = self.effective_ratio() {
            HoldReleaseOutcome::StillDucked(ratio)
        } else if had_any {
            HoldReleaseOutcome::RestoreAll
        } else {
            HoldReleaseOutcome::AlreadyClear
        }
    }

    pub fn clear_all(&mut self) -> bool {
        let had_any = !self.holds.is_empty();
        self.holds.clear();
        had_any
    }

    pub fn effective_ratio(&self) -> Option<f32> {
        self.holds
            .values()
            .copied()
            .reduce(|acc, v| if v < acc { v } else { acc })
    }

    pub fn active_holds(&self) -> Vec<String> {
        let mut keys: Vec<String> = self.holds.keys().cloned().collect();
        keys.sort();
        keys
    }
}

/// Computes all PIDs belonging to `root_pid` and its transitive child processes
/// (for example WebView2 browser, renderer, and AudioService subprocesses).
pub fn collect_excluded_pids(root_pid: u32, processes: &[(u32, u32)]) -> HashSet<u32> {
    let mut excluded = HashSet::new();
    if root_pid == 0 {
        return excluded;
    }

    let mut children_by_parent: HashMap<u32, Vec<u32>> = HashMap::new();
    for &(pid, ppid) in processes {
        if pid == 0 || pid == ppid {
            continue;
        }
        children_by_parent.entry(ppid).or_default().push(pid);
    }

    let mut queue = VecDeque::new();
    excluded.insert(root_pid);
    queue.push_back(root_pid);

    while let Some(current) = queue.pop_front() {
        if let Some(children) = children_by_parent.get(&current) {
            for &child_pid in children {
                if excluded.insert(child_pid) {
                    queue.push_back(child_pid);
                }
            }
        }
    }

    excluded
}

pub fn should_capture_original_volume(current_vol: f32) -> bool {
    current_vol.is_finite() && current_vol > MIN_CAPTURE_VOLUME
}

pub fn compute_ducked_volume(original_vol: f32, target_ratio: f32) -> f32 {
    (original_vol.clamp(0.0, 1.0) * DuckHoldRegistry::clamp_ratio(target_ratio)).clamp(0.0, 1.0)
}

/// Builds a standard 44-byte WAV container around 16-bit mono PCM samples.
fn pcm_to_wav(pcm_samples: &[i16], sample_rate: u32) -> Vec<u8> {
    let subchunk2_size = (pcm_samples.len() * 2) as u32;
    let chunk_size = 36 + subchunk2_size;
    let mut wav = Vec::with_capacity(44 + subchunk2_size as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&chunk_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes()); // PCM chunk size
    wav.extend_from_slice(&1u16.to_le_bytes()); // Audio format 1 = PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // Mono (1 channel)
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    let byte_rate = sample_rate * 2;
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes()); // Block align (channels * 2)
    wav.extend_from_slice(&16u16.to_le_bytes()); // Bits per sample
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&subchunk2_size.to_le_bytes());
    for s in pcm_samples {
        wav.extend_from_slice(&s.to_le_bytes());
    }
    wav
}

/// Generates the ethereal singing bowl "Zen" sound cues.
/// Start cue: F4 (349.23 Hz) + C5 (523.25 Hz)
/// Stop cue: G4 (392.00 Hz) + D5 (587.33 Hz)
pub fn generate_zen_wav(start_cue: bool) -> Vec<u8> {
    let sample_rate = 44100u32;
    let duration_secs = 0.22f32;
    let num_samples = (sample_rate as f32 * duration_secs) as usize;
    let mut samples = Vec::with_capacity(num_samples);

    let (f1, f2) = if start_cue {
        (349.23f32, 523.25f32) // F4 + C5
    } else {
        (392.00f32, 587.33f32) // G4 + D5
    };

    for i in 0..num_samples {
        let t = i as f32 / sample_rate as f32;
        let attack = (t / 0.025f32).min(1.0);
        let decay = (-t * 12.0f32).exp();
        let tone = (2.0f32 * std::f32::consts::PI * f1 * t).sin()
            + 0.5f32 * (2.0f32 * std::f32::consts::PI * f2 * t).sin();
        let amp = 0.16f32 * attack * decay * tone;
        samples.push((amp * 32767.0f32).clamp(-32768.0, 32767.0) as i16);
    }

    pcm_to_wav(&samples, sample_rate)
}

/// Plays the Zen audio cue asynchronously without blocking the caller.
/// Skipped in virtual/silent test mode or when user ducking/audio feedback is bypassed.
pub fn play_cue_sound(start: bool) {
    if should_bypass_os_audio() {
        return;
    }
    #[cfg(windows)]
    {
        let mut cache_guard = CUE_CACHE.lock().unwrap();
        if cache_guard.is_none() {
            *cache_guard = Some(HashMap::new());
        }

        let map = cache_guard.as_mut().unwrap();
        if !map.contains_key(&start) {
            let wav = generate_zen_wav(start);
            map.insert(start, wav);
        }

        if let Some(bytes) = map.get(&start) {
            unsafe {
                PlaySoundW(
                    bytes.as_ptr(),
                    0,
                    SND_MEMORY | SND_ASYNC | SND_NODEFAULT,
                );
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = start;
    }
}

#[cfg(windows)]
fn collect_kite_process_tree_pids() -> HashSet<u32> {
    let self_pid = std::process::id();
    let mut pairs: Vec<(u32, u32)> = Vec::new();
    unsafe {
        if let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) {
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            if Process32FirstW(snapshot, &mut entry).is_ok() {
                loop {
                    pairs.push((entry.th32ProcessID, entry.th32ParentProcessID));
                    if Process32NextW(snapshot, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snapshot);
        }
    }
    collect_excluded_pids(self_pid, &pairs)
}

#[cfg(windows)]
struct ExternalAudioSession {
    key: String,
    volume: ISimpleAudioVolume,
    current_vol: f32,
}

#[cfg(windows)]
unsafe fn enumerate_external_audio_sessions(
    excluded_pids: &HashSet<u32>,
) -> Result<Vec<ExternalAudioSession>, String> {
    let enumerator: IMMDeviceEnumerator =
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("IMMDeviceEnumerator failed: {e}"))?;
    let device = enumerator
        .GetDefaultAudioEndpoint(eRender, eMultimedia)
        .map_err(|e| format!("GetDefaultAudioEndpoint failed: {e}"))?;
    let session_manager: IAudioSessionManager2 = device
        .Activate(CLSCTX_ALL, None)
        .map_err(|e| format!("Activate IAudioSessionManager2 failed: {e}"))?;
    let session_enum = session_manager
        .GetSessionEnumerator()
        .map_err(|e| format!("GetSessionEnumerator failed: {e}"))?;
    let count = session_enum
        .GetCount()
        .map_err(|e| format!("GetCount failed: {e}"))?;

    let mut sessions = Vec::new();
    for idx in 0..count {
        let Ok(control) = session_enum.GetSession(idx) else {
            continue;
        };
        let Ok(control2) = control.cast::<IAudioSessionControl2>() else {
            continue;
        };
        let pid = control2.GetProcessId().unwrap_or(0);
        if pid != 0 && excluded_pids.contains(&pid) {
            continue;
        }
        let Ok(simple_vol) = control.cast::<ISimpleAudioVolume>() else {
            continue;
        };
        let Ok(current_vol) = simple_vol.GetMasterVolume() else {
            continue;
        };

        let instance_id = match control2.GetSessionInstanceIdentifier() {
            Ok(pwstr) => {
                let s = pwstr.to_string().ok();
                if !pwstr.0.is_null() {
                    CoTaskMemFree(Some(pwstr.0 as *const core::ffi::c_void));
                }
                s
            }
            Err(_) => None,
        };
        let key = match instance_id {
            Some(id) if !id.trim().is_empty() => format!("{pid}::{id}"),
            _ => format!("pid:{pid}#{idx}"),
        };

        sessions.push(ExternalAudioSession {
            key,
            volume: simple_vol,
            current_vol,
        });
    }

    Ok(sessions)
}

#[cfg(windows)]
struct ComGuard(bool);

#[cfg(windows)]
impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

/// Smoothly ducks all external application audio sessions down to `target_ratio`
/// (excluding Kite Code and its WebView2 child processes) over ~90ms.
fn spawn_duck_sessions(target_ratio: f32, gen: u32) {
    #[cfg(windows)]
    {
        let ratio = DuckHoldRegistry::clamp_ratio(target_ratio);

        thread::spawn(move || unsafe {
            let _com = ComGuard(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok());
            if TRANSITION_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            let excluded_pids = collect_kite_process_tree_pids();
            let sessions = match enumerate_external_audio_sessions(&excluded_pids) {
                Ok(list) => list,
                Err(err) => {
                    eprintln!("[audio_ducking] enumerate_external_audio_sessions failed: {err}");
                    return;
                }
            };

            let fade_targets: Vec<(ISimpleAudioVolume, f32, f32)> = {
                let mut orig_guard = ORIGINAL_SESSION_VOLUMES.lock().unwrap();
                if TRANSITION_GEN.load(Ordering::SeqCst) != gen {
                    return;
                }
                let orig_map = orig_guard.get_or_insert_with(HashMap::new);
                let mut out = Vec::with_capacity(sessions.len());
                for s in sessions {
                    let original_vol = if let Some(&saved) = orig_map.get(&s.key) {
                        saved
                    } else if should_capture_original_volume(s.current_vol) {
                        orig_map.insert(s.key.clone(), s.current_vol);
                        s.current_vol
                    } else {
                        continue;
                    };
                    let target_vol = compute_ducked_volume(original_vol, ratio);
                    out.push((s.volume, s.current_vol, target_vol));
                }
                IS_DUCKED.store(true, Ordering::SeqCst);
                out
            };

            let steps = 6;
            let step_delay = Duration::from_millis(15);
            for i in 1..=steps {
                if TRANSITION_GEN.load(Ordering::SeqCst) != gen {
                    break;
                }
                let t = i as f32 / steps as f32;
                for (vol, start_v, target_v) in &fade_targets {
                    if TRANSITION_GEN.load(Ordering::SeqCst) != gen {
                        return;
                    }
                    let v = (start_v + (target_v - start_v) * t).clamp(0.0, 1.0);
                    let _ = vol.SetMasterVolume(v, std::ptr::null());
                }
                thread::sleep(step_delay);
            }

            if TRANSITION_GEN.load(Ordering::SeqCst) == gen {
                for (vol, _, target_v) in &fade_targets {
                    if TRANSITION_GEN.load(Ordering::SeqCst) != gen {
                        return;
                    }
                    let _ = vol.SetMasterVolume(*target_v, std::ptr::null());
                }
            }
        });
    }
    #[cfg(not(windows))]
    {
        let _ = (target_ratio, gen);
    }
}

/// Smoothly restores all previously ducked external audio sessions back to their
/// exact saved original volume over ~90ms. Saved originals are cleared only after
/// the restore completes without being superseded by a new duck hold.
fn spawn_restore_sessions(gen: u32) {
    #[cfg(windows)]
    {
        thread::spawn(move || unsafe {
            let _com = ComGuard(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok());
            if TRANSITION_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            let saved_snapshot: HashMap<String, f32> = {
                let guard = ORIGINAL_SESSION_VOLUMES.lock().unwrap();
                if TRANSITION_GEN.load(Ordering::SeqCst) != gen {
                    return;
                }
                match guard.as_ref() {
                    Some(map) if !map.is_empty() => map.clone(),
                    _ => {
                        IS_DUCKED.store(false, Ordering::SeqCst);
                        return;
                    }
                }
            };

            let excluded_pids = collect_kite_process_tree_pids();
            let sessions = match enumerate_external_audio_sessions(&excluded_pids) {
                Ok(list) => list,
                Err(err) => {
                    eprintln!("[audio_ducking] restore enumerate failed: {err}");
                    return;
                }
            };

            let mut fade_targets: Vec<(ISimpleAudioVolume, f32, f32)> = Vec::new();
            for s in sessions {
                if let Some(&orig_vol) = saved_snapshot.get(&s.key) {
                    fade_targets.push((s.volume, s.current_vol, orig_vol.clamp(0.0, 1.0)));
                }
            }

            let steps = 6;
            let step_delay = Duration::from_millis(15);
            for i in 1..=steps {
                if TRANSITION_GEN.load(Ordering::SeqCst) != gen {
                    return;
                }
                let t = i as f32 / steps as f32;
                for (vol, start_v, target_v) in &fade_targets {
                    if TRANSITION_GEN.load(Ordering::SeqCst) != gen {
                        return;
                    }
                    let v = (start_v + (target_v - start_v) * t).clamp(0.0, 1.0);
                    let _ = vol.SetMasterVolume(v, std::ptr::null());
                }
                thread::sleep(step_delay);
            }

            let mut orig_guard = ORIGINAL_SESSION_VOLUMES.lock().unwrap();
            if TRANSITION_GEN.load(Ordering::SeqCst) == gen {
                for (vol, _, target_v) in &fade_targets {
                    if TRANSITION_GEN.load(Ordering::SeqCst) != gen {
                        return;
                    }
                    let _ = vol.SetMasterVolume(*target_v, std::ptr::null());
                }
                if TRANSITION_GEN.load(Ordering::SeqCst) == gen {
                    if let Some(map) = orig_guard.as_mut() {
                        map.clear();
                    }
                    IS_DUCKED.store(false, Ordering::SeqCst);
                }
            }
        });
    }
    #[cfg(not(windows))]
    {
        let _ = gen;
    }
}

/// Acquires a named duck hold and smoothly ducks external applications (or records dry-run state).
pub fn acquire_duck_hold(hold: &str, target_ratio: f32) {
    let (effective_ratio, gen) = {
        let mut guard = DUCK_HOLDS.lock().unwrap();
        let ratio = guard
            .get_or_insert_with(DuckHoldRegistry::new)
            .acquire(hold, target_ratio);
        TRANSITION_COUNT.fetch_add(1, Ordering::SeqCst);
        let gen = TRANSITION_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        (ratio, gen)
    };
    if should_bypass_os_audio() {
        IS_DUCKED.store(true, Ordering::SeqCst);
    } else {
        spawn_duck_sessions(effective_ratio, gen);
    }
    emit_ducking_state_event();
}

/// Releases a named duck hold; restores external apps only once no other holds remain.
pub fn release_duck_hold(hold: &str) {
    let (outcome, gen) = {
        let mut guard = DUCK_HOLDS.lock().unwrap();
        let outcome = guard
            .get_or_insert_with(DuckHoldRegistry::new)
            .release(hold);
        TRANSITION_COUNT.fetch_add(1, Ordering::SeqCst);
        let gen = TRANSITION_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        (outcome, gen)
    };
    if should_bypass_os_audio() {
        IS_DUCKED.store(
            matches!(outcome, HoldReleaseOutcome::StillDucked(_)),
            Ordering::SeqCst,
        );
    } else {
        match outcome {
            HoldReleaseOutcome::StillDucked(ratio) => spawn_duck_sessions(ratio, gen),
            HoldReleaseOutcome::RestoreAll | HoldReleaseOutcome::AlreadyClear => {
                spawn_restore_sessions(gen);
            }
        }
    }
    emit_ducking_state_event();
}

/// Clears every active duck hold and smoothly restores external applications.
pub fn clear_all_duck_holds() {
    let gen = {
        let mut guard = DUCK_HOLDS.lock().unwrap();
        guard.get_or_insert_with(DuckHoldRegistry::new).clear_all();
        TRANSITION_COUNT.fetch_add(1, Ordering::SeqCst);
        TRANSITION_GEN.fetch_add(1, Ordering::SeqCst) + 1
    };
    if should_bypass_os_audio() {
        IS_DUCKED.store(false, Ordering::SeqCst);
    } else {
        spawn_restore_sessions(gen);
    }
    emit_ducking_state_event();
}

/// Backwards-compatible entry point that acquires the `"default"` duck hold.
pub fn duck_audio(target_ratio: f32) {
    acquire_duck_hold("default", target_ratio);
}

/// Backwards-compatible entry point that releases the `"default"` duck hold.
pub fn restore_audio() {
    release_duck_hold("default");
}

/// Immediately restores all ducked external audio sessions without smooth fading
/// (used on application exit).
pub fn restore_audio_immediate() {
    {
        let mut guard = DUCK_HOLDS.lock().unwrap();
        if let Some(reg) = guard.as_mut() {
            reg.clear_all();
        }
        TRANSITION_COUNT.fetch_add(1, Ordering::SeqCst);
        TRANSITION_GEN.fetch_add(1, Ordering::SeqCst);
    }

    if should_bypass_os_audio() {
        IS_DUCKED.store(false, Ordering::SeqCst);
        emit_ducking_state_event();
        return;
    }

    #[cfg(windows)]
    {
        let saved_map = {
            let mut orig_guard = ORIGINAL_SESSION_VOLUMES.lock().unwrap();
            orig_guard.take().unwrap_or_default()
        };
        if !saved_map.is_empty() {
            unsafe {
                let _com = ComGuard(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok());
                let excluded_pids = collect_kite_process_tree_pids();
                if let Ok(sessions) = enumerate_external_audio_sessions(&excluded_pids) {
                    for s in sessions {
                        if let Some(&orig_vol) = saved_map.get(&s.key) {
                            let _ = s
                                .volume
                                .SetMasterVolume(orig_vol.clamp(0.0, 1.0), std::ptr::null());
                        }
                    }
                }
            }
        }
        IS_DUCKED.store(false, Ordering::SeqCst);
    }
    emit_ducking_state_event();
}

/// Central dispatcher called whenever legacy recording state changes.
pub fn on_recording_state_change(recording: bool) {
    let prev = LAST_RECORDING_STATE.swap(recording, Ordering::SeqCst);
    if prev == recording {
        return;
    }

    if recording {
        thread::spawn(|| {
            play_cue_sound(true);
        });
        acquire_duck_hold("recording", DEFAULT_DUCK_RATIO);
    } else {
        release_duck_hold("recording");
        thread::spawn(|| {
            thread::sleep(Duration::from_millis(60));
            play_cue_sound(false);
        });
    }
}

#[tauri::command]
pub fn operator_duck_audio(ratio: Option<f64>, hold: Option<String>) -> bool {
    let r = ratio.unwrap_or(DEFAULT_DUCK_RATIO as f64) as f32;
    let hold_name = hold.as_deref().unwrap_or("default");
    acquire_duck_hold(hold_name, r);
    true
}

#[tauri::command]
pub fn operator_restore_audio(hold: Option<String>) -> bool {
    match hold.as_deref().map(str::trim) {
        Some("all") | Some("*") => clear_all_duck_holds(),
        Some(name) if !name.is_empty() => release_duck_hold(name),
        _ => release_duck_hold("default"),
    }
    true
}

#[tauri::command]
pub fn operator_play_cue_sound(start: bool) -> bool {
    play_cue_sound(start);
    true
}

#[tauri::command]
pub fn operator_on_recording_state_change(recording: bool) -> bool {
    on_recording_state_change(recording);
    true
}

#[tauri::command]
pub fn operator_get_ducking_state() -> AudioDuckingStateSnapshot {
    get_ducking_state_snapshot()
}

#[tauri::command]
pub fn operator_set_audio_ducking_enabled(enabled: bool) -> AudioDuckingStateSnapshot {
    let prev = AUDIO_DUCKING_ENABLED.swap(enabled, Ordering::SeqCst);
    if prev != enabled {
        let env_disabled = is_audio_ducking_disabled_by_env();
        let active_ratio = {
            let guard = DUCK_HOLDS.lock().unwrap();
            guard.as_ref().and_then(|reg| reg.effective_ratio())
        };
        let gen = TRANSITION_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        TRANSITION_COUNT.fetch_add(1, Ordering::SeqCst);
        if !enabled {
            IS_DUCKED.store(false, Ordering::SeqCst);
            if !env_disabled {
                spawn_restore_sessions(gen);
            }
        } else if let Some(ratio) = active_ratio {
            if env_disabled {
                IS_DUCKED.store(true, Ordering::SeqCst);
            } else {
                spawn_duck_sessions(ratio, gen);
            }
        }
        emit_ducking_state_event();
    }
    get_ducking_state_snapshot()
}

/// Diagnostic snapshot for Windows WASAPI microphone privacy and capture endpoint health.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct MicrophoneAccessDiagnostic {
    pub available: bool,
    pub access_denied: bool,
    pub hresult_hex: Option<String>,
    pub message_es: String,
}

const HRESULT_S_OK: i32 = 0;
const HRESULT_E_ACCESSDENIED: i32 = 0x8007_0005u32 as i32;
const HRESULT_AUDCLNT_E_DEVICE_INVALIDATED: i32 = 0x8889_0004u32 as i32;

/// Maps a Windows WASAPI capture HRESULT into a structured Spanish diagnostic.
pub fn classify_wasapi_mic_hresult(hresult: i32) -> MicrophoneAccessDiagnostic {
    match hresult {
        HRESULT_S_OK => MicrophoneAccessDiagnostic {
            available: true,
            access_denied: false,
            hresult_hex: None,
            message_es: "Micrófono disponible y accesible.".to_string(),
        },
        HRESULT_E_ACCESSDENIED => MicrophoneAccessDiagnostic {
            available: false,
            access_denied: true,
            hresult_hex: Some("0x80070005".to_string()),
            message_es:
                "Windows bloqueó el acceso al micrófono en Configuración de privacidad (0x80070005)."
                    .to_string(),
        },
        HRESULT_AUDCLNT_E_DEVICE_INVALIDATED => MicrophoneAccessDiagnostic {
            available: false,
            access_denied: false,
            hresult_hex: Some("0x88890004".to_string()),
            message_es:
                "El dispositivo de micrófono fue desconectado o invalidado por Windows (0x88890004)."
                    .to_string(),
        },
        other => {
            let hex = format!("0x{:08X}", other as u32);
            MicrophoneAccessDiagnostic {
                available: false,
                access_denied: false,
                hresult_hex: Some(hex.clone()),
                message_es: format!("No se pudo inicializar el micrófono en Windows ({hex})."),
            }
        }
    }
}

/// Probes the default WASAPI capture endpoint to detect Windows privacy blocks (`0x80070005`)
/// or invalidated capture devices (`0x88890004`). Returns available immediately in virtual mic mode.
#[tauri::command]
pub fn probe_microphone_privacy_status() -> MicrophoneAccessDiagnostic {
    if crate::voice_audio::capture::is_virtual_mic_enabled() {
        return classify_wasapi_mic_hresult(HRESULT_S_OK);
    }
    #[cfg(windows)]
    {
        unsafe {
            let _com = ComGuard(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok());
            let probe_res = (|| -> Result<(), i32> {
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                        .map_err(|e| e.code().0)?;
                let device = enumerator
                    .GetDefaultAudioEndpoint(eCapture, eMultimedia)
                    .map_err(|e| e.code().0)?;
                let _audio_client: IAudioClient = device
                    .Activate(CLSCTX_ALL, None)
                    .map_err(|e| e.code().0)?;
                Ok(())
            })();
            match probe_res {
                Ok(()) => classify_wasapi_mic_hresult(HRESULT_S_OK),
                Err(hr) => classify_wasapi_mic_hresult(hr),
            }
        }
    }
    #[cfg(not(windows))]
    {
        classify_wasapi_mic_hresult(HRESULT_S_OK)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collect_excluded_pids_walks_kite_and_webview2_descendants_only() {
        // Kite (100) -> WebView2 Manager (200) -> AudioService (301) & Renderer (302)
        // Unrelated: Spotify (500), Chrome (600) -> Chrome tab (601), System Idle (0)
        let procs = vec![
            (0, 0),
            (100, 50),
            (200, 100),
            (301, 200),
            (302, 200),
            (500, 50),
            (600, 50),
            (601, 600),
            // Self-parent edge case
            (700, 700),
        ];

        let excluded = collect_excluded_pids(100, &procs);
        assert!(excluded.contains(&100));
        assert!(excluded.contains(&200));
        assert!(excluded.contains(&301));
        assert!(excluded.contains(&302));
        assert!(!excluded.contains(&500));
        assert!(!excluded.contains(&600));
        assert!(!excluded.contains(&601));
        assert!(!excluded.contains(&0));
        assert_eq!(excluded.len(), 4);
    }

    #[test]
    fn duck_hold_registry_coordinates_overlapping_mic_and_agent_speaking_holds() {
        let mut reg = DuckHoldRegistry::new();

        // Mic listening starts -> duck to 0.20
        assert!((reg.acquire("mic", 0.20) - 0.20).abs() < 1e-6);
        assert_eq!(reg.active_holds(), vec!["mic"]);

        // Agent starts speaking at 0.15 while mic is still held -> lowest ratio wins
        assert!((reg.acquire("agent_speaking", 0.15) - 0.15).abs() < 1e-6);
        assert_eq!(reg.active_holds(), vec!["agent_speaking", "mic"]);

        // User mutes mic while agent is speaking -> remains ducked for agent_speaking
        assert_eq!(reg.release("mic"), HoldReleaseOutcome::StillDucked(0.15));

        // Agent finishes speaking -> last hold clears -> restore external sessions
        assert_eq!(reg.release("agent_speaking"), HoldReleaseOutcome::RestoreAll);
        assert!(reg.active_holds().is_empty());

        // Redundant release is idempotent
        assert_eq!(reg.release("agent_speaking"), HoldReleaseOutcome::AlreadyClear);
    }

    #[test]
    fn duck_hold_registry_supports_clear_all_and_ratio_clamping() {
        let mut reg = DuckHoldRegistry::new();
        assert!((reg.acquire("dictation", 0.01) - 0.05).abs() < 1e-6);
        assert!((reg.acquire("mic", 2.5) - 0.05).abs() < 1e-6);
        assert!(reg.clear_all());
        assert!(!reg.clear_all());
        assert_eq!(reg.effective_ratio(), None);
    }

    #[test]
    fn volume_helpers_skip_silent_sessions_and_compute_clamped_targets() {
        assert!(!should_capture_original_volume(0.0));
        assert!(!should_capture_original_volume(0.015));
        assert!(should_capture_original_volume(0.8));
        assert!((compute_ducked_volume(0.8, 0.20) - 0.16).abs() < 1e-6);
        assert!((compute_ducked_volume(1.0, 0.20) - 0.20).abs() < 1e-6);
    }

    #[test]
    fn classifies_s_ok_as_available() {
        let diag = classify_wasapi_mic_hresult(0);
        assert!(diag.available);
        assert!(!diag.access_denied);
        assert_eq!(diag.hresult_hex, None);
        assert!(!diag.message_es.is_empty());
    }

    #[test]
    fn classifies_e_accessdenied_0x80070005() {
        let diag = classify_wasapi_mic_hresult(0x8007_0005u32 as i32);
        assert!(!diag.available);
        assert!(diag.access_denied);
        assert_eq!(diag.hresult_hex.as_deref(), Some("0x80070005"));
        assert_eq!(
            diag.message_es,
            "Windows bloqueó el acceso al micrófono en Configuración de privacidad (0x80070005)."
        );
    }

    #[test]
    fn classifies_device_invalidated_0x88890004() {
        let diag = classify_wasapi_mic_hresult(0x8889_0004u32 as i32);
        assert!(!diag.available);
        assert!(!diag.access_denied);
        assert_eq!(diag.hresult_hex.as_deref(), Some("0x88890004"));
        assert!(diag.message_es.contains("0x88890004"));
    }

    #[test]
    fn classifies_generic_hresult_with_hex_code() {
        let diag = classify_wasapi_mic_hresult(0x8007_0490u32 as i32);
        assert!(!diag.available);
        assert!(!diag.access_denied);
        assert_eq!(diag.hresult_hex.as_deref(), Some("0x80070490"));
        assert!(diag.message_es.contains("0x80070490"));
    }

    #[test]
    fn env_and_user_bypass_helpers_evaluate_purely() {
        assert!(!env_flag_truthy(None));
        assert!(!env_flag_truthy(Some("0")));
        assert!(!env_flag_truthy(Some("false")));
        assert!(env_flag_truthy(Some("1")));
        assert!(env_flag_truthy(Some(" true ")));
        assert!(env_flag_truthy(Some("YES")));

        assert!(!is_audio_ducking_disabled_by_env_values(None, None));
        assert!(is_audio_ducking_disabled_by_env_values(Some("1"), None));
        assert!(is_audio_ducking_disabled_by_env_values(None, Some("virtual")));
        assert!(is_audio_ducking_disabled_by_env_values(None, Some("SILENT")));
        assert!(!is_audio_ducking_disabled_by_env_values(None, Some("hardware")));

        assert!(!should_bypass_os_audio_with(false, true));
        assert!(should_bypass_os_audio_with(true, true));
        assert!(should_bypass_os_audio_with(false, false));
        assert!(should_bypass_os_audio_with(true, false));
    }

    #[test]
    fn dry_run_hold_transitions_track_active_holds_cleanly() {
        let initial_enabled = AUDIO_DUCKING_ENABLED.load(Ordering::SeqCst);
        let _ = operator_set_audio_ducking_enabled(false);
        clear_all_duck_holds();

        acquire_duck_hold("mic", 0.20);
        let snap1 = operator_get_ducking_state();
        assert!(snap1.dry_run);
        assert!(!snap1.enabled);
        assert!(snap1.is_ducked);
        assert_eq!(snap1.active_holds, vec!["mic"]);

        acquire_duck_hold("agent_speaking", 0.15);
        let snap2 = operator_get_ducking_state();
        assert_eq!(snap2.active_holds, vec!["agent_speaking", "mic"]);
        assert!((snap2.effective_ratio.unwrap_or_default() - 0.15).abs() < 1e-6);

        release_duck_hold("mic");
        let snap3 = operator_get_ducking_state();
        assert!(snap3.is_ducked);
        assert_eq!(snap3.active_holds, vec!["agent_speaking"]);

        release_duck_hold("agent_speaking");
        let snap4 = operator_get_ducking_state();
        assert!(!snap4.is_ducked);
        assert!(snap4.active_holds.is_empty());

        clear_all_duck_holds();
        let _ = operator_set_audio_ducking_enabled(initial_enabled);
    }
}
