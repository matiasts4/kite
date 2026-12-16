use crate::persist::{all_workspace_paths, body, workspace_path};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

const TEXT_LIMIT: usize = 1_048_576;
const ENTRY_LIMIT: usize = 2000;
const NAME_LIMIT: usize = 1024;
const MEDIA_STREAM_CHUNK_LIMIT: u64 = 4 * 1024 * 1024;
const MEDIA_UNBOUNDED_READ_LIMIT: u64 = 32 * 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
pub struct FilesError {
    pub code: String,
    pub message: String,
}

impl FilesError {
    pub fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.chars().take(64).collect(),
            message: message.chars().take(500).collect(),
        }
    }
}

#[derive(Clone)]
struct FilesResource {
    workspace_id: String,
    root: PathBuf,
    root_entry_id: String,
    entries: HashMap<String, (PathBuf, bool)>,
}

fn files_resources() -> &'static Mutex<HashMap<String, FilesResource>> {
    static CELL: std::sync::OnceLock<Mutex<HashMap<String, FilesResource>>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn workspace_root(workspace_id: &str) -> Result<PathBuf, FilesError> {
    if workspace_id == "global-files" {
        return std::env::temp_dir()
            .canonicalize()
            .map_err(|_| FilesError::new("files_workspace_unavailable", "That workspace folder is unavailable."));
    }
    let Some(raw) = workspace_path(workspace_id) else {
        return Err(FilesError::new("files_workspace_unavailable", "That workspace folder is unavailable."));
    };
    let path = PathBuf::from(raw);
    if !path.is_dir() {
        return Err(FilesError::new("files_workspace_unavailable", "That workspace folder is unavailable."));
    }
    path.canonicalize().map_err(|_| FilesError::new("files_workspace_unavailable", "That workspace folder is unavailable."))
}

fn entry_id(resource_id: &str, relative: &str) -> String {
    Uuid::new_v5(&Uuid::NAMESPACE_OID, format!("{resource_id}|{relative}").as_bytes()).to_string()
}

fn relative_key(root: &Path, path: &Path) -> String {
    let raw = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
    let trimmed = raw.strip_prefix("//?/").unwrap_or(&raw);
    trimmed.to_string()
}

fn display_name_ok(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && name.len() <= NAME_LIMIT
        && name.chars().all(|ch| (ch as u32) >= 32 && (ch as u32) != 127)
}

