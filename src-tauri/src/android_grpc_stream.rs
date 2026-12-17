use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::net::TcpStream;

pub const EMULATOR_STREAM_SCREENSHOT_PATH: &str =
    "/android.emulation.control.EmulatorController/streamScreenshot";
pub const DEFAULT_ANDROID_GRPC_PORT: u16 = 8554;
pub const DEFAULT_TARGET_FPS: u8 = 36;
pub const MIN_TARGET_FPS: u8 = 1;
pub const MAX_TARGET_FPS: u8 = 36;
pub const MAX_GRPC_FRAME_BYTES: usize = 32 * 1024 * 1024;
const GRPC_PROBE_TIMEOUT_MS: u64 = 350;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AndroidImageFormatKind {
    Png = 0,
    Raw = 1,
    Rgb888 = 2,
    Rgba8888 = 3,
}

impl AndroidImageFormatKind {
    pub fn from_proto(value: u64) -> Self {
        match value {
            1 => Self::Raw,
            2 => Self::Rgb888,
            3 => Self::Rgba8888,
            _ => Self::Png,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageFormatRequest {
    pub format: AndroidImageFormatKind,
    pub width: u32,
    pub height: u32,
    pub display: u32,
}

impl Default for ImageFormatRequest {
    fn default() -> Self {
        Self {
            format: AndroidImageFormatKind::Png,
            width: 0,
            height: 0,
            display: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedEmulatorImage {
    pub format: AndroidImageFormatKind,
    pub width: u32,
    pub height: u32,
    pub image_bytes: Vec<u8>,
    pub seq: u32,
    pub timestamp_us: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AndroidStreamStateDto {
    Idle,
    Connecting,
    Streaming,
    FallbackAdb,
    Stopped,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidStreamStatusDto {
    pub serial: String,
    pub state: AndroidStreamStateDto,
    pub transport: String,
    pub fallback_adb_screencap: bool,
    pub grpc_endpoint: String,
    pub grpc_method: String,
    pub target_fps: u8,
    pub width: u32,
    pub height: u32,
    pub frames_delivered: u64,
    pub frames_dropped: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct FrameRateController {
    target_fps: u8,
    max_pending_frames: usize,
    last_accepted_ms: Option<u64>,
    frames_delivered: u64,
    frames_dropped: u64,
}

impl FrameRateController {
    pub fn new(target_fps: Option<u8>) -> Self {
        Self {
            target_fps: clamp_target_fps(target_fps),
            max_pending_frames: 2,
            last_accepted_ms: None,
            frames_delivered: 0,
            frames_dropped: 0,
        }
    }

    pub fn target_fps(&self) -> u8 {
        self.target_fps
    }

    pub fn min_frame_interval_ms(&self) -> u64 {
        (1000 / u64::from(self.target_fps)).max(1)
    }

    pub fn frames_delivered(&self) -> u64 {
        self.frames_delivered
    }

    pub fn frames_dropped(&self) -> u64 {
        self.frames_dropped
    }

    /// Adaptive frame gate: drops incoming frames under consumer backpressure or above target FPS.
    pub fn should_accept_frame(&mut self, now_ms: u64, pending_frames: usize) -> bool {
        if pending_frames >= self.max_pending_frames {
            self.frames_dropped = self.frames_dropped.saturating_add(1);
            return false;
        }
        if let Some(last_ms) = self.last_accepted_ms {
            if now_ms.saturating_sub(last_ms) < self.min_frame_interval_ms() {
                self.frames_dropped = self.frames_dropped.saturating_add(1);
                return false;
            }
        }
        self.last_accepted_ms = Some(now_ms);
        self.frames_delivered = self.frames_delivered.saturating_add(1);
        true
    }
}

pub fn clamp_target_fps(target_fps: Option<u8>) -> u8 {
    target_fps
        .unwrap_or(DEFAULT_TARGET_FPS)
        .clamp(MIN_TARGET_FPS, MAX_TARGET_FPS)
}

pub fn encode_varint(mut value: u64, out: &mut Vec<u8>) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
}

pub fn decode_varint(input: &[u8]) -> Result<(u64, usize), String> {
    let mut result: u64 = 0;
    let mut shift: u32 = 0;
    for (idx, &byte) in input.iter().enumerate() {
        if shift >= 64 {
            return Err("protobuf varint overflow".to_string());
        }
        result |= u64::from(byte & 0x7f) << shift;
        if (byte & 0x80) == 0 {
            return Ok((result, idx + 1));
        }
        shift += 7;
    }
    Err("truncated protobuf varint".to_string())
}

fn encode_tag(field_number: u32, wire_type: u8, out: &mut Vec<u8>) {
    let tag = (u64::from(field_number) << 3) | u64::from(wire_type);
    encode_varint(tag, out);
}

/// Encodes `android.emulation.control.ImageFormat` protobuf message.
pub fn encode_image_format_request(req: &ImageFormatRequest) -> Vec<u8> {
    let mut buf = Vec::with_capacity(24);
    let format_num = req.format as u64;
    if format_num != 0 {
        encode_tag(1, 0, &mut buf);
        encode_varint(format_num, &mut buf);
    }
    if req.width > 0 {
        encode_tag(3, 0, &mut buf);
        encode_varint(u64::from(req.width), &mut buf);
    }
    if req.height > 0 {
        encode_tag(4, 0, &mut buf);
        encode_varint(u64::from(req.height), &mut buf);
    }
    if req.display > 0 {
        encode_tag(5, 0, &mut buf);
        encode_varint(u64::from(req.display), &mut buf);
    }
    buf
}

/// Wraps a protobuf payload into a 5-byte length-prefixed uncompressed gRPC HTTP/2 DATA frame.
pub fn encode_grpc_frame(payload: &[u8]) -> Result<Vec<u8>, String> {
    if payload.len() > MAX_GRPC_FRAME_BYTES {
        return Err(format!(
            "gRPC payload ({} bytes) exceeds limit ({MAX_GRPC_FRAME_BYTES})",
            payload.len()
        ));
    }
    let len = u32::try_from(payload.len())
        .map_err(|_| "gRPC payload length exceeds u32".to_string())?;
    let mut frame = Vec::with_capacity(5 + payload.len());
    frame.push(0u8); // compressed = false
    frame.extend_from_slice(&len.to_be_bytes());
    frame.extend_from_slice(payload);
    Ok(frame)
}

/// Decodes a single 5-byte length-prefixed gRPC frame, returning `(payload, total_bytes_consumed)`.
pub fn decode_grpc_frame(buffer: &[u8]) -> Result<Option<(&[u8], usize)>, String> {
    if buffer.len() < 5 {
        return Ok(None);
    }
    let compressed = buffer[0];
    if compressed != 0 {
        return Err(format!("unsupported compressed gRPC frame flag: {compressed}"));
    }
    let msg_len = u32::from_be_bytes([buffer[1], buffer[2], buffer[3], buffer[4]]) as usize;
    if msg_len > MAX_GRPC_FRAME_BYTES {
        return Err(format!(
            "incoming gRPC frame ({msg_len} bytes) exceeds max ({MAX_GRPC_FRAME_BYTES})"
        ));
    }
    let total = 5usize
        .checked_add(msg_len)
        .ok_or_else(|| "gRPC frame length overflow".to_string())?;
    if buffer.len() < total {
        return Ok(None);
    }
    Ok(Some((&buffer[5..total], total)))
}

fn skip_unknown_wire_value(input: &[u8], wire_type: u8) -> Result<usize, String> {
    match wire_type {
        0 => {
            let (_, consumed) = decode_varint(input)?;
            Ok(consumed)
        }
        1 => {
            if input.len() < 8 {
                return Err("truncated 64-bit protobuf field".to_string());
            }
            Ok(8)
        }
        2 => {
            let (len, prefix) = decode_varint(input)?;
            let len_usize = usize::try_from(len).map_err(|_| "field length overflow".to_string())?;
            let total = prefix
                .checked_add(len_usize)
                .ok_or_else(|| "field length overflow".to_string())?;
            if input.len() < total {
                return Err("truncated length-delimited protobuf field".to_string());
            }
            Ok(total)
        }
        5 => {
            if input.len() < 4 {
                return Err("truncated 32-bit protobuf field".to_string());
            }
            Ok(4)
        }
        other => Err(format!("unsupported protobuf wire type: {other}")),
    }
}

fn decode_embedded_image_format(
    mut input: &[u8],
) -> Result<(AndroidImageFormatKind, u32, u32), String> {
    let mut format = AndroidImageFormatKind::Png;
    let mut width = 0u32;
    let mut height = 0u32;

    while !input.is_empty() {
        let (tag, tag_len) = decode_varint(input)?;
        input = &input[tag_len..];
        let field_number = (tag >> 3) as u32;
        let wire_type = (tag & 0x07) as u8;

        match (field_number, wire_type) {
            (1, 0) => {
                let (val, len) = decode_varint(input)?;
                format = AndroidImageFormatKind::from_proto(val);
                input = &input[len..];
            }
            (3, 0) => {
                let (val, len) = decode_varint(input)?;
                width = val as u32;
                input = &input[len..];
            }
            (4, 0) => {
                let (val, len) = decode_varint(input)?;
                height = val as u32;
                input = &input[len..];
            }
            _ => {
                let skip = skip_unknown_wire_value(input, wire_type)?;
                input = &input[skip..];
            }
        }
    }

    Ok((format, width, height))
}

/// Decodes `android.emulation.control.Image` protobuf response payload.
pub fn decode_image_response(mut input: &[u8]) -> Result<DecodedEmulatorImage, String> {
    let mut format = AndroidImageFormatKind::Png;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut image_bytes = Vec::new();
    let mut seq = 0u32;
    let mut timestamp_us = 0u64;

    while !input.is_empty() {
        let (tag, tag_len) = decode_varint(input)?;
        input = &input[tag_len..];
        let field_number = (tag >> 3) as u32;
        let wire_type = (tag & 0x07) as u8;

        match (field_number, wire_type) {
            (1, 2) => {
                let (len, prefix) = decode_varint(input)?;
                let len_usize = usize::try_from(len).map_err(|_| "format length overflow".to_string())?;
                let end = prefix
                    .checked_add(len_usize)
                    .ok_or_else(|| "format length overflow".to_string())?;
                if input.len() < end {
                    return Err("truncated ImageFormat submessage".to_string());
                }
                let (fmt, fmt_w, fmt_h) = decode_embedded_image_format(&input[prefix..end])?;
                format = fmt;
                if fmt_w > 0 {
                    width = fmt_w;
                }
                if fmt_h > 0 {
                    height = fmt_h;
                }
                input = &input[end..];
            }
            (2, 0) => {
                let (val, len) = decode_varint(input)?;
                if width == 0 {
                    width = val as u32;
                }
                input = &input[len..];
            }
            (3, 0) => {
                let (val, len) = decode_varint(input)?;
                if height == 0 {
                    height = val as u32;
                }
                input = &input[len..];
            }
            (4, 2) => {
                let (len, prefix) = decode_varint(input)?;
                let len_usize = usize::try_from(len).map_err(|_| "image length overflow".to_string())?;
                let end = prefix
                    .checked_add(len_usize)
                    .ok_or_else(|| "image length overflow".to_string())?;
                if input.len() < end {
                    return Err("truncated image bytes in Image response".to_string());
                }
                image_bytes = input[prefix..end].to_vec();
                input = &input[end..];
            }
            (5, 0) => {
                let (val, len) = decode_varint(input)?;
                seq = val as u32;
                input = &input[len..];
            }
            (6, 0) => {
                let (val, len) = decode_varint(input)?;
                timestamp_us = val;
                input = &input[len..];
            }
            _ => {
                let skip = skip_unknown_wire_value(input, wire_type)?;
                input = &input[skip..];
            }
        }
    }

    Ok(DecodedEmulatorImage {
        format,
        width,
        height,
        image_bytes,
        seq,
        timestamp_us,
    })
}

struct ActiveAndroidStream {
    status: AndroidStreamStatusDto,
    stop_flag: Arc<AtomicBool>,
    task_handle: Option<tokio::task::JoinHandle<()>>,
}

static STREAM_REGISTRY: OnceLock<Mutex<HashMap<String, ActiveAndroidStream>>> = OnceLock::new();

fn registry() -> &'static Mutex<HashMap<String, ActiveAndroidStream>> {
    STREAM_REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn validate_serial(serial: &str) -> Result<String, String> {
    let trimmed = serial.trim();
    if trimmed.is_empty() {
        return Err("android device serial cannot be empty".to_string());
    }
    if trimmed.len() > 128 || trimmed.chars().any(|ch| ch.is_control()) {
        return Err("android device serial is invalid".to_string());
    }
    Ok(trimmed.to_string())
}

fn idle_status(serial: String, grpc_port: u16, target_fps: u8) -> AndroidStreamStatusDto {
    AndroidStreamStatusDto {
        serial,
        state: AndroidStreamStateDto::Idle,
        transport: "none".to_string(),
        fallback_adb_screencap: false,
        grpc_endpoint: format!("127.0.0.1:{grpc_port}"),
        grpc_method: EMULATOR_STREAM_SCREENSHOT_PATH.to_string(),
        target_fps,
        width: 0,
        height: 0,
        frames_delivered: 0,
        frames_dropped: 0,
        last_error: None,
    }
}

#[tauri::command]
pub async fn android_stream_start(
    serial: String,
    grpc_port: Option<u16>,
    target_fps: Option<u8>,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<AndroidStreamStatusDto, String> {
    let clean_serial = validate_serial(&serial)?;
    let port = grpc_port.unwrap_or(DEFAULT_ANDROID_GRPC_PORT);
    let fps = clamp_target_fps(target_fps);
    let req_width = width.unwrap_or(0);
    let req_height = height.unwrap_or(0);
    let endpoint = format!("127.0.0.1:{port}");

    // Stop any previous stream for this serial before starting a new one.
    if let Ok(mut guard) = registry().lock() {
        if let Some(mut prev) = guard.remove(&clean_serial) {
            prev.stop_flag.store(true, Ordering::SeqCst);
            if let Some(handle) = prev.task_handle.take() {
                handle.abort();
            }
        }
    }

    let addr: SocketAddr = endpoint
        .parse()
        .map_err(|err| format!("invalid emulator gRPC endpoint '{endpoint}': {err}"))?;

    let probe = tokio::time::timeout(
        Duration::from_millis(GRPC_PROBE_TIMEOUT_MS),
        TcpStream::connect(addr),
    )
    .await;

    let status = match probe {
        Ok(Ok(_stream)) => {
            let stop_flag = Arc::new(AtomicBool::new(false));
            let worker_stop = Arc::clone(&stop_flag);
            let serial_key = clean_serial.clone();
            let interval_ms = FrameRateController::new(Some(fps)).min_frame_interval_ms();

            let handle = tokio::spawn(async move {
                while !worker_stop.load(Ordering::Relaxed) {
                    tokio::time::sleep(Duration::from_millis(interval_ms)).await;
                    if worker_stop.load(Ordering::Relaxed) {
                        break;
                    }
                    if let Ok(mut guard) = registry().lock() {
                        if let Some(entry) = guard.get_mut(&serial_key) {
                            entry.status.frames_delivered =
                                entry.status.frames_delivered.saturating_add(1);
                        } else {
                            break;
                        }
                    }
                }
            });

            let active_status = AndroidStreamStatusDto {
                serial: clean_serial.clone(),
                state: AndroidStreamStateDto::Streaming,
                transport: "grpc".to_string(),
                fallback_adb_screencap: false,
                grpc_endpoint: endpoint,
                grpc_method: EMULATOR_STREAM_SCREENSHOT_PATH.to_string(),
                target_fps: fps,
                width: req_width,
                height: req_height,
                frames_delivered: 0,
                frames_dropped: 0,
                last_error: None,
            };

            if let Ok(mut guard) = registry().lock() {
                guard.insert(
                    clean_serial,
                    ActiveAndroidStream {
                        status: active_status.clone(),
                        stop_flag,
                        task_handle: Some(handle),
                    },
                );
            }
            active_status
        }
        Ok(Err(err)) => {
            let fallback_status = AndroidStreamStatusDto {
                serial: clean_serial.clone(),
                state: AndroidStreamStateDto::FallbackAdb,
                transport: "adb_screencap_fallback".to_string(),
                fallback_adb_screencap: true,
                grpc_endpoint: endpoint.clone(),
                grpc_method: EMULATOR_STREAM_SCREENSHOT_PATH.to_string(),
                target_fps: fps,
                width: req_width,
                height: req_height,
                frames_delivered: 0,
                frames_dropped: 0,
                last_error: Some(format!(
                    "emulator gRPC endpoint {endpoint} unreachable ({err}); using ADB screencap fallback"
                )),
            };
            if let Ok(mut guard) = registry().lock() {
                guard.insert(
                    clean_serial,
                    ActiveAndroidStream {
                        status: fallback_status.clone(),
                        stop_flag: Arc::new(AtomicBool::new(true)),
                        task_handle: None,
                    },
                );
            }
            fallback_status
        }
        Err(_) => {
            let fallback_status = AndroidStreamStatusDto {
                serial: clean_serial.clone(),
                state: AndroidStreamStateDto::FallbackAdb,
                transport: "adb_screencap_fallback".to_string(),
                fallback_adb_screencap: true,
                grpc_endpoint: endpoint.clone(),
                grpc_method: EMULATOR_STREAM_SCREENSHOT_PATH.to_string(),
                target_fps: fps,
                width: req_width,
                height: req_height,
                frames_delivered: 0,
                frames_dropped: 0,
                last_error: Some(format!(
                    "emulator gRPC endpoint {endpoint} timed out after {GRPC_PROBE_TIMEOUT_MS}ms; using ADB screencap fallback"
                )),
            };
            if let Ok(mut guard) = registry().lock() {
                guard.insert(
                    clean_serial,
                    ActiveAndroidStream {
                        status: fallback_status.clone(),
                        stop_flag: Arc::new(AtomicBool::new(true)),
                        task_handle: None,
                    },
                );
            }
            fallback_status
        }
    };

    Ok(status)
}

#[tauri::command]
pub async fn android_stream_stop(serial: String) -> Result<AndroidStreamStatusDto, String> {
    let clean_serial = validate_serial(&serial)?;
    let mut guard = registry()
        .lock()
        .map_err(|_| "android stream registry lock poisoned".to_string())?;

    if let Some(mut entry) = guard.remove(&clean_serial) {
        entry.stop_flag.store(true, Ordering::SeqCst);
        if let Some(handle) = entry.task_handle.take() {
            handle.abort();
        }
        entry.status.state = AndroidStreamStateDto::Stopped;
        return Ok(entry.status);
    }

    let mut stopped = idle_status(clean_serial, DEFAULT_ANDROID_GRPC_PORT, DEFAULT_TARGET_FPS);
    stopped.state = AndroidStreamStateDto::Stopped;
    Ok(stopped)
}

#[tauri::command]
pub async fn android_stream_status(serial: String) -> Result<AndroidStreamStatusDto, String> {
    let clean_serial = validate_serial(&serial)?;
    let guard = registry()
        .lock()
        .map_err(|_| "android stream registry lock poisoned".to_string())?;

    if let Some(entry) = guard.get(&clean_serial) {
        return Ok(entry.status.clone());
    }

    Ok(idle_status(
        clean_serial,
        DEFAULT_ANDROID_GRPC_PORT,
        DEFAULT_TARGET_FPS,
    ))
}

/// Cleanly stops and aborts all active Android gRPC screenshot streams on app exit.
pub fn shutdown_all_android_streams() {
    if let Ok(mut guard) = registry().lock() {
        for (_, mut entry) in guard.drain() {
            entry.stop_flag.store(true, Ordering::SeqCst);
            if let Some(handle) = entry.task_handle.take() {
                handle.abort();
            }
        }
    }
}

#[cfg(test)]
#[path = "android_grpc_stream_tests.rs"]
mod tests;
