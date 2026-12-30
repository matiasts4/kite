//! Screencast streaming, HiDPI viewport metrics, non-blocking input dispatch,
//! and CDP navigation event helpers for Kite's managed Blood Browser sessions.

use std::time::Duration;

use serde_json::{json, Value};

use super::session::{
    call_surface_cdp, capture_blood_frame, current_viewport_metrics, set_blood_viewport_metrics,
    spawn_delayed_blood_meta_sync, start_blood_screencast, sync_blood_page_meta_and_frame,
};

pub const DEFAULT_BLOOD_DPR: f64 = 1.5;
pub const BLOOD_SCREENCAST_QUALITY: u8 = 78;

/// Live logical viewport dimensions & device pixel ratio for one Blood Browser tab.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ViewportMetrics {
    pub width: u32,
    pub height: u32,
    pub dpr: f64,
}

impl Default for ViewportMetrics {
    fn default() -> Self {
        Self {
            width: 1280,
            height: 800,
            dpr: DEFAULT_BLOOD_DPR,
        }
    }
}

/// Clamps host `devicePixelRatio` into Blood Browser's crisp, memory-safe HiDPI range (`1.0..=2.0`).
pub fn clamp_device_scale_factor(raw: f64) -> f64 {
    if !raw.is_finite() || raw <= 0.0 {
        return DEFAULT_BLOOD_DPR;
    }
    (raw.clamp(1.0, 2.0) * 100.0).round() / 100.0
}

/// Builds `Page.startScreencast` parameters sized for crisp HiDPI rendering without oversizing.
pub fn build_screencast_start_params(metrics: ViewportMetrics) -> Value {
    let max_w = ((metrics.width as f64) * metrics.dpr).round().clamp(320.0, 3840.0) as u32;
    let max_h = ((metrics.height as f64) * metrics.dpr).round().clamp(240.0, 2160.0) as u32;
    json!({
        "format": "jpeg",
        "quality": BLOOD_SCREENCAST_QUALITY,
        "maxWidth": max_w,
        "maxHeight": max_h,
        "everyNthFrame": 1
    })
}

/// Formats a pushed `Page.screencastFrame` into Kite's `browser:blood-frame` frontend event.
pub fn build_screencast_frame_event(
    surface_id: &str,
    data_base64: &str,
    metrics: ViewportMetrics,
) -> Value {
    json!({
        "ok": true,
        "surfaceId": surface_id,
        "dataBase64": data_base64,
        "mimeType": "image/jpeg",
        "width": metrics.width,
        "height": metrics.height,
        "deviceScaleFactor": metrics.dpr,
        "streamed": true,
        "engine": "blood",
    })
}

/// Extracts the top-level navigated URL from `Page.frameNavigated` or `Page.navigatedWithinDocument`.
pub fn extract_top_frame_navigated_url(method: &str, params: &Value) -> Option<String> {
    match method {
        "Page.frameNavigated" => {
            let frame = params.get("frame")?;
            let has_parent = frame
                .get("parentId")
                .and_then(Value::as_str)
                .map(str::trim)
                .is_some_and(|s| !s.is_empty());
            if has_parent {
                return None;
            }
            let url = frame.get("url").and_then(Value::as_str)?.trim();
            if url.is_empty() || url == "about:blank" {
                None
            } else {
                Some(url.to_string())
            }
        }
        "Page.navigatedWithinDocument" => {
            let url = params.get("url").and_then(Value::as_str)?.trim();
            if url.is_empty() || url == "about:blank" {
                None
            } else {
                Some(url.to_string())
            }
        }
        _ => None,
    }
}

