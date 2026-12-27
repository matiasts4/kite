//! Binary framing and control protocol for pinned `scrcpy-server` v2.4.
//!
//! All multi-byte fields use big-endian network order matching `scrcpy-server` v2.4.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

pub const SCRCPY_HANDSHAKE_PREFIX_BYTES: usize = 1 + 64; // 1 dummy byte + 64-byte device name
pub const SCRCPY_CODEC_META_BYTES: usize = 12;
pub const SCRCPY_FRAME_HEADER_BYTES: usize = 12;
pub const SCRCPY_MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;

const CONFIG_FLAG: u64 = 1u64 << 63;
const KEY_FRAME_FLAG: u64 = 1u64 << 62;
const PTS_MASK: u64 = (1u64 << 62) - 1;

pub const CONTROL_MSG_INJECT_KEYCODE: u8 = 0;
pub const CONTROL_MSG_INJECT_TEXT: u8 = 1;
pub const CONTROL_MSG_INJECT_TOUCH_EVENT: u8 = 2;
pub const CONTROL_MSG_SET_CLIPBOARD: u8 = 9;
pub const CONTROL_MSG_UHID_CREATE: u8 = 12;
pub const CONTROL_MSG_UHID_INPUT: u8 = 13;

pub const DEVICE_MSG_CLIPBOARD: u8 = 0;
pub const DEVICE_MSG_ACK_CLIPBOARD: u8 = 1;
pub const DEVICE_MSG_UHID_OUTPUT: u8 = 2;
const DEVICE_MSG_ACK_CLIPBOARD_BYTES: usize = 9;
const DEVICE_MSG_MAX_BYTES: usize = 1 << 18;

/// `POINTER_ID_GENERIC_FINGER` (`-2i64 as u64`): instructs scrcpy to inject touchscreen fingers.
pub const POINTER_ID_GENERIC_FINGER: u64 = u64::MAX - 1;
pub const INJECT_TEXT_MAX_BYTES: usize = 300;
pub const CLIPBOARD_TEXT_MAX_BYTES: usize = (1 << 18) - 14;
pub const CLIPBOARD_ECHO_WINDOW: Duration = Duration::from_secs(2);

const BUTTON_PRIMARY: u32 = 1;
pub const UHID_KEYBOARD_ID: u16 = 1;
const HID_LEFT_SHIFT_BIT: u8 = 0x02;

