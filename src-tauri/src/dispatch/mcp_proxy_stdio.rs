//! Transparent stdio-to-HTTP MCP proxy (`kite mcp-proxy`).
//!
//! Bridges standard MCP stdio clients to Kite's pooled HTTP Hub
//! (`POST /mcp/pool/<server>`), enforces zero-spawn `slim` tier stubbing, and
//! falls back cleanly to spawning the wrapped stdio command when no live hub is
//! reachable.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde_json::{json, Value};

const HUB_PROBE_TIMEOUT: Duration = Duration::from_millis(150);
const HUB_CONNECT_TIMEOUT: Duration = Duration::from_millis(500);
const HUB_IO_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_HTTP_HEADER_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpProxyArgs {
    pub server_name: String,
    pub fallback_cmd: Option<String>,
    pub fallback_args: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyHubEndpoint {
    pub port: u16,
    pub token: String,
}

pub fn parse_mcp_proxy_args(args: &[String]) -> Result<McpProxyArgs, String> {
    let mut server_name: Option<String> = None;
    let mut fallback_cmd: Option<String> = None;
    let mut fallback_args: Vec<String> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--" {
            if let Some(cmd) = args.get(i + 1).map(|s| s.trim()).filter(|s| !s.is_empty()) {
                fallback_cmd = Some(cmd.to_string());
                fallback_args = args[i + 2..].to_vec();
            }
            break;
        }
        if arg == "--name" {
            let val = args
                .get(i + 1)
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Missing value for --name".to_string())?;
            server_name = Some(val.to_string());
            i += 2;
            continue;
        }
        if let Some(val) = arg.strip_prefix("--name=") {
            let trimmed = val.trim();
            if trimmed.is_empty() {
                return Err("Empty value for --name=".to_string());
            }
            server_name = Some(trimmed.to_string());
            i += 1;
            continue;
        }
        return Err(format!("Unknown argument '{arg}' for mcp-proxy"));
    }

    let name = server_name.ok_or_else(|| {
        "Usage: kite mcp-proxy --name <server> -- <fallback-cmd> [fallback-args...]".to_string()
    })?;
    if name.contains('/') {
        return Err(format!("Invalid MCP server name '{name}'"));
    }

    Ok(McpProxyArgs {
        server_name: name,
        fallback_cmd,
        fallback_args,
    })
}

const SLIM_CORE_ALLOWLIST: &[&str] = &["kite-dispatch", "kite-memory", "codegraph"];

fn is_core_slim_mcp_server(server_name: &str) -> bool {
    let lower = server_name.trim().to_ascii_lowercase();
    SLIM_CORE_ALLOWLIST
        .iter()
        .any(|allowed| lower == *allowed || lower.starts_with(&format!("{allowed}_")))
}

pub fn should_stub_slim_tier(
    server_name: &str,
    daemon_tier: Option<&str>,
    allow_list: Option<&str>,
) -> bool {
    let is_slim = daemon_tier
        .map(str::trim)
        .is_some_and(|t| t.eq_ignore_ascii_case("slim"));
    if !is_slim {
        return false;
    }
    let clean_server = server_name.trim();
    if is_core_slim_mcp_server(clean_server) {
        return false;
    }
    let allowed = allow_list.unwrap_or("").split(',').any(|entry| {
        let trimmed = entry.trim();
        !trimmed.is_empty() && trimmed.eq_ignore_ascii_case(clean_server)
    });
    !allowed
}