/// Forwards mouse, wheel, keyboard, text, resize, or refresh input from Kite's viewport to Blood CDP.
/// When `skipCapture` is true (default during live `Page.startScreencast`), returns immediately
/// without blocking on `Runtime.evaluate` or `Page.captureScreenshot`.
pub async fn dispatch_blood_input(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    input: &Value,
) -> Result<Value, String> {
    let kind = input
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    match kind.as_str() {
        "mouse" => {
            let event_type = input
                .get("eventType")
                .and_then(Value::as_str)
                .unwrap_or("mousePressed");
            let x = input.get("x").and_then(Value::as_f64).unwrap_or(0.0);
            let y = input.get("y").and_then(Value::as_f64).unwrap_or(0.0);
            let button = input.get("button").and_then(Value::as_str).unwrap_or("left");
            let click_count = input.get("clickCount").and_then(Value::as_i64).unwrap_or(1);
            let modifiers = input.get("modifiers").and_then(Value::as_i64).unwrap_or(0);
            let mut params = json!({
                "type": event_type,
                "x": x,
                "y": y,
                "button": button,
                "clickCount": click_count,
                "modifiers": modifiers,
            });
            if event_type == "mouseWheel" {
                params["deltaX"] = json!(input.get("deltaX").and_then(Value::as_f64).unwrap_or(0.0));
                params["deltaY"] = json!(input.get("deltaY").and_then(Value::as_f64).unwrap_or(0.0));
            }
            let _ = call_surface_cdp(surface_id, "Input.dispatchMouseEvent", params, 4000).await?;
        }
        "key" => {
            let event_type = input
                .get("eventType")
                .and_then(Value::as_str)
                .unwrap_or("keyDown");
            let key = input.get("key").and_then(Value::as_str).unwrap_or("");
            let code = input.get("code").and_then(Value::as_str).unwrap_or("");
            let text = input.get("text").and_then(Value::as_str).unwrap_or("");
            let modifiers = input.get("modifiers").and_then(Value::as_i64).unwrap_or(0);
            let params = json!({
                "type": event_type,
                "key": key,
                "code": code,
                "text": text,
                "modifiers": modifiers,
            });
            let _ = call_surface_cdp(surface_id, "Input.dispatchKeyEvent", params, 4000).await?;
        }
        "text" => {
            let text = input.get("text").and_then(Value::as_str).unwrap_or("");
            if !text.is_empty() {
                let _ = call_surface_cdp(
                    surface_id,
                    "Input.insertText",
                    json!({ "text": text }),
                    4000,
                )
                .await?;
            }
        }
        "resize" => {
            let width = input.get("width").and_then(Value::as_u64).unwrap_or(1280) as u32;
            let height = input.get("height").and_then(Value::as_u64).unwrap_or(800) as u32;
            let dpr = input.get("deviceScaleFactor").and_then(Value::as_f64);
            set_blood_viewport_metrics(surface_id, width, height, dpr).await?;
            let frame = capture_blood_frame(surface_id, "jpeg", 82).await?;
            return Ok(frame);
        }
        "refresh" => {
            let metrics = current_viewport_metrics(surface_id);
            start_blood_screencast(surface_id, metrics).await;
        }
        other => {
            return Err(format!("Unsupported Blood input kind `{other}`"));
        }
    }

    let may_navigate = (kind == "mouse"
        && input.get("eventType").and_then(Value::as_str) == Some("mouseReleased"))
        || (kind == "key" && input.get("key").and_then(Value::as_str) == Some("Enter"));

    let skip_capture = input
        .get("skipCapture")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if skip_capture {
        if may_navigate {
            spawn_delayed_blood_meta_sync(app, surface_id, 450);
        }
        return Ok(json!({
            "ok": true,
            "surfaceId": surface_id,
            "skipped": true,
            "streamed": true,
            "engine": "blood",
        }));
    }

    if matches!(kind.as_str(), "mouse" | "key" | "text") {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let frame = sync_blood_page_meta_and_frame(app, surface_id).await?;
    if may_navigate {
        spawn_delayed_blood_meta_sync(app, surface_id, 450);
    }
    Ok(frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_device_scale_factor_bounds_and_sanitizes() {
        assert_eq!(clamp_device_scale_factor(1.0), 1.0);
        assert_eq!(clamp_device_scale_factor(1.25), 1.25);
        assert_eq!(clamp_device_scale_factor(1.5), 1.5);
        assert_eq!(clamp_device_scale_factor(3.0), 2.0);
        assert_eq!(clamp_device_scale_factor(0.5), 1.0);
        assert_eq!(clamp_device_scale_factor(f64::NAN), DEFAULT_BLOOD_DPR);
    }

    #[test]
    fn screencast_params_scale_dimensions_by_dpr() {
        let params = build_screencast_start_params(ViewportMetrics {
            width: 1000,
            height: 600,
            dpr: 1.5,
        });
        assert_eq!(params.get("format").and_then(Value::as_str), Some("jpeg"));
        assert_eq!(params.get("maxWidth").and_then(Value::as_u64), Some(1500));
        assert_eq!(params.get("maxHeight").and_then(Value::as_u64), Some(900));
        assert_eq!(params.get("everyNthFrame").and_then(Value::as_u64), Some(1));
    }

    #[test]
    fn extract_top_frame_navigated_url_ignores_subframes() {
        let top = json!({ "frame": { "id": "1", "url": "https://kitecode.dev/" } });
        assert_eq!(
            extract_top_frame_navigated_url("Page.frameNavigated", &top).as_deref(),
            Some("https://kitecode.dev/")
        );

        let child = json!({ "frame": { "id": "2", "parentId": "1", "url": "https://ads.example/" } });
        assert_eq!(extract_top_frame_navigated_url("Page.frameNavigated", &child), None);

        let spa = json!({ "url": "https://kitecode.dev/docs" });
        assert_eq!(
            extract_top_frame_navigated_url("Page.navigatedWithinDocument", &spa).as_deref(),
            Some("https://kitecode.dev/docs")
        );
    }
}
