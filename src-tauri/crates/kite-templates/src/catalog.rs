//! Trusted first-party visual template catalog feed client and download resolver.

use crate::schema::{
    is_valid_template_slug, validate_https_url, validate_preview_image_ref,
    validate_preview_image_sha256, validate_preview_images_map, validate_safe_color,
    validate_safe_text, validate_wireframe, TemplateWireframeDescriptor, DEFAULT_TEMPLATE_ID,
    MAX_PREVIEW_TAGS, MAX_SWATCHES, SUPPORTED_TEMPLATE_SCHEMA_VERSIONS,
};
use crate::store::{
    default_roaming_app_dir, install_template_pack_bytes_at, list_installed_templates_at,
    normalize_sha256_hex, templates_dir_at, InstalledTemplateDto, TemplatePackKind,
    MAX_ARCHIVE_BYTES,
};
use crate::version::is_newer_version;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const DEFAULT_OFFICIAL_TEMPLATE_FEED_URL: &str =
    "https://templates.kitecode.dev/v1/catalog.json";
pub const TEMPLATE_CATALOG_URL_ENV: &str = "KITE_TEMPLATE_CATALOG_URL";
pub const CATALOG_HTTP_TIMEOUT_SECS: u64 = 15;
pub const PACK_DOWNLOAD_TIMEOUT_SECS: u64 = 60;
pub const MAX_CATALOG_JSON_BYTES: usize = 2 * 1024 * 1024;