pub fn parse_hub_endpoint_json(raw: &str) -> Option<ProxyHubEndpoint> {
    let val: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    let token = val
        .get("token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let port = val
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .and_then(|url| {
            url.strip_prefix("http://127.0.0.1:")
                .or_else(|| url.strip_prefix("https://127.0.0.1:"))
                .and_then(|rest| rest.split('/').next())
                .and_then(|p| p.trim().parse::<u16>().ok())
        })
        .or_else(|| {
            val.get("port")
                .and_then(Value::as_u64)
                .and_then(|p| u16::try_from(p).ok())
        })
        .filter(|p| *p > 0)?;

    Some(ProxyHubEndpoint { port, token })
}

pub fn probe_live_hub_endpoint(hub_file: &Path) -> Option<ProxyHubEndpoint> {
    let raw = std::fs::read_to_string(hub_file).ok()?;
    let endpoint = parse_hub_endpoint_json(&raw)?;
    let addr = SocketAddr::from(([127, 0, 0, 1], endpoint.port));
    TcpStream::connect_timeout(&addr, HUB_PROBE_TIMEOUT)
        .ok()
        .map(|_| endpoint)
}

fn handle_slim_jsonrpc_message(server_name: &str, msg: &Value) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");

    let Some(req_id) = id else {
        // Notification (e.g. notifications/initialized) -> no response.
        return None;
    };

    match method {
        "initialize" => {
            let protocol_version = msg
                .pointer("/params/protocolVersion")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("2024-11-05");
            Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": protocol_version,
                    "capabilities": {
                        "tools": {},
                        "resources": {},
                        "prompts": {}
                    },
                    "serverInfo": {
                        "name": format!("kite-mcp-proxy-slim:{server_name}"),
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            }))
        }
        "ping" => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {}
        })),
        "tools/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": { "tools": [] }
        })),
        "resources/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": { "resources": [] }
        })),
        "prompts/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": { "prompts": [] }
        })),
        _ => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {
                "code": -32601,
                "message": format!("MCP server '{server_name}' is disabled in slim daemon tier")
            }
        })),
    }
}

pub fn run_slim_stdio_loop<R: BufRead, W: Write>(
    server_name: &str,
    mut reader: R,
    mut writer: W,
) -> std::io::Result<()> {
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.read_line(&mut line)?;
        if n == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resp = match serde_json::from_str::<Value>(trimmed) {
            Ok(msg) => handle_slim_jsonrpc_message(server_name, &msg),
            Err(err) => Some(json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32700, "message": format!("Parse error: {err}") }
            })),
        };
        if let Some(payload) = resp {
            let encoded = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string());
            writeln!(writer, "{encoded}")?;
            writer.flush()?;
        }
    }
    Ok(())
}

fn sanitize_header_value(raw: &str) -> String {
    raw.chars()
        .filter(|&c| c != '\r' && c != '\n')
        .collect::<String>()
        .trim()
        .to_string()
}

fn find_header_end(buf: &[u8]) -> Option<(usize, usize)> {
    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
        return Some((pos, 4));
    }
    if let Some(pos) = buf.windows(2).position(|w| w == b"\n\n") {
        return Some((pos, 2));
    }
    None
}

fn decode_chunked_body(raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut pos = 0;
    let mut out = Vec::new();
    loop {
        let Some(rel_end) = raw[pos..].windows(2).position(|w| w == b"\r\n") else {
            return Err("Incomplete chunked HTTP response".to_string());
        };
        let size_line = String::from_utf8_lossy(&raw[pos..pos + rel_end]);
        let hex = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(hex, 16)
            .map_err(|_| "Invalid HTTP chunk size".to_string())?;
        pos += rel_end + 2;
        if size == 0 {
            break;
        }
        if pos + size + 2 > raw.len() {
            return Err("Truncated HTTP chunk payload".to_string());
        }
        out.extend_from_slice(&raw[pos..pos + size]);
        pos += size + 2;
    }
    Ok(out)
}

