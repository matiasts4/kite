//! On-demand, SHA-256-verified downloader for upstream MIT `context-dot-dev/blood-browser`.
//!
//! Resolves releases via direct GitHub redirect (`releases/latest`) rather than the
//! rate-limited anonymous GitHub REST API, verifies `SHA256SUMS` using `sha2`, and
//! decompresses the `.gz` binary natively using `flate2`.

use std::io::Read;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use flate2::read::GzDecoder;
use kite_browser_core::engine::BloodTransportMode;
use sha2::{Digest, Sha256};

use super::config::{
    blood_engines_dir, ca_bundle_path, host_fonts_dir, managed_binary_filename, manifest_path,
    release_asset_for_transport, staged_fonts_dir, BloodInstallManifest, CURATED_WINDOWS_FONTS,
};

const UPSTREAM_REPO: &str = "context-dot-dev/blood-browser";
const MOZILLA_CA_BUNDLE_URL: &str = "https://curl.se/ca/cacert.pem";
const MIN_CA_BUNDLE_BYTES: usize = 32 * 1024;

/// Ensures a valid PEM root CA bundle exists under Kite's managed Blood Browser directory
/// so minimal Docker images (e.g. `debian:bookworm-slim`) verify `https://` TLS chains reliably.
pub async fn ensure_ca_bundle() -> Result<PathBuf, String> {
    let target = ca_bundle_path();
    if let Ok(existing) = std::fs::read_to_string(&target) {
        if existing.len() >= MIN_CA_BUNDLE_BYTES
            && existing.contains("-----BEGIN CERTIFICATE-----")
            && existing.contains("-----END CERTIFICATE-----")
        {
            return Ok(target);
        }
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent("kite-code-blood-installer")
        .build()
        .map_err(|err| format!("Failed to initialize HTTP client for CA bundle: {err}"))?;

    let resp = client
        .get(MOZILLA_CA_BUNDLE_URL)
        .send()
        .await
        .map_err(|err| format!("Failed to download CA certificates bundle ({MOZILLA_CA_BUNDLE_URL}): {err}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "CA certificates download failed with HTTP {} ({MOZILLA_CA_BUNDLE_URL})",
            resp.status()
        ));
    }
    let body = resp
        .text()
        .await
        .map_err(|err| format!("Failed to read CA certificates bundle: {err}"))?;
    let normalized = body.replace("\r\n", "\n");
    if normalized.len() < MIN_CA_BUNDLE_BYTES
        || !normalized.contains("-----BEGIN CERTIFICATE-----")
        || !normalized.contains("-----END CERTIFICATE-----")
    {
        return Err("Downloaded CA certificates bundle failed PEM validation".to_string());
    }

    let target_clone = target.clone();
    tokio::task::spawn_blocking(move || -> Result<PathBuf, String> {
        if let Some(parent) = target_clone.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|err| format!("Failed to create CA bundle directory: {err}"))?;
        }
        let tmp = target_clone.with_extension(format!(
            "crt.tmp-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::write(&tmp, normalized.as_bytes())
            .map_err(|err| format!("Failed to write staged CA bundle {}: {err}", tmp.display()))?;
        if target_clone.exists() {
            let _ = std::fs::remove_file(&target_clone);
        }
        std::fs::rename(&tmp, &target_clone).map_err(|err| {
            let _ = std::fs::remove_file(&tmp);
            format!("Failed to finalize CA bundle {}: {err}", target_clone.display())
        })?;
        Ok(target_clone)
    })
    .await
    .map_err(|err| format!("CA bundle write task panicked: {err}"))?
}

/// Copies a small curated subset of system fonts from `src_dir` into `dst_dir` (idempotently)
/// so Docker containers avoid scanning 380+ Windows font files across virtiofs on every launch.
pub fn stage_curated_fonts_from_dir(
    src_dir: &std::path::Path,
    dst_dir: &std::path::Path,
    curated_names: &[&str],
) -> Result<usize, String> {
    if !src_dir.is_dir() {
        return Ok(0);
    }
    std::fs::create_dir_all(dst_dir)
        .map_err(|err| format!("Failed to create Blood fonts dir {}: {err}", dst_dir.display()))?;

    let mut staged = 0usize;
    for name in curated_names {
        let src = src_dir.join(name);
        let Ok(src_meta) = std::fs::metadata(&src) else {
            continue;
        };
        if !src_meta.is_file() || src_meta.len() == 0 {
            continue;
        }
        let dst = dst_dir.join(name);
        let already_fresh = std::fs::metadata(&dst)
            .map(|m| m.is_file() && m.len() == src_meta.len())
            .unwrap_or(false);
        if already_fresh {
            staged += 1;
            continue;
        }
        if std::fs::copy(&src, &dst).is_ok() {
            staged += 1;
        }
    }
    Ok(staged)
}