pub const TRUSTED_HTTPS_HOSTS: &[&str] = &[
    "templates.kitecode.dev",
    "cdn.kitecode.dev",
    "releases.kitecode.dev",
    "kitecode.dev",
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateCatalogEntryDto {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub min_kite_version: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub pack_kind: TemplatePackKind,
    pub download_url: String,
    pub download_size_bytes: u64,
    pub sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_images: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_sha256: Option<String>,
    pub wireframe: TemplateWireframeDescriptor,
    #[serde(default)]
    pub swatches: Vec<String>,
    pub installed: bool,
    pub installed_version: Option<String>,
    pub update_available: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateCatalogFetchResult {
    pub source_url: String,
    pub entries: Vec<TemplateCatalogEntryDto>,
    pub offline: bool,
    pub error: Option<String>,
    pub fetched_at_unix_ms: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RawTemplateFeed {
    schema_version: u32,
    templates: Vec<RawTemplateFeedEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RawTemplateFeedEntry {
    id: String,
    name: String,
    version: String,
    description: String,
    #[serde(default)]
    author: Option<String>,
    #[serde(default)]
    min_kite_version: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    pack_kind: TemplatePackKind,
    download_url: String,
    download_size_bytes: u64,
    sha256: String,
    #[serde(default)]
    preview_image_url: Option<String>,
    #[serde(default)]
    preview_images: Option<BTreeMap<String, String>>,
    #[serde(default)]
    preview_image_sha256: Option<String>,
    wireframe: TemplateWireframeDescriptor,
    #[serde(default)]
    swatches: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FeedSourceKind {
    TrustedHttps,
    LocalFile,
}

pub(crate) fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn is_file_url(raw: &str) -> bool {
    raw.trim().to_ascii_lowercase().starts_with("file://")
}

fn has_remote_scheme(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.contains("://") && !lower.starts_with("file://")
}

pub fn is_trusted_https_url(raw: &str) -> bool {
    if validate_https_url("catalogUrl", raw).is_err() {
        return false;
    }
    let Some(rest) = raw.trim().strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return false;
    }
    let host = authority
        .strip_suffix(":443")
        .unwrap_or(authority)
        .to_ascii_lowercase();
    TRUSTED_HTTPS_HOSTS.iter().any(|allowed| *allowed == host)
}

pub(crate) fn classify_feed_source(raw: &str) -> Result<FeedSourceKind, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains(['\0', '\r', '\n']) {
        return Err("Template catalog source URL cannot be empty or contain control characters.".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") {
        return Err("Insecure http:// template catalog feeds are rejected; only trusted https:// or local file:// feeds are allowed.".to_string());
    }
    if lower.starts_with("https://") {
        if !is_trusted_https_url(trimmed) {
            return Err(format!(
                "Untrusted template catalog origin '{trimmed}'. Only first-party Kite template hosts are allowed."
            ));
        }
        return Ok(FeedSourceKind::TrustedHttps);
    }
    if lower.starts_with("file://") {
        return Ok(FeedSourceKind::LocalFile);
    }
    if has_remote_scheme(trimmed)
        || lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("vbscript:")
    {
        return Err(format!("Unsupported template catalog URL scheme: '{trimmed}'"));
    }
    Ok(FeedSourceKind::LocalFile)
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn parse_file_url_to_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.len() < 7 || !is_file_url(trimmed) {
        return Err(format!("Invalid file URL: '{raw}'"));
    }
    let after_scheme = &trimmed[7..];
    let rest = if let Some(stripped) = after_scheme
        .strip_prefix("localhost/")
        .or_else(|| after_scheme.strip_prefix("LOCALHOST/"))
    {
        format!("/{stripped}")
    } else if !after_scheme.starts_with('/') {
        let decoded = percent_decode(after_scheme).replace('/', "\\");
        return Ok(PathBuf::from(format!("\\\\{decoded}")));
    } else {
        after_scheme.to_string()
    };

    let decoded = percent_decode(&rest);
    #[cfg(windows)]
    let normalized = {
        let bytes = decoded.as_bytes();
        if bytes.len() >= 3
            && bytes[0] == b'/'
            && bytes[1].is_ascii_alphabetic()
            && bytes[2] == b':'
        {
            decoded[1..].replace('/', "\\")
        } else {
            decoded.replace('/', "\\")
        }
    };
    #[cfg(not(windows))]
    let normalized = decoded;

    if normalized.is_empty() {
        return Err(format!("Empty file URL path: '{raw}'"));
    }
    Ok(PathBuf::from(normalized))
}

#[derive(Debug)]
pub enum HttpFetchError {
    Transport(String),
    PayloadLimit(String),
    HttpStatus(String),
}

impl HttpFetchError {
    pub fn into_message(self) -> String {
        match self {
            Self::Transport(m) | Self::PayloadLimit(m) | Self::HttpStatus(m) => m,
        }
    }
}

pub(crate) fn http_get_bytes(url: &str, timeout_secs: u64, max_bytes: usize) -> Result<Vec<u8>, HttpFetchError> {
    let url_owned = url.to_string();
    let run = move || -> Result<Vec<u8>, HttpFetchError> {
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(timeout_secs))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(format!("kite-code/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|err| {
                HttpFetchError::Transport(format!("Failed initializing HTTP client: {err}"))
            })?;
        let resp = client
            .get(&url_owned)
            .header("accept", "application/json, application/octet-stream, */*")
            .send()
            .map_err(|err| {
                HttpFetchError::Transport(format!("Failed fetching '{url_owned}': {err}"))
            })?;
        let status = resp.status();
        if !status.is_success() {
            return Err(HttpFetchError::HttpStatus(format!(
                "HTTP {status} while fetching '{url_owned}'"
            )));
        }
        if let Some(len) = resp.content_length() {
            if len > max_bytes as u64 {
                return Err(HttpFetchError::PayloadLimit(format!(
                    "Remote payload exceeds maximum allowed size ({max_bytes} bytes)"
                )));
            }
        }
        let mut buf = Vec::new();
        let mut limited = resp.take((max_bytes as u64).saturating_add(1));
        limited.read_to_end(&mut buf).map_err(|err| {
            HttpFetchError::Transport(format!("Failed reading response from '{url_owned}': {err}"))
        })?;
        if buf.len() > max_bytes {
            return Err(HttpFetchError::PayloadLimit(format!(
                "Remote payload exceeds maximum allowed size ({max_bytes} bytes)"
            )));
        }
        Ok(buf)
    };

    if tokio::runtime::Handle::try_current().is_ok() {
        std::thread::Builder::new()
            .name("kite-template-catalog-http".to_string())
            .spawn(run)
            .map_err(|err| {
                HttpFetchError::Transport(format!("Failed spawning HTTP worker thread: {err}"))
            })?
            .join()
            .map_err(|_| HttpFetchError::Transport("Template catalog HTTP worker panicked.".to_string()))?
    } else {
        run()
    }
}

pub(crate) fn read_local_bounded(path: &Path, max_bytes: usize, label: &str) -> Result<Vec<u8>, String> {
    let meta = fs::metadata(path)
        .map_err(|err| format!("{label} '{}' could not be opened: {err}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{label} '{}' is not a file.", path.display()));
    }
    if meta.len() > max_bytes as u64 {
        return Err(format!(
            "{label} '{}' exceeds maximum allowed size ({max_bytes} bytes).",
            path.display()
        ));
    }
    let bytes = fs::read(path)
        .map_err(|err| format!("Failed reading {label} '{}': {err}", path.display()))?;
    if bytes.len() > max_bytes {
        return Err(format!(
            "{label} '{}' exceeds maximum allowed size ({max_bytes} bytes).",
            path.display()
        ));
    }
    Ok(bytes)
}

pub(crate) fn resolve_entry_download_location(
    raw_url: &str,
    feed_base_dir: Option<&Path>,
) -> Result<String, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.contains(['\0', '\r', '\n']) {
        return Err("Catalog entry downloadUrl cannot be empty or contain control characters.".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") {
        return Err(format!(
            "Insecure http:// downloadUrl '{trimmed}' is forbidden."
        ));
    }
    if lower.starts_with("https://") {
        if !is_trusted_https_url(trimmed) {
            return Err(format!(
                "Untrusted downloadUrl origin '{trimmed}': only first-party Kite template origins are allowed."
            ));
        }
        return Ok(trimmed.to_string());
    }

    let Some(base_dir) = feed_base_dir else {
        return Err(format!(
            "Remote catalog entry downloadUrl '{trimmed}' must use a trusted https:// origin."
        ));
    };

    if is_file_url(trimmed) {
        let local_path = parse_file_url_to_path(trimmed)?;
        return Ok(local_path.to_string_lossy().into_owned());
    }
    if has_remote_scheme(trimmed)
        || lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("vbscript:")
    {
        return Err(format!("Unsupported downloadUrl scheme '{trimmed}'."));
    }

    let normalized = trimmed.replace('\\', "/");
    if normalized.starts_with('/') || normalized.split('/').any(|seg| seg == "..") {
        return Err(format!(
            "Relative downloadUrl '{trimmed}' cannot be absolute or contain '..'."
        ));
    }
    let candidate = Path::new(trimmed);
    if candidate.is_absolute() {
        return Ok(candidate.to_string_lossy().into_owned());
    }
    Ok(base_dir.join(candidate).to_string_lossy().into_owned())
}

fn validate_and_convert_feed_entry(
    raw: RawTemplateFeedEntry,
    feed_base_dir: Option<&Path>,
    installed: &[InstalledTemplateDto],
) -> Result<TemplateCatalogEntryDto, String> {
    if !is_valid_template_slug(&raw.id) || raw.id == DEFAULT_TEMPLATE_ID {
        return Err(format!(
            "Catalog entry has invalid or reserved template id '{}'.",
            raw.id
        ));
    }
    validate_safe_text("catalog.entry.name", &raw.name, 120, false)?;
    validate_safe_text("catalog.entry.version", &raw.version, 64, false)?;
    if raw.version.chars().any(char::is_whitespace) {
        return Err("Catalog entry version cannot contain whitespace.".to_string());
    }
    validate_safe_text("catalog.entry.description", &raw.description, 500, true)?;
    if let Some(author) = raw.author.as_deref() {
        validate_safe_text("catalog.entry.author", author, 120, false)?;
    }
    if let Some(min_ver) = raw.min_kite_version.as_deref() {
        validate_safe_text("catalog.entry.minKiteVersion", min_ver, 64, false)?;
    }
    if raw.tags.len() > MAX_PREVIEW_TAGS {
        return Err(format!(
            "Catalog entry '{}' exceeds maximum tag count ({MAX_PREVIEW_TAGS}).",
            raw.id
        ));
    }
    for (idx, tag) in raw.tags.iter().enumerate() {
        validate_safe_text(&format!("catalog.entry.tags[{idx}]"), tag, 32, false)?;
    }
    if raw.download_size_bytes == 0 || raw.download_size_bytes > MAX_ARCHIVE_BYTES as u64 {
        return Err(format!(
            "Catalog entry '{}' downloadSizeBytes ({}) is outside [1, {MAX_ARCHIVE_BYTES}].",
            raw.id, raw.download_size_bytes
        ));
    }

    let sha256 = normalize_sha256_hex(&raw.sha256)?;
    let download_url = resolve_entry_download_location(&raw.download_url, feed_base_dir)?;

    let preview_image_url = match raw.preview_image_url.as_deref() {
        Some(preview_url) => Some(validate_preview_image_ref(
            "catalog.entry.previewImageUrl",
            preview_url,
            true,
        )?),
        None => None,
    };
    let preview_images = match raw.preview_images {
        Some(map) => {
            validate_preview_images_map("catalog.entry.previewImages", &map)?;
            let mut normalized = BTreeMap::new();
            for (k, v) in map {
                let clean = validate_preview_image_ref(
                    &format!("catalog.entry.previewImages.{k}"),
                    &v,
                    true,
                )?;
                normalized.insert(k, clean);
            }
            Some(normalized)
        }
        None => None,
    };
    let preview_image_sha256 = match raw.preview_image_sha256.as_deref() {
        Some(sha) => Some(validate_preview_image_sha256(
            "catalog.entry.previewImageSha256",
            sha,
        )?),
        None => None,
    };

    validate_wireframe(&raw.wireframe)?;
    if raw.swatches.len() > MAX_SWATCHES {
        return Err(format!(
            "Catalog entry '{}' exceeds maximum swatches ({MAX_SWATCHES}).",
            raw.id
        ));
    }
    for (idx, swatch) in raw.swatches.iter().enumerate() {
        validate_safe_color(&format!("catalog.entry.swatches[{idx}]"), swatch)?;
    }

    let local_match = installed.iter().find(|item| item.id == raw.id);
    let (is_installed, installed_version, update_available) = match local_match {
        Some(local) => (
            true,
            Some(local.version.clone()),
            is_newer_version(&raw.version, &local.version),
        ),
        None => (false, None, false),
    };

    Ok(TemplateCatalogEntryDto {
        id: raw.id,
        name: raw.name,
        version: raw.version,
        description: raw.description,
        author: raw.author,
        min_kite_version: raw.min_kite_version,
        tags: raw.tags,
        pack_kind: raw.pack_kind,
        download_url,
        download_size_bytes: raw.download_size_bytes,
        sha256,
        preview_image_url,
        preview_images,
        preview_image_sha256,
        wireframe: raw.wireframe,
        swatches: raw.swatches,
        installed: is_installed,
        installed_version,
        update_available,
    })
}

pub const BUNDLED_OFFLINE_TEMPLATE_SOURCE: &str = "bundled://templates/catalog.json";

const BUNDLED_OFFLINE_TEMPLATE_CATALOG_JSON: &str = r##"{
  "schemaVersion": 1,
  "templates": [
    {
      "id": "board",
      "name": "Agent Board",
      "version": "3.1.0",
      "description": "Full-height side-by-side Agent Board on the left (Needs you, Working, Done, Idle) with your live conversation or terminal flush on the right.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "board",
        "kanban",
        "triage",
        "live-workspace",
        "agents"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/board.json",
      "downloadSizeBytes": 3880,
      "sha256": "c727ec2f3bdf2381c39d247cf991a67ecb0f8433e50b0422b57b57e1f99cdc72",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/board.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/board.webp"
      },
      "previewImageSha256": "5dc2628ab9f0b1cd0e92bf59e398fe261d566923d743ce8202491b2d1f147af1",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "islands",
        "stagePreset": "default",
        "stageArrangement": "single",
        "readingMeasure": "fluid",
        "statusBar": "hidden",
        "sidebarVariant": "compact-rail",
        "sidebarMode": "hidden",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "closed",
        "topBand": "none",
        "bottomBand": "none",
        "workspaceCompanion": "agent-board-left",
        "frameWorkspace": false,
        "recommendedMods": [
          "approvals-triage",
          "agent-trail"
        ],
        "accent": "#818cf8",
        "surface": "#0b1120",
        "ink": "#e2e8f0",
        "muted": "#162033",
        "palette": [
          "#0b1120",
          "#162033",
          "#818cf8",
          "#e2e8f0"
        ],
        "badge": "Board",
        "dockRatioPct": 34
      },
      "swatches": [
        "#0b1120",
        "#162033",
        "#818cf8",
        "#38bdf8",
        "#e2e8f0"
      ]
    },
    {
      "id": "mission",
      "name": "Mission Control",
      "version": "3.1.0",
      "description": "Tactical operations cockpit: compact T+ telemetry strip on top, full-height live command feed on the left, and scrollable Operations Agent Array on the right.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "mission",
        "telemetry",
        "swarm",
        "live-workspace",
        "operations"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/mission.json",
      "downloadSizeBytes": 3881,
      "sha256": "12b23d7a422f745383b42ae297ae5fda48982123713d64798d4bac015e1e8046",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/mission.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/mission.webp"
      },
      "previewImageSha256": "599d133b03b6348b7f5b8e8f16aa2271fd4c7bf6f392ce95316816f97a312609",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "flush-ide",
        "stagePreset": "default",
        "stageArrangement": "single",
        "readingMeasure": "fluid",
        "statusBar": "hidden",
        "sidebarVariant": "compact-rail",
        "sidebarMode": "hidden",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "closed",
        "topBand": "mission-header",
        "bottomBand": "none",
        "workspaceCompanion": "mission-array-right",
        "frameWorkspace": false,
        "recommendedMods": [
          "swarm-mini-tree",
          "session-radar"
        ],
        "accent": "#34d399",
        "surface": "#060d0a",
        "ink": "#e6f5ec",
        "muted": "#0e1d15",
        "palette": [
          "#060d0a",
          "#0e1d15",
          "#34d399",
          "#e6f5ec"
        ],
        "badge": "Mission",
        "dockRatioPct": 32
      },
      "swatches": [
        "#060d0a",
        "#0e1d15",
        "#34d399",
        "#6ee7b7",
        "#e6f5ec"
      ]
    },
    {
      "id": "plans",
      "name": "Plans & Execution",
      "version": "3.1.0",
      "description": "Three-column planning and execution workspace: vertical Plans & Specs navigator on the left, full-height live thread in the center, and collapsible Spec Preview on the right.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "plans",
        "specs",
        "tasks",
        "odd",
        "live-workspace"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/plans.json",
      "downloadSizeBytes": 3705,
      "sha256": "36c24c7ee7d4fb284c487f9439da52e06dfc2a2d9217c2622976b3c54885b0da",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/plans.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/plans.webp"
      },
      "previewImageSha256": "a73c9b634c96086c3c412f1cafe34398f98d13af74410aac6be1c03b526d72c1",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "editorial-minimal",
        "stagePreset": "default",
        "stageArrangement": "single",
        "readingMeasure": "fluid",
        "statusBar": "hidden",
        "sidebarVariant": "full",
        "sidebarMode": "hidden",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "closed",
        "topBand": "none",
        "bottomBand": "none",
        "workspaceCompanion": "plans-split",
        "frameWorkspace": false,
        "recommendedMods": [
          "git-worktree-pulse",
          "quality-gate-pulse"
        ],
        "accent": "#e07a5f",
        "surface": "#12100e",
        "ink": "#f5efe6",
        "muted": "#1d1916",
        "palette": [
          "#12100e",
          "#1d1916",
          "#e07a5f",
          "#f5efe6"
        ],
        "badge": "Plans",
        "dockRatioPct": 34
      },
      "swatches": [
        "#12100e",
        "#1d1916",
        "#e07a5f",
        "#f2cc8f",
        "#f5efe6"
      ]
    },
    {
      "id": "review",
      "name": "Review Split",
      "version": "3.1.0",
      "description": "Side-by-side diff review beside your live agent: collapsible changed-files drawer and unified or split diffs on the left, live thread flush on the right.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "review",
        "diffs",
        "split",
        "code-review",
        "live-workspace"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/review.json",
      "downloadSizeBytes": 3777,
      "sha256": "c078dadde121e49222da329b3f080dafe16b38a9ecc3cdfdbb2c545e4a598291",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/review.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/review.webp"
      },
      "previewImageSha256": "71b0051627b5dc93d5055f2a23f03ffd38c9c3a3b095ce8a84bf5c9fc83dfde2",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "flush-ide",
        "stagePreset": "default",
        "stageArrangement": "single",
        "readingMeasure": "fluid",
        "statusBar": "hidden",
        "sidebarVariant": "full",
        "sidebarMode": "hidden",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "closed",
        "topBand": "none",
        "bottomBand": "none",
        "workspaceCompanion": "review-diff-left",
        "frameWorkspace": false,
        "recommendedMods": [
          "git-timeline",
          "quality-gate-pulse",
          "prompt-deck"
        ],
        "accent": "#f59e0b",
        "surface": "#12100d",
        "ink": "#fef3c7",
        "muted": "#1f1a14",
        "palette": [
          "#12100d",
          "#1f1a14",
          "#f59e0b",
          "#fef3c7"
        ],
        "badge": "Review",
        "dockRatioPct": 34
      },
      "swatches": [
        "#12100d",
        "#1f1a14",
        "#f59e0b",
        "#fbbf24",
        "#fef3c7"
      ]
    },
    {
      "id": "threads",
      "name": "Threads Inbox",
      "version": "3.1.0",
      "description": "Calm side-by-side triage inbox with Needs you, Snooze, Settle, and Undo on the left, flush live thread on the right, and a slim utility strip for Diffs, Files, and Terminal.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "threads",
        "inbox",
        "triage",
        "calm",
        "live-workspace"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/threads.json",
      "downloadSizeBytes": 4092,
      "sha256": "454e89cfac233a0cf87af20d297446e8f0f757822b7c40492aa97b068507fc79",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/threads.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/threads.webp"
      },
      "previewImageSha256": "708a6e202278b4734126825275964e2e6dc6c8750112a92bf8b055cf3d4284cc",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "islands",
        "stagePreset": "default",
        "stageArrangement": "single",
        "readingMeasure": "fluid",
        "statusBar": "hidden",
        "sidebarVariant": "full",
        "sidebarMode": "triage-inbox",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "closed",
        "dockRatioPct": 42,
        "topBand": "threads-header",
        "bottomBand": "none",
        "workspaceCompanion": "none",
        "frameWorkspace": false,
        "recommendedMods": [
          "approvals-triage",
          "git-worktree-pulse"
        ],
        "accent": "#60a5fa",
        "surface": "#0b0d12",
        "ink": "#f3f4f6",
        "muted": "#141821",
        "palette": [
          "#0b0d12",
          "#141821",
          "#60a5fa",
          "#f3f4f6"
        ],
        "badge": "Inbox"
      },
      "swatches": [
        "#0b0d12",
        "#141821",
        "#60a5fa",
        "#93c5fd",
        "#f3f4f6"
      ]
    },
    {
      "id": "workbench",
      "name": "Code Workbench",
      "version": "3.1.0",
      "description": "Side-by-side IDE workflow: Files Explorer on the left, full-height interactive Code & Diff viewer in the center, live agent or terminal on the right, and a neutral status strip.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "workbench",
        "ide",
        "files-first",
        "code",
        "live-workspace"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/workbench.json",
      "downloadSizeBytes": 4375,
      "sha256": "5980bb36ac73b1fe78ec86c9ef814fe16c5e14d39cf7e898c079ee077a3c77d6",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/workbench.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/workbench.webp",
        "code": "https://templates.kitecode.dev/v1/previews/layouts/workbench--code.webp"
      },
      "previewImageSha256": "b72c8caa3cfdb514934ba7f21926e543b19f646698a9caa9fa9304a50622196b",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "flush-ide",
        "stagePreset": "default",
        "stageArrangement": "single",
        "readingMeasure": "fluid",
        "statusBar": "hidden",
        "sidebarVariant": "full",
        "sidebarMode": "files-first",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "closed",
        "topBand": "none",
        "bottomBand": "ide-status-strip",
        "workspaceCompanion": "code-editor-left",
        "frameWorkspace": false,
        "recommendedMods": [
          "scripts-runner",
          "git-timeline",
          "local-ports-watcher"
        ],
        "accent": "#2dd4bf",
        "surface": "#0b1416",
        "ink": "#e6f4f1",
        "muted": "#132226",
        "palette": [
          "#0b1416",
          "#132226",
          "#2dd4bf",
          "#e6f4f1"
        ],
        "badge": "IDE",
        "dockRatioPct": 32
      },
      "swatches": [
        "#0b1416",
        "#132226",
        "#2dd4bf",
        "#5eead4",
        "#e6f4f1"
      ]
    },
    {
      "id": "zen",
      "name": "Zen Focus",
      "version": "3.1.0",
      "description": "Distraction-free single-agent focus: whisper-quiet vertical dot rail on the far left and a full-height centered conversation with zero top or bottom bars.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "zen",
        "focus",
        "minimal",
        "single-agent",
        "live-workspace"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/zen.json",
      "downloadSizeBytes": 3727,
      "sha256": "8ba18c6647da3630beffcd3401a4f9f56a4aecfeb6ca43856c9ae70aaf0c8a9f",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/zen.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/zen.webp"
      },
      "previewImageSha256": "dba0ebb2c9f4c8eb81ceecb5f049e7f2b3c4c6a3326c8333204d1f9af36a44ae",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "editorial-minimal",
        "stagePreset": "default",
        "stageArrangement": "single",
        "readingMeasure": "focused",
        "statusBar": "hidden",
        "sidebarVariant": "compact-rail",
        "sidebarMode": "hidden",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "closed",
        "topBand": "none",
        "bottomBand": "none",
        "workspaceCompanion": "zen-rail-left",
        "frameWorkspace": false,
        "recommendedMods": [
          "focus-timer",
          "context-cost-meter"
        ],
        "accent": "#a78bfa",
        "surface": "#0e1018",
        "ink": "#f3f4f6",
        "muted": "#171a26",
        "palette": [
          "#0e1018",
          "#171a26",
          "#a78bfa",
          "#f3f4f6"
        ],
        "badge": "Zen"
      },
      "swatches": [
        "#0e1018",
        "#171a26",
        "#a78bfa",
        "#c4b5fd",
        "#f3f4f6"
      ]
    }
  ]
}"##;