fn post_jsonrpc_to_hub(
    endpoint: &ProxyHubEndpoint,
    server_name: &str,
    session_id: Option<&str>,
    workspace_path: Option<&str>,
    body_bytes: &[u8],
) -> Result<(u16, Vec<u8>), String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], endpoint.port));
    let mut stream = TcpStream::connect_timeout(&addr, HUB_CONNECT_TIMEOUT)
        .map_err(|err| format!("Failed connecting to MCP Hub ({addr}): {err}"))?;
    let _ = stream.set_read_timeout(Some(HUB_IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(HUB_IO_TIMEOUT));

    let mut req = format!(
        "POST /mcp/pool/{server_name} HTTP/1.1\r\n\
         Host: 127.0.0.1:{}\r\n\
         Authorization: Bearer {}\r\n\
         Content-Type: application/json\r\n\
         Accept: application/json\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n",
        endpoint.port,
        sanitize_header_value(&endpoint.token),
        body_bytes.len()
    );
    if let Some(sid) = session_id.map(sanitize_header_value).filter(|s| !s.is_empty()) {
        req.push_str(&format!("Mcp-Session-Id: {sid}\r\n"));
    }
    if let Some(ws) = workspace_path
        .map(sanitize_header_value)
        .filter(|s| !s.is_empty())
    {
        req.push_str(&format!("X-Kite-Workspace-Path: {ws}\r\n"));
    }
    req.push_str("\r\n");

    stream
        .write_all(req.as_bytes())
        .and_then(|_| stream.write_all(body_bytes))
        .and_then(|_| stream.flush())
        .map_err(|err| format!("Failed sending request to MCP Hub: {err}"))?;

    let mut raw_resp = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let (hdr_end, sep_len) = loop {
        if let Some(found) = find_header_end(&raw_resp) {
            break found;
        }
        if raw_resp.len() > MAX_HTTP_HEADER_BYTES {
            return Err("MCP Hub HTTP response headers too large".to_string());
        }
        let n = stream
            .read(&mut chunk)
            .map_err(|err| format!("Failed reading MCP Hub HTTP headers: {err}"))?;
        if n == 0 {
            return Err("MCP Hub closed connection before HTTP headers completed".to_string());
        }
        raw_resp.extend_from_slice(&chunk[..n]);
    };

    let header_str = String::from_utf8_lossy(&raw_resp[..hdr_end]);
    let mut lines = header_str.lines();
    let status_line = lines
        .next()
        .ok_or_else(|| "Empty HTTP status line from MCP Hub".to_string())?;
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| format!("Invalid HTTP status line from MCP Hub: {status_line}"))?;

    let mut content_length: Option<usize> = None;
    let mut is_chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            if key.eq_ignore_ascii_case("content-length") {
                content_length = val.parse::<usize>().ok();
            } else if key.eq_ignore_ascii_case("transfer-encoding")
                && val.to_ascii_lowercase().contains("chunked")
            {
                is_chunked = true;
            }
        }
    }

    let mut body = raw_resp[hdr_end + sep_len..].to_vec();
    if is_chunked {
        stream
            .read_to_end(&mut body)
            .map_err(|err| format!("Failed reading chunked HTTP body from MCP Hub: {err}"))?;
        body = decode_chunked_body(&body)?;
    } else if let Some(expected) = content_length {
        while body.len() < expected {
            let n = stream
                .read(&mut chunk)
                .map_err(|err| format!("Failed reading HTTP body from MCP Hub: {err}"))?;
            if n == 0 {
                return Err("MCP Hub closed connection before Content-Length".to_string());
            }
            body.extend_from_slice(&chunk[..n]);
        }
        body.truncate(expected);
    } else {
        stream
            .read_to_end(&mut body)
            .map_err(|err| format!("Failed reading HTTP body from MCP Hub: {err}"))?;
    }

    Ok((status, body))
}

