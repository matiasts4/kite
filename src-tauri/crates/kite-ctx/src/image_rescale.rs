use std::collections::{HashMap, VecDeque};
use std::io::Cursor;
use std::sync::{Mutex, OnceLock};

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::ccr_store::CcrStore;
use crate::tokens::sha256_hex;

pub const DEFAULT_IMAGE_MAX_DIM: u32 = 1280;
pub const RESCALE_TRIGGER_BYTES: usize = 100 * 1024;
pub const KEEP_RATIO: f64 = 0.80;
pub const READ_ORIGINAL_IMAGE_TOOL: &str = "read_original_image";

const MAX_CACHE_ENTRIES: usize = 512;
const MAX_CACHE_BYTES: usize = 64 * 1024 * 1024;

/// Decoded image dimensions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageDims {
    pub width: u32,
    pub height: u32,
}

/// Result of deterministic egress image rescaling.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RescaledImage {
    pub base64: String,
    pub width: u32,
    pub height: u32,
    pub orig_width: u32,
    pub orig_height: u32,
    pub orig_bytes: usize,
    pub new_bytes: usize,
    pub mime: String,
    pub ccr_hash: Option<String>,
    pub note: String,
    pub cache_hit: bool,
}

struct BoundedRescaleCache {
    order: VecDeque<String>,
    map: HashMap<String, (RescaledImage, usize)>,
    total_bytes: usize,
}

impl BoundedRescaleCache {
    fn new() -> Self {
        Self {
            order: VecDeque::new(),
            map: HashMap::new(),
            total_bytes: 0,
        }
    }

    fn get(&mut self, key: &str) -> Option<RescaledImage> {
        let entry = self.map.get(key)?.0.clone();
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            self.order.remove(pos);
        }
        self.order.push_back(key.to_string());
        Some(entry)
    }

    fn insert(&mut self, key: String, value: RescaledImage) {
        let weight = value.base64.len() + value.note.len() + 128;
        if weight > MAX_CACHE_BYTES {
            return;
        }
        if let Some((_, prev_weight)) = self.map.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev_weight);
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
            }
        }
        self.order.push_back(key.clone());
        self.total_bytes = self.total_bytes.saturating_add(weight);
        self.map.insert(key, (value, weight));

        while self.map.len() > MAX_CACHE_ENTRIES || self.total_bytes > MAX_CACHE_BYTES {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some((_, evicted_weight)) = self.map.remove(&oldest) {
                self.total_bytes = self.total_bytes.saturating_sub(evicted_weight);
            }
        }
    }

    fn clear(&mut self) {
        self.order.clear();
        self.map.clear();
        self.total_bytes = 0;
    }
}

fn rescale_cache() -> &'static Mutex<BoundedRescaleCache> {
    static CACHE: OnceLock<Mutex<BoundedRescaleCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(BoundedRescaleCache::new()))
}

/// Clear the process-wide image rescale LRU cache (primarily for isolated tests).
pub fn clear_rescale_cache() {
    if let Ok(mut guard) = rescale_cache().lock() {
        guard.clear();
    }
}

