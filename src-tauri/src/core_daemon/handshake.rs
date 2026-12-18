use subtle::ConstantTimeEq;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::logger::log_trace;
use crate::terminal::get_terminals;

use crate::core_daemon::pipe::{
    CoreHandshakeRequest, CoreHandshakeResponse, CORE_PROTOCOL_VERSION, CORE_VERSION,
};

const MAX_CORE_HANDSHAKE_BYTES: u64 = 8192;

pub(super) async fn read_and_authenticate_handshake<R>(
    buf_reader: &mut tokio::io::BufReader<R>,
    expected_token: &str,
) -> Option<CoreHandshakeRequest>
where
    R: AsyncRead + Unpin,
{
    let mut handshake_line = String::new();
    match buf_reader
        .take(MAX_CORE_HANDSHAKE_BYTES)
        .read_line(&mut handshake_line)
        .await
    {
        Ok(0) | Err(_) => return None,
        Ok(n) if n as u64 >= MAX_CORE_HANDSHAKE_BYTES && !handshake_line.ends_with('\n') => {
            log_trace("Handshake line exceeded maximum allowed size");
            return None;
        }
        Ok(_) => {}
    }
    if handshake_line.trim().is_empty() {
        return None;
    }

    let Ok(req) = serde_json::from_str::<CoreHandshakeRequest>(handshake_line.trim()) else {
        log_trace("Invalid handshake JSON line from client");
        return None;
    };

    if expected_token.is_empty()
        || !bool::from(req.auth_token.as_bytes().ct_eq(expected_token.as_bytes()))
    {
        log_trace("Handshake authentication failed: invalid token");
        return None;
    }

    Some(req)
}

pub(super) async fn write_handshake_response<W>(writer: &mut W) -> bool
where
    W: AsyncWrite + Unpin,
{
    let active_count = get_terminals().lock().map(|m| m.len()).unwrap_or(0);
    let resp = CoreHandshakeResponse {
        protocol: CORE_PROTOCOL_VERSION.to_string(),
        framed: true,
        core_version: CORE_VERSION.to_string(),
        core_pid: std::process::id(),
        active_sessions: active_count,
    };

    let resp_bytes = format!("{}\n", serde_json::to_string(&resp).unwrap());
    writer.write_all(resp_bytes.as_bytes()).await.is_ok()
}

#[cfg(not(windows))]
pub(super) fn restrict_unix_socket_permissions(pipe_path: &str) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(pipe_path, std::fs::Permissions::from_mode(0o600));
}