pub fn run_http_stdio_bridge<R: BufRead, W: Write>(
    endpoint: &ProxyHubEndpoint,
    server_name: &str,
    session_id: Option<&str>,
    workspace_path: Option<&str>,
    mut reader: R,
    mut writer: W,
) -> std::io::Result<()> {
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.read_line(&mut line)?;
        if n == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let parsed: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                let resp = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {err}") }
                });
                writeln!(writer, "{resp}")?;
                writer.flush()?;
                continue;
            }
        };
        let req_id = parsed.get("id").cloned();

        let response_to_emit: Option<Value> = match post_jsonrpc_to_hub(
            endpoint,
            server_name,
            session_id,
            workspace_path,
            trimmed.as_bytes(),
        ) {
            Ok((202, _)) => None,
            Ok((status, body)) => {
                if req_id.is_none() && (200..300).contains(&status) && body.is_empty() {
                    None
                } else if let Ok(json_body) = serde_json::from_slice::<Value>(&body) {
                    if json_body.get("jsonrpc").is_some() {
                        Some(json_body)
                    } else {
                        req_id.map(|id| {
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "error": {
                                    "code": -32000,
                                    "message": format!("MCP Hub returned HTTP {status}: {json_body}")
                                }
                            })
                        })
                    }
                } else {
                    req_id.map(|id| {
                        let body_text = String::from_utf8_lossy(&body);
                        json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": {
                                "code": -32000,
                                "message": format!("MCP Hub returned HTTP {status}: {body_text}")
                            }
                        })
                    })
                }
            }
            Err(err) => req_id.map(|id| {
                json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32000, "message": err }
                })
            }),
        };

        if let Some(payload) = response_to_emit {
            let encoded = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string());
            writeln!(writer, "{encoded}")?;
            writer.flush()?;
        }
    }
    Ok(())
}

#[cfg(windows)]
fn resolve_windows_cmd_shim(cmd: &str) -> Option<String> {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = Path::new(trimmed);
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        if ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat") {
            return Some(trimmed.to_string());
        }
        return None;
    }
    let lower = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(trimmed)
        .to_ascii_lowercase();
    if matches!(lower.as_str(), "npm" | "npx") {
        return Some(trimmed.to_string());
    }
    // If bare command name resolves to a .cmd/.bat shim on PATH (e.g. `codegraph` -> `codegraph.cmd`)
    // rather than an .exe, run it through `cmd /D /S /C`.
    if !trimmed.contains('\\') && !trimmed.contains('/') {
        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                if dir.join(format!("{trimmed}.exe")).is_file() {
                    return None;
                }
                for ext in ["cmd", "bat"] {
                    let candidate = dir.join(format!("{trimmed}.{ext}"));
                    if candidate.is_file() {
                        return Some(candidate.to_string_lossy().into_owned());
                    }
                }
            }
        }
    }
    None
}

#[cfg(windows)]
fn quote_windows_cmd_token(token: &str) -> String {
    if !token.is_empty() && !token.chars().any(|c| c == ' ' || c == '\t' || c == '"') {
        return token.to_string();
    }
    let mut out = String::with_capacity(token.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in token.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            out.extend(std::iter::repeat('\\').take(backslashes * 2 + 1));
            out.push('"');
            backslashes = 0;
        } else {
            out.extend(std::iter::repeat('\\').take(backslashes));
            out.push(ch);
            backslashes = 0;
        }
    }
    out.extend(std::iter::repeat('\\').take(backslashes * 2));
    out.push('"');
    out
}

pub(crate) fn build_fallback_command(cmd: &str, args: &[String]) -> std::process::Command {
    #[cfg(windows)]
    if let Some(shim) = resolve_windows_cmd_shim(cmd) {
        use std::os::windows::process::CommandExt as _;
        let mut inner = quote_windows_cmd_token(&shim);
        for arg in args {
            inner.push(' ');
            inner.push_str(&quote_windows_cmd_token(arg));
        }
        let mut command = crate::hidden_exec::hidden_command("cmd");
        command.args(["/D", "/S", "/C"]).raw_arg(format!("\"{inner}\""));
        return command;
    }

    let mut command = crate::hidden_exec::hidden_command(cmd);
    command.args(args);
    command
}

pub fn run_fallback_child(cmd: &str, args: &[String]) -> i32 {
    let mut command = build_fallback_command(cmd, args);
    command
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    match command.status() {
        Ok(status) => status.code().unwrap_or(1),
        Err(err) => {
            eprintln!("kite mcp-proxy failed to spawn fallback '{cmd}': {err}");
            1
        }
    }
}

