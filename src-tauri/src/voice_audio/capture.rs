use crate::audio_ducking::{
    env_flag_truthy, probe_microphone_privacy_status, MicrophoneAccessDiagnostic,
};
use crate::voice_audio::resampler::{
    compute_pcm16_rms, encode_pcm16_wav, resample_f32_to_pcm16_mono,
};
use crate::voice_audio::ring_buffer::Pcm16RingBuffer;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;
use tokio::sync::broadcast;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioInputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub sample_rate: u32,
    pub channels: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCaptureStatus {
    pub active: bool,
    pub device_name: Option<String>,
    pub sample_rate: u32,
    pub buffered_samples: usize,
    pub level: f32,
    pub privacy: MicrophoneAccessDiagnostic,
}

#[derive(Debug)]
pub struct SpeechTurnBuffer {
    pub ring_buffer: Pcm16RingBuffer,
    pub speech_pcm: Vec<i16>,
    pub speech_open: bool,
    pub sample_rate: u32,
}

impl SpeechTurnBuffer {
    pub fn new(sample_rate: u32) -> Self {
        let safe_rate = if sample_rate == 24000 { 24000 } else { 16000 };
        Self {
            ring_buffer: Pcm16RingBuffer::new(safe_rate, 30),
            speech_pcm: Vec::new(),
            speech_open: false,
            sample_rate: safe_rate,
        }
    }

    pub fn record_incoming(&mut self, pcm16: &[i16], muted: bool) {
        if muted || pcm16.is_empty() {
            return;
        }
        self.ring_buffer.push_slice(pcm16);
        if self.speech_open {
            let max_samples = (self.sample_rate as usize) * 60;
            if self.speech_pcm.len() < max_samples {
                let take = pcm16.len().min(max_samples - self.speech_pcm.len());
                self.speech_pcm.extend_from_slice(&pcm16[..take]);
            }
        }
    }

    pub fn mark_speech_start(&mut self, pre_roll_ms: u32) -> Vec<i16> {
        if self.speech_open {
            return Vec::new();
        }
        self.speech_open = true;
        self.speech_pcm.clear();
        let clamped_ms = pre_roll_ms.clamp(100, 2000);
        let pre_roll = self.ring_buffer.peek_last_ms(clamped_ms);
        self.speech_pcm.extend_from_slice(&pre_roll);
        pre_roll
    }

    pub fn reset_turn(&mut self, clear_ring: bool) {
        self.speech_open = false;
        self.speech_pcm.clear();
        if clear_ring {
            self.ring_buffer.clear();
        }
    }

    pub fn snapshot_speech_pcm(&self, min_ms: u32) -> Option<Vec<i16>> {
        if !self.speech_open {
            return None;
        }
        let min_samples = ((self.sample_rate as u64 * min_ms as u64) / 1000) as usize;
        if self.speech_pcm.len() < min_samples.max(1) {
            return None;
        }
        Some(self.speech_pcm.clone())
    }

    pub fn finish_turn(
        &mut self,
        discard: bool,
        trim_trailing_ms: u32,
        fallback_ring_when_unopened: bool,
    ) -> Option<Vec<i16>> {
        let was_open = self.speech_open;
        self.speech_open = false;
        let mut samples = std::mem::take(&mut self.speech_pcm);
        if discard {
            return None;
        }
        if samples.is_empty() && (!was_open && fallback_ring_when_unopened) {
            samples = self.ring_buffer.drain_all();
        } else {
            self.ring_buffer.clear();
        }
        if samples.is_empty() {
            return None;
        }
        if trim_trailing_ms > 0 {
            let trim_samples = ((self.sample_rate as u64 * trim_trailing_ms as u64) / 1000) as usize;
            let min_keep = ((self.sample_rate as usize * 300) / 1000).min(samples.len());
            if samples.len() > min_keep {
                let max_removable = samples.len() - min_keep;
                let remove = trim_samples.min(max_removable);
                samples.truncate(samples.len() - remove);
            }
        }
        Some(samples)
    }
}

struct CaptureControl {
    stop_flag: Arc<AtomicBool>,
    muted: Arc<AtomicBool>,
    turn_buffer: Arc<Mutex<SpeechTurnBuffer>>,
    frame_tx: broadcast::Sender<Vec<i16>>,
    device_name: Arc<Mutex<Option<String>>>,
    device_pref: Option<String>,
    target_sample_rate: u32,
    last_level_bits: Arc<AtomicU32>,
    join_handle: Option<std::thread::JoinHandle<()>>,
}

static ACTIVE_CAPTURE: OnceLock<Mutex<Option<CaptureControl>>> = OnceLock::new();

fn capture_slot() -> &'static Mutex<Option<CaptureControl>> {
    ACTIVE_CAPTURE.get_or_init(|| Mutex::new(None))
}

