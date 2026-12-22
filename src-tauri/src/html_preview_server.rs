use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use uuid::Uuid;

const PREVIEW_PREFIX: &str = "/__kite_preview/";
const MAX_PREVIEW_SESSIONS: usize = 16;
const MAX_REQUEST_BYTES: usize = 16 * 1024;
const MAX_ASSET_BYTES: u64 = 25 * 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(5);

static SESSION_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalHtmlPreviewSession {
    pub session_id: String,
    pub url: String,
    pub entry_file: String,
    pub root_dir: String,
    pub port: u16,
}

struct ActiveSession {
    info: LocalHtmlPreviewSession,
    token: String,
    canonical_entry: PathBuf,
    seq: u64,
    shutdown: Option<oneshot::Sender<()>>,
}

fn sessions() -> &'static Mutex<HashMap<String, ActiveSession>> {
    static MAP: OnceLock<Mutex<HashMap<String, ActiveSession>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_html_extension(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    matches!(ext.as_str(), "html" | "htm" | "xhtml")
}

fn content_type_for(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "xhtml" => "application/xhtml+xml; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "application/javascript; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "txt" | "md" => "text/plain; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn percent_encode_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for byte in segment.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push_str(&format!("{byte:02X}"));
        }
    }
    out
}

fn percent_decode_utf8(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            let val = ((hi << 4) | lo) as u8;
            if val == 0 {
                return None;
            }
            out.push(val);
            i += 3;
        } else {
            if bytes[i] == 0 {
                return None;
            }
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn resolve_safe_asset_path(root_dir: &Path, decoded_rel: &str) -> Option<PathBuf> {
    if decoded_rel.is_empty()
        || decoded_rel.contains('\0')
        || decoded_rel.contains('\\')
        || decoded_rel.starts_with('/')
    {
        return None;
    }

    let mut joined = root_dir.to_path_buf();
    let mut segment_count = 0usize;
    for segment in decoded_rel.split('/') {
        if segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.starts_with('.')
            || segment.contains(':')
        {
            return None;
        }
        joined.push(segment);
        segment_count += 1;
    }
    if segment_count == 0 {
        return None;
    }

    let canonical = std::fs::canonicalize(&joined).ok()?;
    if !canonical.starts_with(root_dir) || !canonical.is_file() {
        return None;
    }
    Some(canonical)
}

fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
}