fn current_session_id_from_env() -> Option<String> {
    std::env::var("KITE_THREAD_ID")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            std::env::var("KITE_SESSION_ID")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
}

fn current_workspace_path_from_cwd() -> Option<String> {
    std::env::current_dir()
        .ok()
        .map(|p| p.to_string_lossy().trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn run_mcp_proxy_cli(args: &[String]) -> i32 {
    let parsed = match parse_mcp_proxy_args(args) {
        Ok(p) => p,
        Err(msg) => {
            eprintln!("{msg}");
            return 2;
        }
    };

    let daemon_tier = std::env::var("KITE_DAEMON_TIER").ok();
    let slim_allow = std::env::var("KITE_SLIM_ALLOW_MCP").ok();
    if should_stub_slim_tier(
        &parsed.server_name,
        daemon_tier.as_deref(),
        slim_allow.as_deref(),
    ) {
        let stdin = std::io::stdin();
        let stdout = std::io::stdout();
        return match run_slim_stdio_loop(
            &parsed.server_name,
            BufReader::new(stdin.lock()),
            stdout.lock(),
        ) {
            Ok(()) => 0,
            Err(err) => {
                eprintln!("kite mcp-proxy slim stdio loop failed: {err}");
                1
            }
        };
    }

    let hub_file = crate::persist::roaming_app_dir().join("mcp-hub.json");
    if let Some(endpoint) = probe_live_hub_endpoint(&hub_file) {
        let session_id = current_session_id_from_env();
        let workspace_path = current_workspace_path_from_cwd();
        let stdin = std::io::stdin();
        let stdout = std::io::stdout();
        return match run_http_stdio_bridge(
            &endpoint,
            &parsed.server_name,
            session_id.as_deref(),
            workspace_path.as_deref(),
            BufReader::new(stdin.lock()),
            stdout.lock(),
        ) {
            Ok(()) => 0,
            Err(err) => {
                eprintln!("kite mcp-proxy HTTP bridge failed: {err}");
                1
            }
        };
    }

    let Some(fallback_cmd) = parsed.fallback_cmd.as_deref() else {
        eprintln!(
            "kite mcp-proxy: no live MCP Hub at {} and no fallback command after '--'",
            hub_file.display()
        );
        return 2;
    };

    run_fallback_child(fallback_cmd, &parsed.fallback_args)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn parses_cli_args_with_name_and_fallback_command() {
        let parsed = parse_mcp_proxy_args(&[
            "--name".to_string(),
            "engram".to_string(),
            "--".to_string(),
            "engram.exe".to_string(),
            "mcp".to_string(),
            "--stdio".to_string(),
        ])
        .unwrap();
        assert_eq!(parsed.server_name, "engram");
        assert_eq!(parsed.fallback_cmd.as_deref(), Some("engram.exe"));
        assert_eq!(parsed.fallback_args, vec!["mcp", "--stdio"]);

        let eq_parsed = parse_mcp_proxy_args(&[
            "--name=context7".to_string(),
            "--".to_string(),
            "npx".to_string(),
        ])
        .unwrap();
        assert_eq!(eq_parsed.server_name, "context7");
        assert_eq!(eq_parsed.fallback_cmd.as_deref(), Some("npx"));
        assert!(eq_parsed.fallback_args.is_empty());

        assert!(parse_mcp_proxy_args(&["--".to_string(), "cmd".to_string()]).is_err());
        assert!(parse_mcp_proxy_args(&["--name".to_string(), "a/b".to_string()]).is_err());
    }

    #[test]
    fn slim_tier_handles_mcp_handshake_and_empty_lists_without_spawning() {
        assert!(should_stub_slim_tier("engram", Some("slim"), None));
        assert!(should_stub_slim_tier("engram", Some("SLIM"), Some("other, context7")));
        assert!(!should_stub_slim_tier("engram", Some("slim"), Some("context7, engram")));
        assert!(!should_stub_slim_tier("engram", Some("full"), None));
        assert!(!should_stub_slim_tier("engram", None, None));

        // Core Kite coding servers stay allowed under slim tier without explicit env allowlist
        assert!(!should_stub_slim_tier("kite-dispatch", Some("slim"), None));
        assert!(!should_stub_slim_tier("kite-memory", Some("slim"), None));
        assert!(!should_stub_slim_tier("codegraph", Some("slim"), None));
        assert!(!should_stub_slim_tier("codegraph_index", Some("SLIM"), None));

        // Heavy non-coding third-party servers are stubbed under slim tier unless opted in
        assert!(should_stub_slim_tier("google-stitch", Some("slim"), None));
        assert!(should_stub_slim_tier(
            "google-stitch_stitch_3de414b1",
            Some("slim"),
            None
        ));
        assert!(should_stub_slim_tier("context7", Some("slim"), None));
        assert!(should_stub_slim_tier(
            "context7_context7_6a680606",
            Some("slim"),
            None
        ));
        assert!(!should_stub_slim_tier(
            "context7",
            Some("slim"),
            Some("context7")
        ));

        let input = concat!(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":3,"method":"resources/list","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":4,"method":"prompts/list","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"mem_search"}}"#,
            "\n"
        );
        let mut out = Vec::new();
        run_slim_stdio_loop("engram", Cursor::new(input.as_bytes()), &mut out).unwrap();

        let lines: Vec<Value> = String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .collect();
        // notifications/initialized emits nothing -> 5 responses total.
        assert_eq!(lines.len(), 5);
        assert_eq!(lines[0]["id"], 1);
        assert_eq!(lines[0]["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(lines[1]["id"], 2);
        assert_eq!(lines[1]["result"]["tools"], json!([]));
        assert_eq!(lines[2]["id"], 3);
        assert_eq!(lines[2]["result"]["resources"], json!([]));
        assert_eq!(lines[3]["id"], 4);
        assert_eq!(lines[3]["result"]["prompts"], json!([]));
        assert_eq!(lines[4]["id"], 5);
        assert!(lines[4]["error"]["code"].is_i64());
    }

    #[test]
    fn http_stdio_bridge_forwards_to_live_hub_and_handles_hub_shutdown_gracefully() {
        use std::net::TcpListener;
        use std::sync::{Arc, Mutex};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let captured_headers: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let captured_clone = Arc::clone(&captured_headers);

        let server_thread = std::thread::spawn(move || {
            // Serve 2 HTTP requests (initialize + tools/list), skipping bare TCP probe connects,
            // then exit to simulate hub dying mid-session.
            let mut served = 0usize;
            while served < 2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = Vec::new();
                let mut tmp = [0u8; 2048];
                let maybe_hdr = loop {
                    if let Some(pos) = find_header_end(&buf) {
                        break Some(pos);
                    }
                    let n = stream.read(&mut tmp).unwrap();
                    if n == 0 {
                        break None;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                };
                let Some((hdr_end, sep_len)) = maybe_hdr else {
                    continue;
                };
                let hdr_text = String::from_utf8_lossy(&buf[..hdr_end]).to_string();
                captured_clone.lock().unwrap().push(hdr_text.clone());

                let content_len = hdr_text
                    .lines()
                    .find_map(|l| {
                        let (k, v) = l.split_once(':')?;
                        k.trim()
                            .eq_ignore_ascii_case("content-length")
                            .then(|| v.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .unwrap_or(0);
                while buf.len() < hdr_end + sep_len + content_len {
                    let n = stream.read(&mut tmp).unwrap();
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let body: Value = serde_json::from_slice(
                    &buf[hdr_end + sep_len..hdr_end + sep_len + content_len],
                )
                .unwrap();

                let resp_val = if served == 0 {
                    json!({
                        "jsonrpc": "2.0",
                        "id": body["id"],
                        "result": { "protocolVersion": "2024-11-05" }
                    })
                } else {
                    json!({
                        "jsonrpc": "2.0",
                        "id": body["id"],
                        "result": { "tools": [{ "name": "pooled_tool" }] }
                    })
                };
                served += 1;
                let resp_bytes = serde_json::to_vec(&resp_val).unwrap();
                let http_resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    resp_bytes.len()
                );
                stream.write_all(http_resp.as_bytes()).unwrap();
                stream.write_all(&resp_bytes).unwrap();
                stream.flush().unwrap();
            }
            drop(listener);
        });

        // Verify probe_live_hub_endpoint succeeds while listener is alive.
        let tmp_dir = std::env::temp_dir().join(format!(
            "kite-mcp-proxy-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let hub_file = tmp_dir.join("mcp-hub.json");
        std::fs::write(
            &hub_file,
            serde_json::to_vec(&json!({
                "url": format!("http://127.0.0.1:{port}"),
                "token": "proxy-tok-123",
                "pid": 999999
            }))
            .unwrap(),
        )
        .unwrap();
        let probed = probe_live_hub_endpoint(&hub_file).expect("live hub should probe ok");
        assert_eq!(probed.port, port);
        assert_eq!(probed.token, "proxy-tok-123");

        // 3rd request hits closed port after mock server exits after 2 requests.
        let input = concat!(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"pooled_tool"}}"#,
            "\n"
        );
        let mut out = Vec::new();
        run_http_stdio_bridge(
            &probed,
            "engram",
            Some("thr-proxy-1"),
            Some("C:\\repo\\kite"),
            Cursor::new(input.as_bytes()),
            &mut out,
        )
        .unwrap();
        server_thread.join().unwrap();

        let lines: Vec<Value> = String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0]["id"], 1);
        assert_eq!(lines[0]["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(lines[1]["id"], 2);
        assert_eq!(lines[1]["result"]["tools"][0]["name"], "pooled_tool");
        assert_eq!(lines[2]["id"], 3);
        assert_eq!(lines[2]["error"]["code"], -32000);

        let hdrs = captured_headers.lock().unwrap();
        assert_eq!(hdrs.len(), 2);
        assert!(hdrs[0].contains("POST /mcp/pool/engram HTTP/1.1"));
        assert!(hdrs[0].contains("Authorization: Bearer proxy-tok-123"));
        assert!(hdrs[0].contains("Mcp-Session-Id: thr-proxy-1"));
        assert!(hdrs[0].contains("X-Kite-Workspace-Path: C:\\repo\\kite"));

        // Once listener is gone, probe_live_hub_endpoint returns None.
        assert_eq!(probe_live_hub_endpoint(&hub_file), None);
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn fallback_child_propagates_exit_code_via_hidden_command() {
        #[cfg(windows)]
        let code = run_fallback_child("cmd", &["/C".into(), "exit".into(), "7".into()]);
        #[cfg(not(windows))]
        let code = run_fallback_child("sh", &["-c".into(), "exit 7".into()]);
        assert_eq!(code, 7);
    }

    #[cfg(windows)]
    #[test]
    fn fallback_child_executes_windows_cmd_shim_scripts_cleanly() {
        assert_eq!(resolve_windows_cmd_shim("npx"), Some("npx".to_string()));
        assert_eq!(resolve_windows_cmd_shim("npm"), Some("npm".to_string()));
        assert_eq!(
            resolve_windows_cmd_shim("C:\\tools\\codegraph.cmd"),
            Some("C:\\tools\\codegraph.cmd".to_string())
        );
        assert_eq!(
            resolve_windows_cmd_shim("script.BAT"),
            Some("script.BAT".to_string())
        );
        assert_eq!(resolve_windows_cmd_shim("C:\\go\\bin\\engram.exe"), None);

        let tmp_dir = std::env::temp_dir().join(format!(
            "kite-mcp-proxy-cmd-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let shim_path = tmp_dir.join("echo-exit.cmd");
        std::fs::write(&shim_path, "@echo off\r\nexit /b %1\r\n").unwrap();

        let code = run_fallback_child(
            &shim_path.to_string_lossy(),
            &["9".to_string()],
        );
        assert_eq!(code, 9);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