fn mutable_entry_name_ok(name: &str) -> bool {
    if !display_name_ok(name) {
        return false;
    }
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed != name || name.ends_with('.') {
        return false;
    }
    !name
        .chars()
        .any(|ch| matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
}

pub fn media_info_for_path(path: &Path) -> Option<(&'static str, &'static str)> {
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "m4v" => Some(("video", "video/mp4")),
        "webm" => Some(("video", "video/webm")),
        "mov" => Some(("video", "video/quicktime")),
        "ogv" => Some(("video", "video/ogg")),
        "mkv" => Some(("video", "video/x-matroska")),
        "avi" => Some(("video", "video/x-msvideo")),
        "mp3" => Some(("audio", "audio/mpeg")),
        "wav" => Some(("audio", "audio/wav")),
        "ogg" | "oga" => Some(("audio", "audio/ogg")),
        "opus" => Some(("audio", "audio/opus")),
        "m4a" => Some(("audio", "audio/mp4")),
        "aac" => Some(("audio", "audio/aac")),
        "flac" => Some(("audio", "audio/flac")),
        "png" => Some(("image", "image/png")),
        "jpg" | "jpeg" => Some(("image", "image/jpeg")),
        "gif" => Some(("image", "image/gif")),
        "webp" => Some(("image", "image/webp")),
        "svg" => Some(("image", "image/svg+xml")),
        "ico" => Some(("image", "image/x-icon")),
        "bmp" => Some(("image", "image/bmp")),
        "tiff" | "tif" => Some(("image", "image/tiff")),
        "avif" => Some(("image", "image/avif")),
        "pdf" => Some(("pdf", "application/pdf")),
        _ => None,
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn encode_base64(data: &[u8]) -> String {
    const CHARSET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = chunk.get(1).copied().unwrap_or(0) as usize;
        let b2 = chunk.get(2).copied().unwrap_or(0) as usize;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(CHARSET[(triple >> 18) & 63] as char);
        out.push(CHARSET[(triple >> 12) & 63] as char);
        if chunk.len() > 1 {
            out.push(CHARSET[(triple >> 6) & 63] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(CHARSET[triple & 63] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn text_is_editable(text: &str) -> bool {
    text.chars().all(|ch| {
        let code = ch as u32;
        code >= 32 && code != 127 || matches!(ch, '\n' | '\r' | '\t')
    })
}

fn line_ending(text: &str) -> &'static str {
    let crlf = text.contains("\r\n");
    let lf = text.contains('\n');
    let cr = text.contains('\r');
    if crlf && text.replace("\r\n", "").contains('\n') {
        "mixed"
    } else if crlf {
        "crlf"
    } else if lf {
        "lf"
    } else if cr {
        "cr"
    } else {
        "lf"
    }
}

fn text_payload(resource_id: &str, entry_id: &str, text: &str, _path: &Path) -> Value {
    let bytes = text.as_bytes();
    json!({
        "schemaVersion": 1,
        "resourceId": resource_id,
        "entryId": entry_id,
        "revision": sha256_hex(bytes),
        "encoding": "utf8",
        "lineEnding": line_ending(text),
        "editable": true,
        "text": text
    })
}

fn entry_path(workspace_id: &str, resource_id: &str, entry_id: &str, want_dir: bool) -> Result<PathBuf, FilesError> {
    let resources = files_resources().lock().unwrap();
    let Some(resource) = resources.get(resource_id) else {
        return Err(FilesError::new("files_resource_not_found", "That Files resource is no longer available."));
    };
    if resource.workspace_id != workspace_id {
        return Err(FilesError::new("files_resource_conflict", "That Files resource belongs to another workspace."));
    }
    let Some((path, is_dir)) = resource.entries.get(entry_id) else {
        return Err(FilesError::new("files_entry_not_found", "That Files entry is no longer available."));
    };
    if want_dir && !is_dir {
        return Err(FilesError::new("files_entry_type", "That Files entry does not support this operation."));
    }
    Ok(path.clone())
}

pub fn ensure_files(workspace_id: &str, resource_id: Option<&str>) -> Result<Value, FilesError> {
    let root = workspace_root(workspace_id)?;
    let mut resources = files_resources().lock().unwrap();

    let matched_id = if let Some(id) = resource_id {
        if resources.contains_key(id) {
            Some(id.to_string())
        } else {
            None
        }
    } else {
        resources
            .iter()
            .find(|(_, resource)| resource.workspace_id == workspace_id)
            .map(|(id, _)| id.clone())
    };

    if let Some(ref id) = matched_id {
        if let Some(existing) = resources.get_mut(id) {
            if existing.workspace_id != workspace_id {
                return Err(FilesError::new("files_resource_conflict", "That Files resource belongs to another workspace."));
            }
            let name = root.file_name().and_then(|n| n.to_str()).unwrap_or("Workspace");
            let root_entry_id = existing.root_entry_id.clone();
            return Ok(json!({
                "schemaVersion": 1,
                "resourceId": id,
                "root": {
                    "entryId": root_entry_id,
                    "displayName": name,
                    "kind": "directory"
                }
            }));
        }
    }

    let resource_id = resource_id.map(|s| s.to_string()).unwrap_or_else(|| Uuid::new_v4().to_string());
    let root_entry = entry_id(&resource_id, "");
    let mut entries = HashMap::new();
    entries.insert(root_entry.clone(), (root.clone(), true));
    resources.insert(
        resource_id.clone(),
        FilesResource {
            workspace_id: workspace_id.to_string(),
            root: root.clone(),
            root_entry_id: root_entry.clone(),
            entries,
        },
    );
    let name = root.file_name().and_then(|n| n.to_str()).unwrap_or("Workspace");
    Ok(json!({
        "schemaVersion": 1,
        "resourceId": resource_id,
        "root": {
            "entryId": root_entry,
            "displayName": name,
            "kind": "directory"
        }
    }))
}

pub fn list_files(workspace_id: &str, resource_id: &str, parent_id: Option<&str>) -> Result<Value, FilesError> {
    let (parent_id, parent_path, root) = {
        let resources = files_resources().lock().unwrap();
        let Some(resource) = resources.get(resource_id) else {
            return Err(FilesError::new("files_resource_not_found", "That Files resource is no longer available."));
        };
        if resource.workspace_id != workspace_id {
            return Err(FilesError::new("files_resource_conflict", "That Files resource belongs to another workspace."));
        }
        let parent_id = parent_id.unwrap_or(&resource.root_entry_id).to_string();
        let Some((path, is_dir)) = resource.entries.get(&parent_id) else {
            return Err(FilesError::new("files_entry_not_found", "That Files entry is no longer available."));
        };
        if !is_dir {
            return Err(FilesError::new("files_entry_type", "That Files entry does not support this operation."));
        }
        (parent_id, path.clone(), resource.root.clone())
    };
    let read_dir = fs::read_dir(&parent_path).map_err(|_| FilesError::new("files_workspace_unavailable", "That workspace folder is unavailable."))?;
    let mut sortable_entries: Vec<(bool, String, Value)> = Vec::new();
    let mut seen_names = HashSet::new();
    let mut resources = files_resources().lock().unwrap();
    let Some(resource) = resources.get_mut(resource_id) else {
        return Err(FilesError::new("files_resource_not_found", "That Files resource is no longer available."));
    };
    for item in read_dir {
        if sortable_entries.len() >= ENTRY_LIMIT {
            return Err(FilesError::new("files_limit", "This Files directory exceeds safe entry limit."));
        }
        let Ok(item) = item else { continue };
        let name = item.file_name();
        let Some(name) = name.to_str() else { continue };
        if !display_name_ok(name) || !seen_names.insert(name.to_string()) {
            continue;
        }
        let path = parent_path.join(name);
        let Ok(canonical) = path.canonicalize() else { continue };
        if !canonical.starts_with(&root) {
            continue;
        }
        let is_dir = canonical.is_dir();
        let id = entry_id(resource_id, &relative_key(&root, &canonical));
        resource.entries.insert(id.clone(), (canonical, is_dir));
        let entry_val = if is_dir {
            json!({ "entryId": id, "displayName": name, "kind": "directory" })
        } else {
            let byte_size = item.metadata().ok().map(|meta| meta.len()).unwrap_or(0);
            json!({ "entryId": id, "displayName": name, "kind": "file", "byteSize": byte_size })
        };
        sortable_entries.push((is_dir, name.to_string(), entry_val));
    }
    sortable_entries.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.to_ascii_lowercase().cmp(&b.1.to_ascii_lowercase()))
            .then_with(|| a.1.cmp(&b.1))
    });
    let entries: Vec<Value> = sortable_entries.into_iter().map(|(_, _, val)| val).collect();
    Ok(json!({
        "schemaVersion": 1,
        "resourceId": resource_id,
        "parentEntryId": parent_id,
        "entries": entries
    }))
}

pub fn read_text(workspace_id: &str, resource_id: &str, entry_id: &str) -> Result<Value, FilesError> {
    let path = entry_path(workspace_id, resource_id, entry_id, false)?;
    let bytes = fs::read(&path).map_err(|_| FilesError::new("files_entry_not_found", "That Files entry is no longer available."))?;
    if bytes.len() > TEXT_LIMIT {
        return Err(FilesError::new("files_text_too_large", "That file is too large to open as text."));
    }
    if bytes.contains(&0) {
        return Err(FilesError::new("files_binary", "That file is not supported as text."));
    }
    let text = String::from_utf8(bytes).map_err(|_| FilesError::new("files_edit_unsupported", "This file format cannot be saved safely."))?;
    if !text_is_editable(&text) {
        return Err(FilesError::new("files_edit_unsupported", "This file format cannot be saved safely."));
    }
    Ok(text_payload(resource_id, entry_id, &text, &path))
}

pub fn save_text(workspace_id: &str, resource_id: &str, entry_id: &str, expected_revision: &str, text: &str) -> Result<Value, FilesError> {
    let path = entry_path(workspace_id, resource_id, entry_id, false)?;
    let current = fs::read(&path).unwrap_or_default();
    let current_revision = sha256_hex(&current);
    if !expected_revision.is_empty() && expected_revision != current_revision {
        return Err(FilesError::new("files_revision_conflict", "The file changed on disk. Your draft is retained; reload the file before saving again."));
    }
    if text.len() > TEXT_LIMIT {
        return Err(FilesError::new("files_text_too_large", "This file is too large to show here."));
    }
    if !text_is_editable(text) {
        return Err(FilesError::new("files_edit_unsupported", "This file format cannot be saved safely."));
    }
    fs::write(&path, text.as_bytes()).map_err(|_| FilesError::new("files_workspace_unavailable", "That workspace folder is unavailable."))?;
    Ok(text_payload(resource_id, entry_id, text, &path))
}

pub fn read_preview(workspace_id: &str, resource_id: &str, entry_id: &str) -> Result<Value, FilesError> {
    let path = entry_path(workspace_id, resource_id, entry_id, false)?;
    let mime = match path.extension().and_then(|ext| ext.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "tiff" | "tif" => "image/tiff",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        _ => return Err(FilesError::new("files_edit_unsupported", "This file format cannot be saved safely.")),
    };
    let bytes = fs::read(&path).map_err(|_| FilesError::new("files_entry_not_found", "That Files entry is no longer available."))?;
    if bytes.len() > 30_000_000 {
        return Err(FilesError::new("files_limit", "This Files resource exceeds safe file limit."));
    }
    Ok(json!({
        "schemaVersion": 1,
        "resourceId": resource_id,
        "entryId": entry_id,
        "mime": mime,
        "byteSize": bytes.len(),
        "base64": encode_base64(&bytes)
    }))
}

pub fn read_media_info(workspace_id: &str, resource_id: &str, entry_id: &str) -> Result<Value, FilesError> {
    let path = entry_path(workspace_id, resource_id, entry_id, false)?;
    let meta = fs::metadata(&path).map_err(|_| {
        FilesError::new("files_entry_not_found", "That Files entry is no longer available.")
    })?;
    if !meta.is_file() {
        return Err(FilesError::new(
            "files_entry_type",
            "That Files entry does not support media preview.",
        ));
    }
    let Some((kind, mime)) = media_info_for_path(&path) else {
        return Err(FilesError::new(
            "files_media_unsupported",
            "This file format is not supported for inline media preview.",
        ));
    };
    let display_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string();
    Ok(json!({
        "schemaVersion": 1,
        "resourceId": resource_id,
        "entryId": entry_id,
        "kind": kind,
        "mime": mime,
        "byteSize": meta.len(),
        "displayName": display_name,
        "protocolPath": format!("{resource_id}/{entry_id}/{display_name}")
    }))
}

fn percent_decode_segment(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_media_protocol_segments(raw_path: &str) -> Option<(String, String)> {
    let decoded = percent_decode_segment(raw_path.trim_start_matches('/'));
    let cleaned = decoded.trim_start_matches('/');
    let mut parts = cleaned.split('/').filter(|s| !s.is_empty());
    let resource_id = parts.next()?.to_string();
    let entry_id = parts.next()?.to_string();
    if resource_id == ".."
        || entry_id == ".."
        || resource_id.contains('\0')
        || entry_id.contains('\0')
    {
        return None;
    }
    Some((resource_id, entry_id))
}

pub fn parse_byte_range(header: &str, total_len: u64) -> Result<Option<(u64, u64)>, ()> {
    let trimmed = header.trim();
    let Some(spec) = trimmed.strip_prefix("bytes=") else {
        return Ok(None);
    };
    if total_len == 0 {
        return Err(());
    }
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((start_str, end_str)) = first.split_once('-') else {
        return Err(());
    };
    let start_str = start_str.trim();
    let end_str = end_str.trim();
    if start_str.is_empty() {
        let suffix: u64 = end_str.parse().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        let start = total_len.saturating_sub(suffix);
        let end = total_len - 1;
        let clamped_end = end.min(start.saturating_add(MEDIA_STREAM_CHUNK_LIMIT - 1));
        return Ok(Some((start, clamped_end)));
    }
    let start: u64 = start_str.parse().map_err(|_| ())?;
    if start >= total_len {
        return Err(());
    }
    let requested_end = if end_str.is_empty() {
        total_len - 1
    } else {
        let parsed_end: u64 = end_str.parse().map_err(|_| ())?;
        if parsed_end < start {
            return Err(());
        }
        parsed_end.min(total_len - 1)
    };
    let clamped_end = requested_end.min(start.saturating_add(MEDIA_STREAM_CHUNK_LIMIT - 1));
    Ok(Some((start, clamped_end)))
}

fn resolve_media_entry_path(resource_id: &str, entry_id: &str) -> Option<PathBuf> {
    let resources = files_resources().lock().unwrap();
    let resource = resources.get(resource_id)?;
    let (path, is_dir) = resource.entries.get(entry_id)?;
    if *is_dir {
        return None;
    }
    if path.is_file() {
        Some(path.clone())
    } else {
        None
    }
}

fn media_error_response(status: tauri::http::StatusCode, msg: &str) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header(tauri::http::header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(tauri::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(tauri::http::header::CACHE_CONTROL, "no-store")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

pub fn handle_media_protocol_request(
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
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let is_head = request.method() == Method::HEAD;
    if request.method() != Method::GET && !is_head {
        return media_error_response(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed");
    }

    let Some((resource_id, entry_id)) = parse_media_protocol_segments(request.uri().path()) else {
        return media_error_response(StatusCode::BAD_REQUEST, "Invalid media path");
    };

    let Some(path) = resolve_media_entry_path(&resource_id, &entry_id) else {
        return media_error_response(StatusCode::NOT_FOUND, "Media entry not found");
    };

    let Some((_kind, mime)) = media_info_for_path(&path) else {
        return media_error_response(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Unsupported media type");
    };

    let Ok(mut file) = fs::File::open(&path) else {
        return media_error_response(StatusCode::NOT_FOUND, "Media file could not be opened");
    };
    let Ok(meta) = file.metadata() else {
        return media_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Could not inspect media file");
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
                            "Failed to seek media file",
                        );
                    }
                    let mut buf = Vec::with_capacity(chunk_len as usize);
                    if file.take(chunk_len).read_to_end(&mut buf).is_err() {
                        return media_error_response(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "Failed to read media range",
                        );
                    }
                    buf
                };
                return Response::builder()
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_TYPE, mime)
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
            .header(header::CONTENT_TYPE, mime)
            .header(header::CONTENT_LENGTH, total_len.to_string())
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    if total_len > MEDIA_UNBOUNDED_READ_LIMIT {
        let end = MEDIA_STREAM_CHUNK_LIMIT.min(total_len).saturating_sub(1);
        let chunk_len = end + 1;
        let mut buf = Vec::with_capacity(chunk_len as usize);
        if file.take(chunk_len).read_to_end(&mut buf).is_err() {
            return media_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to read initial media chunk",
            );
        }
        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, mime)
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
        return media_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read media file");
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, buf.len().to_string())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(buf)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

pub fn create_entry(
    workspace_id: &str,
    resource_id: &str,
    parent_id: Option<&str>,
    name: &str,
    kind: &str,
) -> Result<Value, FilesError> {
    let trimmed = name.trim();
    if !mutable_entry_name_ok(trimmed) {
        return Err(FilesError::new(
            "files_invalid_name",
            "That file or folder name is not valid.",
        ));
    }
    let is_dir = match kind {
        "directory" => true,
        "file" => false,
        _ => {
            return Err(FilesError::new(
                "files_invalid_kind",
                "Entry kind must be 'file' or 'directory'.",
            ))
        }
    };

    let (parent_entry_id, parent_path, root) = {
        let resources = files_resources().lock().unwrap();
        let Some(resource) = resources.get(resource_id) else {
            return Err(FilesError::new(
                "files_resource_not_found",
                "That Files resource is no longer available.",
            ));
        };
        if resource.workspace_id != workspace_id {
            return Err(FilesError::new(
                "files_resource_conflict",
                "That Files resource belongs to another workspace.",
            ));
        }
        if resource.workspace_id == "global-files" {
            return Err(FilesError::new(
                "files_root_protected",
                "Creating entries outside a workspace is not allowed.",
            ));
        }
        let pid = parent_id.unwrap_or(&resource.root_entry_id).to_string();
        let Some((path, parent_is_dir)) = resource.entries.get(&pid) else {
            return Err(FilesError::new(
                "files_entry_not_found",
                "That parent directory is no longer available.",
            ));
        };
        if !parent_is_dir {
            return Err(FilesError::new(
                "files_entry_type",
                "New entries can only be created inside a directory.",
            ));
        }
        if !path.starts_with(&resource.root) {
            return Err(FilesError::new(
                "files_root_protected",
                "Target directory is outside the workspace root.",
            ));
        }
        (pid, path.clone(), resource.root.clone())
    };

    let target = parent_path.join(trimmed);
    if target.exists() {
        return Err(FilesError::new(
            "files_already_exists",
            "A file or folder with that name already exists.",
        ));
    }

    if is_dir {
        fs::create_dir(&target).map_err(|_| {
            FilesError::new(
                "files_create_failed",
                "Could not create that folder on disk.",
            )
        })?;
    } else {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .map_err(|_| {
                FilesError::new("files_create_failed", "Could not create that file on disk.")
            })?;
    }

    let canonical = target.canonicalize().map_err(|_| {
        FilesError::new(
            "files_create_failed",
            "Created entry could not be resolved on disk.",
        )
    })?;
    if !canonical.starts_with(&root) {
        let _ = if is_dir {
            fs::remove_dir(&canonical)
        } else {
            fs::remove_file(&canonical)
        };
        return Err(FilesError::new(
            "files_root_protected",
            "Created entry resolved outside the workspace root.",
        ));
    }

    let rel = relative_key(&root, &canonical);
    let new_id = entry_id(resource_id, &rel);
    {
        let mut resources = files_resources().lock().unwrap();
        if let Some(resource) = resources.get_mut(resource_id) {
            resource.entries.insert(new_id.clone(), (canonical, is_dir));
        }
    }

    let entry = if is_dir {
        json!({ "entryId": new_id, "displayName": trimmed, "kind": "directory" })
    } else {
        json!({ "entryId": new_id, "displayName": trimmed, "kind": "file", "byteSize": 0 })
    };

    Ok(json!({
        "schemaVersion": 1,
        "resourceId": resource_id,
        "parentEntryId": parent_entry_id,
        "relativePath": rel,
        "entry": entry
    }))
}

pub fn rename_entry(
    workspace_id: &str,
    resource_id: &str,
    entry_id_str: &str,
    new_name: &str,
) -> Result<Value, FilesError> {
    let trimmed = new_name.trim();
    if !mutable_entry_name_ok(trimmed) {
        return Err(FilesError::new(
            "files_invalid_name",
            "That file or folder name is not valid.",
        ));
    }

    let (old_path, is_dir, root) = {
        let resources = files_resources().lock().unwrap();
        let Some(resource) = resources.get(resource_id) else {
            return Err(FilesError::new(
                "files_resource_not_found",
                "That Files resource is no longer available.",
            ));
        };
        if resource.workspace_id != workspace_id {
            return Err(FilesError::new(
                "files_resource_conflict",
                "That Files resource belongs to another workspace.",
            ));
        }
        if resource.workspace_id == "global-files" || entry_id_str == resource.root_entry_id {
            return Err(FilesError::new(
                "files_root_protected",
                "The workspace root cannot be renamed here.",
            ));
        }
        let Some((path, is_dir)) = resource.entries.get(entry_id_str) else {
            return Err(FilesError::new(
                "files_entry_not_found",
                "That Files entry is no longer available.",
            ));
        };
        if !path.starts_with(&resource.root) || path == &resource.root {
            return Err(FilesError::new(
                "files_root_protected",
                "That entry cannot be renamed.",
            ));
        }
        (path.clone(), *is_dir, resource.root.clone())
    };

    let Some(parent) = old_path.parent() else {
        return Err(FilesError::new(
            "files_root_protected",
            "That entry cannot be renamed.",
        ));
    };
    let target = parent.join(trimmed);
    let old_name = old_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    if old_name == trimmed {
        let rel = relative_key(&root, &old_path);
        let entry = if is_dir {
            json!({ "entryId": entry_id_str, "displayName": trimmed, "kind": "directory" })
        } else {
            let byte_size = fs::metadata(&old_path).ok().map(|m| m.len()).unwrap_or(0);
            json!({ "entryId": entry_id_str, "displayName": trimmed, "kind": "file", "byteSize": byte_size })
        };
        return Ok(json!({
            "schemaVersion": 1,
            "resourceId": resource_id,
            "oldEntryId": entry_id_str,
            "relativePath": rel,
            "entry": entry
        }));
    }

    let case_only_change = old_name.to_ascii_lowercase() == trimmed.to_ascii_lowercase();
    if target.exists() && !case_only_change {
        return Err(FilesError::new(
            "files_already_exists",
            "A file or folder with that name already exists.",
        ));
    }

    fs::rename(&old_path, &target).map_err(|_| {
        FilesError::new("files_rename_failed", "Could not rename that entry on disk.")
    })?;

    let canonical_target = target.canonicalize().unwrap_or(target);
    let new_rel = relative_key(&root, &canonical_target);
    let new_id = entry_id(resource_id, &new_rel);

    {
        let mut resources = files_resources().lock().unwrap();
        if let Some(resource) = resources.get_mut(resource_id) {
            let mut remapped: Vec<(String, PathBuf, bool)> = Vec::new();
            let mut stale_keys: Vec<String> = Vec::new();
            for (key, (existing_path, existing_is_dir)) in resource.entries.iter() {
                if key == entry_id_str {
                    stale_keys.push(key.clone());
                    continue;
                }
                if is_dir {
                    if let Ok(suffix) = existing_path.strip_prefix(&old_path) {
                        stale_keys.push(key.clone());
                        let moved_path = canonical_target.join(suffix);
                        let moved_rel = relative_key(&root, &moved_path);
                        let moved_id = entry_id(resource_id, &moved_rel);
                        remapped.push((moved_id, moved_path, *existing_is_dir));
                    }
                }
            }
            for key in stale_keys {
                resource.entries.remove(&key);
            }
            resource
                .entries
                .insert(new_id.clone(), (canonical_target.clone(), is_dir));
            for (id, path, dir_flag) in remapped {
                resource.entries.insert(id, (path, dir_flag));
            }
        }
    }

    let entry = if is_dir {
        json!({ "entryId": new_id, "displayName": trimmed, "kind": "directory" })
    } else {
        let byte_size = fs::metadata(&canonical_target)
            .ok()
            .map(|m| m.len())
            .unwrap_or(0);
        json!({ "entryId": new_id, "displayName": trimmed, "kind": "file", "byteSize": byte_size })
    };

    Ok(json!({
        "schemaVersion": 1,
        "resourceId": resource_id,
        "oldEntryId": entry_id_str,
        "relativePath": new_rel,
        "entry": entry
    }))
}

pub fn delete_entry(
    workspace_id: &str,
    resource_id: &str,
    entry_id_str: &str,
) -> Result<Value, FilesError> {
    let (target_path, is_dir, root) = {
        let resources = files_resources().lock().unwrap();
        let Some(resource) = resources.get(resource_id) else {
            return Err(FilesError::new(
                "files_resource_not_found",
                "That Files resource is no longer available.",
            ));
        };
        if resource.workspace_id != workspace_id {
            return Err(FilesError::new(
                "files_resource_conflict",
                "That Files resource belongs to another workspace.",
            ));
        }
        if resource.workspace_id == "global-files" || entry_id_str == resource.root_entry_id {
            return Err(FilesError::new(
                "files_root_protected",
                "That entry cannot be deleted here.",
            ));
        }
        let Some((path, is_dir)) = resource.entries.get(entry_id_str) else {
            return Err(FilesError::new(
                "files_entry_not_found",
                "That Files entry is no longer available.",
            ));
        };
        if !path.starts_with(&resource.root) || path == &resource.root {
            return Err(FilesError::new(
                "files_root_protected",
                "Deleting entries outside the workspace root is not allowed.",
            ));
        }
        (path.clone(), *is_dir, resource.root.clone())
    };

    let canonical_target = target_path.canonicalize().map_err(|_| {
        FilesError::new(
            "files_entry_not_found",
            "That Files entry is no longer available.",
        )
    })?;
    if !canonical_target.starts_with(&root) || canonical_target == root {
        return Err(FilesError::new(
            "files_root_protected",
            "Deleting entries outside the workspace root is not allowed.",
        ));
    }

    let rel = relative_key(&root, &canonical_target);
    if is_dir {
        fs::remove_dir_all(&canonical_target).map_err(|_| {
            FilesError::new("files_delete_failed", "Could not delete that folder on disk.")
        })?;
    } else {
        fs::remove_file(&canonical_target).map_err(|_| {
            FilesError::new("files_delete_failed", "Could not delete that file on disk.")
        })?;
    }

    {
        let mut resources = files_resources().lock().unwrap();
        if let Some(resource) = resources.get_mut(resource_id) {
            let stale_keys: Vec<String> = resource
                .entries
                .iter()
                .filter(|(key, (existing_path, _))| {
                    key.as_str() == entry_id_str
                        || existing_path.starts_with(&canonical_target)
                        || existing_path.starts_with(&target_path)
                })
                .map(|(key, _)| key.clone())
                .collect();
            for key in stale_keys {
                resource.entries.remove(&key);
            }
        }
    }

    Ok(json!({
        "schemaVersion": 1,
        "resourceId": resource_id,
        "entryId": entry_id_str,
        "relativePath": rel,
        "deleted": true
    }))
}

pub fn close_files(resource_id: &str) -> Value {
    files_resources().lock().unwrap().remove(resource_id);
    json!({ "closed": true })
}

pub fn files_entry_path(workspace_id: &str, resource_id: &str, entry_id: &str) -> Option<PathBuf> {
    let resources = files_resources().lock().unwrap();
    let resource = resources.get(resource_id)?;
    if resource.workspace_id != workspace_id {
        return None;
    }
    resource.entries.get(entry_id).map(|(path, _)| path.clone())
}

fn origin_workspace_id(origin: &Value) -> Result<String, FilesError> {
    let kind = origin.get("kind").and_then(|value| value.as_str()).unwrap_or("");
    let workspace_id = match kind {
        "workspace" => origin.get("workspaceId").and_then(|value| value.as_str()),
        "terminal" => {
            let owner = origin.get("owner");
            if let Some(owner) = owner {
                let owner_kind = owner.get("kind").and_then(|value| value.as_str()).unwrap_or("");
                if owner_kind == "workspace" || owner_kind == "workspaceLaunch" {
                    owner.get("workspaceId").and_then(|value| value.as_str())
                } else {
                    None
                }
            } else {
                None
            }
        }
        _ => None,
    };
    if let Some(id) = workspace_id.filter(|id| !id.is_empty()) {
        Ok(id.to_string())
    } else {
        Err(FilesError::new("no_origin_workspace", "No direct workspace origin provided."))
    }
}

fn candidate_text(candidate: &str) -> Result<String, FilesError> {
    if candidate.is_empty() || candidate.len() > 4096 || candidate.chars().any(|ch| ch.is_control()) {
        return Err(FilesError::new("invalid_request", "That file link request is invalid."));
    }
    let mut text = candidate.trim();
    if let Some(stripped) = text.strip_prefix("file:///") {
        text = stripped;
    } else if let Some(stripped) = text.strip_prefix("file://") {
        text = stripped;
    }
    // Strip surrounding quotes and brackets
    text = text.trim_matches(|c| matches!(c, '\'' | '"' | '`' | '(' | ')' | '[' | ']' | '<' | '>'));
    text = text.trim();
    // On Windows, if path looks like /C:/path or \C:\path, strip leading slash
    if (text.starts_with('/') || text.starts_with('\\'))
        && text.len() >= 3
        && text.chars().nth(2) == Some(':')
    {
        text = &text[1..];
    }
    Ok(text.replace("%20", " "))
}

fn parse_line_and_strip(path: &str) -> (String, Option<u32>, Option<u32>) {
    let mut text = path.trim().to_string();
    text = text.trim_matches(|c| matches!(c, '\'' | '"' | '`' | '(' | ')' | '[' | ']' | '<' | '>')).trim().to_string();
    let mut line: Option<u32> = None;
    let mut column: Option<u32> = None;

    // Check for #L123 or #L123-L145 anchor (common in Markdown or GitHub / Antigravity links)
    if let Some((head, tail)) = text.rsplit_once('#') {
        let t = tail.to_ascii_lowercase();
        if t.starts_with('l') {
            let num_part = t.strip_prefix('l').unwrap_or("");
            let num_str = num_part.split('-').next().unwrap_or("");
            if let Ok(l) = num_str.parse::<u32>() {
                line = Some(l);
                text = head.to_string();
            }
        }
    }

    // Check for :line:column or :line
    for _ in 0..2 {
        let Some((head, tail)) = text.rsplit_once(':') else { break };
        if tail.is_empty() || !tail.chars().all(|ch| ch.is_ascii_digit()) {
            break;
        }
        if head.len() == 1 && head.chars().all(|ch| ch.is_ascii_alphabetic()) {
            // Windows drive letter like C:
            break;
        }
        if let Ok(num) = tail.parse::<u32>() {
            if line.is_none() {
                line = Some(num);
            } else if column.is_none() {
                column = line;
                line = Some(num);
            }
        }
        text = head.to_string();
    }

    // Also check for (line,col) or (line) pattern
    if let Some((head, tail)) = text.rsplit_once('(') {
        if let Some(inside) = tail.strip_suffix(')') {
            let parts: Vec<&str> = inside.split(',').collect();
            if !parts.is_empty() && parts[0].trim().chars().all(|c| c.is_ascii_digit()) {
                if let Ok(l) = parts[0].trim().parse::<u32>() {
                    line = Some(l);
                    if parts.len() > 1 && parts[1].trim().chars().all(|c| c.is_ascii_digit()) {
                        if let Ok(c) = parts[1].trim().parse::<u32>() {
                            column = Some(c);
                        }
                    }
                    text = head.trim_end().to_string();
                }
            }
        }
    }

    text = text.trim_matches(|c| matches!(c, '\'' | '"' | '`' | '(' | ')' | '[' | ']' | '<' | '>')).trim().to_string();

    (text, line, column)
}

fn find_entry_in_tree(root: &Path, relative_suffix: &str, prefer_dir: bool) -> Option<PathBuf> {
    let mut stack = vec![root.to_path_buf()];
    let target_norm = relative_suffix.to_ascii_lowercase().replace('\\', "/");
    let target_trimmed = target_norm.trim_start_matches('/').trim_end_matches('/');
    if target_trimmed.is_empty() {
        return None;
    }
    let wants_hidden = target_trimmed.starts_with('.') || target_trimmed.contains("/.");
    let has_slash = target_trimmed.contains('/');
    let suffix_slash = format!("/{}", target_trimmed);
    let bare_name = target_trimmed.rsplit('/').next().unwrap_or(target_trimmed);

    let mut exact_file_suffix = None;
    let mut exact_dir_suffix = None;
    let mut bare_file_name = None;
    let mut bare_dir_name = None;

    while let Some(dir) = stack.pop() {
        let Ok(read_dir) = fs::read_dir(&dir) else { continue };
        for entry in read_dir.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let name_lower = name.to_ascii_lowercase();
            if name == ".git"
                || (!wants_hidden && name.starts_with('.'))
                || name == "node_modules"
                || name == "target"
                || name == "dist"
                || name == "build"
                || name == "coverage"
            {
                continue;
            }
            if path.is_dir() {
                let norm = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
                if exact_dir_suffix.is_none() && (norm.ends_with(&suffix_slash) || norm == target_trimmed) {
                    if let Ok(canon) = path.canonicalize() {
                        if canon.starts_with(root) {
                            exact_dir_suffix = Some(canon);
                            if prefer_dir {
                                break;
                            }
                        }
                    }
                } else if !has_slash && bare_dir_name.is_none() && name_lower == bare_name {
                    if let Ok(canon) = path.canonicalize() {
                        if canon.starts_with(root) {
                            bare_dir_name = Some(canon);
                        }
                    }
                }
                stack.push(path);
            } else if path.is_file() {
                let norm = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
                if exact_file_suffix.is_none() && (norm.ends_with(&suffix_slash) || norm == target_trimmed) {
                    if let Ok(canon) = path.canonicalize() {
                        if canon.starts_with(root) {
                            exact_file_suffix = Some(canon);
                            if !prefer_dir {
                                break;
                            }
                        }
                    }
                }
                if bare_file_name.is_none() && (name_lower == bare_name || norm.ends_with(&format!("/{}", bare_name))) {
                    if let Ok(canon) = path.canonicalize() {
                        if canon.starts_with(root) {
                            bare_file_name = Some(canon);
                        }
                    }
                }
            }
        }
        if (prefer_dir && exact_dir_suffix.is_some()) || (!prefer_dir && exact_file_suffix.is_some()) {
            break;
        }
    }
    if prefer_dir {
        exact_dir_suffix
            .or(bare_dir_name)
            .or(exact_file_suffix)
            .or(bare_file_name)
    } else {
        exact_file_suffix
            .or(exact_dir_suffix)
            .or(bare_file_name)
            .or(bare_dir_name)
    }
}

fn locate_candidate_with_root(root: &Path, candidate: &str) -> Option<(PathBuf, Option<u32>, Option<u32>)> {
    let (stripped_path, line, col) = parse_line_and_strip(candidate);
    let mut clean = stripped_path
        .trim_matches(|c| matches!(c, '\'' | '"' | '`' | '(' | ')' | '[' | ']' | '<' | '>'))
        .trim()
        .trim_end_matches(|c| matches!(c, ',' | ';' | '!' | '?'))
        .to_string();
    if clean.len() > 2 && clean.ends_with('.') && !clean.ends_with("..") {
        clean.pop();
    }

    let wants_dir = clean.ends_with('/') || clean.ends_with('\\');
    let trimmed_slash = clean.trim_end_matches(|c| c == '/' || c == '\\').to_string();
    let mut attempts = vec![
        clean.clone(),
        clean.replace('\\', "/"),
        clean.replace('/', "\\"),
        candidate.to_string(),
    ];
    if !trimmed_slash.is_empty() && !trimmed_slash.ends_with(':') {
        attempts.push(trimmed_slash.clone());
        attempts.push(trimmed_slash.replace('\\', "/"));
    }

    for attempt in &attempts {
        let trimmed_attempt = attempt.trim_matches(|c| matches!(c, '\'' | '"' | '`' | '(' | ')' | '[' | ']' | '<' | '>'));
        if trimmed_attempt.is_empty() {
            continue;
        }
        let raw = PathBuf::from(trimmed_attempt);
        let joined = if raw.is_absolute() { raw } else { root.join(trimmed_attempt) };
        if let Ok(canonical) = joined.canonicalize() {
            if (canonical.is_file() || canonical.is_dir()) && canonical.starts_with(root) {
                if wants_dir && !canonical.is_dir() {
                    continue;
                }
                return Some((canonical, line, col));
            }
        }
    }

    // Match workspace root folder by its own display name (e.g. `kite/` or `kite`)
    let target_norm = clean
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .trim_end_matches('/')
        .to_string();
    if !target_norm.is_empty() && !target_norm.contains('/') {
        if let Some(root_name) = root.file_name().and_then(|n| n.to_str()) {
            if root_name.eq_ignore_ascii_case(&target_norm) {
                return Some((root.to_path_buf(), None, None));
            }
        }
    }

    // Fallback: search for file or folder by suffix or name in workspace tree
    if !target_norm.is_empty() && !target_norm.contains("..") {
        if let Some(found) = find_entry_in_tree(root, &target_norm, wants_dir) {
            return Some((found, line, col));
        }
    }

    None
}

fn remember_file(resource_id: &str, root: &Path, file: &Path) -> Result<(String, String, String), FilesError> {
    let is_dir = file.is_dir();
    let relative = if file == root {
        String::new()
    } else {
        relative_key(root, file)
    };
    let display = file
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(if is_dir { "Workspace" } else { "" })
        .to_string();
    if (!is_dir && relative.is_empty()) || display.is_empty() {
        return Err(FilesError::new(
            "file_link_unresolved",
            "That file link could not be resolved.",
        ));
    }
    let id = entry_id(resource_id, &relative);
    let mut resources = files_resources().lock().unwrap();
    let Some(resource) = resources.get_mut(resource_id) else {
        return Err(FilesError::new(
            "file_link_unavailable",
            "File links are unavailable for this workspace.",
        ));
    };
    let mut cursor = file.to_path_buf();
    loop {
        let rel = relative_key(root, &cursor);
        let entry = entry_id(resource_id, &rel);
        resource.entries.insert(entry, (cursor.clone(), cursor.is_dir()));
        if &cursor == root {
            break;
        }
        let Some(parent) = cursor.parent() else { break };
        if parent == cursor {
            break;
        }
        cursor = parent.to_path_buf();
    }
    Ok((id, relative, display))
}

fn resolve_link(req: &Value) -> Result<Value, FilesError> {
    if let Some(version) = req.get("supportedSchemaVersion").and_then(|value| value.as_i64()) {
        if version != 1 {
            return Err(FilesError::new("invalid_request", "That file link request is invalid."));
        }
    }
    let candidate = req
        .get("candidate")
        .and_then(|value| value.as_str())
        .ok_or_else(|| FilesError::new("invalid_request", "That file link request is invalid."))?;
    let candidate = candidate_text(candidate)?;

    let mut direct_workspace_id = req
        .get("origin")
        .and_then(|origin| origin_workspace_id(origin).ok());

    if direct_workspace_id.is_none() {
        if let Some(ws_val) = req.get("workspaceId").and_then(|v| v.as_str()) {
            if !ws_val.is_empty() {
                direct_workspace_id = Some(ws_val.to_string());
            }
        }
    }

    // Attempt 1: If we have a direct workspace ID, try locating in that workspace
    let mut resolved: Option<(String, PathBuf, PathBuf, Option<u32>, Option<u32>)> = None;

    if let Some(ws_id) = &direct_workspace_id {
        if let Ok(root) = workspace_root(ws_id) {
            if let Some((file, line, col)) = locate_candidate_with_root(&root, &candidate) {
                resolved = Some((ws_id.clone(), root, file, line, col));
            }
        }
    }

    // Attempt 2: If candidate is absolute or workspace lookup didn't match, check all registered workspaces
    if resolved.is_none() {
        let (raw_path, line, col) = parse_line_and_strip(&candidate);
        let raw_buf = PathBuf::from(&raw_path);
        let all_paths = all_workspace_paths();

        for (ws_id, path_str) in all_paths {
            let ws_root = PathBuf::from(&path_str);
            if let Ok(canon_root) = ws_root.canonicalize() {
                if let Some((file, found_line, found_col)) = locate_candidate_with_root(&canon_root, &candidate) {
                    resolved = Some((ws_id, canon_root, file, found_line.or(line), found_col.or(col)));
                    break;
                }
                if raw_buf.is_absolute() {
                    if let Ok(canon_file) = raw_buf.canonicalize() {
                        if (canon_file.is_file() || canon_file.is_dir()) && canon_file.starts_with(&canon_root) {
                            resolved = Some((ws_id, canon_root, canon_file, line, col));
                            break;
                        }
                    }
                }
            }
        }
    }

    // Attempt 3: If candidate points to an existing file anywhere on disk (e.g. Temp/clipboard image, external file)
    if resolved.is_none() {
        let (raw_path, line, col) = parse_line_and_strip(&candidate);
        let mut clean = raw_path
            .trim_matches(|c| matches!(c, '\'' | '"' | '`' | '(' | ')' | '[' | ']' | '<' | '>'))
            .trim()
            .to_string();

        if (clean.starts_with('/') || clean.starts_with('\\'))
            && clean.len() >= 3
            && clean.chars().nth(2) == Some(':')
        {
            clean = clean[1..].to_string();
        }

        let raw_buf = PathBuf::from(&clean);
        let mut canon_opt = if raw_buf.is_absolute() {
            raw_buf.canonicalize().ok()
        } else {
            None
        };

        if canon_opt.is_none() {
            if let Ok(temp_canon) = std::env::temp_dir().join(&clean).canonicalize() {
                if temp_canon.is_file() {
                    canon_opt = Some(temp_canon);
                }
            }
        }

        if let Some(canon_file) = canon_opt {
            if canon_file.is_file() {
                let (ws_id, ws_root) = if let Some(ws_id) = direct_workspace_id.as_ref() {
                    let r = workspace_root(ws_id).unwrap_or_else(|_| canon_file.parent().unwrap_or(&canon_file).to_path_buf());
                    (ws_id.clone(), r)
                } else if let Some((first_id, first_path)) = all_workspace_paths().into_iter().find(|(_, p)| std::path::Path::new(p).is_dir()) {
                    let r = PathBuf::from(first_path).canonicalize().unwrap_or_else(|_| canon_file.parent().unwrap_or(&canon_file).to_path_buf());
                    (first_id, r)
                } else {
                    let r = canon_file.parent().unwrap_or(&canon_file).to_path_buf();
                    ("global-files".to_string(), r)
                };
                resolved = Some((ws_id, ws_root, canon_file, line, col));
            }
        }
    }

    let Some((workspace_id, root, file, line, column)) = resolved else {
        return Err(FilesError::new(
            "file_link_unresolved",
            "That file link could not be resolved.",
        ));
    };

    let existing = {
        let resources = files_resources().lock().unwrap();
        resources
            .iter()
            .find(|(_, resource)| resource.workspace_id == workspace_id)
            .map(|(id, _)| id.clone())
    };
    let ensured = ensure_files(&workspace_id, existing.as_deref())?;
    let resource_id = ensured
        .get("resourceId")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_string();
    if resource_id.is_empty() {
        return Err(FilesError::new(
            "file_link_unavailable",
            "File links are unavailable for this workspace.",
        ));
    }
    let (entry_id, relative, display) = remember_file(&resource_id, &root, &file)?;
    let is_dir = file.is_dir();
    let kind = if is_dir { "directory" } else { "file" };
    let byte_size = if is_dir {
        None
    } else {
        fs::metadata(&file).ok().map(|meta| meta.len())
    };
    Ok(json!({
        "schemaVersion": 1,
        "workspaceId": workspace_id,
        "resourceId": resource_id,
        "entryId": entry_id,
        "kind": kind,
        "relativePath": relative,
        "displayName": display,
        "byteSize": byte_size,
        "line": if is_dir { None } else { line },
        "column": if is_dir { None } else { column }
    }))
}

#[tauri::command]
pub fn ensure_files_resource(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str());
    ensure_files(workspace_id, resource_id)
}

#[tauri::command]
pub fn list_files_directory(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
    let parent_id = req
        .and_then(|r| r.get("parentEntryId").or_else(|| r.get("entryId")))
        .and_then(|v| v.as_str());
    list_files(workspace_id, resource_id, parent_id)
}

#[tauri::command]
pub fn read_files_text(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
    let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
    read_text(workspace_id, resource_id, entry_id)
}

#[tauri::command]
pub fn save_files_text(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
    let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
    let expected = req
        .and_then(|r| r.get("expectedRevision").or_else(|| r.get("revision")))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let text = req.and_then(|r| r.get("text")).and_then(|v| v.as_str()).unwrap_or("");
    save_text(workspace_id, resource_id, entry_id, expected, text)
}

#[tauri::command]
pub fn read_files_preview(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
    let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
    read_preview(workspace_id, resource_id, entry_id)
}

#[tauri::command]
pub fn read_files_media_info(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
    let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
    read_media_info(workspace_id, resource_id, entry_id)
}

#[tauri::command]
pub fn create_files_entry(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
    let parent_id = req
        .and_then(|r| r.get("parentEntryId"))
        .and_then(|v| v.as_str());
    let name = req.and_then(|r| r.get("name")).and_then(|v| v.as_str()).unwrap_or("");
    let kind = req.and_then(|r| r.get("kind")).and_then(|v| v.as_str()).unwrap_or("file");
    create_entry(workspace_id, resource_id, parent_id, name, kind)
}

#[tauri::command]
pub fn rename_files_entry(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
    let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
    let new_name = req.and_then(|r| r.get("newName")).and_then(|v| v.as_str()).unwrap_or("");
    rename_entry(workspace_id, resource_id, entry_id, new_name)
}

#[tauri::command]
pub fn delete_files_entry(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
    let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
    delete_entry(workspace_id, resource_id, entry_id)
}

#[tauri::command]
pub fn close_files_resource(request: Option<Value>) -> Value {
    let resource_id = body(&request)
        .and_then(|req| req.get("resourceId"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    close_files(resource_id)
}

const WORKSPACE_ENTRIES_MAX_DEPTH: usize = 10;
const WORKSPACE_ENTRIES_MAX_VISITED: usize = 15_000;
const WORKSPACE_ENTRIES_DEFAULT_MAX_FOLDERS: usize = 2000;
const WORKSPACE_ENTRIES_DEFAULT_MAX_FILES: usize = 4000;

fn should_skip_workspace_index_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | "coverage"
            | ".next"
            | ".turbo"
            | ".nuxt"
            | "__pycache__"
            | ".venv"
            | "venv"
            | "out"
            | ".cache"
            | "test-results"
            | ".parcel-cache"
    )
}

fn list_workspace_entries_for_root(
    root: &Path,
    max_folders: usize,
    max_files: usize,
) -> (Vec<String>, Vec<String>, Vec<String>, bool) {
    let mut top_level_folders: Vec<String> = Vec::new();
    let mut folders: Vec<String> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    let mut truncated = false;
    let mut visited: usize = 0;

    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
    queue.push_back((root.to_path_buf(), 0));

    while let Some((dir, depth)) = queue.pop_front() {
        if visited >= WORKSPACE_ENTRIES_MAX_VISITED {
            truncated = true;
            break;
        }
        let Ok(read_dir) = fs::read_dir(&dir) else {
            continue;
        };

        let mut dir_children: Vec<(String, PathBuf, bool)> = Vec::new();
        for entry in read_dir.flatten() {
            visited += 1;
            if visited > WORKSPACE_ENTRIES_MAX_VISITED {
                truncated = true;
                break;
            }
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let name_os = entry.file_name();
            let Some(name) = name_os.to_str() else { continue };
            if !display_name_ok(name) {
                continue;
            }
            let is_dir = ft.is_dir();
            if is_dir && should_skip_workspace_index_dir(name) {
                continue;
            }
            let path = entry.path();
            if !is_dir && !ft.is_file() {
                continue;
            }
            dir_children.push((name.to_string(), path, is_dir));
        }

        dir_children.sort_by(|a, b| {
            b.2.cmp(&a.2)
                .then_with(|| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()))
                .then_with(|| a.0.cmp(&b.0))
        });

        for (name, path, is_dir) in dir_children {
            let Ok(canonical) = path.canonicalize() else {
                continue;
            };
            if !canonical.starts_with(root) {
                continue;
            }
            let rel = relative_key(root, &canonical);
            if rel.is_empty() {
                continue;
            }
            if is_dir {
                if depth == 0 {
                    top_level_folders.push(name);
                }
                if folders.len() < max_folders {
                    folders.push(rel);
                } else {
                    truncated = true;
                }
                if depth + 1 < WORKSPACE_ENTRIES_MAX_DEPTH {
                    queue.push_back((canonical, depth + 1));
                }
            } else if files.len() < max_files {
                files.push(rel);
            } else {
                truncated = true;
            }
        }
    }

    top_level_folders.sort_by(|a, b| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()).then_with(|| a.cmp(b)));
    (top_level_folders, folders, files, truncated)
}

