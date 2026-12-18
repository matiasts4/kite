//! Loopback file server for the local update feed.
//! Binds 127.0.0.1:9101 and serves the repo `feed/` directory.
//! The running app must not spawn a Node process for this.

use std::fs::File;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const FEED_ADDR: &str = "127.0.0.1:9101";

static STARTED: AtomicBool = AtomicBool::new(false);

pub fn ensure_local_feed() {
    if feed_port_open() {
        return;
    }
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        if let Err(err) = serve() {
            crate::logger::log_trace(&format!("local feed: {err}"));
            STARTED.store(false, Ordering::SeqCst);
        }
    });
}

fn feed_port_open() -> bool {
    let Ok(addr) = FEED_ADDR.parse() else {
        return false;
    };
    TcpStream::connect_timeout(&addr, Duration::from_millis(60)).is_ok()
}

fn serve() -> Result<(), String> {
    let listener = TcpListener::bind(FEED_ADDR).map_err(|err| err.to_string())?;
    crate::logger::log_trace(&format!("local feed: listening on {FEED_ADDR}"));
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else {
            continue;
        };
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let _ = handle_connection(&mut stream);
    }
    Ok(())
}

fn handle_connection(stream: &mut TcpStream) -> Result<(), String> {
    let mut buf = [0u8; 4096];
    let n = stream.read(&mut buf).map_err(|err| err.to_string())?;
    if n == 0 {
        return Ok(());
    }
    let text = String::from_utf8_lossy(&buf[..n]);
    let mut lines = text.lines();
    let request = lines.next().unwrap_or("");
    let origin = extract_origin(&text);
    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("/");
    let path = raw_path.split('?').next().unwrap_or("/");

    if method == "OPTIONS" {
        let _ = write_headers(stream, 204, "text/plain", 0, origin, true);
        return Ok(());
    }
    if method != "GET" && method != "HEAD" {
        let _ = write_headers(stream, 405, "text/plain", 0, origin, false);
        return Ok(());
    }
    if path == "/health" {
        let body = b"ok";
        write_headers(stream, 200, "text/plain", body.len(), origin, false)?;
        if method != "HEAD" {
            let _ = stream.write_all(body);
        }
        return Ok(());
    }

    let Some(root) = resolve_feed_dir() else {
        let _ = write_headers(stream, 404, "text/plain", 0, origin, false);
        return Ok(());
    };
    let Some(file_path) = feed_file_for_url(&root, path) else {
        let _ = write_headers(stream, 404, "text/plain", 0, origin, false);
        return Ok(());
    };
    let mut file = File::open(&file_path).map_err(|err| err.to_string())?;
    let meta = file.metadata().map_err(|err| err.to_string())?;
    let len = meta.len() as usize;
    let content_type = content_type_for(&file_path);
    write_headers(stream, 200, content_type, len, origin, false)?;
    if method != "HEAD" {
        let mut body = Vec::with_capacity(len.min(1024 * 1024));
        file.read_to_end(&mut body).map_err(|err| err.to_string())?;
        let _ = stream.write_all(&body);
    }
    Ok(())
}

pub fn extract_origin(request_text: &str) -> Option<&str> {
    for line in request_text.lines().skip(1) {
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("origin") {
                return Some(value.trim());
            }
        }
    }
    None
}

pub fn is_allowed_feed_origin(origin: &str) -> bool {
    if origin == "tauri://localhost"
        || origin == "http://tauri.localhost"
        || origin == "https://tauri.localhost"
    {
        return true;
    }
    let Some(rest) = origin.strip_prefix("http://") else {
        return false;
    };
    let (host, port) = match rest.split_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (rest, None),
    };
    if host != "127.0.0.1" && !host.eq_ignore_ascii_case("localhost") {
        return false;
    }
    match port {
        None => true,
        Some(p) => !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit()),
    }
}