pub fn env_flag_is_virtual_mic(
    virtual_mic_env: Option<&str>,
    audio_test_mode_env: Option<&str>,
) -> bool {
    if env_flag_truthy(virtual_mic_env) {
        return true;
    }
    matches!(
        audio_test_mode_env
            .map(|v| v.trim().to_ascii_lowercase())
            .as_deref(),
        Some("virtual")
    )
}

pub fn is_virtual_mic_enabled() -> bool {
    let vmic = std::env::var("KITE_VIRTUAL_MIC").ok();
    let mode = std::env::var("KITE_AUDIO_TEST_MODE").ok();
    env_flag_is_virtual_mic(vmic.as_deref(), mode.as_deref())
}

pub fn list_input_devices() -> Vec<NativeAudioInputDevice> {
    if is_virtual_mic_enabled() {
        return vec![NativeAudioInputDevice {
            id: "virtual:kite-test-mic".to_string(),
            name: "Kite Virtual Test Microphone".to_string(),
            is_default: true,
            sample_rate: 16000,
            channels: 1,
        }];
    }
    let host = cpal::default_host();
    let default_name = host
        .default_input_device()
        .and_then(|d| d.name().ok());
    let Ok(devices) = host.input_devices() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (idx, dev) in devices.enumerate() {
        let name = dev
            .name()
            .unwrap_or_else(|_| format!("Microphone {}", idx + 1));
        let is_default = default_name.as_deref() == Some(name.as_str());
        let (sample_rate, channels) = dev
            .default_input_config()
            .map(|c| (c.sample_rate().0, c.channels()))
            .unwrap_or((16000, 1));
        out.push(NativeAudioInputDevice {
            id: format!("wasapi:{}", name),
            name,
            is_default,
            sample_rate,
            channels,
        });
    }
    out
}

fn strip_device_prefix(raw: &str) -> &str {
    let trimmed = raw.trim();
    for prefix in [
        "wasapi:",
        "Default - ",
        "default - ",
        "Predeterminado - ",
        "predeterminado - ",
    ] {
        if trimmed.len() >= prefix.len() && trimmed[..prefix.len()].eq_ignore_ascii_case(prefix) {
            return trimmed[prefix.len()..].trim();
        }
    }
    trimmed
}

pub fn device_name_matches_preference(device_name: &str, preferred: &str) -> bool {
    let dev_clean = strip_device_prefix(device_name).to_ascii_lowercase();
    let pref_clean = strip_device_prefix(preferred).to_ascii_lowercase();
    if dev_clean.is_empty() || pref_clean.is_empty() {
        return false;
    }
    if dev_clean == pref_clean {
        return true;
    }
    pref_clean.len() >= 3 && (dev_clean.contains(&pref_clean) || pref_clean.contains(&dev_clean))
}

fn select_cpal_input_device(preferred_id: Option<&str>) -> Result<cpal::Device, String> {
    let host = cpal::default_host();
    if let Some(pref) = preferred_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "automatic" && *s != "default")
    {
        if let Ok(mut devices) = host.input_devices() {
            if let Some(found) = devices.find(|d| {
                d.name()
                    .map(|n| device_name_matches_preference(&n, pref))
                    .unwrap_or(false)
            }) {
                return Ok(found);
            }
        }
    }
    host.default_input_device()
        .ok_or_else(|| "No default audio input device available.".to_string())
}

fn emit_voice_audio_level(
    level: f32,
    rms: f32,
    duration_ms: u64,
    sample_rate: u32,
    last_level_bits: &AtomicU32,
) {
    last_level_bits.store(level.to_bits(), Ordering::Relaxed);
    if let Some(handle) = crate::get_app_handle() {
        let _ = handle.emit(
            "voice:audio-level",
            serde_json::json!({
                "level": level,
                "rms": rms,
                "durationMs": duration_ms,
                "sampleRate": sample_rate
            }),
        );
    }
}

fn process_captured_pcm16(
    pcm16: &[i16],
    muted: &AtomicBool,
    turn_buffer: &Mutex<SpeechTurnBuffer>,
    frame_tx: &broadcast::Sender<Vec<i16>>,
    last_level_bits: &AtomicU32,
) -> bool {
    if muted.load(Ordering::Relaxed) {
        last_level_bits.store(0.0f32.to_bits(), Ordering::Relaxed);
        return false;
    }
    if pcm16.is_empty() {
        return false;
    }
    if let Ok(mut tb) = turn_buffer.lock() {
        tb.record_incoming(pcm16, false);
    }
    let _ = frame_tx.send(pcm16.to_vec());
    true
}

