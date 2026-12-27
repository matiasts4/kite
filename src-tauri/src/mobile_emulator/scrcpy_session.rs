//! Live `scrcpy-server` v2.4 session managing video H.264 stream, GOP ring cache, and control socket.

use super::h264_sps::{parse_h264_sps_picture_size, H264PictureSize};
use super::scrcpy_protocol::{
    encode_inject_keycode, encode_inject_text, encode_inject_touch_event, encode_set_clipboard,
    encode_uhid_create_keyboard, encode_uhid_key_press_and_release, parse_video_meta,
    split_inject_text, DeviceClipboardTracker, ScrcpyKeyAction, ScrcpyTouchAction,
    ScrcpyVideoFrame, ScrcpyVideoMeta, ScrcpyVideoParser, SCRCPY_CODEC_META_BYTES,
    SCRCPY_HANDSHAKE_PREFIX_BYTES,
};
use super::sdk::{run_adb_text, AndroidSdkPaths};
use super::types::{MobilePerformancePreset, SCRCPY_DEVICE_JAR_PATH, SCRCPY_SERVER_VERSION};
use crate::hidden_exec;
use std::collections::VecDeque;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{broadcast, mpsc, oneshot};

const MAX_GOP_CACHE_FRAMES: usize = 120;
const MAX_GOP_CACHE_BYTES: usize = 16 * 1024 * 1024;
const BROADCAST_CAPACITY: usize = 96;
const UHID_PROBE_CMD: &str = "test -r /dev/uhid -a -w /dev/uhid && am get-config";

#[derive(Debug, Clone)]
pub enum StreamBroadcastEvent {
    Meta(ScrcpyVideoMeta),
    Frame(Arc<ScrcpyVideoFrame>),
    Clipboard(String),
    Closed(String),
}

#[derive(Default)]
struct GopCache {
    meta: Option<ScrcpyVideoMeta>,
    latest_config: Option<Arc<ScrcpyVideoFrame>>,
    gop_frames: VecDeque<Arc<ScrcpyVideoFrame>>,
    gop_bytes: usize,
}

impl GopCache {
    fn set_meta(&mut self, meta: ScrcpyVideoMeta) {
        self.meta = Some(meta);
    }

    fn record_frame(&mut self, frame: Arc<ScrcpyVideoFrame>) {
        if frame.config {
            self.latest_config = Some(frame);
            return;
        }
        if frame.key_frame {
            self.gop_frames.clear();
            self.gop_bytes = 0;
        }
        if self.gop_frames.is_empty() && !frame.key_frame {
            return;
        }
        let frame_bytes = frame.data.len();
        self.gop_bytes = self.gop_bytes.saturating_add(frame_bytes);
        self.gop_frames.push_back(frame);
        while self.gop_frames.len() > MAX_GOP_CACHE_FRAMES || self.gop_bytes > MAX_GOP_CACHE_BYTES {
            if let Some(dropped) = self.gop_frames.pop_front() {
                self.gop_bytes = self.gop_bytes.saturating_sub(dropped.data.len());
            } else {
                break;
            }
        }
    }

    fn snapshot(&self) -> (Option<ScrcpyVideoMeta>, Option<Arc<ScrcpyVideoFrame>>, Vec<Arc<ScrcpyVideoFrame>>) {
        (
            self.meta.clone(),
            self.latest_config.clone(),
            self.gop_frames.iter().cloned().collect(),
        )
    }
}

pub struct ScrcpySession {
    pub serial: String,
    pub stream_key: String,
    pub uhid_keyboard: bool,
    pub preset: MobilePerformancePreset,
    sdk: AndroidSdkPaths,
    forward_port: u16,
    video_size: Arc<Mutex<H264PictureSize>>,
    gop_cache: Arc<Mutex<GopCache>>,
    broadcast_tx: broadcast::Sender<StreamBroadcastEvent>,
    control_tx: mpsc::UnboundedSender<Vec<u8>>,
    uhid_created: AtomicBool,
    closed: Arc<AtomicBool>,
    server_child: Mutex<Option<std::process::Child>>,
}

