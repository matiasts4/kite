//! Framed RPC wire protocol for the `kite-ctxd` resident daemon.

use std::io::{Read, Write};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{CtxError, Result};

/// Current framed RPC protocol version.
///
/// Bumped to `2` for Verification Plane RPCs (`broker_run_check`, `governor_stats`,
/// `warm_runner_stats`, `cargo_batch_stats`) so clients automatically cycle stale v1 daemons.
pub const DAEMON_PROTOCOL_VERSION: u32 = 2;

/// Maximum allowed serialized frame payload size (16 MiB).
pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;

/// Framed client-to-daemon RPC request envelope.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DaemonRequest {
    pub id: u64,
    pub protocol_version: u32,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

impl DaemonRequest {
    pub fn new(id: u64, method: impl Into<String>, params: Value) -> Self {
        Self {
            id,
            protocol_version: DAEMON_PROTOCOL_VERSION,
            method: method.into(),
            params,
        }
    }
}

/// Framed daemon-to-client RPC response envelope.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DaemonResponse {
    pub id: u64,
    pub ok: bool,
    pub engine_version: String,
    pub protocol_version: u32,
    pub elapsed_us: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl DaemonResponse {
    pub fn ok(id: u64, elapsed_us: u64, result: Value) -> Self {
        Self {
            id,
            ok: true,
            engine_version: env!("CARGO_PKG_VERSION").to_string(),
            protocol_version: DAEMON_PROTOCOL_VERSION,
            elapsed_us,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: u64, elapsed_us: u64, error: impl Into<String>) -> Self {
        Self {
            id,
            ok: false,
            engine_version: env!("CARGO_PKG_VERSION").to_string(),
            protocol_version: DAEMON_PROTOCOL_VERSION,
            elapsed_us,
            result: None,
            error: Some(error.into()),
        }
    }
}

/// Live health and warm-cache snapshot returned by the `status` RPC method.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DaemonStatusSnapshot {
    pub pid: u32,
    pub engine_version: String,
    pub protocol_version: u32,
    pub uptime_secs: u64,
    pub requests_served: u64,
    pub watched_roots: usize,
    pub cached_files: usize,
    pub cached_trees: usize,
    pub content_bytes: usize,
    pub endpoint: String,
}

/// Write a single length-prefixed frame (`u32` little-endian header + payload).
pub fn write_frame<W: Write + ?Sized>(writer: &mut W, payload: &[u8]) -> Result<()> {
    if payload.is_empty() {
        return Err(CtxError::InvalidInput(
            "cannot write empty daemon RPC frame".to_string(),
        ));
    }
    if payload.len() > MAX_FRAME_BYTES {
        return Err(CtxError::InvalidInput(format!(
            "daemon RPC frame exceeds limit: {} > {} bytes",
            payload.len(),
            MAX_FRAME_BYTES
        )));
    }
    let len = u32::try_from(payload.len()).map_err(|_| {
        CtxError::InvalidInput("daemon RPC frame length overflows u32".to_string())
    })?;
    writer.write_all(&len.to_le_bytes())?;
    writer.write_all(payload)?;
    writer.flush()?;
    Ok(())
}

/// Read a single length-prefixed frame (`u32` little-endian header + payload).
///
/// Returns `Ok(None)` on clean EOF before the header begins.
pub fn read_frame<R: Read + ?Sized>(reader: &mut R) -> Result<Option<Vec<u8>>> {
    let mut header = [0u8; 4];
    let mut read_so_far = 0usize;
    while read_so_far < 4 {
        match reader.read(&mut header[read_so_far..]) {
            Ok(0) => {
                if read_so_far == 0 {
                    return Ok(None);
                }
                return Err(CtxError::Io(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "truncated daemon RPC frame header",
                )));
            }
            Ok(n) => read_so_far += n,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(CtxError::Io(err)),
        }
    }

    let len = u32::from_le_bytes(header) as usize;
    if len == 0 {
        return Err(CtxError::InvalidInput(
            "received zero-length daemon RPC frame".to_string(),
        ));
    }
    if len > MAX_FRAME_BYTES {
        return Err(CtxError::InvalidInput(format!(
            "received oversized daemon RPC frame: {} > {} bytes",
            len, MAX_FRAME_BYTES
        )));
    }

    let mut payload = vec![0u8; len];
    reader.read_exact(&mut payload)?;
    Ok(Some(payload))
}

/// Serialize a value as JSON and write it as a framed message.
pub fn write_json_frame<W: Write + ?Sized, T: Serialize>(writer: &mut W, value: &T) -> Result<()> {
    let bytes = serde_json::to_vec(value)?;
    write_frame(writer, &bytes)
}

/// Read a framed message and deserialize it as JSON.
pub fn read_json_frame<R: Read + ?Sized, T: for<'de> Deserialize<'de>>(
    reader: &mut R,
) -> Result<Option<T>> {
    let Some(bytes) = read_frame(reader)? else {
        return Ok(None);
    };
    let parsed = serde_json::from_slice(&bytes)?;
    Ok(Some(parsed))
}