fn build_device_stream(
    device: &cpal::Device,
    target_rate: u32,
    muted: Arc<AtomicBool>,
    turn_buffer: Arc<Mutex<SpeechTurnBuffer>>,
    frame_tx: broadcast::Sender<Vec<i16>>,
    last_level_bits: Arc<AtomicU32>,
    lost_flag: Arc<AtomicBool>,
) -> Result<(cpal::Stream, String), String> {
    let dev_name = device.name().unwrap_or_else(|_| "Default Microphone".to_string());
    let supported = device
        .default_input_config()
        .map_err(|e| format!("Failed to read input config: {e}"))?;
    let src_rate = supported.sample_rate().0;
    let src_channels = supported.channels();
    let sample_format = supported.sample_format();
    let stream_config: cpal::StreamConfig = supported.into();

    let emit_acc = Arc::new(Mutex::new((Instant::now() - Duration::from_millis(40), 0.0f64, 0usize)));

    let emit_samples = {
        let muted = Arc::clone(&muted);
        let turn_buffer = Arc::clone(&turn_buffer);
        let frame_tx = frame_tx.clone();
        let last_level_bits = Arc::clone(&last_level_bits);
        let emit_acc = Arc::clone(&emit_acc);
        move |mono_f32: &[f32]| {
            let pcm16 = resample_f32_to_pcm16_mono(mono_f32, src_rate, src_channels, target_rate);
            if !process_captured_pcm16(&pcm16, &muted, &turn_buffer, &frame_tx, &last_level_bits) {
                return;
            }

            let emit_payload = if let Ok(mut acc) = emit_acc.lock() {
                for &s in &pcm16 {
                    let norm = s as f64 / 32768.0;
                    acc.1 += norm * norm;
                }
                acc.2 += pcm16.len();
                let elapsed_ms = acc.0.elapsed().as_millis() as u64;
                if elapsed_ms >= 33 && acc.2 > 0 {
                    let rms = ((acc.1 / acc.2 as f64).sqrt() as f32).clamp(0.0, 1.0);
                    let level = (rms * 3.5).clamp(0.0, 1.0);
                    acc.0 = Instant::now();
                    acc.1 = 0.0;
                    acc.2 = 0;
                    Some((level, rms, elapsed_ms.clamp(10, 200)))
                } else {
                    None
                }
            } else {
                None
            };

            if let Some((level, rms, duration_ms)) = emit_payload {
                emit_voice_audio_level(level, rms, duration_ms, target_rate, &last_level_bits);
            }
        }
    };

    let err_flag = Arc::clone(&lost_flag);
    let err_cb = move |err: cpal::StreamError| {
        eprintln!("[voice_audio] Capture stream error (hot-swap check): {err}");
        err_flag.store(true, Ordering::SeqCst);
        if let Some(handle) = crate::get_app_handle() {
            let _ = handle.emit("voice:device-lost", serde_json::json!({ "error": err.to_string() }));
        }
    };

    let stream = match sample_format {
        cpal::SampleFormat::F32 => device
            .build_input_stream(
                &stream_config,
                move |data: &[f32], _| emit_samples(data),
                err_cb,
                None,
            )
            .map_err(|e| format!("build_input_stream(f32) failed: {e}"))?,
        cpal::SampleFormat::I16 => device
            .build_input_stream(
                &stream_config,
                move |data: &[i16], _| {
                    let converted: Vec<f32> = data.iter().map(|&s| s as f32 / 32768.0).collect();
                    emit_samples(&converted);
                },
                err_cb,
                None,
            )
            .map_err(|e| format!("build_input_stream(i16) failed: {e}"))?,
        cpal::SampleFormat::U16 => device
            .build_input_stream(
                &stream_config,
                move |data: &[u16], _| {
                    let converted: Vec<f32> =
                        data.iter().map(|&s| (s as f32 - 32768.0) / 32768.0).collect();
                    emit_samples(&converted);
                },
                err_cb,
                None,
            )
            .map_err(|e| format!("build_input_stream(u16) failed: {e}"))?,
        other => {
            return Err(format!("Unsupported capture sample format: {other:?}"));
        }
    };

    stream
        .play()
        .map_err(|e| format!("Failed to start capture stream: {e}"))?;
    Ok((stream, dev_name))
}

