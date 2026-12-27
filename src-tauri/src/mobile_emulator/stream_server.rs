//! Authenticated loopback binary WebSocket server streaming H.264 frames and control input.
//!
//! Binary server -> client frames:
//! - `0x01` + `u32 width BE` + `u32 height BE` + UTF-8 `codecId` (video metadata)
//! - `0x02` + `u8 flags (bit0=config, bit1=keyFrame)` + `u64 pts BE` + raw Annex-B H.264 bytes
//! - `0x03` + UTF-8 JSON (status, clipboard, error)
//!
//! Binary client -> server frames (TCP_NODELAY):
//! - `0x10` + `u8 action (0=down,1=up,2=move)` + `f32 norm_x BE` + `f32 norm_y BE` (touch)
//! - `0x11` + `u8 action (0=down,1=up)` + `i32 keycode BE` + `i32 metaState BE` (keycode)
//! - `0x12` + `u8 shift (0/1)` + `u8 hidUsage` (UHID keyboard)
//! - `0x13` + `u8 forcePaste (0/1)` + UTF-8 text (type / paste)

use super::scrcpy_protocol::{ScrcpyKeyAction, ScrcpyTouchAction, ScrcpyVideoFrame, ScrcpyVideoMeta};
use super::scrcpy_session::{ScrcpySession, StreamBroadcastEvent};
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast::error::RecvError;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Message;

pub const WS_SERVER_MSG_META: u8 = 0x01;
pub const WS_SERVER_MSG_FRAME: u8 = 0x02;
pub const WS_SERVER_MSG_JSON: u8 = 0x03;

pub const WS_CLIENT_MSG_TOUCH: u8 = 0x10;
pub const WS_CLIENT_MSG_KEYCODE: u8 = 0x11;
pub const WS_CLIENT_MSG_UHID_KEY: u8 = 0x12;
pub const WS_CLIENT_MSG_TEXT: u8 = 0x13;

pub fn encode_ws_meta_packet(meta: &ScrcpyVideoMeta) -> Vec<u8> {
    let codec = meta.codec_id.as_bytes();
    let mut out = Vec::with_capacity(9 + codec.len());
    out.push(WS_SERVER_MSG_META);
    out.extend_from_slice(&meta.width.to_be_bytes());
    out.extend_from_slice(&meta.height.to_be_bytes());
    out.extend_from_slice(codec);
    out
}

pub fn encode_ws_frame_packet(frame: &ScrcpyVideoFrame) -> Vec<u8> {
    let mut flags = 0u8;
    if frame.config {
        flags |= 0x01;
    }
    if frame.key_frame {
        flags |= 0x02;
    }
    let mut out = Vec::with_capacity(10 + frame.data.len());
    out.push(WS_SERVER_MSG_FRAME);
    out.push(flags);
    out.extend_from_slice(&frame.pts.to_be_bytes());
    out.extend_from_slice(&frame.data);
    out
}

pub fn encode_ws_json_packet(payload: &serde_json::Value) -> Vec<u8> {
    let serialized = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
    let mut out = Vec::with_capacity(1 + serialized.len());
    out.push(WS_SERVER_MSG_JSON);
    out.extend_from_slice(&serialized);
    out
}

#[derive(Debug, Clone, PartialEq)]
pub enum DecodedClientControl {
    Touch {
        action: ScrcpyTouchAction,
        norm_x: f64,
        norm_y: f64,
    },
    Keycode {
        action: ScrcpyKeyAction,
        keycode: i32,
        meta_state: i32,
    },
    UhidKey {
        shift: bool,
        usage: u8,
    },
    Text {
        force_paste: bool,
        text: String,
    },
}

pub fn decode_ws_client_control(data: &[u8]) -> Option<DecodedClientControl> {
    let &kind = data.first()?;
    match kind {
        WS_CLIENT_MSG_TOUCH if data.len() >= 10 => {
            let action = match data[1] {
                0 => ScrcpyTouchAction::Down,
                1 => ScrcpyTouchAction::Up,
                2 => ScrcpyTouchAction::Move,
                _ => return None,
            };
            let norm_x = f32::from_be_bytes(data[2..6].try_into().ok()?);
            let norm_y = f32::from_be_bytes(data[6..10].try_into().ok()?);
            if !norm_x.is_finite() || !norm_y.is_finite() {
                return None;
            }
            Some(DecodedClientControl::Touch {
                action,
                norm_x: f64::from(norm_x),
                norm_y: f64::from(norm_y),
            })
        }
        WS_CLIENT_MSG_KEYCODE if data.len() >= 10 => {
            let action = match data[1] {
                0 => ScrcpyKeyAction::Down,
                1 => ScrcpyKeyAction::Up,
                _ => return None,
            };
            let keycode = i32::from_be_bytes(data[2..6].try_into().ok()?);
            let meta_state = i32::from_be_bytes(data[6..10].try_into().ok()?);
            Some(DecodedClientControl::Keycode {
                action,
                keycode,
                meta_state,
            })
        }
        WS_CLIENT_MSG_UHID_KEY if data.len() >= 3 => Some(DecodedClientControl::UhidKey {
            shift: data[1] != 0,
            usage: data[2],
        }),
        WS_CLIENT_MSG_TEXT if data.len() >= 2 => {
            let force_paste = data[1] != 0;
            let text = String::from_utf8(data[2..].to_vec()).ok()?;
            Some(DecodedClientControl::Text { force_paste, text })
        }
        _ => None,
    }
}