/// Returns the fast curated fonts directory to mount read-only into Docker Blood containers.
/// On Windows, stages ~10-15 core fonts into `engines/blood-browser/fonts/` instead of mounting
/// all 380+ files from `C:\Windows\Fonts`. Falls back to `host_fonts_dir()` if none were staged.
pub fn ensure_curated_fonts_dir() -> Option<PathBuf> {
    let host_dir = host_fonts_dir()?;
    #[cfg(windows)]
    {
        let target = staged_fonts_dir();
        if let Ok(count) = stage_curated_fonts_from_dir(&host_dir, &target, CURATED_WINDOWS_FONTS) {
            if count > 0 {
                return Some(target);
            }
        }
        Some(host_dir)
    }
    #[cfg(not(windows))]
    {
        Some(host_dir)
    }
}

/// Result returned after downloading, verifying, and extracting Blood Browser.
#[derive(Debug, Clone)]
pub struct BloodInstallResult {
    pub version: String,
    pub asset: String,
    pub sha256: String,
    pub binary_path: PathBuf,
}

/// Parses a `SHA256SUMS` file (`<hex>  <filename>`) and returns the lowercase hex digest for `asset`.
pub fn parse_sha256sums_entry(contents: &str, asset: &str) -> Option<String> {
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(hash) = parts.next() else { continue };
        let Some(raw_name) = parts.next() else { continue };
        let normalized_name = raw_name.trim_start_matches('*').trim_start_matches("./");
        if normalized_name == asset && hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

/// Extracts the release tag from a GitHub `/releases/tag/<tag>` redirect URL.
pub fn parse_release_tag_from_url(url: &str) -> Option<String> {
    let idx = url.rfind("/releases/tag/")?;
    let tag = url[idx + "/releases/tag/".len()..]
        .split(['?', '#', '/'])
        .next()?
        .trim();
    if tag.is_empty() {
        None
    } else {
        Some(tag.to_string())
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Downloads, SHA-256 verifies, and extracts the official MIT `blood-browser` binary for `transport`.
pub async fn install_blood_browser_for_transport(
    transport: BloodTransportMode,
    pinned_version: Option<&str>,
) -> Result<BloodInstallResult, String> {
    let asset = release_asset_for_transport(transport)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .user_agent("kite-code-blood-installer")
        .build()
        .map_err(|err| format!("Failed to initialize HTTP client: {err}"))?;

    let (version, base_download_url) = if let Some(tag) = pinned_version.map(str::trim).filter(|s| !s.is_empty()) {
        (
            tag.to_string(),
            format!("https://github.com/{UPSTREAM_REPO}/releases/download/{tag}"),
        )
    } else {
        let latest_url = format!("https://github.com/{UPSTREAM_REPO}/releases/latest");
        let resp = client
            .get(&latest_url)
            .send()
            .await
            .map_err(|err| format!("Failed to resolve latest Blood Browser release: {err}"))?;
        let final_url = resp.url().as_str().to_string();
        let tag = parse_release_tag_from_url(&final_url).unwrap_or_else(|| "latest".to_string());
        let dl_base = if tag == "latest" {
            format!("https://github.com/{UPSTREAM_REPO}/releases/latest/download")
        } else {
            format!("https://github.com/{UPSTREAM_REPO}/releases/download/{tag}")
        };
        (tag, dl_base)
    };

    let sums_url = format!("{base_download_url}/SHA256SUMS");
    let sums_resp = client
        .get(&sums_url)
        .send()
        .await
        .map_err(|err| format!("Failed to download Blood Browser SHA256SUMS ({sums_url}): {err}"))?;
    if !sums_resp.status().is_success() {
        return Err(format!(
            "Blood Browser SHA256SUMS download failed with HTTP {} ({sums_url})",
            sums_resp.status()
        ));
    }
    let sums_text = sums_resp
        .text()
        .await
        .map_err(|err| format!("Failed to read Blood Browser SHA256SUMS: {err}"))?;
    let expected_sha256 = parse_sha256sums_entry(&sums_text, asset).ok_or_else(|| {
        format!("Blood Browser SHA256SUMS does not contain an entry for `{asset}`")
    })?;

    let asset_url = format!("{base_download_url}/{asset}");
    let asset_resp = client
        .get(&asset_url)
        .send()
        .await
        .map_err(|err| format!("Failed to download `{asset}` ({asset_url}): {err}"))?;
    if !asset_resp.status().is_success() {
        return Err(format!(
            "Blood Browser binary download failed with HTTP {} ({asset_url})",
            asset_resp.status()
        ));
    }
    let compressed = asset_resp
        .bytes()
        .await
        .map_err(|err| format!("Failed to read `{asset}` response body: {err}"))?;

    let actual_sha256 = sha256_hex(&compressed);
    if actual_sha256 != expected_sha256 {
        return Err(format!(
            "SHA-256 verification failed for `{asset}`: expected {expected_sha256}, got {actual_sha256}"
        ));
    }

    let binary_name = managed_binary_filename(asset);
    let engines_dir = blood_engines_dir();
    let target_path = engines_dir.join(&binary_name);
    let asset_owned = asset.to_string();
    let version_owned = version.clone();
    let sha_owned = actual_sha256.clone();

    tokio::task::spawn_blocking(move || -> Result<PathBuf, String> {
        std::fs::create_dir_all(&engines_dir).map_err(|err| {
            format!(
                "Failed to create Blood Browser engine directory {}: {err}",
                engines_dir.display()
            )
        })?;

        let mut decoder = GzDecoder::new(compressed.as_ref());
        let mut decompressed = Vec::with_capacity(compressed.len().saturating_mul(2));
        decoder
            .read_to_end(&mut decompressed)
            .map_err(|err| format!("Failed to decompress `{asset_owned}`: {err}"))?;
        if decompressed.len() < 1024 {
            return Err(format!(
                "Decompressed `{asset_owned}` is unexpectedly small ({} bytes)",
                decompressed.len()
            ));
        }

        let tmp_path = engines_dir.join(format!(
            "{binary_name}.tmp-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::write(&tmp_path, &decompressed)
            .map_err(|err| format!("Failed to write staged binary {}: {err}", tmp_path.display()))?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o755));
        }

        if target_path.exists() {
            let _ = std::fs::remove_file(&target_path);
        }
        std::fs::rename(&tmp_path, &target_path).map_err(|err| {
            let _ = std::fs::remove_file(&tmp_path);
            format!(
                "Failed to finalize Blood Browser binary {}: {err}",
                target_path.display()
            )
        })?;

        let manifest = BloodInstallManifest {
            version: version_owned,
            asset: asset_owned,
            sha256: sha_owned,
            binary_name,
            installed_at_ms: now_epoch_ms(),
        };
        if let Ok(json) = serde_json::to_string_pretty(&manifest) {
            let _ = std::fs::write(manifest_path(), json);
        }
        Ok(target_path)
    })
    .await
    .map_err(|err| format!("Blood Browser extraction task panicked: {err}"))??;

    // Pre-provision the Mozilla CA bundle alongside Docker/Auto installs so HTTPS works on first boot.
    if matches!(transport, BloodTransportMode::Docker | BloodTransportMode::Auto) {
        let _ = ensure_ca_bundle().await;
    }

    Ok(BloodInstallResult {
        version,
        asset: asset.to_string(),
        sha256: actual_sha256,
        binary_path: blood_engines_dir().join(managed_binary_filename(asset)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_sha256sums_entry_matches_plain_and_asterisk_entries() {
        let sample = "\
0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  blood-browser-linux-x64.gz
fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210 *./blood-browser-macos-arm64.gz
";
        assert_eq!(
            parse_sha256sums_entry(sample, "blood-browser-linux-x64.gz").as_deref(),
            Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        );
        assert_eq!(
            parse_sha256sums_entry(sample, "blood-browser-macos-arm64.gz").as_deref(),
            Some("fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210")
        );
        assert_eq!(parse_sha256sums_entry(sample, "missing.gz"), None);
    }

    #[test]
    fn parse_release_tag_from_url_extracts_version() {
        assert_eq!(
            parse_release_tag_from_url("https://github.com/context-dot-dev/blood-browser/releases/tag/v0.1.14").as_deref(),
            Some("v0.1.14")
        );
        assert_eq!(
            parse_release_tag_from_url("https://github.com/context-dot-dev/blood-browser/releases/latest"),
            None
        );
    }

    #[test]
    fn stage_curated_fonts_copies_only_curated_subset_idempotently() {
        let root = std::env::temp_dir().join(format!("kite-blood-fonts-test-{}", std::process::id()));
        let src = root.join("src");
        let dst = root.join("dst");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(src.join("segoeui.ttf"), b"fake-segoe-font").unwrap();
        std::fs::write(src.join("arial.ttf"), b"fake-arial-font").unwrap();
        std::fs::write(src.join("unneeded-379th.ttf"), b"should-not-copy").unwrap();

        let first = stage_curated_fonts_from_dir(&src, &dst, &["segoeui.ttf", "arial.ttf", "missing.ttf"]).unwrap();
        assert_eq!(first, 2);
        assert!(dst.join("segoeui.ttf").exists());
        assert!(dst.join("arial.ttf").exists());
        assert!(!dst.join("unneeded-379th.ttf").exists());

        let second = stage_curated_fonts_from_dir(&src, &dst, &["segoeui.ttf", "arial.ttf"]).unwrap();
        assert_eq!(second, 2);
        let _ = std::fs::remove_dir_all(&root);
    }
}