pub fn start_capture(
    device_id: Option<String>,
    target_sample_rate: u32,
) -> Result<broadcast::Receiver<Vec<i16>>, String> {
    let privacy = probe_microphone_privacy_status();
    if !privacy.available {
        return Err(privacy.message_es);
    }

    stop_capture();

    let safe_rate = if target_sample_rate == 24000 { 24000 } else { 16000 };
    let turn_buffer = Arc::new(Mutex::new(SpeechTurnBuffer::new(safe_rate)));
    let (frame_tx, frame_rx) = broadcast::channel::<Vec<i16>>(128);
    let stop_flag = Arc::new(AtomicBool::new(false));
    let muted = Arc::new(AtomicBool::new(false));
    let device_name = Arc::new(Mutex::new(None));
    let last_level_bits = Arc::new(AtomicU32::new(0.0f32.to_bits()));

    if is_virtual_mic_enabled() {
        if let Ok(mut guard) = device_name.lock() {
            *guard = Some("Kite Virtual Test Microphone".to_string());
        }
        let mut slot = capture_slot().lock().unwrap();
        *slot = Some(CaptureControl {
            stop_flag,
            muted,
            turn_buffer,
            frame_tx,
            device_name,
            device_pref: device_id,
            target_sample_rate: safe_rate,
            last_level_bits,
            join_handle: None,
        });
        return Ok(frame_rx);
    }

    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), String>>();

    let thread_stop = Arc::clone(&stop_flag);
    let thread_muted = Arc::clone(&muted);
    let thread_tb = Arc::clone(&turn_buffer);
    let thread_tx = frame_tx.clone();
    let thread_dev_name = Arc::clone(&device_name);
    let thread_level = Arc::clone(&last_level_bits);
    let preferred = device_id.clone();

    let join_handle = std::thread::Builder::new()
        .name("kite-voice-capture".to_string())
        .spawn(move || {
            let lost_flag = Arc::new(AtomicBool::new(false));
            let initial_dev = match select_cpal_input_device(preferred.as_deref()) {
                Ok(d) => d,
                Err(err) => {
                    let _ = ready_tx.send(Err(err));
                    return;
                }
            };
            let (mut _stream, name) = match build_device_stream(
                &initial_dev,
                safe_rate,
                Arc::clone(&thread_muted),
                Arc::clone(&thread_tb),
                thread_tx.clone(),
                Arc::clone(&thread_level),
                Arc::clone(&lost_flag),
            ) {
                Ok(res) => res,
                Err(err) => {
                    let _ = ready_tx.send(Err(err));
                    return;
                }
            };
            if let Ok(mut guard) = thread_dev_name.lock() {
                *guard = Some(name);
            }
            let _ = ready_tx.send(Ok(()));

            while !thread_stop.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(50));
                if lost_flag.swap(false, Ordering::SeqCst) && !thread_stop.load(Ordering::Relaxed) {
                    if let Ok(fallback_dev) = select_cpal_input_device(None) {
                        if let Ok((new_stream, new_name)) = build_device_stream(
                            &fallback_dev,
                            safe_rate,
                            Arc::clone(&thread_muted),
                            Arc::clone(&thread_tb),
                            thread_tx.clone(),
                            Arc::clone(&thread_level),
                            Arc::clone(&lost_flag),
                        ) {
                            _stream = new_stream;
                            if let Ok(mut guard) = thread_dev_name.lock() {
                                *guard = Some(new_name);
                            }
                        }
                    }
                }
            }
        })
        .map_err(|e| format!("Failed to spawn capture thread: {e}"))?;

    match ready_rx.recv_timeout(Duration::from_secs(3)) {
        Ok(Ok(())) => {}
        Ok(Err(err)) => {
            stop_flag.store(true, Ordering::SeqCst);
            let _ = join_handle.join();
            return Err(err);
        }
        Err(_) => {
            stop_flag.store(true, Ordering::SeqCst);
            let _ = join_handle.join();
            return Err("Timed out initializing native audio capture.".to_string());
        }
    }

    let mut slot = capture_slot().lock().unwrap();
    *slot = Some(CaptureControl {
        stop_flag,
        muted,
        turn_buffer,
        frame_tx,
        device_name,
        device_pref: device_id,
        target_sample_rate: safe_rate,
        last_level_bits,
        join_handle: Some(join_handle),
    });

    Ok(frame_rx)
}

pub fn ensure_capture_started(
    device_id: Option<String>,
    target_sample_rate: u32,
    keep_existing: bool,
    from_barge_in: bool,
) -> Result<(broadcast::Receiver<Vec<i16>>, Vec<i16>), String> {
    let safe_rate = if target_sample_rate == 24000 { 24000 } else { 16000 };
    if keep_existing {
        let slot = capture_slot().lock().unwrap();
        if let Some(ctrl) = slot.as_ref() {
            let same_rate = ctrl.target_sample_rate == safe_rate;
            let same_pref = match (&device_id, &ctrl.device_pref) {
                (None, _) => true,
                (Some(req), _) if req == "automatic" || req == "default" => true,
                (Some(req), Some(cur)) => req.eq_ignore_ascii_case(cur),
                _ => false,
            };
            if same_rate && same_pref && !ctrl.stop_flag.load(Ordering::Relaxed) {
                ctrl.muted.store(false, Ordering::SeqCst);
                let pre_roll = if let Ok(mut tb) = ctrl.turn_buffer.lock() {
                    tb.reset_turn(false);
                    if from_barge_in {
                        tb.mark_speech_start(400)
                    } else {
                        Vec::new()
                    }
                } else {
                    Vec::new()
                };
                return Ok((ctrl.frame_tx.subscribe(), pre_roll));
            }
        }
    }

    let rx = start_capture(device_id, safe_rate)?;
    let pre_roll = if from_barge_in {
        mark_speech_start(400)
    } else {
        Vec::new()
    };
    Ok((rx, pre_roll))
}