/// Standard USB HID boot keyboard report descriptor (modifier, reserved, 6 key slots, 5 LEDs).
pub const UHID_KEYBOARD_REPORT_DESCRIPTOR: &[u8] = &[
    0x05, 0x01, 0x09, 0x06, 0xa1, 0x01, 0x05, 0x07, 0x19, 0xe0, 0x29, 0xe7, 0x15, 0x00, 0x25, 0x01,
    0x75, 0x01, 0x95, 0x08, 0x81, 0x02, 0x75, 0x08, 0x95, 0x01, 0x81, 0x01, 0x05, 0x08, 0x19, 0x01,
    0x29, 0x05, 0x75, 0x01, 0x95, 0x05, 0x91, 0x02, 0x75, 0x03, 0x95, 0x01, 0x91, 0x01, 0x05, 0x07,
    0x19, 0x00, 0x29, 0xff, 0x15, 0x00, 0x26, 0xff, 0x00, 0x75, 0x08, 0x95, 0x06, 0x81, 0x00, 0xc0,
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScrcpyVideoMeta {
    pub codec_id: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScrcpyVideoFrame {
    pub config: bool,
    pub key_frame: bool,
    pub pts: u64,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrcpyTouchAction {
    Down = 0,
    Up = 1,
    Move = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrcpyKeyAction {
    Down = 0,
    Up = 1,
}

pub fn parse_video_meta(bytes: &[u8]) -> Option<ScrcpyVideoMeta> {
    if bytes.len() < SCRCPY_CODEC_META_BYTES {
        return None;
    }
    let codec_id: String = bytes[0..4]
        .iter()
        .copied()
        .filter(|&b| b != 0)
        .map(char::from)
        .collect();
    let width = u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let height = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    Some(ScrcpyVideoMeta {
        codec_id,
        width,
        height,
    })
}

/// Incremental packet parser for `scrcpy-server` v2.4 video stream frames.
#[derive(Default)]
pub struct ScrcpyVideoParser {
    buf: Vec<u8>,
    read_pos: usize,
}

impl ScrcpyVideoParser {
    pub fn push(&mut self, chunk: &[u8]) {
        self.buf.extend_from_slice(chunk);
    }

    pub fn available(&self) -> usize {
        self.buf.len().saturating_sub(self.read_pos)
    }

    pub fn discard(&mut self, count: usize) -> bool {
        if self.available() < count {
            return false;
        }
        self.read_pos += count;
        self.compact_if_needed();
        true
    }

    pub fn peek(&self, count: usize) -> Option<&[u8]> {
        if self.available() < count {
            return None;
        }
        Some(&self.buf[self.read_pos..(self.read_pos + count)])
    }

    pub fn take_frames(&mut self) -> Result<Vec<ScrcpyVideoFrame>, String> {
        let mut frames = Vec::new();
        while self.available() >= SCRCPY_FRAME_HEADER_BYTES {
            let hdr = &self.buf[self.read_pos..(self.read_pos + SCRCPY_FRAME_HEADER_BYTES)];
            let meta = u64::from_be_bytes(hdr[0..8].try_into().unwrap());
            let size = u32::from_be_bytes(hdr[8..12].try_into().unwrap()) as usize;
            if size > SCRCPY_MAX_FRAME_BYTES {
                return Err(format!(
                    "scrcpy video frame size {size} exceeds max {SCRCPY_MAX_FRAME_BYTES}; stream desynced"
                ));
            }
            if self.available() < SCRCPY_FRAME_HEADER_BYTES + size {
                break;
            }
            let payload_start = self.read_pos + SCRCPY_FRAME_HEADER_BYTES;
            let payload_end = payload_start + size;
            let data = self.buf[payload_start..payload_end].to_vec();
            self.read_pos = payload_end;
            frames.push(ScrcpyVideoFrame {
                config: (meta & CONFIG_FLAG) != 0,
                key_frame: (meta & KEY_FRAME_FLAG) != 0,
                pts: meta & PTS_MASK,
                data,
            });
        }
        self.compact_if_needed();
        Ok(frames)
    }

    fn compact_if_needed(&mut self) {
        if self.read_pos == 0 {
            return;
        }
        if self.read_pos >= self.buf.len() {
            self.buf.clear();
            self.read_pos = 0;
        } else if self.read_pos >= 64 * 1024 && self.read_pos * 2 >= self.buf.len() {
            self.buf.drain(0..self.read_pos);
            self.read_pos = 0;
        }
    }
}

fn encode_pressure_u16fp(pressure: f32) -> u16 {
    if !(pressure > 0.0) {
        0
    } else if pressure >= 1.0 {
        0xffff
    } else {
        (pressure * 65536.0).floor() as u16
    }
}

pub fn encode_inject_touch_event(
    action: ScrcpyTouchAction,
    x: i32,
    y: i32,
    screen_width: u16,
    screen_height: u16,
    pressure: Option<f32>,
) -> [u8; 32] {
    let effective_pressure = pressure.unwrap_or(if action == ScrcpyTouchAction::Up {
        0.0
    } else {
        1.0
    });
    let mut buf = [0u8; 32];
    buf[0] = CONTROL_MSG_INJECT_TOUCH_EVENT;
    buf[1] = action as u8;
    buf[2..10].copy_from_slice(&POINTER_ID_GENERIC_FINGER.to_be_bytes());
    buf[10..14].copy_from_slice(&x.to_be_bytes());
    buf[14..18].copy_from_slice(&y.to_be_bytes());
    buf[18..20].copy_from_slice(&screen_width.to_be_bytes());
    buf[20..22].copy_from_slice(&screen_height.to_be_bytes());
    buf[22..24].copy_from_slice(&encode_pressure_u16fp(effective_pressure).to_be_bytes());
    buf[24..28].copy_from_slice(&BUTTON_PRIMARY.to_be_bytes());
    let buttons = if action == ScrcpyTouchAction::Up {
        0u32
    } else {
        BUTTON_PRIMARY
    };
    buf[28..32].copy_from_slice(&buttons.to_be_bytes());
    buf
}

pub fn encode_inject_keycode(
    action: ScrcpyKeyAction,
    keycode: i32,
    repeat: i32,
    meta_state: i32,
) -> [u8; 14] {
    let mut buf = [0u8; 14];
    buf[0] = CONTROL_MSG_INJECT_KEYCODE;
    buf[1] = action as u8;
    buf[2..6].copy_from_slice(&keycode.to_be_bytes());
    buf[6..10].copy_from_slice(&repeat.to_be_bytes());
    buf[10..14].copy_from_slice(&meta_state.to_be_bytes());
    buf
}

/// Splits UTF-8 text on scalar boundaries so each piece fits within `INJECT_TEXT_MAX_BYTES`.
pub fn split_inject_text(text: &str) -> Vec<&str> {
    let mut chunks = Vec::new();
    let mut start = 0usize;
    let mut chunk_bytes = 0usize;
    for (idx, ch) in text.char_indices() {
        let len = ch.len_utf8();
        if chunk_bytes + len > INJECT_TEXT_MAX_BYTES && idx > start {
            chunks.push(&text[start..idx]);
            start = idx;
            chunk_bytes = 0;
        }
        chunk_bytes += len;
    }
    if start < text.len() {
        chunks.push(&text[start..]);
    }
    chunks
}

pub fn encode_inject_text(chunk: &str) -> Result<Vec<u8>, String> {
    let bytes = chunk.as_bytes();
    if bytes.len() > INJECT_TEXT_MAX_BYTES {
        return Err(format!(
            "scrcpy inject-text chunk ({} bytes) exceeds max {INJECT_TEXT_MAX_BYTES}",
            bytes.len()
        ));
    }
    let mut out = Vec::with_capacity(5 + bytes.len());
    out.push(CONTROL_MSG_INJECT_TEXT);
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
    Ok(out)
}

pub fn encode_set_clipboard(text: &str, paste: bool) -> Result<Vec<u8>, String> {
    let bytes = text.as_bytes();
    if bytes.len() > CLIPBOARD_TEXT_MAX_BYTES {
        return Err(format!(
            "Clipboard payload ({} bytes) exceeds scrcpy limit",
            bytes.len()
        ));
    }
    let mut out = Vec::with_capacity(14 + bytes.len());
    out.push(CONTROL_MSG_SET_CLIPBOARD);
    out.extend_from_slice(&0u64.to_be_bytes()); // sequence 0 = no ack required
    out.push(if paste { 1 } else { 0 });
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
    Ok(out)
}

pub fn decode_set_clipboard_text(msg: &[u8]) -> Option<String> {
    if msg.len() < 14 || msg[0] != CONTROL_MSG_SET_CLIPBOARD {
        return None;
    }
    let len = u32::from_be_bytes(msg[10..14].try_into().ok()?) as usize;
    let body = msg.get(14..(14 + len))?;
    String::from_utf8(body.to_vec()).ok()
}

fn encode_uhid_msg(msg_type: u8, id: u16, data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(5 + data.len());
    out.push(msg_type);
    out.extend_from_slice(&id.to_be_bytes());
    out.extend_from_slice(&(data.len() as u16).to_be_bytes());
    out.extend_from_slice(data);
    out
}

pub fn encode_uhid_create_keyboard() -> Vec<u8> {
    encode_uhid_msg(
        CONTROL_MSG_UHID_CREATE,
        UHID_KEYBOARD_ID,
        UHID_KEYBOARD_REPORT_DESCRIPTOR,
    )
}

pub fn encode_uhid_key_press_and_release(usage: u8, shift: bool) -> (Vec<u8>, Vec<u8>) {
    let pressed = [if shift { HID_LEFT_SHIFT_BIT } else { 0 }, 0, usage, 0, 0, 0, 0, 0];
    let released = [0u8; 8];
    (
        encode_uhid_msg(CONTROL_MSG_UHID_INPUT, UHID_KEYBOARD_ID, &pressed),
        encode_uhid_msg(CONTROL_MSG_UHID_INPUT, UHID_KEYBOARD_ID, &released),
    )
}

/// Parses incoming device messages on the scrcpy control socket and suppresses echo loops.
#[derive(Default)]
pub struct DeviceClipboardTracker {
    buf: Vec<u8>,
    recent_outgoing: VecDeque<(String, Instant)>,
    desynced: bool,
}

impl DeviceClipboardTracker {
    pub fn note_outgoing_control(&mut self, msg: &[u8], now: Instant) {
        if let Some(text) = decode_set_clipboard_text(msg) {
            self.remember(text, now);
        }
    }

    pub fn push_device_bytes(&mut self, chunk: &[u8], now: Instant) -> Vec<String> {
        if self.desynced {
            return Vec::new();
        }
        self.buf.extend_from_slice(chunk);
        let mut delivered = Vec::new();
        while !self.buf.is_empty() {
            let msg_type = self.buf[0];
            let msg_len = match msg_type {
                DEVICE_MSG_ACK_CLIPBOARD => DEVICE_MSG_ACK_CLIPBOARD_BYTES,
                DEVICE_MSG_CLIPBOARD => {
                    if self.buf.len() < 5 {
                        break;
                    }
                    let body = u32::from_be_bytes(self.buf[1..5].try_into().unwrap()) as usize;
                    if 5 + body > DEVICE_MSG_MAX_BYTES {
                        self.desynced = true;
                        self.buf.clear();
                        break;
                    }
                    5 + body
                }
                DEVICE_MSG_UHID_OUTPUT => {
                    if self.buf.len() < 5 {
                        break;
                    }
                    let body = u16::from_be_bytes(self.buf[3..5].try_into().unwrap()) as usize;
                    if 5 + body > DEVICE_MSG_MAX_BYTES {
                        self.desynced = true;
                        self.buf.clear();
                        break;
                    }
                    5 + body
                }
                _ => {
                    self.desynced = true;
                    self.buf.clear();
                    break;
                }
            };
            if self.buf.len() < msg_len {
                break;
            }
            let packet: Vec<u8> = self.buf.drain(0..msg_len).collect();
            if packet[0] == DEVICE_MSG_CLIPBOARD {
                if let Ok(text) = String::from_utf8(packet[5..].to_vec()) {
                    if !text.is_empty() && !self.is_recent(&text, now) {
                        self.remember(text.clone(), now);
                        delivered.push(text);
                    }
                }
            }
        }
        delivered
    }

    fn is_recent(&mut self, text: &str, now: Instant) -> bool {
        self.prune(now);
        self.recent_outgoing.iter().any(|(t, _)| t == text)
    }

    fn remember(&mut self, text: String, now: Instant) {
        self.prune(now);
        self.recent_outgoing.retain(|(t, _)| t != &text);
        self.recent_outgoing
            .push_back((text, now + CLIPBOARD_ECHO_WINDOW));
    }

    fn prune(&mut self, now: Instant) {
        while let Some((_, until)) = self.recent_outgoing.front() {
            if *until <= now {
                self.recent_outgoing.pop_front();
            } else {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_meta_and_fragmented_video_frames_with_flags() {
        let meta_bytes = [
            b'h', b'2', b'6', b'4', // codec
            0, 0, 0x04, 0x38, // 1080
            0, 0, 0x09, 0x60, // 2400
        ];
        let meta = parse_video_meta(&meta_bytes).unwrap();
        assert_eq!(meta.codec_id, "h264");
        assert_eq!(meta.width, 1080);
        assert_eq!(meta.height, 2400);

        let mut packet = Vec::new();
        let cfg_pts: u64 = CONFIG_FLAG | 0;
        packet.extend_from_slice(&cfg_pts.to_be_bytes());
        packet.extend_from_slice(&4u32.to_be_bytes());
        packet.extend_from_slice(&[0x00, 0x00, 0x01, 0x67]);

        let idr_pts: u64 = KEY_FRAME_FLAG | 12345;
        packet.extend_from_slice(&idr_pts.to_be_bytes());
        packet.extend_from_slice(&3u32.to_be_bytes());
        packet.extend_from_slice(&[0xaa, 0xbb, 0xcc]);

        let mut parser = ScrcpyVideoParser::default();
        // Feed in tiny fragmented slices to prove partial buffering works.
        parser.push(&packet[..7]);
        assert!(parser.take_frames().unwrap().is_empty());
        parser.push(&packet[7..20]);
        let f1 = parser.take_frames().unwrap();
        assert_eq!(f1.len(), 1);
        assert!(f1[0].config);
        assert!(!f1[0].key_frame);
        assert_eq!(f1[0].data, vec![0x00, 0x00, 0x01, 0x67]);

        parser.push(&packet[20..]);
        let f2 = parser.take_frames().unwrap();
        assert_eq!(f2.len(), 1);
        assert!(!f2[0].config);
        assert!(f2[0].key_frame);
        assert_eq!(f2[0].pts, 12345);
        assert_eq!(f2[0].data, vec![0xaa, 0xbb, 0xcc]);
    }

    #[test]
    fn encodes_touch_keycode_and_utf8_split_text() {
        let touch = encode_inject_touch_event(ScrcpyTouchAction::Down, 540, 1200, 1080, 2400, None);
        assert_eq!(touch.len(), 32);
        assert_eq!(touch[0], CONTROL_MSG_INJECT_TOUCH_EVENT);
        assert_eq!(touch[1], 0);
        assert_eq!(u64::from_be_bytes(touch[2..10].try_into().unwrap()), POINTER_ID_GENERIC_FINGER);
        assert_eq!(i32::from_be_bytes(touch[10..14].try_into().unwrap()), 540);
        assert_eq!(u16::from_be_bytes(touch[18..20].try_into().unwrap()), 1080);
        assert_eq!(u16::from_be_bytes(touch[22..24].try_into().unwrap()), 0xffff);
        assert_eq!(u32::from_be_bytes(touch[28..32].try_into().unwrap()), 1);

        let touch_up = encode_inject_touch_event(ScrcpyTouchAction::Up, 540, 1200, 1080, 2400, None);
        assert_eq!(u16::from_be_bytes(touch_up[22..24].try_into().unwrap()), 0);
        assert_eq!(u32::from_be_bytes(touch_up[28..32].try_into().unwrap()), 0);

        let key = encode_inject_keycode(ScrcpyKeyAction::Down, 4, 0, 0);
        assert_eq!(key.len(), 14);
        assert_eq!(i32::from_be_bytes(key[2..6].try_into().unwrap()), 4);

        // Multi-byte UTF-8 emojis split strictly on char boundaries <= 300 bytes.
        let long_emoji = "🚀".repeat(100); // 400 UTF-8 bytes
        let parts = split_inject_text(&long_emoji);
        assert_eq!(parts.len(), 2);
        assert!(parts.iter().all(|p| p.len() <= INJECT_TEXT_MAX_BYTES));
        assert_eq!(parts.concat(), long_emoji);
    }

    #[test]
    fn suppresses_device_clipboard_echo_within_window() {
        let mut tracker = DeviceClipboardTracker::default();
        let t0 = Instant::now();
        let out_msg = encode_set_clipboard("hello kite", true).unwrap();
        tracker.note_outgoing_control(&out_msg, t0);

        let mut incoming = vec![DEVICE_MSG_CLIPBOARD];
        incoming.extend_from_slice(&(10u32).to_be_bytes());
        incoming.extend_from_slice(b"hello kite");

        // Echo within 2s is suppressed.
        assert!(tracker
            .push_device_bytes(&incoming, t0 + Duration::from_millis(200))
            .is_empty());

        // Copy after window expires is delivered once, then deduplicated again.
        let later = t0 + Duration::from_secs(3);
        assert_eq!(tracker.push_device_bytes(&incoming, later), vec!["hello kite"]);
        assert!(tracker
            .push_device_bytes(&incoming, later + Duration::from_millis(50))
            .is_empty());
    }
}