/// Parse image dimensions from PNG, BMP, or JPEG headers with strict bounds checks.
pub fn decode_image_dims(bytes: &[u8]) -> Option<ImageDims> {
    // PNG: 8-byte signature + IHDR chunk
    if bytes.len() >= 24
        && &bytes[0..8] == b"\x89PNG\r\n\x1a\n"
        && &bytes[12..16] == b"IHDR"
    {
        let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if width > 0 && height > 0 {
            return Some(ImageDims { width, height });
        }
        return None;
    }

    // BMP: "BM" + DIB header
    if bytes.len() >= 26 && &bytes[0..2] == b"BM" {
        let dib_size = u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]);
        if dib_size == 12 {
            let width = u16::from_le_bytes([bytes[18], bytes[19]]) as u32;
            let height = u16::from_le_bytes([bytes[20], bytes[21]]) as u32;
            if width > 0 && height > 0 {
                return Some(ImageDims { width, height });
            }
        } else if dib_size >= 40 {
            let width = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
            let height = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]);
            if width > 0 && height != 0 {
                return Some(ImageDims {
                    width: width as u32,
                    height: height.unsigned_abs(),
                });
            }
        }
        return None;
    }

    // JPEG: SOI (0xFF 0xD8) + SOF0/SOF1/SOF2 (0xC0..=0xC2)
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut pos = 2usize;
        while pos < bytes.len() {
            while pos < bytes.len() && bytes[pos] == 0xFF {
                pos += 1;
            }
            if pos >= bytes.len() {
                break;
            }
            let marker = bytes[pos];
            pos += 1;

            if marker == 0xD9 || marker == 0xDA || marker == 0x00 {
                break;
            }
            if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
                continue;
            }
            if pos + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
            if seg_len < 2 || pos + seg_len > bytes.len() {
                break;
            }
            if matches!(marker, 0xC0..=0xC2) && seg_len >= 7 {
                let height = u16::from_be_bytes([bytes[pos + 3], bytes[pos + 4]]) as u32;
                let width = u16::from_be_bytes([bytes[pos + 5], bytes[pos + 6]]) as u32;
                if width > 0 && height > 0 {
                    return Some(ImageDims { width, height });
                }
                return None;
            }
            pos += seg_len;
        }
    }

    None
}

/// Deterministic, counter-free annotation for a rescaled image.
pub fn build_rescale_note(
    width: u32,
    height: u32,
    new_bytes: usize,
    orig_width: u32,
    orig_height: u32,
    orig_bytes: usize,
    ccr_hash: Option<&str>,
) -> String {
    match ccr_hash {
        Some(hash) => format!(
            "[kite-ctx image rescaled: {orig_width}x{orig_height} ({orig_bytes} B) -> {width}x{height} ({new_bytes} B); original saved — call kite_ctx(action=\"{READ_ORIGINAL_IMAGE_TOOL}\", hash=\"{hash}\") to inspect full resolution]"
        ),
        None => format!(
            "[kite-ctx image rescaled: {orig_width}x{orig_height} ({orig_bytes} B) -> {width}x{height} ({new_bytes} B)]"
        ),
    }
}

struct RgbaBuffer {
    width: u32,
    height: u32,
    has_alpha: bool,
    pixels: Vec<u8>, // always RGBA8 (4 bytes per pixel)
}

fn decode_png_rgba(bytes: &[u8]) -> Option<RgbaBuffer> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let buf_size = reader.output_buffer_size();
    let mut raw = vec![0u8; buf_size];
    let info = reader.next_frame(&mut raw).ok()?;
    let data = &raw[..info.buffer_size()];
    let pixel_count = (info.width as usize).checked_mul(info.height as usize)?;
    let mut pixels = Vec::with_capacity(pixel_count * 4);
    let has_alpha = matches!(
        info.color_type,
        png::ColorType::Rgba | png::ColorType::GrayscaleAlpha
    );

    match info.color_type {
        png::ColorType::Rgba => {
            if data.len() < pixel_count * 4 {
                return None;
            }
            pixels.extend_from_slice(&data[..pixel_count * 4]);
        }
        png::ColorType::Rgb => {
            if data.len() < pixel_count * 3 {
                return None;
            }
            for chunk in data[..pixel_count * 3].chunks_exact(3) {
                pixels.extend_from_slice(&[chunk[0], chunk[1], chunk[2], 255]);
            }
        }
        png::ColorType::Grayscale => {
            if data.len() < pixel_count {
                return None;
            }
            for &g in &data[..pixel_count] {
                pixels.extend_from_slice(&[g, g, g, 255]);
            }
        }
        png::ColorType::GrayscaleAlpha => {
            if data.len() < pixel_count * 2 {
                return None;
            }
            for chunk in data[..pixel_count * 2].chunks_exact(2) {
                pixels.extend_from_slice(&[chunk[0], chunk[0], chunk[0], chunk[1]]);
            }
        }
        png::ColorType::Indexed => return None,
    }

    Some(RgbaBuffer {
        width: info.width,
        height: info.height,
        has_alpha,
        pixels,
    })
}