pub fn mark_speech_start(pre_roll_ms: u32) -> Vec<i16> {
    let slot = capture_slot().lock().unwrap();
    let Some(ctrl) = slot.as_ref() else {
        return Vec::new();
    };
    let out = if let Ok(mut tb) = ctrl.turn_buffer.lock() {
        tb.mark_speech_start(pre_roll_ms)
    } else {
        Vec::new()
    };
    out
}

pub fn set_capture_muted(muted: bool) {
    let slot = capture_slot().lock().unwrap();
    if let Some(ctrl) = slot.as_ref() {
        ctrl.muted.store(muted, Ordering::SeqCst);
        if muted {
            ctrl.last_level_bits.store(0.0f32.to_bits(), Ordering::Relaxed);
        } else if let Ok(mut tb) = ctrl.turn_buffer.lock() {
            tb.reset_turn(true);
        }
    }
}

pub fn subscribe_capture_frames() -> Option<broadcast::Receiver<Vec<i16>>> {
    let slot = capture_slot().lock().unwrap();
    slot.as_ref().map(|c| c.frame_tx.subscribe())
}

pub fn drain_captured_pcm16() -> (Vec<i16>, u32) {
    let slot = capture_slot().lock().unwrap();
    if let Some(ctrl) = slot.as_ref() {
        let samples = ctrl
            .turn_buffer
            .lock()
            .map(|mut tb| tb.ring_buffer.drain_all())
            .unwrap_or_default();
        return (samples, ctrl.target_sample_rate);
    }
    (Vec::new(), 16000)
}

pub fn finish_capture_turn_with_pcm(
    keep_alive: bool,
    discard: bool,
    trim_trailing_ms: u32,
) -> Option<(Vec<u8>, Vec<i16>, u32)> {
    if !keep_alive {
        let mut ctrl = {
            let mut slot = capture_slot().lock().unwrap();
            slot.take()
        }?;
        ctrl.stop_flag.store(true, Ordering::SeqCst);
        if let Some(handle) = ctrl.join_handle.take() {
            let _ = handle.join();
        }
        let samples = ctrl
            .turn_buffer
            .lock()
            .ok()
            .and_then(|mut tb| tb.finish_turn(discard, trim_trailing_ms, true))?;
        let wav = encode_pcm16_wav(&samples, ctrl.target_sample_rate);
        return Some((wav, samples, ctrl.target_sample_rate));
    }

    let slot = capture_slot().lock().unwrap();
    let ctrl = slot.as_ref()?;
    let samples = ctrl
        .turn_buffer
        .lock()
        .ok()
        .and_then(|mut tb| tb.finish_turn(discard, trim_trailing_ms, false))?;
    let wav = encode_pcm16_wav(&samples, ctrl.target_sample_rate);
    Some((wav, samples, ctrl.target_sample_rate))
}

pub fn finish_capture_turn(keep_alive: bool, discard: bool, trim_trailing_ms: u32) -> Option<Vec<u8>> {
    finish_capture_turn_with_pcm(keep_alive, discard, trim_trailing_ms).map(|(wav, _, _)| wav)
}

pub fn snapshot_capture_turn_wav(min_ms: u32) -> Option<Vec<u8>> {
    let slot = capture_slot().lock().unwrap();
    let ctrl = slot.as_ref()?;
    let samples = ctrl
        .turn_buffer
        .lock()
        .ok()
        .and_then(|tb| tb.snapshot_speech_pcm(min_ms))?;
    Some(encode_pcm16_wav(&samples, ctrl.target_sample_rate))
}

pub fn stop_capture_and_export_wav() -> Option<Vec<u8>> {
    finish_capture_turn(false, false, 0)
}

pub fn stop_capture() {
    let _ = finish_capture_turn(false, true, 0);
}

