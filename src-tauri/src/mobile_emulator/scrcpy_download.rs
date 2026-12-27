//! On-demand pinned `scrcpy-server` v2.4 download and verified local cache.

use super::types::SCRCPY_SERVER_VERSION;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::sync::Mutex;

const MIN_VALID_JAR_BYTES: usize = 10_000;
const MAX_REDIRECTS: usize = 5;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(60);
const ZIP_MAGIC: &[u8; 4] = b"PK\x03\x04";

fn download_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub fn scrcpy_download_url() -> String {
    format!(
        "https://github.com/Genymobile/scrcpy/releases/download/v{SCRCPY_SERVER_VERSION}/scrcpy-server-v{SCRCPY_SERVER_VERSION}"
    )
}

pub fn scrcpy_cache_path() -> PathBuf {
    if let Ok(override_path) = std::env::var("KITE_SCRCPY_SERVER_JAR") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    crate::persist::roaming_app_dir()
        .join("scrcpy")
        .join(format!("scrcpy-server-v{SCRCPY_SERVER_VERSION}.jar"))
}

pub fn validate_jar_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < MIN_VALID_JAR_BYTES {
        return Err(format!(
            "scrcpy-server artifact is too small ({} bytes; expected >= {MIN_VALID_JAR_BYTES}).",
            bytes.len()
        ));
    }
    if !bytes.starts_with(ZIP_MAGIC) {
        return Err("scrcpy-server artifact failed ZIP/JAR header signature check.".to_string());
    }
    Ok(())
}

pub fn is_valid_cached_jar(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if (meta.len() as usize) < MIN_VALID_JAR_BYTES {
        return false;
    }
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 4];
    use std::io::Read;
    file.read_exact(&mut magic).is_ok() && &magic == ZIP_MAGIC
}

pub fn is_scrcpy_server_cached() -> bool {
    is_valid_cached_jar(&scrcpy_cache_path())
}

/// Ensures the pinned `scrcpy-server` v2.4 JAR exists locally and passes validation.
pub async fn ensure_scrcpy_server_jar() -> Result<PathBuf, String> {
    let dest = scrcpy_cache_path();
    if is_valid_cached_jar(&dest) {
        return Ok(dest);
    }

    let _guard = download_lock().lock().await;
    if is_valid_cached_jar(&dest) {
        return Ok(dest);
    }

    let url = scrcpy_download_url();
    let bytes = fetch_https_following_redirects(&url).await?;
    validate_jar_bytes(&bytes)?;

    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating scrcpy cache dir '{}': {e}", parent.display()))?;
    }
    let tmp = dest.with_extension("jar.download");
    std::fs::write(&tmp, &bytes)
        .map_err(|e| format!("Failed writing scrcpy download temp file: {e}"))?;
    if let Err(err) = std::fs::rename(&tmp, &dest) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!(
            "Failed committing scrcpy-server cache to '{}': {err}",
            dest.display()
        ));
    }
    Ok(dest)
}

async fn fetch_https_following_redirects(initial_url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .timeout(DOWNLOAD_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Kite-Code-Mobile-Emulator")
        .build()
        .map_err(|e| format!("Failed building HTTPS client for scrcpy download: {e}"))?;

    let mut current = reqwest::Url::parse(initial_url)
        .map_err(|e| format!("Invalid scrcpy download URL: {e}"))?;
    if current.scheme() != "https" {
        return Err("Refusing non-HTTPS scrcpy-server download URL.".to_string());
    }

    for hop in 0..=MAX_REDIRECTS {
        let resp = client
            .get(current.clone())
            .send()
            .await
            .map_err(|e| format!("Failed downloading scrcpy-server v{SCRCPY_SERVER_VERSION}: {e}"))?;

        let status = resp.status();
        if status.is_redirection() {
            if hop == MAX_REDIRECTS {
                return Err("Too many redirects downloading scrcpy-server.".to_string());
            }
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| format!("Redirect HTTP {status} missing Location header."))?;
            let next = current
                .join(location)
                .map_err(|e| format!("Invalid redirect target '{location}': {e}"))?;
            if next.scheme() != "https" {
                return Err(format!(
                    "Refusing protocol downgrade redirect to '{}'.",
                    next.scheme()
                ));
            }
            current = next;
            continue;
        }

        if !status.is_success() {
            return Err(format!(
                "scrcpy-server download failed with HTTP {}.",
                status.as_u16()
            ));
        }

        let data = resp
            .bytes()
            .await
            .map_err(|e| format!("Failed reading scrcpy-server response body: {e}"))?;
        return Ok(data.to_vec());
    }

    Err("scrcpy-server download exhausted redirect limit.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_jar_signature_and_minimum_size() {
        assert!(validate_jar_bytes(b"PK\x03\x04tiny").is_err());
        let mut fake_html = vec![b'<'; MIN_VALID_JAR_BYTES + 16];
        fake_html[0] = b'<';
        assert!(validate_jar_bytes(&fake_html).is_err());

        let mut valid_jar = vec![0u8; MIN_VALID_JAR_BYTES + 16];
        valid_jar[0..4].copy_from_slice(ZIP_MAGIC);
        assert!(validate_jar_bytes(&valid_jar).is_ok());
    }
}