fn decode_bmp_rgba(bytes: &[u8]) -> Option<RgbaBuffer> {
    if bytes.len() < 54 || &bytes[0..2] != b"BM" {
        return None;
    }
    let pixel_offset = u32::from_le_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]) as usize;
    let dib_size = u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]);
    if dib_size < 40 {
        return None;
    }
    let width_i = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
    let height_i = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]);
    let bpp = u16::from_le_bytes([bytes[28], bytes[29]]);
    let compression = u32::from_le_bytes([bytes[30], bytes[31], bytes[32], bytes[33]]);
    if width_i <= 0 || height_i == 0 || compression != 0 || (bpp != 24 && bpp != 32) {
        return None;
    }

    let width = width_i as u32;
    let height = height_i.unsigned_abs();
    let top_down = height_i < 0;
    let bytes_per_pixel = (bpp / 8) as usize;
    let row_stride = ((width as usize * bytes_per_pixel) + 3) & !3;
    let needed = pixel_offset.checked_add(row_stride.checked_mul(height as usize)?)?;
    if bytes.len() < needed {
        return None;
    }

    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    for y in 0..height as usize {
        let src_y = if top_down { y } else { height as usize - 1 - y };
        let row_start = pixel_offset + src_y * row_stride;
        for x in 0..width as usize {
            let s = row_start + x * bytes_per_pixel;
            let d = (y * width as usize + x) * 4;
            pixels[d] = bytes[s + 2];
            pixels[d + 1] = bytes[s + 1];
            pixels[d + 2] = bytes[s];
            pixels[d + 3] = if bpp == 32 { bytes[s + 3] } else { 255 };
        }
    }

    Some(RgbaBuffer {
        width,
        height,
        has_alpha: bpp == 32,
        pixels,
    })
}

fn target_dims(w: u32, h: u32, max_dim: u32) -> (u32, u32) {
    if w.max(h) <= max_dim {
        return (w, h);
    }
    if w >= h {
        let tw = max_dim;
        let th = ((h as u64 * max_dim as u64) / w as u64).max(1) as u32;
        (tw, th)
    } else {
        let th = max_dim;
        let tw = ((w as u64 * max_dim as u64) / h as u64).max(1) as u32;
        (tw, th)
    }
}

/// Deterministic box downsampler preserving exact reproducibility across runs.
fn downscale_box_rgba(src: &RgbaBuffer, tw: u32, th: u32) -> Vec<u8> {
    if tw == src.width && th == src.height {
        return src.pixels.clone();
    }
    let mut dst = vec![0u8; (tw as usize) * (th as usize) * 4];
    let sw = src.width as usize;
    let sh = src.height as usize;

    for dy in 0..th as usize {
        let sy0 = (dy * sh) / th as usize;
        let sy1 = (((dy + 1) * sh).div_ceil(th as usize)).max(sy0 + 1).min(sh);
        for dx in 0..tw as usize {
            let sx0 = (dx * sw) / tw as usize;
            let sx1 = (((dx + 1) * sw).div_ceil(tw as usize)).max(sx0 + 1).min(sw);

            let mut acc = [0u64; 4];
            let mut count = 0u64;
            for sy in sy0..sy1 {
                for sx in sx0..sx1 {
                    let idx = (sy * sw + sx) * 4;
                    acc[0] += src.pixels[idx] as u64;
                    acc[1] += src.pixels[idx + 1] as u64;
                    acc[2] += src.pixels[idx + 2] as u64;
                    acc[3] += src.pixels[idx + 3] as u64;
                    count += 1;
                }
            }
            let out_idx = (dy * tw as usize + dx) * 4;
            let half = count / 2;
            dst[out_idx] = ((acc[0] + half) / count) as u8;
            dst[out_idx + 1] = ((acc[1] + half) / count) as u8;
            dst[out_idx + 2] = ((acc[2] + half) / count) as u8;
            dst[out_idx + 3] = ((acc[3] + half) / count) as u8;
        }
    }

    dst
}

fn encode_png(rgba: &[u8], width: u32, height: u32, has_alpha: bool) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Best);
        if has_alpha {
            encoder.set_color(png::ColorType::Rgba);
            let mut writer = encoder.write_header().ok()?;
            writer.write_image_data(rgba).ok()?;
        } else {
            encoder.set_color(png::ColorType::Rgb);
            let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
            for px in rgba.chunks_exact(4) {
                rgb.extend_from_slice(&[px[0], px[1], px[2]]);
            }
            let mut writer = encoder.write_header().ok()?;
            writer.write_image_data(&rgb).ok()?;
        }
    }
    Some(out)
}