pub fn get_capture_status() -> NativeCaptureStatus {
    let privacy = probe_microphone_privacy_status();
    let slot = capture_slot().lock().unwrap();
    if let Some(ctrl) = slot.as_ref() {
        let buffered = ctrl
            .turn_buffer
            .lock()
            .map(|tb| tb.speech_pcm.len().max(tb.ring_buffer.len()))
            .unwrap_or(0);
        let device_name = ctrl.device_name.lock().ok().and_then(|g| g.clone());
        let level = f32::from_bits(ctrl.last_level_bits.load(Ordering::Relaxed));
        NativeCaptureStatus {
            active: true,
            device_name,
            sample_rate: ctrl.target_sample_rate,
            buffered_samples: buffered,
            level,
            privacy,
        }
    } else {
        NativeCaptureStatus {
            active: false,
            device_name: None,
            sample_rate: 16000,
            buffered_samples: 0,
            level: 0.0,
            privacy,
        }
    }
}

/// Decodes a standard RIFF/WAVE PCM16 buffer into mono PCM16 samples at `target_rate`.
pub fn decode_wav_to_pcm16_mono(wav_bytes: &[u8], target_rate: u32) -> Result<Vec<i16>, String> {
    if wav_bytes.len() < 44 || &wav_bytes[0..4] != b"RIFF" || &wav_bytes[8..12] != b"WAVE" {
        return Err("Invalid WAV container header (expected RIFF/WAVE).".to_string());
    }

    let mut offset = 12usize;
    let mut fmt_channels: Option<u16> = None;
    let mut fmt_rate: Option<u32> = None;
    let mut fmt_bits: Option<u16> = None;
    let mut data_slice: Option<&[u8]> = None;

    while offset + 8 <= wav_bytes.len() {
        let chunk_id = &wav_bytes[offset..offset + 4];
        let chunk_len = u32::from_le_bytes([
            wav_bytes[offset + 4],
            wav_bytes[offset + 5],
            wav_bytes[offset + 6],
            wav_bytes[offset + 7],
        ]) as usize;
        let data_start = offset + 8;
        let data_end = data_start.saturating_add(chunk_len).min(wav_bytes.len());
        if chunk_id == b"fmt " && data_end - data_start >= 16 {
            let audio_format = u16::from_le_bytes([wav_bytes[data_start], wav_bytes[data_start + 1]]);
            if audio_format != 1 {
                return Err(format!("Unsupported WAV format {audio_format}; expected PCM (1)."));
            }
            fmt_channels = Some(u16::from_le_bytes([
                wav_bytes[data_start + 2],
                wav_bytes[data_start + 3],
            ]));
            fmt_rate = Some(u32::from_le_bytes([
                wav_bytes[data_start + 4],
                wav_bytes[data_start + 5],
                wav_bytes[data_start + 6],
                wav_bytes[data_start + 7],
            ]));
            fmt_bits = Some(u16::from_le_bytes([
                wav_bytes[data_start + 14],
                wav_bytes[data_start + 15],
            ]));
        } else if chunk_id == b"data" {
            data_slice = Some(&wav_bytes[data_start..data_end]);
            break;
        }
        let pad = chunk_len % 2;
        let next = data_start.saturating_add(chunk_len).saturating_add(pad);
        if next <= offset {
            break;
        }
        offset = next;
    }

    let channels = fmt_channels.ok_or_else(|| "WAV missing fmt chunk.".to_string())?.max(1);
    let src_rate = fmt_rate.ok_or_else(|| "WAV missing sample rate.".to_string())?;
    let bits = fmt_bits.unwrap_or(16);
    if bits != 16 {
        return Err(format!("Unsupported WAV bits per sample {bits}; expected 16."));
    }
    let raw_data = data_slice.ok_or_else(|| "WAV missing data chunk.".to_string())?;
    let sample_count = raw_data.len() / 2;
    if sample_count == 0 {
        return Ok(Vec::new());
    }

    let mut interleaved_f32 = Vec::with_capacity(sample_count);
    for pair in raw_data.chunks_exact(2) {
        let s = i16::from_le_bytes([pair[0], pair[1]]);
        interleaved_f32.push(s as f32 / 32768.0);
    }

    Ok(resample_f32_to_pcm16_mono(
        &interleaved_f32,
        src_rate,
        channels,
        target_rate,
    ))
}