#[cfg(debug_assertions)]
pub(crate) fn find_dev_dist_file(filename: &str) -> Option<PathBuf> {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let candidate = manifest_dir
        .parent()?
        .parent()?
        .parent()?
        .join("template-packs")
        .join("dist")
        .join(filename);
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

pub(crate) fn find_bundled_dist_file_in_exe_dir(exe_dir: &Path, filename: &str) -> Option<PathBuf> {
    let rel_path = Path::new(filename);
    for root in [
        exe_dir.join("template-packs").join("dist"),
        exe_dir.join("resources").join("template-packs").join("dist"),
        exe_dir.join("_up_").join("template-packs").join("dist"),
        exe_dir.join("feed").join("marketplace"),
    ] {
        let candidate = root.join(rel_path);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub(crate) fn find_bundled_dist_file(filename: &str) -> Option<PathBuf> {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            if let Some(found) = find_bundled_dist_file_in_exe_dir(exe_dir, filename) {
                return Some(found);
            }
        }
    }
    #[cfg(debug_assertions)]
    if let Some(dev_file) = find_dev_dist_file(filename) {
        return Some(dev_file);
    }
    None
}

fn parse_template_catalog_bytes(
    raw_bytes: &[u8],
    feed_base_dir: Option<&Path>,
    installed: &[InstalledTemplateDto],
) -> Result<Vec<TemplateCatalogEntryDto>, String> {
    let raw_text = std::str::from_utf8(raw_bytes)
        .map_err(|err| format!("Template catalog feed is not valid UTF-8: {err}"))?;
    let parsed: RawTemplateFeed = serde_json::from_str(raw_text)
        .map_err(|err| format!("Invalid template catalog JSON: {err}"))?;
    if !SUPPORTED_TEMPLATE_SCHEMA_VERSIONS.contains(&parsed.schema_version) {
        return Err(format!(
            "Unsupported template catalog schemaVersion {} (expected 1 or 2).",
            parsed.schema_version
        ));
    }

    let mut seen_ids = HashSet::new();
    let mut entries = Vec::with_capacity(parsed.templates.len());
    for raw_entry in parsed.templates {
        let dto = validate_and_convert_feed_entry(raw_entry, feed_base_dir, installed)?;
        if !seen_ids.insert(dto.id.clone()) {
            return Err(format!(
                "Duplicate template id '{}' in catalog feed.",
                dto.id
            ));
        }
        entries.push(dto);
    }
    Ok(entries)
}

pub fn bundled_offline_template_entries(
    installed: &[InstalledTemplateDto],
) -> Vec<TemplateCatalogEntryDto> {
    parse_template_catalog_bytes(
        BUNDLED_OFFLINE_TEMPLATE_CATALOG_JSON.as_bytes(),
        None,
        installed,
    )
    .unwrap_or_default()
}

pub fn fetch_bundled_offline_template_catalog_at(
    templates_dir: &Path,
    reason: Option<String>,
) -> Result<TemplateCatalogFetchResult, String> {
    let installed = list_installed_templates_at(templates_dir)?;
    Ok(TemplateCatalogFetchResult {
        source_url: BUNDLED_OFFLINE_TEMPLATE_SOURCE.to_string(),
        entries: bundled_offline_template_entries(&installed),
        offline: true,
        error: reason,
        fetched_at_unix_ms: now_unix_ms(),
    })
}

pub fn resolve_catalog_feed_url(override_url: Option<&str>) -> String {
    if let Some(explicit) = override_url.map(str::trim).filter(|s| !s.is_empty()) {
        return explicit.to_string();
    }
    if let Ok(env_val) = std::env::var(TEMPLATE_CATALOG_URL_ENV) {
        let trimmed = env_val.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(local_catalog) = find_bundled_dist_file("catalog.json") {
        return local_catalog.to_string_lossy().into_owned();
    }
    DEFAULT_OFFICIAL_TEMPLATE_FEED_URL.to_string()
}

pub fn fetch_template_catalog_at(
    templates_dir: &Path,
    feed_url_override: Option<&str>,
) -> Result<TemplateCatalogFetchResult, String> {
    let source_url = resolve_catalog_feed_url(feed_url_override);
    if source_url == BUNDLED_OFFLINE_TEMPLATE_SOURCE {
        return fetch_bundled_offline_template_catalog_at(
            templates_dir,
            Some("Using bundled offline template catalog.".to_string()),
        );
    }
    let source_kind = classify_feed_source(&source_url)?;
    let installed = list_installed_templates_at(templates_dir)?;

    let (raw_bytes, feed_base_dir): (Vec<u8>, Option<PathBuf>) = match source_kind {
        FeedSourceKind::TrustedHttps => {
            match http_get_bytes(&source_url, CATALOG_HTTP_TIMEOUT_SECS, MAX_CATALOG_JSON_BYTES) {
                Ok(bytes) => (bytes, None),
                Err(HttpFetchError::PayloadLimit(msg)) => return Err(msg),
                Err(err @ (HttpFetchError::Transport(_) | HttpFetchError::HttpStatus(_))) => {
                    return Ok(TemplateCatalogFetchResult {
                        source_url,
                        entries: bundled_offline_template_entries(&installed),
                        offline: true,
                        error: Some(err.into_message()),
                        fetched_at_unix_ms: now_unix_ms(),
                    });
                }
            }
        }
        FeedSourceKind::LocalFile => {
            let path = if is_file_url(&source_url) {
                parse_file_url_to_path(&source_url)?
            } else {
                PathBuf::from(&source_url)
            };
            let bytes = read_local_bounded(&path, MAX_CATALOG_JSON_BYTES, "Template catalog feed")?;
            let base = path.parent().map(Path::to_path_buf);
            (bytes, base)
        }
    };

    let entries = parse_template_catalog_bytes(&raw_bytes, feed_base_dir.as_deref(), &installed)?;

    Ok(TemplateCatalogFetchResult {
        source_url,
        entries,
        offline: false,
        error: None,
        fetched_at_unix_ms: now_unix_ms(),
    })
}

pub fn fetch_template_catalog_in(
    roaming_root: &Path,
    feed_url_override: Option<&str>,
) -> Result<TemplateCatalogFetchResult, String> {
    fetch_template_catalog_at(&templates_dir_at(roaming_root), feed_url_override)
}

pub fn fetch_template_catalog(
    feed_url_override: Option<&str>,
) -> Result<TemplateCatalogFetchResult, String> {
    fetch_template_catalog_in(&default_roaming_app_dir(), feed_url_override)
}

pub fn install_template_from_catalog_at(
    templates_dir: &Path,
    id: &str,
    feed_url_override: Option<&str>,
) -> Result<InstalledTemplateDto, String> {
    let trimmed_id = id.trim();
    if !is_valid_template_slug(trimmed_id) || trimmed_id == DEFAULT_TEMPLATE_ID {
        return Err(format!("Invalid or reserved template id '{id}'."));
    }

    let catalog = fetch_template_catalog_at(templates_dir, feed_url_override)?;
    if catalog.offline {
        return Err(catalog.error.unwrap_or_else(|| {
            "Template Marketplace is offline; could not fetch catalog.".to_string()
        }));
    }

    let entry = catalog
        .entries
        .into_iter()
        .find(|item| item.id == trimmed_id)
        .ok_or_else(|| format!("Template '{trimmed_id}' was not found in the catalog."))?;

    let pack_bytes = if entry.download_url.to_ascii_lowercase().starts_with("https://") {
        if !is_trusted_https_url(&entry.download_url) {
            return Err(format!(
                "Refusing untrusted template download URL '{}'.",
                entry.download_url
            ));
        }
        http_get_bytes(
            &entry.download_url,
            PACK_DOWNLOAD_TIMEOUT_SECS,
            MAX_ARCHIVE_BYTES,
        )
        .map_err(HttpFetchError::into_message)?
    } else {
        let local_path = if is_file_url(&entry.download_url) {
            parse_file_url_to_path(&entry.download_url)?
        } else {
            PathBuf::from(&entry.download_url)
        };
        read_local_bounded(&local_path, MAX_ARCHIVE_BYTES, "Template pack")?
    };

    if pack_bytes.len() as u64 != entry.download_size_bytes {
        return Err(format!(
            "Downloaded template pack size ({} bytes) does not match catalog metadata ({} bytes).",
            pack_bytes.len(),
            entry.download_size_bytes
        ));
    }

    install_template_pack_bytes_at(
        templates_dir,
        &entry.id,
        &entry.sha256,
        entry.pack_kind,
        &pack_bytes,
    )
}

pub fn install_template_from_catalog_in(
    roaming_root: &Path,
    id: &str,
    feed_url_override: Option<&str>,
) -> Result<InstalledTemplateDto, String> {
    install_template_from_catalog_at(&templates_dir_at(roaming_root), id, feed_url_override)
}

pub fn install_template_from_catalog(
    id: &str,
    feed_url_override: Option<&str>,
) -> Result<InstalledTemplateDto, String> {
    install_template_from_catalog_in(&default_roaming_app_dir(), id, feed_url_override)
}