/// Deterministically downscale oversized PNG/BMP images on egress, memoizing by
/// `SHA-256(mime:max_dim:base64)` and persisting originals in `CcrStore`.
///
/// Enforces a structural loop guard: when `from_original_read_tool` is `true`,
/// immediately returns `None` so restored originals are never re-shrunk.
pub fn rescale_image_deterministic(
    mime: &str,
    base64_data: &str,
    max_dim: u32,
    ccr: Option<&CcrStore>,
    from_original_read_tool: bool,
) -> Option<RescaledImage> {
    if from_original_read_tool || max_dim == 0 {
        return None;
    }

    let norm_mime = mime
        .split(';')
        .next()
        .unwrap_or(mime)
        .trim()
        .to_ascii_lowercase();
    let trimmed_b64 = base64_data.trim();
    let raw_bytes = BASE64_STANDARD.decode(trimmed_b64).ok()?;
    let orig_bytes = raw_bytes.len();
    let dims = decode_image_dims(&raw_bytes)?;

    if dims.width.max(dims.height) <= max_dim && orig_bytes <= RESCALE_TRIGGER_BYTES {
        return None;
    }

    let cache_key = sha256_hex(&format!("{norm_mime}:{max_dim}:{trimmed_b64}"));
    if let Ok(mut guard) = rescale_cache().lock() {
        if let Some(mut hit) = guard.get(&cache_key) {
            hit.cache_hit = true;
            return Some(hit);
        }
    }

    let decoded = match norm_mime.as_str() {
        "image/png" => decode_png_rgba(&raw_bytes)?,
        "image/bmp" => decode_bmp_rgba(&raw_bytes)?,
        _ => return None,
    };

    let (tw, th) = target_dims(dims.width, dims.height, max_dim);
    let resized_rgba = downscale_box_rgba(&decoded, tw, th);
    let encoded_png = encode_png(&resized_rgba, tw, th, decoded.has_alpha)?;
    let new_bytes = encoded_png.len();

    let keep_limit = ((orig_bytes as f64) * KEEP_RATIO) as usize;
    if new_bytes >= keep_limit {
        return None;
    }

    let new_b64 = BASE64_STANDARD.encode(&encoded_png);
    let ccr_hash = ccr.and_then(|store| {
        let orig_uri = format!("data:{norm_mime};base64,{trimmed_b64}");
        let preview = format!(
            "[rescaled_image {tw}x{th} ({new_bytes} B) from {}x{} ({orig_bytes} B)]",
            dims.width, dims.height
        );
        store
            .put(&orig_uri, &preview, "image_rescale", READ_ORIGINAL_IMAGE_TOOL)
            .ok()
    });

    let note = build_rescale_note(
        tw,
        th,
        new_bytes,
        dims.width,
        dims.height,
        orig_bytes,
        ccr_hash.as_deref(),
    );

    let result = RescaledImage {
        base64: new_b64,
        width: tw,
        height: th,
        orig_width: dims.width,
        orig_height: dims.height,
        orig_bytes,
        new_bytes,
        mime: "image/png".to_string(),
        ccr_hash,
        note,
        cache_hit: false,
    };

    if let Ok(mut guard) = rescale_cache().lock() {
        guard.insert(cache_key, result.clone());
    }

    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::ContextStore;

    fn make_noisy_png(width: u32, height: u32) -> Vec<u8> {
        let mut rgba = Vec::with_capacity((width as usize) * (height as usize) * 4);
        let mut state: u32 = 0x1234_5678;
        for y in 0..height {
            for x in 0..width {
                // Deterministic pseudo-random pattern + gradients so PNG isn't trivial 1-color.
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                let r = (((state >> 24) as u32 + x) & 0xFF) as u8;
                let g = (((state >> 16) as u32 + y) & 0xFF) as u8;
                let b = ((state >> 8) & 0xFF) as u8;
                rgba.extend_from_slice(&[r, g, b, 255]);
            }
        }
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&rgba).unwrap();
        drop(writer);
        out
    }

    #[test]
    fn decodes_png_bmp_and_jpeg_headers_safely() {
        let png_bytes = make_noisy_png(32, 24);
        assert_eq!(
            decode_image_dims(&png_bytes),
            Some(ImageDims {
                width: 32,
                height: 24
            })
        );

        // Minimal 40-byte BMP header (1600x900)
        let mut bmp = vec![0u8; 54];
        bmp[0..2].copy_from_slice(b"BM");
        bmp[14..18].copy_from_slice(&40u32.to_le_bytes());
        bmp[18..22].copy_from_slice(&1600i32.to_le_bytes());
        bmp[22..26].copy_from_slice(&(-900i32).to_le_bytes());
        assert_eq!(
            decode_image_dims(&bmp),
            Some(ImageDims {
                width: 1600,
                height: 900
            })
        );

        // Minimal JPEG with SOF0 (640x480)
        let jpeg = vec![
            0xFF, 0xD8, // SOI
            0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, // APP0
            0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x01, 0xE0, 0x02, 0x80, 0x03, 0x01, 0x11, 0x00, // SOF0
            0xFF, 0xD9, // EOI
        ];
        assert_eq!(
            decode_image_dims(&jpeg),
            Some(ImageDims {
                width: 640,
                height: 480
            })
        );

        // Malformed inputs fail open cleanly without panic.
        assert_eq!(decode_image_dims(&[]), None);
        assert_eq!(decode_image_dims(&[0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x02]), None);
    }

    #[test]
    fn rescales_large_png_deterministically_caches_and_stores_ccr_original() {
        clear_rescale_cache();
        let store = ContextStore::open_in_memory().unwrap();
        let ccr = CcrStore::new(store);

        let png_bytes = make_noisy_png(1920, 1080);
        let b64 = BASE64_STANDARD.encode(&png_bytes);

        let first = rescale_image_deterministic("image/png", &b64, 640, Some(&ccr), false)
            .expect("large noisy PNG should rescale with >=20% savings");
        assert!(!first.cache_hit);
        assert_eq!(first.orig_width, 1920);
        assert_eq!(first.orig_height, 1080);
        assert_eq!(first.width, 640);
        assert_eq!(first.height, 360);
        assert_eq!(first.mime, "image/png");
        assert!(first.new_bytes < ((first.orig_bytes as f64) * KEEP_RATIO) as usize);

        let hash = first.ccr_hash.as_deref().expect("ccr hash should be recorded");
        assert!(first.note.contains(READ_ORIGINAL_IMAGE_TOOL));
        assert!(first.note.contains(hash));

        let retrieved = ccr.retrieve(hash).unwrap();
        assert!(retrieved.original_text.starts_with("data:image/png;base64,"));

        // Second call hits LRU cache deterministically.
        let second =
            rescale_image_deterministic("image/png", &b64, 640, Some(&ccr), false).unwrap();
        assert!(second.cache_hit);
        assert_eq!(second.base64, first.base64);
        assert_eq!(second.note, first.note);
    }

    #[test]
    fn enforces_structural_loop_guard_and_fail_open_for_unsupported_formats() {
        clear_rescale_cache();
        let png_bytes = make_noisy_png(1600, 1200);
        let b64 = BASE64_STANDARD.encode(&png_bytes);

        // Structural anti-loop guard: never re-shrink images from `read_original_image`.
        assert!(rescale_image_deterministic("image/png", &b64, 640, None, true).is_none());

        // Unsupported formats & malformed base64 fail open.
        assert!(rescale_image_deterministic("image/webp", &b64, 640, None, false).is_none());
        assert!(rescale_image_deterministic("image/gif", &b64, 640, None, false).is_none());
        assert!(rescale_image_deterministic("image/png", "!!!invalid-base64!!!", 640, None, false).is_none());

        // Small image under both thresholds passes through untouched.
        let small = make_noisy_png(64, 64);
        let small_b64 = BASE64_STANDARD.encode(&small);
        assert!(rescale_image_deterministic("image/png", &small_b64, 1280, None, false).is_none());
    }
}