fn generate_scid_hex() -> String {
    let raw = uuid::Uuid::new_v4().as_u128();
    let scid = (raw as u32) & 0x7fff_ffff;
    format!("{scid:08x}")
}

pub fn build_scrcpy_server_args(
    serial: &str,
    scid: &str,
    preset: MobilePerformancePreset,
    clipboard_autosync: bool,
) -> Vec<String> {
    let (max_size, max_fps, bit_rate) = preset.stream_params();
    vec![
        "-s".into(),
        serial.into(),
        "shell".into(),
        format!("CLASSPATH={SCRCPY_DEVICE_JAR_PATH}"),
        "app_process".into(),
        "/".into(),
        "com.genymobile.scrcpy.Server".into(),
        SCRCPY_SERVER_VERSION.into(),
        format!("scid={scid}"),
        "log_level=info".into(),
        "tunnel_forward=true".into(),
        "audio=false".into(),
        "control=true".into(),
        "cleanup=true".into(),
        format!("clipboard_autosync={clipboard_autosync}"),
        "video_codec=h264".into(),
        format!("max_size={max_size}"),
        format!("max_fps={max_fps}"),
        format!("video_bit_rate={bit_rate}"),
    ]
}

impl ScrcpySession {
    pub async fn start(
        sdk: AndroidSdkPaths,
        serial: String,
        local_jar_path: &Path,
        preset: MobilePerformancePreset,
        clipboard_autosync: bool,
    ) -> Result<Arc<Self>, String> {
        let scid = generate_scid_hex();
        let jar_str = local_jar_path.to_string_lossy().to_string();

        // Deploy server JAR and probe UHID hardware keyboard capability in parallel.
        let push_fut = run_adb_text(
            &sdk,
            vec![
                "-s".into(),
                serial.clone(),
                "push".into(),
                jar_str,
                SCRCPY_DEVICE_JAR_PATH.into(),
            ],
            Duration::from_secs(20),
        );
        let uhid_fut = run_adb_text(
            &sdk,
            vec!["-s".into(), serial.clone(), "shell".into(), UHID_PROBE_CMD.into()],
            Duration::from_secs(5),
        );
        let (push_res, uhid_res) = tokio::join!(push_fut, uhid_fut);
        let (push_code, _, push_err) = push_res?;
        if push_code != 0 {
            return Err(format!("Failed pushing scrcpy-server.jar to '{serial}': {}", push_err.trim()));
        }
        let uhid_keyboard = uhid_res
            .map(|(_, stdout, _)| stdout.contains("-qwerty-"))
            .unwrap_or(false);

        // Request an ephemeral loopback port from adb forward.
        let (fwd_code, fwd_out, fwd_err) = run_adb_text(
            &sdk,
            vec![
                "-s".into(),
                serial.clone(),
                "forward".into(),
                "tcp:0".into(),
                format!("localabstract:scrcpy_{scid}"),
            ],
            Duration::from_secs(10),
        )
        .await?;
        if fwd_code != 0 {
            return Err(format!(
                "Failed forwarding scrcpy socket on '{serial}': {}",
                fwd_err.trim()
            ));
        }
        let forward_port: u16 = fwd_out
            .trim()
            .parse::<u16>()
            .map_err(|_| format!("adb forward returned unexpected port '{}'", fwd_out.trim()))?;

        // Launch scrcpy-server hidden (zero Windows console window).
        let server_args = build_scrcpy_server_args(&serial, &scid, preset, clipboard_autosync);
        let mut cmd = hidden_exec::hidden_command(&sdk.adb);
        cmd.args(&server_args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let child = cmd.spawn().map_err(|e| {
            let _ = hidden_exec::run(
                &sdk.adb,
                &["-s", &serial, "forward", "--remove", &format!("tcp:{forward_port}")],
                Duration::from_secs(4),
            );
            format!("Failed launching scrcpy-server on '{serial}': {e}")
        })?;

        let (broadcast_tx, _) = broadcast::channel(BROADCAST_CAPACITY);
        let (control_tx, control_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let video_size = Arc::new(Mutex::new(H264PictureSize {
            width: 0,
            height: 0,
        }));
        let gop_cache = Arc::new(Mutex::new(GopCache::default()));
        let closed = Arc::new(AtomicBool::new(false));
        let stream_key = uuid::Uuid::new_v4().to_string();

        let session = Arc::new(Self {
            serial: serial.clone(),
            stream_key,
            uhid_keyboard,
            preset,
            sdk: sdk.clone(),
            forward_port,
            video_size: video_size.clone(),
            gop_cache: gop_cache.clone(),
            broadcast_tx: broadcast_tx.clone(),
            control_tx,
            uhid_created: AtomicBool::new(false),
            closed: closed.clone(),
            server_child: Mutex::new(Some(child)),
        });

        let (ready_tx, ready_rx) = oneshot::channel::<Result<ScrcpyVideoMeta, String>>();
        let session_bg = session.clone();
        tokio::spawn(async move {
            session_bg.run_socket_loops(control_rx, ready_tx).await;
        });

        match tokio::time::timeout(Duration::from_secs(15), ready_rx).await {
            Ok(Ok(Ok(_meta))) => Ok(session),
            Ok(Ok(Err(err))) => {
                session.close();
                Err(err)
            }
            Ok(Err(_)) => {
                session.close();
                Err("scrcpy video stream task terminated during startup.".to_string())
            }
            Err(_) => {
                session.close();
                Err(format!(
                    "Timed out waiting for scrcpy video stream handshake on '{serial}'."
                ))
            }
        }
    }

    async fn run_socket_loops(
        self: Arc<Self>,
        control_rx: mpsc::UnboundedReceiver<Vec<u8>>,
        ready_tx: oneshot::Sender<Result<ScrcpyVideoMeta, String>>,
    ) {
        let mut ready_tx = Some(ready_tx);
        let connected = self.connect_video_socket_with_retry().await;
        let (mut video_sock, first_chunk) = match connected {
            Ok(pair) => pair,
            Err(err) => {
                if let Some(tx) = ready_tx.take() {
                    let _ = tx.send(Err(err.clone()));
                }
                self.mark_closed(&err);
                return;
            }
        };

        // Once dummy byte arrived on video socket, open control socket with TCP_NODELAY.
        let control_session = self.clone();
        tokio::spawn(async move {
            control_session.run_control_socket(control_rx).await;
        });

        let mut parser = ScrcpyVideoParser::default();
        parser.push(&first_chunk);
        let mut header_stripped = false;
        let mut meta_seen = false;
        let mut read_buf = vec![0u8; 64 * 1024];

        loop {
            if !header_stripped && parser.available() >= SCRCPY_HANDSHAKE_PREFIX_BYTES {
                parser.discard(SCRCPY_HANDSHAKE_PREFIX_BYTES);
                header_stripped = true;
            }
            if header_stripped && !meta_seen && parser.available() >= SCRCPY_CODEC_META_BYTES {
                if let Some(meta_bytes) = parser.peek(SCRCPY_CODEC_META_BYTES) {
                    if let Some(meta) = parse_video_meta(meta_bytes) {
                        parser.discard(SCRCPY_CODEC_META_BYTES);
                        meta_seen = true;
                        if let Ok(mut sz) = self.video_size.lock() {
                            *sz = H264PictureSize {
                                width: meta.width,
                                height: meta.height,
                            };
                        }
                        if let Ok(mut cache) = self.gop_cache.lock() {
                            cache.set_meta(meta.clone());
                        }
                        let _ = self.broadcast_tx.send(StreamBroadcastEvent::Meta(meta.clone()));
                        if let Some(tx) = ready_tx.take() {
                            let _ = tx.send(Ok(meta));
                        }
                    }
                }
            }
            if meta_seen {
                match parser.take_frames() {
                    Ok(frames) => {
                        for frame in frames {
                            if frame.config {
                                if let Some(sps_size) = parse_h264_sps_picture_size(&frame.data) {
                                    let changed = {
                                        if let Ok(mut sz) = self.video_size.lock() {
                                            if sz.width != sps_size.width || sz.height != sps_size.height {
                                                *sz = sps_size;
                                                true
                                            } else {
                                                false
                                            }
                                        } else {
                                            false
                                        }
                                    };
                                    if changed {
                                        let next_meta = ScrcpyVideoMeta {
                                            codec_id: "h264".to_string(),
                                            width: sps_size.width,
                                            height: sps_size.height,
                                        };
                                        if let Ok(mut cache) = self.gop_cache.lock() {
                                            cache.set_meta(next_meta.clone());
                                        }
                                        let _ = self
                                            .broadcast_tx
                                            .send(StreamBroadcastEvent::Meta(next_meta));
                                    }
                                }
                            }
                            let arc_frame = Arc::new(frame);
                            if let Ok(mut cache) = self.gop_cache.lock() {
                                cache.record_frame(arc_frame.clone());
                            }
                            let _ = self
                                .broadcast_tx
                                .send(StreamBroadcastEvent::Frame(arc_frame));
                        }
                    }
                    Err(err) => {
                        if let Some(tx) = ready_tx.take() {
                            let _ = tx.send(Err(err.clone()));
                        }
                        self.mark_closed(&err);
                        return;
                    }
                }
            }

            if self.closed.load(Ordering::Relaxed) {
                return;
            }

            match video_sock.read(&mut read_buf).await {
                Ok(0) => {
                    let msg = "scrcpy video stream ended.".to_string();
                    if let Some(tx) = ready_tx.take() {
                        let _ = tx.send(Err(msg.clone()));
                    }
                    self.mark_closed(&msg);
                    return;
                }
                Ok(n) => parser.push(&read_buf[..n]),
                Err(err) => {
                    let msg = format!("scrcpy video socket error: {err}");
                    if let Some(tx) = ready_tx.take() {
                        let _ = tx.send(Err(msg.clone()));
                    }
                    self.mark_closed(&msg);
                    return;
                }
            }
        }
    }

    async fn connect_video_socket_with_retry(&self) -> Result<(TcpStream, Vec<u8>), String> {
        let addr = format!("127.0.0.1:{}", self.forward_port);
        let mut probe = [0u8; 4096];
        for _attempt in 0..100 {
            if self.closed.load(Ordering::Relaxed) {
                return Err("scrcpy session closed while connecting.".to_string());
            }
            if let Ok(mut sock) = TcpStream::connect(&addr).await {
                let _ = sock.set_nodelay(true);
                match tokio::time::timeout(Duration::from_millis(1500), sock.read(&mut probe)).await
                {
                    Ok(Ok(n)) if n > 0 => {
                        return Ok((sock, probe[..n].to_vec()));
                    }
                    _ => {}
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Err(format!(
            "scrcpy video socket on 127.0.0.1:{} never delivered readiness header.",
            self.forward_port
        ))
    }

    async fn run_control_socket(
        self: Arc<Self>,
        mut control_rx: mpsc::UnboundedReceiver<Vec<u8>>,
    ) {
        let addr = format!("127.0.0.1:{}", self.forward_port);
        let Ok(sock) = TcpStream::connect(&addr).await else {
            return;
        };
        let _ = sock.set_nodelay(true);
        let (mut reader, mut writer) = sock.into_split();
        let clipboard = Arc::new(Mutex::new(DeviceClipboardTracker::default()));

        let clip_reader = clipboard.clone();
        let bcast = self.broadcast_tx.clone();
        let closed_reader = self.closed.clone();
        tokio::spawn(async move {
            let mut buf = [0u8; 8192];
            while !closed_reader.load(Ordering::Relaxed) {
                match reader.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let texts = clip_reader
                            .lock()
                            .map(|mut t| t.push_device_bytes(&buf[..n], Instant::now()))
                            .unwrap_or_default();
                        for text in texts {
                            let _ = bcast.send(StreamBroadcastEvent::Clipboard(text));
                        }
                    }
                }
            }
        });

        while let Some(msg) = control_rx.recv().await {
            if self.closed.load(Ordering::Relaxed) {
                break;
            }
            if let Ok(mut tracker) = clipboard.lock() {
                tracker.note_outgoing_control(&msg, Instant::now());
            }
            if writer.write_all(&msg).await.is_err() {
                break;
            }
        }
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Relaxed)
    }

    pub fn current_video_size(&self) -> H264PictureSize {
        self.video_size
            .lock()
            .map(|g| *g)
            .unwrap_or(H264PictureSize {
                width: 0,
                height: 0,
            })
    }

    pub fn subscribe(
        &self,
    ) -> (
        Option<ScrcpyVideoMeta>,
        Option<Arc<ScrcpyVideoFrame>>,
        Vec<Arc<ScrcpyVideoFrame>>,
        broadcast::Receiver<StreamBroadcastEvent>,
    ) {
        let rx = self.broadcast_tx.subscribe();
        let (meta, cfg, frames) = self
            .gop_cache
            .lock()
            .map(|c| c.snapshot())
            .unwrap_or((None, None, Vec::new()));
        (meta, cfg, frames, rx)
    }

    pub fn send_control(&self, msg: Vec<u8>) -> bool {
        if self.is_closed() {
            return false;
        }
        self.control_tx.send(msg).is_ok()
    }

    pub fn send_touch_normalized(&self, action: ScrcpyTouchAction, norm_x: f64, norm_y: f64) -> bool {
        let size = self.current_video_size();
        if size.width == 0 || size.height == 0 {
            return false;
        }
        let clamped_x = norm_x.clamp(0.0, 1.0);
        let clamped_y = norm_y.clamp(0.0, 1.0);
        let px = ((clamped_x * f64::from(size.width.saturating_sub(1))).round() as i32)
            .clamp(0, size.width.saturating_sub(1) as i32);
        let py = ((clamped_y * f64::from(size.height.saturating_sub(1))).round() as i32)
            .clamp(0, size.height.saturating_sub(1) as i32);
        let msg = encode_inject_touch_event(
            action,
            px,
            py,
            size.width.min(u32::from(u16::MAX)) as u16,
            size.height.min(u32::from(u16::MAX)) as u16,
            None,
        );
        self.send_control(msg.to_vec())
    }

    pub fn send_touch_pixels(&self, action: ScrcpyTouchAction, px: i32, py: i32) -> bool {
        let size = self.current_video_size();
        if size.width == 0 || size.height == 0 {
            return false;
        }
        let x = px.clamp(0, size.width.saturating_sub(1) as i32);
        let y = py.clamp(0, size.height.saturating_sub(1) as i32);
        let msg = encode_inject_touch_event(
            action,
            x,
            y,
            size.width.min(u32::from(u16::MAX)) as u16,
            size.height.min(u32::from(u16::MAX)) as u16,
            None,
        );
        self.send_control(msg.to_vec())
    }

    pub fn send_keycode(&self, action: ScrcpyKeyAction, keycode: i32, meta_state: i32) -> bool {
        self.send_control(encode_inject_keycode(action, keycode, 0, meta_state).to_vec())
    }

    pub fn tap_keycode(&self, keycode: i32, meta_state: i32) -> bool {
        self.send_keycode(ScrcpyKeyAction::Down, keycode, meta_state)
            && self.send_keycode(ScrcpyKeyAction::Up, keycode, meta_state)
    }

    pub fn send_text(&self, text: &str, force_paste: bool) -> bool {
        if text.is_empty() {
            return true;
        }
        let is_plain_ascii_line = !force_paste
            && text
                .bytes()
                .all(|b| (0x20..=0x7e).contains(&b));
        if is_plain_ascii_line {
            for chunk in split_inject_text(text) {
                let Ok(msg) = encode_inject_text(chunk) else {
                    return false;
                };
                if !self.send_control(msg) {
                    return false;
                }
            }
            true
        } else {
            let Ok(msg) = encode_set_clipboard(text, true) else {
                return false;
            };
            self.send_control(msg)
        }
    }

    pub fn send_uhid_key(&self, usage: u8, shift: bool) -> bool {
        if !self.uhid_keyboard {
            return false;
        }
        if !self.uhid_created.swap(true, Ordering::SeqCst) {
            if !self.send_control(encode_uhid_create_keyboard()) {
                self.uhid_created.store(false, Ordering::SeqCst);
                return false;
            }
        }
        let (down, up) = encode_uhid_key_press_and_release(usage, shift);
        self.send_control(down) && self.send_control(up)
    }

    fn mark_closed(&self, reason: &str) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        let _ = self
            .broadcast_tx
            .send(StreamBroadcastEvent::Closed(reason.to_string()));
        self.cleanup_resources();
    }

    pub fn close(&self) {
        self.mark_closed("session closed");
    }

    fn cleanup_resources(&self) {
        if let Ok(mut guard) = self.server_child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        let adb = self.sdk.adb.clone();
        let serial = self.serial.clone();
        let port = self.forward_port;
        std::thread::spawn(move || {
            let _ = hidden_exec::run(
                &adb,
                &["-s", &serial, "forward", "--remove", &format!("tcp:{port}")],
                Duration::from_secs(4),
            );
        });
    }
}

impl Drop for ScrcpySession {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gop_cache_keeps_latest_config_and_resets_on_keyframe() {
        let mut cache = GopCache::default();
        cache.set_meta(ScrcpyVideoMeta {
            codec_id: "h264".into(),
            width: 576,
            height: 1280,
        });
        // Delta before first keyframe is ignored.
        cache.record_frame(Arc::new(ScrcpyVideoFrame {
            config: false,
            key_frame: false,
            pts: 1,
            data: vec![1, 2],
        }));
        assert!(cache.snapshot().2.is_empty());