async fn write_http_response(
    stream: &mut TcpStream,
    status_line: &str,
    content_type: &str,
    body: &[u8],
    head_only: bool,
    extra_headers: &str,
) {
    let header = format!(
        "HTTP/1.1 {status_line}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Cache-Control: no-store\r\n\
         Referrer-Policy: no-referrer\r\n\
         {extra_headers}\
         Connection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes()).await;
    if !head_only && !body.is_empty() {
        let _ = stream.write_all(body).await;
    }
    let _ = stream.flush().await;
}

async fn handle_connection(mut stream: TcpStream, root_dir: Arc<PathBuf>, expected_token: Arc<str>) {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let read_res = tokio::time::timeout(READ_TIMEOUT, async {
        loop {
            let n = stream.read(&mut chunk).await.ok()?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() >= MAX_REQUEST_BYTES {
                break;
            }
        }
        Some(())
    })
    .await;
    if !matches!(read_res, Ok(Some(()))) || buf.is_empty() {
        return;
    }

    let request_text = String::from_utf8_lossy(&buf);
    let Some(first_line) = request_text.lines().next() else {
        write_http_response(&mut stream, "400 Bad Request", "text/plain; charset=utf-8", b"Bad Request", false, "").await;
        return;
    };
    let mut parts = first_line.split_whitespace();
    let Some(method) = parts.next() else {
        write_http_response(&mut stream, "400 Bad Request", "text/plain; charset=utf-8", b"Bad Request", false, "").await;
        return;
    };
    let Some(target) = parts.next() else {
        write_http_response(&mut stream, "400 Bad Request", "text/plain; charset=utf-8", b"Bad Request", false, "").await;
        return;
    };

    let head_only = match method {
        "GET" => false,
        "HEAD" => true,
        _ => {
            write_http_response(
                &mut stream,
                "405 Method Not Allowed",
                "text/plain; charset=utf-8",
                b"Method Not Allowed",
                false,
                "Allow: GET, HEAD\r\n",
            )
            .await;
            return;
        }
    };

    let path_only = target.split(['?', '#']).next().unwrap_or("");
    let Some(after_prefix) = path_only.strip_prefix(PREVIEW_PREFIX) else {
        write_http_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", head_only, "").await;
        return;
    };
    let Some((token, raw_rel)) = after_prefix.split_once('/') else {
        write_http_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", head_only, "").await;
        return;
    };
    if token != expected_token.as_ref() {
        write_http_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", head_only, "").await;
        return;
    }

    let Some(decoded_rel) = percent_decode_utf8(raw_rel) else {
        write_http_response(&mut stream, "400 Bad Request", "text/plain; charset=utf-8", b"Bad Request", head_only, "").await;
        return;
    };
    let Some(asset_path) = resolve_safe_asset_path(root_dir.as_ref(), &decoded_rel) else {
        write_http_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", head_only, "").await;
        return;
    };

    let Ok(meta) = std::fs::metadata(&asset_path) else {
        write_http_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", head_only, "").await;
        return;
    };
    if meta.len() > MAX_ASSET_BYTES {
        write_http_response(
            &mut stream,
            "413 Payload Too Large",
            "text/plain; charset=utf-8",
            b"File too large",
            head_only,
            "",
        )
        .await;
        return;
    }

    let Ok(bytes) = tokio::fs::read(&asset_path).await else {
        write_http_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", head_only, "").await;
        return;
    };
    let mime = content_type_for(&asset_path);
    write_http_response(&mut stream, "200 OK", mime, &bytes, head_only, "").await;
}

pub(crate) async fn start_session_for_path(
    target_path: PathBuf,
) -> Result<LocalHtmlPreviewSession, String> {
    let canonical_entry = std::fs::canonicalize(&target_path)
        .map_err(|e| format!("HTML file not found: {e}"))?;
    if !canonical_entry.is_file() {
        return Err("Preview target is not a file.".to_string());
    }
    if !is_html_extension(&canonical_entry) {
        return Err("Only .html, .htm, and .xhtml files can be previewed.".to_string());
    }
    let root_dir = canonical_entry
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "Could not determine parent directory for HTML file.".to_string())?;
    let entry_name = canonical_entry
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "HTML filename must be valid UTF-8.".to_string())?
        .to_string();

    // Reuse an active session for the same canonical file path.
    if let Ok(mut map) = sessions().lock() {
        if let Some(existing) = map.values_mut().find(|s| s.canonical_entry == canonical_entry) {
            existing.seq = SESSION_SEQ.fetch_add(1, Ordering::Relaxed);
            return Ok(existing.info.clone());
        }
    }

    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| format!("Failed to bind local preview server: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read local preview port: {e}"))?
        .port();
    let session_id = Uuid::new_v4().to_string();
    let token = Uuid::new_v4().simple().to_string();
    let encoded_entry = percent_encode_segment(&entry_name);
    let url = format!("http://127.0.0.1:{port}{PREVIEW_PREFIX}{token}/{encoded_entry}");
    let info = LocalHtmlPreviewSession {
        session_id: session_id.clone(),
        url,
        entry_file: clean_display_path(&canonical_entry),
        root_dir: clean_display_path(&root_dir),
        port,
    };

    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
    let root_arc = Arc::new(root_dir);
    let token_arc: Arc<str> = Arc::from(token.as_str());
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => break,
                accepted = listener.accept() => {
                    match accepted {
                        Ok((stream, _addr)) => {
                            let r = Arc::clone(&root_arc);
                            let t = Arc::clone(&token_arc);
                            tokio::spawn(async move {
                                handle_connection(stream, r, t).await;
                            });
                        }
                        Err(_) => break,
                    }
                }
            }
        }
    });

    let mut evicted_shutdown = None;
    if let Ok(mut map) = sessions().lock() {
        if map.len() >= MAX_PREVIEW_SESSIONS {
            if let Some(oldest_id) = map
                .iter()
                .min_by_key(|(_, s)| s.seq)
                .map(|(k, _)| k.clone())
            {
                if let Some(mut old) = map.remove(&oldest_id) {
                    evicted_shutdown = old.shutdown.take();
                }
            }
        }
        map.insert(
            session_id,
            ActiveSession {
                info: info.clone(),
                token,
                canonical_entry,
                seq: SESSION_SEQ.fetch_add(1, Ordering::Relaxed),
                shutdown: Some(shutdown_tx),
            },
        );
    }
    if let Some(tx) = evicted_shutdown {
        let _ = tx.send(());
    }

    Ok(info)
}

pub(crate) fn stop_session_by_id(session_id: &str) -> bool {
    let trimmed = session_id.trim();
    if trimmed.is_empty() {
        return false;
    }
    let removed = sessions().lock().ok().and_then(|mut map| map.remove(trimmed));
    if let Some(mut session) = removed {
        if let Some(tx) = session.shutdown.take() {
            let _ = tx.send(());
        }
        let _ = &session.token;
        return true;
    }
    false
}