pub fn parse_ws_query_params(query: Option<&str>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(q) = query else {
        return map;
    };
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(percent_decode(k), percent_decode(v));
        }
    }
    map
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        if bytes[i] == b'+' {
            out.push(b' ');
        } else {
            out.push(bytes[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_encode_param(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub struct MobileStreamServer {
    port: u16,
    token: String,
    sessions: Arc<Mutex<HashMap<String, Arc<ScrcpySession>>>>,
}

impl MobileStreamServer {
    pub async fn start(
        sessions: Arc<Mutex<HashMap<String, Arc<ScrcpySession>>>>,
    ) -> Result<Arc<Self>, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Failed binding mobile stream WebSocket server: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed reading mobile stream server port: {e}"))?
            .port();
        // 256-bit random per-process authentication token.
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );

        let server = Arc::new(Self {
            port,
            token,
            sessions,
        });

        let server_bg = server.clone();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _peer)) = listener.accept().await else {
                    break;
                };
                let _ = stream.set_nodelay(true);
                let srv = server_bg.clone();
                tokio::spawn(async move {
                    srv.handle_connection(stream).await;
                });
            }
        });

        Ok(server)
    }

    pub fn build_ws_url(&self, serial: &str) -> String {
        format!(
            "ws://127.0.0.1:{}/?token={}&serial={}",
            self.port,
            self.token,
            percent_encode_param(serial)
        )
    }

    async fn handle_connection(self: Arc<Self>, stream: TcpStream) {
        let expected_token = self.token.clone();
        let selected_serial: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let serial_capture = selected_serial.clone();

        let ws_stream = match tokio_tungstenite::accept_hdr_async(
            stream,
            move |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
                let params = parse_ws_query_params(req.uri().query());
                let token_ok = params
                    .get("token")
                    .is_some_and(|provided| constant_time_eq(provided.as_bytes(), expected_token.as_bytes()));
                let serial = params.get("serial").cloned().filter(|s| !s.trim().is_empty());
                if !token_ok || serial.is_none() {
                    let mut err = ErrorResponse::new(Some("Unauthorized mobile stream token".into()));
                    *err.status_mut() = StatusCode::UNAUTHORIZED;
                    return Err(err);
                }
                if let Ok(mut guard) = serial_capture.lock() {
                    *guard = serial;
                }
                Ok(resp)
            },
        )
        .await
        {
            Ok(ws) => ws,
            Err(_) => return,
        };

        let Some(serial) = selected_serial.lock().ok().and_then(|mut g| g.take()) else {
            return;
        };
        let session = self
            .sessions
            .lock()
            .ok()
            .and_then(|map| map.get(&serial).cloned());

        let (mut ws_sink, mut ws_source) = ws_stream.split();
        let Some(session) = session else {
            let _ = ws_sink
                .send(Message::Binary(
                    encode_ws_json_packet(&json!({
                        "type": "closed",
                        "reason": format!("No active mobile stream for '{serial}'.")
                    }))
                    .into(),
                ))
                .await;
            let _ = ws_sink.close().await;
            return;
        };

        // Subscribe and immediately replay meta + latest SPS/PPS + cached GOP so tab/split
        // remounts display a crisp live picture in milliseconds without restarting scrcpy.
        let (meta, config, gop_frames, mut rx) = session.subscribe();
        if let Some(m) = meta {
            if ws_sink
                .send(Message::Binary(encode_ws_meta_packet(&m).into()))
                .await
                .is_err()
            {
                return;
            }
        }
        if let Some(cfg) = config {
            if ws_sink
                .send(Message::Binary(encode_ws_frame_packet(&cfg).into()))
                .await
                .is_err()
            {
                return;
            }
        }
        for frame in gop_frames {
            if ws_sink
                .send(Message::Binary(encode_ws_frame_packet(&frame).into()))
                .await
                .is_err()
            {
                return;
            }
        }

        // Spawn reader task for ultra-low-latency binary touch/keyboard/text control.
        let control_session = session.clone();
        let control_task = tokio::spawn(async move {
            while let Some(Ok(msg)) = ws_source.next().await {
                match msg {
                    Message::Binary(bytes) => {
                        if let Some(ctrl) = decode_ws_client_control(&bytes) {
                            dispatch_client_control(&control_session, ctrl);
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        });

        let mut waiting_for_keyframe = false;
        loop {
            match rx.recv().await {
                Ok(StreamBroadcastEvent::Meta(m)) => {
                    if ws_sink
                        .send(Message::Binary(encode_ws_meta_packet(&m).into()))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                Ok(StreamBroadcastEvent::Frame(frame)) => {
                    if waiting_for_keyframe {
                        if frame.config {
                            // Always forward updated SPS/PPS config.
                        } else if frame.key_frame {
                            waiting_for_keyframe = false;
                        } else {
                            // Drop stale deltas after lag so playback snaps immediately to real-time.
                            continue;
                        }
                    }
                    if ws_sink
                        .send(Message::Binary(encode_ws_frame_packet(&frame).into()))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                Ok(StreamBroadcastEvent::Clipboard(text)) => {
                    let pkt = encode_ws_json_packet(&json!({
                        "type": "clipboard",
                        "text": text
                    }));
                    if ws_sink.send(Message::Binary(pkt.into())).await.is_err() {
                        break;
                    }
                }
                Ok(StreamBroadcastEvent::Closed(reason)) => {
                    let pkt = encode_ws_json_packet(&json!({
                        "type": "closed",
                        "reason": reason
                    }));
                    let _ = ws_sink.send(Message::Binary(pkt.into())).await;
                    break;
                }
                Err(RecvError::Lagged(_)) => {
                    // Slow consumer fell behind broadcast ring: skip to next keyframe cleanly.
                    waiting_for_keyframe = true;
                }
                Err(RecvError::Closed) => break,
            }
        }

        control_task.abort();
        let _ = ws_sink.close().await;
    }
}

fn dispatch_client_control(session: &ScrcpySession, ctrl: DecodedClientControl) {
    match ctrl {
        DecodedClientControl::Touch {
            action,
            norm_x,
            norm_y,
        } => {
            session.send_touch_normalized(action, norm_x, norm_y);
        }
        DecodedClientControl::Keycode {
            action,
            keycode,
            meta_state,
        } => {
            session.send_keycode(action, keycode, meta_state);
        }
        DecodedClientControl::UhidKey { shift, usage } => {
            session.send_uhid_key(usage, shift);
        }
        DecodedClientControl::Text { force_paste, text } => {
            session.send_text(&text, force_paste);
        }
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_meta_and_frame_packets_and_decodes_client_control() {
        let meta_pkt = encode_ws_meta_packet(&ScrcpyVideoMeta {
            codec_id: "h264".into(),
            width: 720,
            height: 1600,
        });
        assert_eq!(meta_pkt[0], WS_SERVER_MSG_META);
        assert_eq!(u32::from_be_bytes(meta_pkt[1..5].try_into().unwrap()), 720);
        assert_eq!(u32::from_be_bytes(meta_pkt[5..9].try_into().unwrap()), 1600);
        assert_eq!(&meta_pkt[9..], b"h264");

        let frame_pkt = encode_ws_frame_packet(&ScrcpyVideoFrame {
            config: false,
            key_frame: true,
            pts: 987654,
            data: vec![1, 2, 3],
        });
        assert_eq!(frame_pkt[0], WS_SERVER_MSG_FRAME);
        assert_eq!(frame_pkt[1], 0x02);
        assert_eq!(u64::from_be_bytes(frame_pkt[2..10].try_into().unwrap()), 987654);
        assert_eq!(&frame_pkt[10..], &[1, 2, 3]);

        // Touch packet roundtrip
        let mut touch_in = vec![WS_CLIENT_MSG_TOUCH, 2];
        touch_in.extend_from_slice(&0.5f32.to_be_bytes());
        touch_in.extend_from_slice(&0.25f32.to_be_bytes());
        assert_eq!(
            decode_ws_client_control(&touch_in),
            Some(DecodedClientControl::Touch {
                action: ScrcpyTouchAction::Move,
                norm_x: 0.5,
                norm_y: 0.25
            })
        );

        // Text packet roundtrip
        let mut text_in = vec![WS_CLIENT_MSG_TEXT, 1];
        text_in.extend_from_slice("hola 🚀".as_bytes());
        assert_eq!(
            decode_ws_client_control(&text_in),
            Some(DecodedClientControl::Text {
                force_paste: true,
                text: "hola 🚀".into()
            })
        );
    }

    #[test]
    fn parses_ws_query_params_and_constant_time_token_check() {
        let params = parse_ws_query_params(Some("token=abc123&serial=emulator-5554%3A1"));
        assert_eq!(params.get("token").map(String::as_str), Some("abc123"));
        assert_eq!(params.get("serial").map(String::as_str), Some("emulator-5554:1"));
        assert!(constant_time_eq(b"secret", b"secret"));
        assert!(!constant_time_eq(b"secret", b"secreu"));
        assert!(!constant_time_eq(b"secret", b"short"));
    }
}