fn inject_virtual_pcm16_into_slot(
    pcm16: &[i16],
    chunk_ms: u32,
    realtime_pacing: bool,
) -> Result<usize, String> {
    if pcm16.is_empty() {
        return Ok(0);
    }

    let (stop_flag, muted, turn_buffer, frame_tx, last_level_bits, target_rate) = {
        let slot = capture_slot().lock().unwrap();
        let ctrl = slot
            .as_ref()
            .ok_or_else(|| "No active capture session; call voice_audio_start_capture first.".to_string())?;
        (
            Arc::clone(&ctrl.stop_flag),
            Arc::clone(&ctrl.muted),
            Arc::clone(&ctrl.turn_buffer),
            ctrl.frame_tx.clone(),
            Arc::clone(&ctrl.last_level_bits),
            ctrl.target_sample_rate,
        )
    };

    let safe_chunk_ms = chunk_ms.clamp(10, 100);
    let chunk_samples = ((target_rate as usize) * (safe_chunk_ms as usize) / 1000).max(160);
    let sleep_ms = if realtime_pacing {
        safe_chunk_ms as u64
    } else {
        20
    };

    let mut injected = 0usize;
    for chunk in pcm16.chunks(chunk_samples) {
        if stop_flag.load(Ordering::Relaxed) {
            break;
        }
        if process_captured_pcm16(chunk, &muted, &turn_buffer, &frame_tx, &last_level_bits) {
            let rms = compute_pcm16_rms(chunk);
            let level = (rms * 3.5).clamp(0.0, 1.0);
            emit_voice_audio_level(level, rms, safe_chunk_ms as u64, target_rate, &last_level_bits);
            injected += chunk.len();
        }
        std::thread::sleep(Duration::from_millis(sleep_ms));
    }

    Ok(injected)
}

