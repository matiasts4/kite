use crate::agent_campaigns::{get_campaign_in_conn, get_slice_in_conn};
use crate::persist::{db_connection, roaming_app_dir};
use rusqlite::Connection;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};

const MAX_INLINE_MEDIA_BYTES: u64 = 16 * 1024 * 1024;
const STREAM_CHUNK_BYTES: u64 = 4 * 1024 * 1024;

pub fn mime_type_for_evidence_path(path: &Path) -> Option<&'static str> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())?;
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "mp4" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "txt" | "log" => Some("text/plain; charset=utf-8"),
        "diff" => Some("text/x-diff; charset=utf-8"),
        "json" => Some("application/json; charset=utf-8"),
        "md" => Some("text/markdown; charset=utf-8"),
        _ => None,
    }
}

fn contains_parent_traversal(raw: &str) -> bool {
    if raw.contains("..") {
        let p = Path::new(raw);
        if p.components().any(|c| matches!(c, Component::ParentDir)) {
            return true;
        }
        // Also reject raw `../` or `..\` substrings even in non-normalized strings
        if raw.contains("../") || raw.contains("..\\") || raw == ".." {
            return true;
        }
    }
    false
}

fn has_kite_campaigns_segment(path: &Path) -> bool {
    let comps: Vec<String> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().to_ascii_lowercase()),
            _ => None,
        })
        .collect();
    comps
        .windows(2)
        .any(|w| w[0] == ".kite" && w[1] == "campaigns")
}

pub fn resolve_campaign_evidence_path_in_conn(
    conn: &Connection,
    slice_id: &str,
    artifact_index: usize,
    workspace_root: Option<&Path>,
    app_data_dir: Option<&Path>,
) -> Result<(PathBuf, String), String> {
    let slice = get_slice_in_conn(conn, slice_id)?
        .ok_or_else(|| format!("Campaign slice '{slice_id}' not found."))?;
    let evidence = slice
        .evidence
        .as_ref()
        .ok_or_else(|| format!("Slice '{slice_id}' has no evidence bundle."))?;
    let artifact = evidence.artifacts.get(artifact_index).ok_or_else(|| {
        format!(
            "Artifact index {artifact_index} out of bounds for slice '{slice_id}' ({} artifacts).",
            evidence.artifacts.len()
        )
    })?;

    let raw_path = artifact.path.trim();
    if raw_path.is_empty() {
        return Err("Evidence artifact path is empty.".to_string());
    }
    if contains_parent_traversal(raw_path) {
        return Err("Path traversal ('..') is not allowed in evidence artifact path.".to_string());
    }

    let raw_p = Path::new(raw_path);
    let mut candidates = Vec::new();
    if raw_p.is_absolute() {
        candidates.push(raw_p.to_path_buf());
    } else {
        if let Some(wt) = slice.worktree_path.as_deref() {
            candidates.push(Path::new(wt).join(raw_p));
        }
        if let Some(ws) = workspace_root {
            candidates.push(ws.join(raw_p));
        }
        if let Some(app_dir) = app_data_dir {
            candidates.push(app_dir.join(raw_p));
        }
    }

    let mut canonical_opt = None;
    for cand in candidates {
        if let Ok(canon) = fs::canonicalize(&cand) {
            if canon.is_file() {
                canonical_opt = Some(canon);
                break;
            }
        }
    }
    let canonical = canonical_opt
        .ok_or_else(|| format!("Evidence artifact file not found on disk: '{raw_path}'."))?;

    // Collect allowed `.kite/campaigns` roots
    let mut allowed_roots = Vec::new();
    if let Some(ws) = workspace_root {
        if let Ok(r) = fs::canonicalize(ws.join(".kite").join("campaigns")) {
            allowed_roots.push(r);
        }
    }
    if let Some(wt) = slice.worktree_path.as_deref() {
        if let Ok(r) = fs::canonicalize(Path::new(wt).join(".kite").join("campaigns")) {
            allowed_roots.push(r);
        }
    }
    if let Some(app_dir) = app_data_dir {
        if let Ok(r) = fs::canonicalize(app_dir.join(".kite").join("campaigns")) {
            allowed_roots.push(r);
        }
    }

    let in_allowed_root = if !allowed_roots.is_empty() {
        allowed_roots.iter().any(|root| canonical.starts_with(root))
    } else {
        has_kite_campaigns_segment(&canonical)
    };

    if !in_allowed_root || !has_kite_campaigns_segment(&canonical) {
        return Err(format!(
            "Evidence artifact '{}' is outside allowed .kite/campaigns/ directory.",
            canonical.display()
        ));
    }

    let mime = mime_type_for_evidence_path(&canonical)
        .ok_or_else(|| format!("Unsupported evidence media type: '{}'.", canonical.display()))?;

    Ok((canonical, mime.to_string()))
}

