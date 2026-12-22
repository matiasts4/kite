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

fn is_unc_path_str(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.starts_with("\\\\") || trimmed.starts_with("//")
}

fn text_payload(resource_id: &str, entry_id: &str, text: &str, editable: bool) -> Value {
    let bytes = text.as_bytes();
    json!({
        "schemaVersion": 1,
        "resourceId": resource_id,
        "entryId": entry_id,
        "revision": sha256_hex(bytes),
        "encoding": "utf8",
        "lineEnding": line_ending(text),
        "editable": editable,
        "text": text
    })
}

fn entry_path_with_editability(
    workspace_id: &str,
    resource_id: &str,
    entry_id: &str,
    want_dir: bool,
) -> Result<(PathBuf, PathBuf, bool), FilesError> {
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
    let editable = resource.workspace_id != "global-files" && path.starts_with(&resource.root);
    Ok((path.clone(), resource.root.clone(), editable))
}

fn entry_path(workspace_id: &str, resource_id: &str, entry_id: &str, want_dir: bool) -> Result<PathBuf, FilesError> {
    let (path, _, _) = entry_path_with_editability(workspace_id, resource_id, entry_id, want_dir)?;
    Ok(path)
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
    let (path, _, editable) = entry_path_with_editability(workspace_id, resource_id, entry_id, false)?;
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
    Ok(text_payload(resource_id, entry_id, &text, editable))
}