/// Injects WAV audio into the active virtual microphone capture session without touching OS hardware.
pub fn inject_virtual_wav(
    wav_bytes: &[u8],
    chunk_ms: u32,
    realtime_pacing: bool,
) -> Result<usize, String> {
    if !is_virtual_mic_enabled() {
        return Err(
            "Virtual mic injection requires KITE_VIRTUAL_MIC=1 or KITE_AUDIO_TEST_MODE=virtual."
                .to_string(),
        );
    }
    let target_rate = {
        let slot = capture_slot().lock().unwrap();
        slot.as_ref()
            .map(|c| c.target_sample_rate)
            .ok_or_else(|| "No active capture session; call voice_audio_start_capture first.".to_string())?
    };
    let pcm16 = decode_wav_to_pcm16_mono(wav_bytes, target_rate)?;
    inject_virtual_pcm16_into_slot(&pcm16, chunk_ms, realtime_pacing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speech_turn_buffer_extracts_preroll_respects_mute_and_trims_trailing() {
        let mut tb = SpeechTurnBuffer::new(16000);
        // Push 1s of ambient noise while speech gate is closed
        let ambient: Vec<i16> = (0..16000).map(|i| (i % 10) as i16).collect();
        tb.record_incoming(&ambient, false);
        assert!(!tb.speech_open);
        assert!(tb.speech_pcm.is_empty());

        // Muted frames must be ignored
        tb.record_incoming(&[999, 888, 777], true);
        assert_eq!(tb.ring_buffer.peek_last_samples(1)[0], 9);

        // Open speech gate -> 400ms (6400 samples) pre-roll captured into speech_pcm
        let pre_roll = tb.mark_speech_start(400);
        assert_eq!(pre_roll.len(), 6400);
        assert_eq!(tb.speech_pcm.len(), 6400);

        // Record 1s of speech
        let speech = vec![1200i16; 16000];
        tb.record_incoming(&speech, false);
        assert_eq!(tb.speech_pcm.len(), 22400);

        // Trim 500ms (8000 samples) trailing endpointing silence
        let finished = tb.finish_turn(false, 500, false).expect("wav samples");
        assert_eq!(finished.len(), 14400);
        assert!(!tb.speech_open);
        assert!(tb.speech_pcm.is_empty());
    }

    #[test]
    fn speech_turn_buffer_discard_returns_none_and_resets_state() {
        let mut tb = SpeechTurnBuffer::new(16000);
        tb.record_incoming(&vec![50i16; 8000], false);
        let _ = tb.mark_speech_start(200);
        tb.record_incoming(&vec![500i16; 4000], false);
        assert!(tb.finish_turn(true, 0, true).is_none());
        assert!(!tb.speech_open);
        assert!(tb.speech_pcm.is_empty());
    }

    #[test]
    fn device_name_matches_browser_and_wasapi_labels() {
        assert!(device_name_matches_preference(
            "Micrófono (HyperX QuadCast)",
            "Micrófono (HyperX QuadCast)"
        ));
        assert!(device_name_matches_preference(
            "Micrófono (HyperX QuadCast)",
            "wasapi:Micrófono (HyperX QuadCast)"
        ));
        assert!(device_name_matches_preference(
            "Micrófono (HyperX QuadCast)",
            "Predeterminado - Micrófono (HyperX QuadCast)"
        ));
        assert!(device_name_matches_preference(
            "Microphone (Realtek Audio)",
            "Default - Realtek Audio"
        ));
        assert!(!device_name_matches_preference(
            "Microphone (Realtek Audio)",
            "xy"
        ));
    }

    #[test]
    fn speech_turn_buffer_snapshot_is_non_destructive_and_respects_min_ms() {
        let mut tb = SpeechTurnBuffer::new(16000);
        assert!(tb.snapshot_speech_pcm(500).is_none());

        tb.record_incoming(&vec![100i16; 4000], false);
        let _ = tb.mark_speech_start(250); // 4000 samples (250ms)
        assert!(tb.snapshot_speech_pcm(500).is_none());

        tb.record_incoming(&vec![250i16; 8000], false); // +500ms => 12000 samples (750ms)
        let snap = tb.snapshot_speech_pcm(500).expect("snapshot");
        assert_eq!(snap.len(), 12000);
        assert!(tb.speech_open);
        assert_eq!(tb.speech_pcm.len(), 12000);

        let finished = tb.finish_turn(false, 0, false).expect("final turn");
        assert_eq!(finished.len(), 12000);
        assert!(!tb.speech_open);
    }

    #[test]
    fn env_flag_is_virtual_mic_matches_supported_values_purely() {
        assert!(!env_flag_is_virtual_mic(None, None));
        assert!(env_flag_is_virtual_mic(Some("1"), None));
        assert!(env_flag_is_virtual_mic(Some("TRUE"), None));
        assert!(env_flag_is_virtual_mic(None, Some("virtual")));
        assert!(env_flag_is_virtual_mic(None, Some("VIRTUAL")));
        assert!(!env_flag_is_virtual_mic(None, Some("silent")));
        assert!(!env_flag_is_virtual_mic(Some("0"), Some("hardware")));
    }

    #[test]
    fn decode_wav_to_pcm16_mono_roundtrips_16k_and_resamples_stereo_48k() {
        let mono_src: Vec<i16> = (0..1600)
            .map(|i| (((i as f32 / 16000.0) * 440.0 * std::f32::consts::TAU).sin() * 12000.0) as i16)
            .collect();
        let wav = encode_pcm16_wav(&mono_src, 16000);
        let decoded = decode_wav_to_pcm16_mono(&wav, 16000).expect("decoded 16k wav");
        assert_eq!(decoded.len(), mono_src.len());
        assert!((decoded[100] as i32 - mono_src[100] as i32).abs() <= 1);

        // Stereo 48k WAV -> resampled mono 16k
        let frames_48k = 4800usize;
        let data_bytes = (frames_48k * 2 * 2) as u32;
        let mut stereo_wav = Vec::with_capacity(44 + data_bytes as usize);
        stereo_wav.extend_from_slice(b"RIFF");
        stereo_wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        stereo_wav.extend_from_slice(b"WAVE");
        stereo_wav.extend_from_slice(b"fmt ");
        stereo_wav.extend_from_slice(&16u32.to_le_bytes());
        stereo_wav.extend_from_slice(&1u16.to_le_bytes());
        stereo_wav.extend_from_slice(&2u16.to_le_bytes());
        stereo_wav.extend_from_slice(&48000u32.to_le_bytes());
        stereo_wav.extend_from_slice(&(48000u32 * 4).to_le_bytes());
        stereo_wav.extend_from_slice(&4u16.to_le_bytes());
        stereo_wav.extend_from_slice(&16u16.to_le_bytes());
        stereo_wav.extend_from_slice(b"data");
        stereo_wav.extend_from_slice(&data_bytes.to_le_bytes());
        for i in 0..frames_48k {
            let s = (((i as f32 / 48000.0) * 330.0 * std::f32::consts::TAU).sin() * 10000.0) as i16;
            stereo_wav.extend_from_slice(&s.to_le_bytes());
            stereo_wav.extend_from_slice(&s.to_le_bytes());
        }
        let downsampled = decode_wav_to_pcm16_mono(&stereo_wav, 16000).expect("decoded 48k stereo");
        assert!((downsampled.len() as i32 - 1600).abs() <= 2);
        assert!(compute_pcm16_rms(&downsampled) > 0.15);
    }

    #[test]
    fn process_captured_pcm16_respects_mute_and_feeds_turn_buffer_and_broadcast() {
        let tb = Mutex::new(SpeechTurnBuffer::new(16000));
        let (tx, mut rx) = broadcast::channel::<Vec<i16>>(8);
        let muted = AtomicBool::new(false);
        let level_bits = AtomicU32::new(0);

        let samples = vec![4000i16; 640];
        assert!(process_captured_pcm16(&samples, &muted, &tb, &tx, &level_bits));
        let received = rx.try_recv().expect("broadcast chunk");
        assert_eq!(received.len(), 640);
        assert_eq!(tb.lock().unwrap().ring_buffer.len(), 640);

        muted.store(true, Ordering::SeqCst);
        assert!(!process_captured_pcm16(&samples, &muted, &tb, &tx, &level_bits));
        assert!(rx.try_recv().is_err());
    }
}