pub fn resolve_campaign_evidence_path(
    slice_id: &str,
    artifact_index: usize,
) -> Result<(PathBuf, String), String> {
    let (workspace_id, slice_opt) = {
        let conn = db_connection()
            .lock()
            .map_err(|_| "DB lock poisoned".to_string())?;
        let slice = get_slice_in_conn(&conn, slice_id)?;
        let ws_id = slice
            .as_ref()
            .and_then(|s| get_campaign_in_conn(&conn, &s.campaign_id).ok().flatten())
            .and_then(|c| c.workspace_id);
        (ws_id, slice)
    };
    let _ = slice_opt;
    let ws_root = workspace_id
        .as_deref()
        .and_then(|ws| crate::agent_playbooks::resolve_workspace_dir(Some(ws)));
    let app_dir = roaming_app_dir();

    let conn = db_connection()
        .lock()
        .map_err(|_| "DB lock poisoned".to_string())?;
    resolve_campaign_evidence_path_in_conn(
        &conn,
        slice_id,
        artifact_index,
        ws_root.as_deref(),
        Some(&app_dir),
    )
}

fn percent_decode_segment(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn parse_protocol_segments(raw_path: &str) -> Option<(String, usize)> {
    let trimmed = raw_path.trim_start_matches('/');
    let mut parts = trimmed.split('/').filter(|s| !s.is_empty());
    let slice_seg = percent_decode_segment(parts.next()?);
    let idx_seg = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let idx = idx_seg.parse::<usize>().ok()?;
    Some((slice_seg, idx))
}

fn parse_byte_range(header_val: &str, total_len: u64) -> Result<Option<(u64, u64)>, ()> {
    let spec = header_val.trim().strip_prefix("bytes=").ok_or(())?;
    if spec.contains(',') || total_len == 0 {
        return Err(());
    }
    let (start_str, end_str) = spec.split_once('-').ok_or(())?;
    if start_str.is_empty() {
        let suffix: u64 = end_str.parse().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        let start = total_len.saturating_sub(suffix);
        return Ok(Some((start, total_len - 1)));
    }
    let start: u64 = start_str.parse().map_err(|_| ())?;
    if start >= total_len {
        return Err(());
    }
    let end = if end_str.is_empty() {
        total_len - 1
    } else {
        let e: u64 = end_str.parse().map_err(|_| ())?;
        if e < start {
            return Err(());
        }
        e.min(total_len - 1)
    };
    Ok(Some((start, end)))
}

fn media_error_response(
    status: tauri::http::StatusCode,
    msg: &str,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::header;
    tauri::http::Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

pub fn handle_campaign_media_protocol_request(
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Method, Response, StatusCode};

    if request.method() == Method::OPTIONS {
        return Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range, Content-Type")
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let is_head = request.method() == Method::HEAD;
    if request.method() != Method::GET && !is_head {
        return media_error_response(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed");
    }

    let Some((slice_id, artifact_index)) = parse_protocol_segments(request.uri().path()) else {
        return media_error_response(StatusCode::BAD_REQUEST, "Invalid campaign media path");
    };

    let (path, mime) = match resolve_campaign_evidence_path(&slice_id, artifact_index) {
        Ok(res) => res,
        Err(err) => {
            let status = if err.contains("traversal") || err.contains("outside allowed") {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::NOT_FOUND
            };
            return media_error_response(status, &err);
        }
    };

    let Ok(mut file) = fs::File::open(&path) else {
        return media_error_response(StatusCode::NOT_FOUND, "Evidence file could not be opened");
    };
    let Ok(meta) = file.metadata() else {
        return media_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not inspect evidence file",
        );
    };
    let total_len = meta.len();

    if let Some(range_val) = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()) {
        match parse_byte_range(range_val, total_len) {
            Err(()) => {
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total_len}"))
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .header(header::CACHE_CONTROL, "no-store")
                    .body(Vec::new())
                    .unwrap_or_else(|_| Response::new(Vec::new()));
            }
            Ok(Some((start, end))) => {
                let chunk_len = end - start + 1;
                let body = if is_head {
                    Vec::new()
                } else {
                    if file.seek(SeekFrom::Start(start)).is_err() {
                        return media_error_response(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "Failed to seek evidence file",
                        );
                    }
                    let mut buf = Vec::with_capacity(chunk_len as usize);
                    if file.take(chunk_len).read_to_end(&mut buf).is_err() {
                        return media_error_response(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "Failed to read evidence range",
                        );
                    }
                    buf
                };
                return Response::builder()
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_TYPE, &mime)
                    .header(header::CONTENT_LENGTH, chunk_len.to_string())
                    .header(
                        header::CONTENT_RANGE,
                        format!("bytes {start}-{end}/{total_len}"),
                    )
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .header(header::CACHE_CONTROL, "no-store")
                    .body(body)
                    .unwrap_or_else(|_| Response::new(Vec::new()));
            }
            Ok(None) => {}
        }
    }

    if is_head {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, &mime)
            .header(header::CONTENT_LENGTH, total_len.to_string())
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    if total_len > MAX_INLINE_MEDIA_BYTES {
        let end = STREAM_CHUNK_BYTES.min(total_len).saturating_sub(1);
        let chunk_len = end + 1;
        let mut buf = Vec::with_capacity(chunk_len as usize);
        if file.take(chunk_len).read_to_end(&mut buf).is_err() {
            return media_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to read evidence chunk",
            );
        }
        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, &mime)
            .header(header::CONTENT_LENGTH, chunk_len.to_string())
            .header(header::CONTENT_RANGE, format!("bytes 0-{end}/{total_len}"))
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(buf)
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let mut buf = Vec::with_capacity(total_len as usize);
    if file.read_to_end(&mut buf).is_err() {
        return media_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Failed to read evidence file",
        );
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, &mime)
        .header(header::CONTENT_LENGTH, total_len.to_string())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(buf)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}