pub fn save_text(workspace_id: &str, resource_id: &str, entry_id: &str, expected_revision: &str, text: &str) -> Result<Value, FilesError> {
    let (path, root, editable) = entry_path_with_editability(workspace_id, resource_id, entry_id, false)?;
    if !editable {
        return Err(FilesError::new(
            "files_root_protected",
            "Saving files outside the workspace root is not allowed.",
        ));
    }
    let canonical = path.canonicalize().map_err(|_| {
        FilesError::new("files_entry_not_found", "That Files entry is no longer available.")
    })?;
    if !canonical.starts_with(&root) {
        return Err(FilesError::new(
            "files_root_protected",
            "Saving files outside the workspace root is not allowed.",
        ));
    }
    let current = fs::read(&canonical).unwrap_or_default();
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
    fs::write(&canonical, text.as_bytes()).map_err(|_| FilesError::new("files_workspace_unavailable", "That workspace folder is unavailable."))?;
    crate::agent_mind::readd_guard::maybe_record_editor_save_for_path(
        &canonical,
        &String::from_utf8_lossy(&current),
        text,
    );
    Ok(text_payload(resource_id, entry_id, text, true))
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

const FIND_ENTRY_MAX_VISITED: usize = 20_000;
const FIND_ENTRY_MAX_DEPTH: usize = 12;

fn target_explicitly_mentions_segment(target_trimmed: &str, segment_lower: &str) -> bool {
    target_trimmed == segment_lower
        || target_trimmed.starts_with(&format!("{segment_lower}/"))
        || target_trimmed.ends_with(&format!("/{segment_lower}"))
        || target_trimmed.contains(&format!("/{segment_lower}/"))
}

fn should_skip_tree_search_dir(name: &str, name_lower: &str, target_trimmed: &str) -> bool {
    if name_lower == ".git" {
        return true;
    }
    if should_skip_workspace_index_dir(name)
        || matches!(name_lower, ".kite" | ".cargo" | ".codegraph")
    {
        return !target_explicitly_mentions_segment(target_trimmed, name_lower);
    }
    if name.starts_with('.') {
        return !target_explicitly_mentions_segment(target_trimmed, name_lower);
    }
    false
}

fn is_absolute_candidate_path(path_str: &str) -> bool {
    if Path::new(path_str).is_absolute() {
        return true;
    }
    let bytes = path_str.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\')
}

fn find_entry_in_tree(root: &Path, relative_suffix: &str, prefer_dir: bool) -> Option<PathBuf> {
    let target_norm = relative_suffix.to_ascii_lowercase().replace('\\', "/");
    let target_trimmed = target_norm.trim_start_matches('/').trim_end_matches('/');
    if target_trimmed.is_empty() || is_absolute_candidate_path(target_trimmed) {
        return None;
    }
    let has_slash = target_trimmed.contains('/');
    let suffix_slash = format!("/{}", target_trimmed);
    let bare_name = target_trimmed.rsplit('/').next().unwrap_or(target_trimmed);

    let mut exact_file_suffix = None;
    let mut exact_dir_suffix = None;
    let mut bare_file_name = None;
    let mut bare_dir_name = None;

    let mut visited: usize = 0;
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
    queue.push_back((root.to_path_buf(), 0));

    while let Some((dir, depth)) = queue.pop_front() {
        if visited >= FIND_ENTRY_MAX_VISITED {
            break;
        }
        let Ok(read_dir) = fs::read_dir(&dir) else { continue };
        for entry in read_dir.flatten() {
            visited += 1;
            if visited > FIND_ENTRY_MAX_VISITED {
                break;
            }
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let name_lower = name.to_ascii_lowercase();
            let is_dir = ft.is_dir();
            if is_dir && should_skip_tree_search_dir(&name, &name_lower, target_trimmed) {
                continue;
            }
            let path = entry.path();
            if is_dir {
                let norm = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
                if exact_dir_suffix.is_none()
                    && (norm.ends_with(&suffix_slash) || norm == target_trimmed)
                {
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
                if depth + 1 < FIND_ENTRY_MAX_DEPTH {
                    queue.push_back((path, depth + 1));
                }
            } else if ft.is_file() {
                let norm = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
                if exact_file_suffix.is_none()
                    && (norm.ends_with(&suffix_slash) || norm == target_trimmed)
                {
                    if let Ok(canon) = path.canonicalize() {
                        if canon.starts_with(root) {
                            exact_file_suffix = Some(canon);
                            if !prefer_dir {
                                break;
                            }
                        }
                    }
                }
                if bare_file_name.is_none()
                    && (name_lower == bare_name || norm.ends_with(&format!("/{}", bare_name)))
                {
                    if let Ok(canon) = path.canonicalize() {
                        if canon.starts_with(root) {
                            bare_file_name = Some(canon);
                        }
                    }
                }
            }
        }
        if (prefer_dir && exact_dir_suffix.is_some())
            || (!prefer_dir && exact_file_suffix.is_some())
        {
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

pub(crate) fn locate_candidate_with_root(root: &Path, candidate: &str) -> Option<(PathBuf, Option<u32>, Option<u32>)> {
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
    let clean_is_absolute =
        is_absolute_candidate_path(&clean) || is_absolute_candidate_path(&trimmed_slash);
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
        if trimmed_attempt.is_empty() || is_unc_path_str(trimmed_attempt) {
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

    // Never fall back to walking a workspace tree for an absolute OS path outside `root`.
    if clean_is_absolute {
        return None;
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
        if &cursor == root || !cursor.starts_with(root) {
            break;
        }
        let Some(parent) = cursor.parent() else { break };
        if parent == cursor || !parent.starts_with(root) {
            break;
        }
        cursor = parent.to_path_buf();
    }
    Ok((id, relative, display))
}

fn fallback_workspace_for_external_file(
    direct_workspace_id: Option<&str>,
    file: &Path,
) -> (String, PathBuf) {
    let parent_fallback = || file.parent().unwrap_or(file).to_path_buf();
    if let Some(ws_id) = direct_workspace_id {
        let root = workspace_root(ws_id).unwrap_or_else(|_| parent_fallback());
        return (ws_id.to_string(), root);
    }
    if let Some((first_id, first_path)) = all_workspace_paths()
        .into_iter()
        .find(|(_, p)| std::path::Path::new(p).is_dir())
    {
        let root = PathBuf::from(first_path)
            .canonicalize()
            .unwrap_or_else(|_| parent_fallback());
        return (first_id, root);
    }
    ("global-files".to_string(), parent_fallback())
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

    // Fast path for absolute OS paths: canonicalize directly and check workspace ownership
    // without ever triggering recursive workspace tree walks.
    let (raw_path, parsed_line, parsed_col) = parse_line_and_strip(&candidate);
    let mut clean_raw = raw_path
        .trim_matches(|c| matches!(c, '\'' | '"' | '`' | '(' | ')' | '[' | ']' | '<' | '>'))
        .trim()
        .trim_end_matches(|c| matches!(c, ',' | ';' | '!' | '?'))
        .to_string();
    if clean_raw.len() > 2 && clean_raw.ends_with('.') && !clean_raw.ends_with("..") {
        clean_raw.pop();
    }
    if is_unc_path_str(&raw_path) || is_unc_path_str(&clean_raw) {
        return Err(FilesError::new(
            "file_link_unresolved",
            "UNC network paths are not supported.",
        ));
    }
    if (clean_raw.starts_with('/') || clean_raw.starts_with('\\'))
        && clean_raw.len() >= 3
        && clean_raw.chars().nth(2) == Some(':')
    {
        clean_raw = clean_raw[1..].to_string();
    }
    if is_unc_path_str(&clean_raw) {
        return Err(FilesError::new(
            "file_link_unresolved",
            "UNC network paths are not supported.",
        ));
    }

    let mut resolved: Option<(String, PathBuf, PathBuf, Option<u32>, Option<u32>)> = None;

    if is_absolute_candidate_path(&clean_raw) {
        let wants_dir = clean_raw.ends_with('/') || clean_raw.ends_with('\\');
        let trimmed_slash = clean_raw
            .trim_end_matches(|c| c == '/' || c == '\\')
            .to_string();
        let canon_opt = PathBuf::from(&clean_raw)
            .canonicalize()
            .ok()
            .or_else(|| {
                if !trimmed_slash.is_empty() && !trimmed_slash.ends_with(':') {
                    PathBuf::from(&trimmed_slash).canonicalize().ok()
                } else {
                    None
                }
            });

        let Some(canon_target) = canon_opt else {
            return Err(FilesError::new(
                "file_link_unresolved",
                "That file link could not be resolved.",
            ));
        };
        if wants_dir && !canon_target.is_dir() {
            return Err(FilesError::new(
                "file_link_unresolved",
                "That file link could not be resolved.",
            ));
        }

        if let Some(ws_id) = &direct_workspace_id {
            if let Ok(root) = workspace_root(ws_id) {
                if canon_target.starts_with(&root) {
                    resolved = Some((ws_id.clone(), root, canon_target.clone(), parsed_line, parsed_col));
                }
            }
        }

        if resolved.is_none() {
            for (ws_id, path_str) in all_workspace_paths() {
                if direct_workspace_id.as_deref() == Some(ws_id.as_str()) {
                    continue;
                }
                if let Ok(canon_root) = PathBuf::from(&path_str).canonicalize() {
                    if canon_target.starts_with(&canon_root) {
                        resolved = Some((ws_id, canon_root, canon_target.clone(), parsed_line, parsed_col));
                        break;
                    }
                }
            }
        }

        if resolved.is_none() && canon_target.is_file() {
            let (ws_id, ws_root) = fallback_workspace_for_external_file(
                direct_workspace_id.as_deref(),
                &canon_target,
            );
            resolved = Some((ws_id, ws_root, canon_target, parsed_line, parsed_col));
        }
    } else {
        // Attempt 1: If we have a direct workspace ID, try locating in that workspace
        if let Some(ws_id) = &direct_workspace_id {
            if let Ok(root) = workspace_root(ws_id) {
                if let Some((file, line, col)) = locate_candidate_with_root(&root, &candidate) {
                    resolved = Some((ws_id.clone(), root, file, line, col));
                }
            }
        }

        // Attempt 2: Check remaining registered workspaces (skipping direct_workspace_id already checked)
        if resolved.is_none() {
            for (ws_id, path_str) in all_workspace_paths() {
                if direct_workspace_id.as_deref() == Some(ws_id.as_str()) {
                    continue;
                }
                if let Ok(canon_root) = PathBuf::from(&path_str).canonicalize() {
                    if let Some((file, found_line, found_col)) =
                        locate_candidate_with_root(&canon_root, &candidate)
                    {
                        resolved = Some((
                            ws_id,
                            canon_root,
                            file,
                            found_line.or(parsed_line),
                            found_col.or(parsed_col),
                        ));
                        break;
                    }
                }
            }
        }

        // Attempt 3: Temp directory fallback for bare temp/clipboard image names
        if resolved.is_none() {
            if let (Ok(temp_root), Ok(temp_canon)) = (
                std::env::temp_dir().canonicalize(),
                std::env::temp_dir().join(&clean_raw).canonicalize(),
            ) {
                if temp_canon.starts_with(&temp_root) && temp_canon.is_file() {
                    let (ws_id, ws_root) = fallback_workspace_for_external_file(
                        direct_workspace_id.as_deref(),
                        &temp_canon,
                    );
                    resolved = Some((ws_id, ws_root, temp_canon, parsed_line, parsed_col));
                }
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

async fn run_blocking_files<F>(task: F) -> Result<Value, FilesError>
where
    F: FnOnce() -> Result<Value, FilesError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|err| FilesError::new("files_task_failed", &format!("Files operation failed: {err}")))?
}

#[tauri::command]
pub async fn ensure_files_resource(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
        let req = body(&request);
        let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
        let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str());
        ensure_files(workspace_id, resource_id)
    })
    .await
}

#[tauri::command]
pub async fn list_files_directory(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
        let req = body(&request);
        let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
        let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
        let parent_id = req
            .and_then(|r| r.get("parentEntryId").or_else(|| r.get("entryId")))
            .and_then(|v| v.as_str());
        list_files(workspace_id, resource_id, parent_id)
    })
    .await
}

#[tauri::command]
pub async fn read_files_text(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
        let req = body(&request);
        let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
        let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
        let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
        read_text(workspace_id, resource_id, entry_id)
    })
    .await
}

#[tauri::command]
pub async fn save_files_text(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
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
    })
    .await
}