        cache.record_frame(Arc::new(ScrcpyVideoFrame {
            config: true,
            key_frame: false,
            pts: 0,
            data: vec![0, 0, 1, 0x67],
        }));
        cache.record_frame(Arc::new(ScrcpyVideoFrame {
            config: false,
            key_frame: true,
            pts: 10,
            data: vec![9; 10],
        }));
        cache.record_frame(Arc::new(ScrcpyVideoFrame {
            config: false,
            key_frame: false,
            pts: 20,
            data: vec![8; 5],
        }));
        let (meta, cfg, frames) = cache.snapshot();
        assert_eq!(meta.unwrap().width, 576);
        assert_eq!(cfg.unwrap().data, vec![0, 0, 1, 0x67]);
        assert_eq!(frames.len(), 2);

        // Next keyframe replaces previous GOP cleanly.
        cache.record_frame(Arc::new(ScrcpyVideoFrame {
            config: false,
            key_frame: true,
            pts: 30,
            data: vec![7; 4],
        }));
        assert_eq!(cache.snapshot().2.len(), 1);
        assert_eq!(cache.snapshot().2[0].pts, 30);
    }

    #[test]
    fn builds_scrcpy_server_args_for_preset() {
        let args = build_scrcpy_server_args(
            "emulator-5554",
            "0123abcd",
            MobilePerformancePreset::Balanced,
            true,
        );
        assert!(args.contains(&"scid=0123abcd".to_string()));
        assert!(args.contains(&"video_codec=h264".to_string()));
        assert!(args.contains(&"max_size=1280".to_string()));
        assert!(args.contains(&"max_fps=60".to_string()));
        assert!(args.contains(&"clipboard_autosync=true".to_string()));
    }
}