#[tauri::command]
pub async fn start_local_html_preview(
    request: Option<serde_json::Value>,
) -> Result<LocalHtmlPreviewSession, String> {
    let req = crate::persist::body(&request);
    let path_str = req
        .and_then(|r| r.get("path").or_else(|| r.get("filePath")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let workspace_id = req
        .and_then(|r| r.get("workspaceId"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let relative_path = req
        .and_then(|r| r.get("relativePath").or_else(|| r.get("candidate")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let resolved = crate::resolve_confined_workspace_target(
        path_str,
        workspace_id,
        relative_path,
        false,
    )?;
    start_session_for_path(resolved).await
}

#[tauri::command]
pub fn stop_local_html_preview(request: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    let req = crate::persist::body(&request);
    let session_id = req
        .and_then(|r| r.get("sessionId"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let stopped = stop_session_by_id(session_id);
    Ok(serde_json::json!({ "ok": true, "stopped": stopped }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn raw_http_request(port: u16, req: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect to preview server");
        stream.write_all(req.as_bytes()).await.expect("write req");
        let mut out = Vec::new();
        stream.read_to_end(&mut out).await.expect("read resp");
        String::from_utf8_lossy(&out).into_owned()
    }

    #[tokio::test]
    async fn serves_html_and_sibling_assets_and_blocks_traversal_and_dotfiles() {
        let root = std::env::temp_dir().join(format!("kite-html-preview-{}", Uuid::new_v4()));
        let assets = root.join("assets");
        std::fs::create_dir_all(&assets).expect("create temp dirs");
        let entry = root.join("index.html");
        std::fs::write(&entry, "<html><head><link rel=\"stylesheet\" href=\"assets/site.css\"></head><body>Hi</body></html>").expect("write html");
        std::fs::write(assets.join("site.css"), "body { color: teal; }").expect("write css");
        std::fs::write(root.join(".env"), "SECRET=nope").expect("write dotfile");
        let outside = root.parent().unwrap().join(format!("kite-outside-{}.txt", Uuid::new_v4()));
        std::fs::write(&outside, "OUTSIDE_SECRET").expect("write outside file");

        let s1 = start_session_for_path(entry.clone()).await.expect("start session");
        let s2 = start_session_for_path(entry.clone()).await.expect("reuse session");
        assert_eq!(s1.session_id, s2.session_id);
        assert_eq!(s1.url, s2.url);
        assert!(s1.url.starts_with("http://127.0.0.1:"));

        let prefix = s1
            .url
            .strip_prefix(&format!("http://127.0.0.1:{}", s1.port))
            .unwrap()
            .strip_suffix("index.html")
            .unwrap();

        let ok_html = raw_http_request(
            s1.port,
            &format!("GET {prefix}index.html HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
        )
        .await;
        assert!(ok_html.starts_with("HTTP/1.1 200 OK"), "{ok_html}");
        assert!(ok_html.contains("text/html; charset=utf-8"));
        assert!(ok_html.contains("X-Content-Type-Options: nosniff"));
        assert!(ok_html.contains("assets/site.css"));

        let ok_css = raw_http_request(
            s1.port,
            &format!("GET {prefix}assets/site.css HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
        )
        .await;
        assert!(ok_css.starts_with("HTTP/1.1 200 OK"), "{ok_css}");
        assert!(ok_css.contains("text/css; charset=utf-8"));
        assert!(ok_css.contains("color: teal"));

        // Reject wrong token
        let wrong_token = raw_http_request(
            s1.port,
            "GET /__kite_preview/badtoken/index.html HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await;
        assert!(wrong_token.starts_with("HTTP/1.1 404 Not Found"), "{wrong_token}");

        // Reject dotfiles
        let dotfile = raw_http_request(
            s1.port,
            &format!("GET {prefix}.env HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
        )
        .await;
        assert!(dotfile.starts_with("HTTP/1.1 404 Not Found"), "{dotfile}");
        assert!(!dotfile.contains("SECRET=nope"));

        // Reject traversal (raw and percent-encoded)
        let outside_name = outside.file_name().unwrap().to_string_lossy();
        for bad_path in [
            format!("{prefix}../{outside_name}"),
            format!("{prefix}%2e%2e/{outside_name}"),
            format!("{prefix}assets%5c..%5c.env"),
        ] {
            let res = raw_http_request(
                s1.port,
                &format!("GET {bad_path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
            )
            .await;
            assert!(
                res.starts_with("HTTP/1.1 404 Not Found") || res.starts_with("HTTP/1.1 400 Bad Request"),
                "expected block for {bad_path}, got {res}"
            );
            assert!(!res.contains("OUTSIDE_SECRET"));
        }

        // Reject non-GET/HEAD methods
        let post = raw_http_request(
            s1.port,
            &format!("POST {prefix}index.html HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\n\r\n"),
        )
        .await;
        assert!(post.starts_with("HTTP/1.1 405 Method Not Allowed"), "{post}");

        // Reject non-HTML entry file
        let err = start_session_for_path(assets.join("site.css")).await;
        assert!(err.is_err(), "non-HTML entry file must be rejected");

        // Stop cleanly
        assert!(stop_session_by_id(&s1.session_id));
        assert!(!stop_session_by_id(&s1.session_id));

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_file(&outside);
    }
}