#[tauri::command]
pub async fn read_files_preview(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
        let req = body(&request);
        let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
        let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
        let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
        read_preview(workspace_id, resource_id, entry_id)
    })
    .await
}

#[tauri::command]
pub async fn read_files_media_info(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
        let req = body(&request);
        let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
        let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
        let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
        read_media_info(workspace_id, resource_id, entry_id)
    })
    .await
}

#[tauri::command]
pub async fn create_files_entry(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
        let req = body(&request);
        let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
        let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
        let parent_id = req
            .and_then(|r| r.get("parentEntryId"))
            .and_then(|v| v.as_str());
        let name = req.and_then(|r| r.get("name")).and_then(|v| v.as_str()).unwrap_or("");
        let kind = req.and_then(|r| r.get("kind")).and_then(|v| v.as_str()).unwrap_or("file");
        create_entry(workspace_id, resource_id, parent_id, name, kind)
    })
    .await
}

#[tauri::command]
pub async fn rename_files_entry(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
        let req = body(&request);
        let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
        let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
        let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
        let new_name = req.and_then(|r| r.get("newName")).and_then(|v| v.as_str()).unwrap_or("");
        rename_entry(workspace_id, resource_id, entry_id, new_name)
    })
    .await
}

#[tauri::command]
pub async fn delete_files_entry(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
        let req = body(&request);
        let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
        let resource_id = req.and_then(|r| r.get("resourceId")).and_then(|v| v.as_str()).unwrap_or("");
        let entry_id = req.and_then(|r| r.get("entryId")).and_then(|v| v.as_str()).unwrap_or("");
        delete_entry(workspace_id, resource_id, entry_id)
    })
    .await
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
const WORKSPACE_ENTRIES_MAX_VISITED: usize = 30_000;
const WORKSPACE_ENTRIES_DEFAULT_MAX_FOLDERS: usize = 3000;
const WORKSPACE_ENTRIES_DEFAULT_MAX_FILES: usize = 8000;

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
            | ".svelte-kit"
            | ".vite"
            | ".swc"
            | ".expo"
            | ".gradle"
            | ".idea"
            | ".codegraph"
            | ".playwright"
            | "playwright-report"
            | "storybook-static"
            | "__pycache__"
            | ".pytest_cache"
            | ".mypy_cache"
            | ".ruff_cache"
            | ".venv"
            | "venv"
            | "out"
            | ".cache"
            | "test-results"
            | ".parcel-cache"
    )
}

fn should_skip_workspace_index_rel(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        ".kite/worktrees"
            | ".kite/scratch"
            | ".kite/tools"
            | ".kite/cache"
            | ".kite/art-archive"
            | ".kite/diagnostics"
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
                .then_with(|| a.0.starts_with('.').cmp(&b.0.starts_with('.')))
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
            if is_dir && should_skip_workspace_index_rel(&rel) {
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
pub async fn list_workspace_entries(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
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
            .map(|n| (n as usize).clamp(1, 8000))
            .unwrap_or(WORKSPACE_ENTRIES_DEFAULT_MAX_FOLDERS);
        let max_files = req
            .and_then(|r| r.get("maxFiles"))
            .and_then(|v| v.as_u64())
            .map(|n| (n as usize).clamp(1, 15_000))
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
    })
    .await
}

#[tauri::command]
pub async fn resolve_file_link(request: Option<Value>) -> Result<Value, FilesError> {
    run_blocking_files(move || {
        let req = body(&request).ok_or_else(|| {
            FilesError::new("invalid_request", "That file link request is invalid.")
        })?;
        resolve_link(req)
    })
    .await
}

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;