fn write_headers(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    len: usize,
    origin: Option<&str>,
    no_body: bool,
) -> Result<(), String> {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Error",
    };
    let cors_headers = match origin.filter(|o| is_allowed_feed_origin(o)) {
        Some(allowed) => format!("Access-Control-Allow-Origin: {allowed}\r\nVary: Origin\r\n"),
        None => String::new(),
    };
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\n{cors_headers}Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nContent-Type: {content_type}\r\nContent-Length: {len}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(response.as_bytes())
        .map_err(|err| err.to_string())?;
    let _ = no_body;
    Ok(())
}

fn content_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
    {
        "json" => "application/json; charset=utf-8",
        "exe" => "application/octet-stream",
        "sig" => "text/plain",
        _ => "application/octet-stream",
    }
}

pub fn resolve_feed_dir() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(explicit) = std::env::var("KITE_LOCAL_FEED_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("feed"));
            candidates.push(dir.join("..").join("..").join("feed"));
            candidates.push(dir.join("..").join("..").join("..").join("feed"));
        }
    }
    if cfg!(debug_assertions) {
        if let Ok(cwd) = std::env::current_dir() {
            candidates.push(cwd.join("feed"));
            candidates.push(cwd.join("..").join("feed"));
        }
    }
    candidates.into_iter().find(|path| path.is_dir())
}

/// Join `url_path` onto `root`. Parent segments, absolute paths, and symlink escapes are rejected.
pub fn feed_file_for_url(root: &Path, url_path: &str) -> Option<PathBuf> {
    let decoded = percent_decode(url_path);
    let trimmed = decoded.trim_start_matches('/');
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let canon_root = std::fs::canonicalize(root).ok()?;
    let mut out = canon_root.clone();
    for component in Path::new(trimmed).components() {
        match component {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            _ => return None,
        }
    }
    let canon_out = std::fs::canonicalize(&out).ok()?;
    if !canon_out.starts_with(&canon_root) {
        return None;
    }
    if canon_out.is_file() {
        Some(canon_out)
    } else {
        None
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(value) = u8::from_str_radix(
                std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or(""),
                16,
            ) {
                out.push(value);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn feed_path_rejects_parent_segments() {
        let root = std::env::temp_dir().join(format!("kite-feed-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("studio")).unwrap();
        fs::write(root.join("studio").join("latest.json"), b"{}").unwrap();
        fs::write(root.join("secret.txt"), b"nope").unwrap();

        assert!(feed_file_for_url(&root, "/studio/../../secret.txt").is_none());
        assert!(feed_file_for_url(&root, "/../secret.txt").is_none());
        assert!(feed_file_for_url(&root, "/%2e%2e/secret.txt").is_none());
        assert!(feed_file_for_url(&root, "/studio/latest.json")
            .unwrap()
            .ends_with("latest.json"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn feed_cors_allows_only_tauri_and_loopback_origins() {
        assert!(is_allowed_feed_origin("tauri://localhost"));
        assert!(is_allowed_feed_origin("http://tauri.localhost"));
        assert!(is_allowed_feed_origin("https://tauri.localhost"));
        assert!(is_allowed_feed_origin("http://127.0.0.1:1420"));
        assert!(is_allowed_feed_origin("http://localhost:1430"));
        assert!(is_allowed_feed_origin("http://localhost"));

        assert!(!is_allowed_feed_origin("*"));
        assert!(!is_allowed_feed_origin("null"));
        assert!(!is_allowed_feed_origin("https://evil.example"));
        assert!(!is_allowed_feed_origin("http://127.0.0.1.evil.example:1420"));
        assert!(!is_allowed_feed_origin("https://127.0.0.1:1420"));
    }

    #[test]
    fn extract_origin_reads_case_insensitive_header() {
        let req = "GET /health HTTP/1.1\r\nHost: 127.0.0.1:9101\r\noRiGiN: http://127.0.0.1:1420\r\n\r\n";
        assert_eq!(extract_origin(req), Some("http://127.0.0.1:1420"));
        let req_no_origin = "GET /health HTTP/1.1\r\nHost: 127.0.0.1:9101\r\n\r\n";
        assert_eq!(extract_origin(req_no_origin), None);
    }
}