#[tauri::command]
pub fn list_workspace_entries(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request);
    let workspace_id = req
        .and_then(|r| r.get("workspaceId"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if workspace_id.is_empty() {
        return Err(FilesError::new("invalid_request", "workspaceId is required."));
    }
    let max_folders = req
        .and_then(|r| r.get("maxFolders"))
        .and_then(|v| v.as_u64())
        .map(|n| (n as usize).clamp(1, 5000))
        .unwrap_or(WORKSPACE_ENTRIES_DEFAULT_MAX_FOLDERS);
    let max_files = req
        .and_then(|r| r.get("maxFiles"))
        .and_then(|v| v.as_u64())
        .map(|n| (n as usize).clamp(1, 10_000))
        .unwrap_or(WORKSPACE_ENTRIES_DEFAULT_MAX_FILES);

    let root = workspace_root(workspace_id)?;
    let root_path_norm = root
        .to_string_lossy()
        .replace('\\', "/")
        .trim_start_matches("//?/")
        .trim_end_matches('/')
        .to_string();
    let root_name = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    let (top_level_folders, folders, files, truncated) =
        list_workspace_entries_for_root(&root, max_folders, max_files);

    Ok(json!({
        "schemaVersion": 1,
        "workspaceId": workspace_id,
        "rootPath": root_path_norm,
        "rootName": root_name,
        "topLevelFolders": top_level_folders,
        "folders": folders,
        "files": files,
        "truncated": truncated
    }))
}

#[tauri::command]
pub fn resolve_file_link(request: Option<Value>) -> Result<Value, FilesError> {
    let req = body(&request).ok_or_else(|| FilesError::new("invalid_request", "That file link request is invalid."))?;
    resolve_link(req)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_line_and_strip_plain() {
        let (path, line, col) = parse_line_and_strip("README.md");
        assert_eq!(path, "README.md");
        assert_eq!(line, None);
        assert_eq!(col, None);
    }

    #[test]
    fn test_parse_line_and_strip_with_line_and_col() {
        let (path, line, col) = parse_line_and_strip("src/components/views/FilesView.tsx:120:5");
        assert_eq!(path, "src/components/views/FilesView.tsx");
        assert_eq!(line, Some(120));
        assert_eq!(col, Some(5));
    }

    #[test]
    fn test_parse_line_and_strip_with_quotes_and_brackets() {
        let (path, line, col) = parse_line_and_strip("(\"src/App.tsx:42\")");
        assert_eq!(path, "src/App.tsx");
        assert_eq!(line, Some(42));
        assert_eq!(col, None);
    }

    #[test]
    fn test_parse_line_and_strip_markdown_anchor() {
        let (path, line, col) = parse_line_and_strip("src/main.rs#L85-L100");
        assert_eq!(path, "src/main.rs");
        assert_eq!(line, Some(85));
        assert_eq!(col, None);
    }

    #[test]
    fn test_locate_candidate_with_root_bare_and_case_insensitive() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .to_path_buf();
        let canon_root = root.canonicalize().unwrap();

        // Direct root file
        let direct = locate_candidate_with_root(&canon_root, "README.md");
        assert!(direct.is_some(), "README.md should be located");

        // Relative path with line
        let rel = locate_candidate_with_root(&canon_root, "src/App.tsx:10");
        assert!(rel.is_some(), "src/App.tsx should be located");
        let (path, line, _) = rel.unwrap();
        assert!(path.ends_with("App.tsx"));
        assert_eq!(line, Some(10));

        // Bare filename without directory
        let bare = locate_candidate_with_root(&canon_root, "FilesView.tsx");
        assert!(bare.is_some(), "Bare FilesView.tsx should be found via tree search");

        // Case-insensitive bare filename
        let lower = locate_candidate_with_root(&canon_root, "filesview.tsx");
        assert!(lower.is_some(), "Case-insensitive filesview.tsx should be found");
    }

    #[test]
    fn test_resolve_link_and_preview_external_temp_image() {
        let temp_dir = std::env::temp_dir();
        let sub_dir = temp_dir.join("kite-clipboard-test");
        let _ = fs::create_dir_all(&sub_dir);
        let test_file = sub_dir.join("sample-preview-test.png");
        let dummy_png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82";
        fs::write(&test_file, dummy_png_bytes).unwrap();

        let req = json!({
            "supportedSchemaVersion": 1,
            "origin": { "kind": "global" },
            "candidate": format!("'{}'", test_file.to_string_lossy())
        });

        let res = resolve_link(&req).expect("External temp image should resolve");
        assert_eq!(res.get("kind").unwrap().as_str().unwrap(), "file");
        assert_eq!(res.get("displayName").unwrap().as_str().unwrap(), "sample-preview-test.png");
        let ws_id = res.get("workspaceId").unwrap().as_str().unwrap();
        let resource_id = res.get("resourceId").unwrap().as_str().unwrap();
        let entry_id = res.get("entryId").unwrap().as_str().unwrap();

        let preview = read_preview(ws_id, resource_id, entry_id).expect("Preview should be readable");
        assert_eq!(preview.get("mime").unwrap().as_str().unwrap(), "image/png");
        assert!(!preview.get("base64").unwrap().as_str().unwrap().is_empty());

        let _ = fs::remove_file(test_file);
        let _ = fs::remove_dir(sub_dir);
    }

    fn register_temp_resource(prefix: &str) -> (String, String, String, PathBuf) {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let canon = dir.canonicalize().unwrap();
        let ws_id = format!("test-ws-{}", Uuid::new_v4());
        let res_id = Uuid::new_v4().to_string();
        let root_id = entry_id(&res_id, "");
        let mut entries = HashMap::new();
        entries.insert(root_id.clone(), (canon.clone(), true));
        files_resources().lock().unwrap().insert(
            res_id.clone(),
            FilesResource {
                workspace_id: ws_id.clone(),
                root: canon.clone(),
                root_entry_id: root_id.clone(),
                entries,
            },
        );
        (ws_id, res_id, root_id, canon)
    }

    #[test]
    fn test_parse_byte_range_variants() {
        assert_eq!(parse_byte_range("bytes=0-9", 100), Ok(Some((0, 9))));
        assert_eq!(parse_byte_range("bytes=10-", 100), Ok(Some((10, 99))));
        assert_eq!(parse_byte_range("bytes=-5", 100), Ok(Some((95, 99))));
        assert_eq!(parse_byte_range("bytes=0-500", 100), Ok(Some((0, 99))));
        assert_eq!(parse_byte_range("items=0-5", 100), Ok(None));
        assert_eq!(parse_byte_range("bytes=100-110", 100), Err(()));
        assert_eq!(parse_byte_range("bytes=20-10", 100), Err(()));
        assert_eq!(parse_byte_range("bytes=0-0", 0), Err(()));
        assert_eq!(parse_byte_range("bytes=-0", 100), Err(()));
    }

    #[test]
    fn test_parse_media_protocol_segments_encoded_and_raw() {
        assert_eq!(
            parse_media_protocol_segments("/res-1%2Fent-2%2Fmy%20video.mp4"),
            Some(("res-1".to_string(), "ent-2".to_string()))
        );
        assert_eq!(
            parse_media_protocol_segments("/res-1/ent-2/demo.webm"),
            Some(("res-1".to_string(), "ent-2".to_string()))
        );
        assert_eq!(parse_media_protocol_segments("/../secret"), None);
        assert_eq!(parse_media_protocol_segments("/only-one"), None);
    }

    #[test]
    fn test_handle_media_protocol_range_head_and_security() {
        let (ws_id, res_id, root_id, root) = register_temp_resource("kite-media-test");
        let mp4_path = root.join("demo.mp4");
        let txt_path = root.join("secret.env");
        let payload = b"0123456789ABCDEFGHIJ";
        fs::write(&mp4_path, payload).unwrap();
        fs::write(&txt_path, b"SECRET=1").unwrap();

        let listed = list_files(&ws_id, &res_id, Some(&root_id)).unwrap();
        let entries = listed["entries"].as_array().unwrap();
        let mp4_id = entries
            .iter()
            .find(|e| e["displayName"] == "demo.mp4")
            .unwrap()["entryId"]
            .as_str()
            .unwrap()
            .to_string();
        let env_id = entries
            .iter()
            .find(|e| e["displayName"] == "secret.env")
            .unwrap()["entryId"]
            .as_str()
            .unwrap()
            .to_string();

        // read_media_info succeeds for mp4 and rejects .env
        let info = read_media_info(&ws_id, &res_id, &mp4_id).unwrap();
        assert_eq!(info["kind"], "video");
        assert_eq!(info["mime"], "video/mp4");
        assert_eq!(info["byteSize"], payload.len() as u64);
        assert!(read_media_info(&ws_id, &res_id, &env_id).is_err());

        // Range 206 Partial Content
        let req = tauri::http::Request::builder()
            .method("GET")
            .uri(format!("http://kite-media.localhost/{res_id}%2F{mp4_id}%2Fdemo.mp4"))
            .header(tauri::http::header::RANGE, "bytes=4-9")
            .body(Vec::new())
            .unwrap();
        let resp = handle_media_protocol_request(req);
        assert_eq!(resp.status(), tauri::http::StatusCode::PARTIAL_CONTENT);
        assert_eq!(resp.body().as_slice(), b"456789");
        assert_eq!(
            resp.headers().get(tauri::http::header::CONTENT_RANGE).unwrap(),
            "bytes 4-9/20"
        );
        assert_eq!(
            resp.headers().get(tauri::http::header::CONTENT_TYPE).unwrap(),
            "video/mp4"
        );

        // HEAD returns headers and empty body
        let head_req = tauri::http::Request::builder()
            .method("HEAD")
            .uri(format!("http://kite-media.localhost/{res_id}/{mp4_id}/demo.mp4"))
            .body(Vec::new())
            .unwrap();
        let head_resp = handle_media_protocol_request(head_req);
        assert_eq!(head_resp.status(), tauri::http::StatusCode::OK);
        assert!(head_resp.body().is_empty());
        assert_eq!(
            head_resp.headers().get(tauri::http::header::CONTENT_LENGTH).unwrap(),
            "20"
        );

        // Out-of-bounds range -> 416
        let bad_range = tauri::http::Request::builder()
            .method("GET")
            .uri(format!("http://kite-media.localhost/{res_id}/{mp4_id}"))
            .header(tauri::http::header::RANGE, "bytes=999-1000")
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            handle_media_protocol_request(bad_range).status(),
            tauri::http::StatusCode::RANGE_NOT_SATISFIABLE
        );

        // Non-media file (.env) -> 415 Unsupported Media Type
        let env_req = tauri::http::Request::builder()
            .method("GET")
            .uri(format!("http://kite-media.localhost/{res_id}/{env_id}"))
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            handle_media_protocol_request(env_req).status(),
            tauri::http::StatusCode::UNSUPPORTED_MEDIA_TYPE
        );

        // Unknown entry -> 404
        let missing_req = tauri::http::Request::builder()
            .method("GET")
            .uri(format!("http://kite-media.localhost/{res_id}/does-not-exist"))
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            handle_media_protocol_request(missing_req).status(),
            tauri::http::StatusCode::NOT_FOUND
        );

        close_files(&res_id);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_list_files_sorts_folders_first_alphabetically() {
        let (ws_id, res_id, root_id, root) = register_temp_resource("kite-sort-test");
        fs::write(root.join("zebra.txt"), b"z").unwrap();
        fs::write(root.join("Alpha.txt"), b"a").unwrap();
        fs::create_dir(root.join("zeta-dir")).unwrap();
        fs::create_dir(root.join("Beta-dir")).unwrap();

        let listed = list_files(&ws_id, &res_id, Some(&root_id)).unwrap();
        let names: Vec<&str> = listed["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["displayName"].as_str().unwrap())
            .collect();
        assert_eq!(names, vec!["Beta-dir", "zeta-dir", "Alpha.txt", "zebra.txt"]);

        close_files(&res_id);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_create_rename_and_delete_entries_with_guards() {
        let (ws_id, res_id, root_id, root) = register_temp_resource("kite-crud-test");

        // Reject invalid / traversal names
        assert!(create_entry(&ws_id, &res_id, Some(&root_id), "../escape.txt", "file").is_err());
        assert!(create_entry(&ws_id, &res_id, Some(&root_id), "bad:name.txt", "file").is_err());

        // Create folder and nested file
        let created_dir = create_entry(&ws_id, &res_id, Some(&root_id), "assets", "directory").unwrap();
        let dir_id = created_dir["entry"]["entryId"].as_str().unwrap().to_string();
        let created_file = create_entry(&ws_id, &res_id, Some(&dir_id), "clip.mp4", "file").unwrap();
        let file_id = created_file["entry"]["entryId"].as_str().unwrap().to_string();
        assert!(root.join("assets").join("clip.mp4").is_file());

        // Duplicate rejected
        assert!(create_entry(&ws_id, &res_id, Some(&dir_id), "clip.mp4", "file").is_err());

        // Rename file
        let renamed_file = rename_entry(&ws_id, &res_id, &file_id, "intro.mp4").unwrap();
        let new_file_id = renamed_file["entry"]["entryId"].as_str().unwrap().to_string();
        assert_eq!(renamed_file["relativePath"], "assets/intro.mp4");
        assert!(root.join("assets").join("intro.mp4").is_file());

        // Rename folder remaps descendant entries
        let renamed_dir = rename_entry(&ws_id, &res_id, &dir_id, "media").unwrap();
        let new_dir_id = renamed_dir["entry"]["entryId"].as_str().unwrap().to_string();
        let moved_file_id = entry_id(&res_id, "media/intro.mp4");
        assert!(read_media_info(&ws_id, &res_id, &moved_file_id).is_ok());
        assert!(read_media_info(&ws_id, &res_id, &new_file_id).is_err());

        // Root cannot be renamed or deleted
        assert!(rename_entry(&ws_id, &res_id, &root_id, "other").is_err());
        assert!(delete_entry(&ws_id, &res_id, &root_id).is_err());

        // Delete file then folder
        let del_file = delete_entry(&ws_id, &res_id, &moved_file_id).unwrap();
        assert_eq!(del_file["deleted"], true);
        assert!(!root.join("media").join("intro.mp4").exists());

        let del_dir = delete_entry(&ws_id, &res_id, &new_dir_id).unwrap();
        assert_eq!(del_dir["deleted"], true);
        assert!(!root.join("media").exists());

        close_files(&res_id);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_locate_candidate_resolves_workspace_folders_and_blocks_escape() {
        let (ws_id, res_id, root_id, root) = register_temp_resource("kite-folder-link-test");
        fs::create_dir_all(root.join("src").join("components").join("views").join("files")).unwrap();
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::create_dir_all(root.join(".agents").join("skills")).unwrap();
        fs::write(root.join("src").join("App.tsx"), b"export const App = () => null;").unwrap();

        // Relative multi-segment folder
        let (views_path, line, col) = locate_candidate_with_root(&root, "src/components/views")
            .expect("Relative nested folder should resolve");
        assert!(views_path.is_dir());
        assert_eq!(views_path, root.join("src").join("components").join("views"));
        assert_eq!((line, col), (None, None));

        // Trailing slash top-level folder and dotted folder
        let (docs_path, _, _) = locate_candidate_with_root(&root, "docs/")
            .expect("Trailing slash top-level folder should resolve");
        assert!(docs_path.is_dir());
        assert_eq!(docs_path, root.join("docs"));

        let (skills_path, _, _) = locate_candidate_with_root(&root, ".agents/skills/")
            .expect("Hidden folder path should resolve");
        assert!(skills_path.is_dir());
        assert_eq!(skills_path, root.join(".agents").join("skills"));

        // Suffix folder match in tree
        let (suffix_dir, _, _) = locate_candidate_with_root(&root, "views/files")
            .expect("Nested suffix folder should resolve via tree search");
        assert!(suffix_dir.is_dir());
        assert_eq!(suffix_dir, root.join("src").join("components").join("views").join("files"));

        // Workspace root itself
        let (root_match, _, _) = locate_candidate_with_root(&root, ".")
            .expect("Workspace root '.' should resolve");
        assert_eq!(root_match, root);

        // Reject traversal escape outside workspace root
        assert!(
            locate_candidate_with_root(&root, "..").is_none(),
            "Parent traversal outside workspace root must be rejected"
        );

        // Remember folder and root in resource entries cleanly
        let (dir_id, dir_rel, dir_name) =
            remember_file(&res_id, &root, &views_path).expect("Folder should be remembered");
        assert_eq!(dir_rel, "src/components/views");
        assert_eq!(dir_name, "views");
        assert!(!dir_id.is_empty());

        let (rem_root_id, root_rel, _) =
            remember_file(&res_id, &root, &root).expect("Workspace root should be remembered");
        assert_eq!(rem_root_id, root_id);
        assert_eq!(root_rel, "");

        // Listed directory entries via remembered folder entryId should work
        let listed = list_files(&ws_id, &res_id, Some(&dir_id)).expect("Remembered folder should list");
        let names: Vec<&str> = listed["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["displayName"].as_str().unwrap())
            .collect();
        assert_eq!(names, vec!["files"]);

        close_files(&res_id);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_resolve_link_rejects_external_directory_outside_workspaces() {
        let external_dir = std::env::temp_dir().join(format!("kite-ext-dir-{}", Uuid::new_v4()));
        fs::create_dir_all(&external_dir).unwrap();

        let req = json!({
            "supportedSchemaVersion": 1,
            "origin": { "kind": "global" },
            "candidate": external_dir.to_string_lossy().to_string()
        });
        assert!(
            resolve_link(&req).is_err(),
            "External directory outside registered workspaces should not resolve into Files"
        );

        let _ = fs::remove_dir_all(&external_dir);
    }

    #[test]
    fn test_locate_candidate_trailing_slash_prefers_directory_and_root_name() {
        let (_ws_id, res_id, _root_id, root) = register_temp_resource("kite-dir-pref");
        fs::create_dir_all(root.join("src").join("docs")).unwrap();
        fs::write(root.join("src").join("docs.ts"), "export {};").unwrap();
        fs::create_dir_all(root.join(".agents").join("skills")).unwrap();

        // Trailing slash prefers directory `src/docs` over file `src/docs.ts`
        let (dir_match, _, _) =
            locate_candidate_with_root(&root, "docs/").expect("docs/ should resolve to directory");
        assert!(dir_match.is_dir());
        assert_eq!(dir_match, root.join("src").join("docs"));

        // Matching the workspace root's own name resolves to root directory
        let root_name = root.file_name().unwrap().to_string_lossy().to_string();
        let (root_by_name, _, _) = locate_candidate_with_root(&root, &format!("{root_name}/"))
            .expect("Workspace root name with slash should resolve to root");
        assert_eq!(root_by_name, root);

        close_files(&res_id);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_list_workspace_entries_collects_folders_files_and_skips_heavy_dirs() {
        let (_ws_id, res_id, _root_id, root) = register_temp_resource("kite-ws-entries");
        fs::create_dir_all(root.join("src").join("components").join("views")).unwrap();
        fs::create_dir_all(root.join(".agents").join("skills")).unwrap();
        fs::create_dir_all(root.join("node_modules").join("pkg")).unwrap();
        fs::create_dir_all(root.join(".git").join("objects")).unwrap();
        fs::create_dir_all(root.join("target").join("debug")).unwrap();
        fs::write(root.join("README.md"), "# Test").unwrap();
        fs::write(root.join("src").join("App.tsx"), "export {};").unwrap();
        fs::write(root.join("node_modules").join("pkg").join("index.js"), "").unwrap();

        let (top_level, folders, files, truncated) = list_workspace_entries_for_root(&root, 100, 100);
        assert!(!truncated);
        assert_eq!(top_level, vec![".agents".to_string(), "src".to_string()]);
        assert!(folders.contains(&"src".to_string()));
        assert!(folders.contains(&"src/components".to_string()));
        assert!(folders.contains(&"src/components/views".to_string()));
        assert!(folders.contains(&".agents/skills".to_string()));
        assert!(!folders.iter().any(|f| f.starts_with("node_modules") || f.starts_with(".git") || f.starts_with("target")));
        assert!(files.contains(&"README.md".to_string()));
        assert!(files.contains(&"src/App.tsx".to_string()));
        assert!(!files.iter().any(|f| f.starts_with("node_modules")));

        close_files(&res_id);
        let _ = fs::remove_dir_all(&root);
    }
}
