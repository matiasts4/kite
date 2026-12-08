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
      "id": "agent-kanban",
      "name": "Agent Board",
      "version": "1.0.0",
      "description": "Tablero Kanban de agentes en tiempo real con rail de iconos compacto, dock derecho al 34% para diffs, agentes y Show, y barra de estado.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "kanban",
        "agents",
        "triage",
        "board",
        "icon-rail"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/agent-kanban.json",
      "downloadSizeBytes": 4245,
      "sha256": "236d3a348771ae2a3ccdc2e6d269c974dd88268a07b96694aafc29803a3fa43b",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/agent-kanban.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/agent-kanban.webp"
      },
      "previewImageSha256": "3771702460a8367cc3d670f8cd2c9992cb78639d47f0af8fa8e24dac299c0682",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "islands",
        "stagePreset": "agent-board",
        "stageArrangement": "single",
        "readingMeasure": "fluid",
        "statusBar": "visible",
        "sidebarVariant": "compact-rail",
        "sidebarMode": "icon-rail",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "closed",
        "dockRatioPct": 34,
        "recommendedMods": [
          "approvals-triage",
          "agent-trail",
          "session-radar"
        ],
        "accent": "#38bdf8",
        "surface": "#0b1120",
        "ink": "#e2e8f0",
        "muted": "#162033",
        "palette": [
          "#0b1120",
          "#162033",
          "#38bdf8",
          "#e2e8f0"
        ],
        "badge": "Board"
      },
      "swatches": [
        "#0b1120",
        "#162033",
        "#38bdf8",
        "#818cf8",
        "#e2e8f0"
      ]
    },
    {
      "id": "code-cockpit",
      "name": "Code Cockpit",
      "version": "1.0.0",
      "description": "Cabina para modo Code con lista de proyectos de 208 px, vista dividida en paralelo, dock derecho dividido al 38% y tira inferior de diffs y tareas.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "code",
        "cockpit",
        "split-pair",
        "browser",
        "bottom-drawer"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/code-cockpit.json",
      "downloadSizeBytes": 4510,
      "sha256": "d17a91d242462dc1f2eea18396dcb34d30ef54394a2f9629531c64bc7a0ab5fa",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/code-cockpit.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/code-cockpit.webp",
        "code": "https://templates.kitecode.dev/v1/previews/layouts/code-cockpit--code.webp"
      },
      "previewImageSha256": "9e7b1890928acfd9a0af3ea16525738da5185e2969aafde1fb67bd9d44c479f1",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "flush-ide",
        "stagePreset": "default",
        "stageArrangement": "split-pair",
        "readingMeasure": "fluid",
        "statusBar": "visible",
        "sidebarVariant": "compact-rail",
        "sidebarMode": "workspace-tree",
        "sideDockSplit": true,
        "bottomDrawerVisibility": "peek-strip",
        "dockRatioPct": 38,
        "recommendedMods": [
          "local-ports-watcher",
          "git-worktree-pulse"
        ],
        "accent": "#2dd4bf",
        "surface": "#0b1117",
        "ink": "#e6edf3",
        "muted": "#161f29",
        "palette": [
          "#0b1117",
          "#161f29",
          "#2dd4bf",
          "#e6edf3"
        ],
        "badge": "Code"
      },
      "swatches": [
        "#0b1117",
        "#161f29",
        "#2dd4bf",
        "#5eead4",
        "#e6edf3"
      ]
    },
    {
      "id": "focus-studio",
      "name": "Focus Studio",
      "version": "2.0.0",
      "description": "Lienzo de enfoque con rail de iconos de 52 px, lectura centrada de 780 px, tira inferior desplegable y barra de estado compacta.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "focus",
        "minimal",
        "editorial",
        "icon-rail",
        "peek-strip"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/focus-studio.json",
      "downloadSizeBytes": 4174,
      "sha256": "d2515fb566cf0140484d2f033057e6bcd9ca1ac6fbb48b3360b7af9096d30d7d",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/focus-studio.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/focus-studio.webp"
      },
      "previewImageSha256": "7f4b78ffc54bc8969e4ce783508bab9ff4c9489c4d35c7df7e770c4f9728de84",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "bottom",
        "surfaceStyle": "editorial-minimal",
        "stagePreset": "default",
        "stageArrangement": "single",
        "readingMeasure": "focused",
        "statusBar": "visible",
        "sidebarVariant": "compact-rail",
        "sidebarMode": "icon-rail",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "peek-strip",
        "recommendedMods": [
          "context-cost-meter",
          "focus-timer"
        ],
        "accent": "#a855f7",
        "surface": "#0e0b16",
        "ink": "#f5f3ff",
        "muted": "#181326",
        "palette": [
          "#0e0b16",
          "#181326",
          "#a855f7",
          "#f5f3ff"
        ],
        "badge": "Focus"
      },
      "swatches": [
        "#0e0b16",
        "#181326",
        "#a855f7",
        "#c084fc",
        "#f5f3ff"
      ]
    },
    {
      "id": "ide-workbench",
      "name": "IDE Workbench",
      "version": "1.0.0",
      "description": "Espacio IDE completo con explorador de archivos primero de 256 px, vista dividida en paralelo, drawer inferior abierto y dock derecho al 28%.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "ide",
        "files-first",
        "split-pair",
        "terminal",
        "workbench"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/ide-workbench.json",
      "downloadSizeBytes": 4569,
      "sha256": "42876faa62d10bda01340878ade46440b973301a3d05a7847784b717eb4f2f0c",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/ide-workbench.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/ide-workbench.webp"
      },
      "previewImageSha256": "10b9e694b447d39afeb4501eea1bf44f753247296e4f50def961db19ad0c1557",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "flush-ide",
        "stagePreset": "default",
        "stageArrangement": "split-pair",
        "readingMeasure": "fluid",
        "statusBar": "visible",
        "sidebarVariant": "full",
        "sidebarMode": "files-first",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "open",
        "dockRatioPct": 28,
        "recommendedMods": [
          "scripts-runner",
          "git-timeline",
          "local-ports-watcher"
        ],
        "accent": "#34d399",
        "surface": "#0b1412",
        "ink": "#ecfdf5",
        "muted": "#142420",
        "palette": [
          "#0b1412",
          "#142420",
          "#34d399",
          "#ecfdf5"
        ],
        "badge": "IDE"
      },
      "swatches": [
        "#0b1412",
        "#142420",
        "#34d399",
        "#6ee7b7",
        "#ecfdf5"
      ]
    },
    {
      "id": "mission-control",
      "name": "Mission Control",
      "version": "2.0.0",
      "description": "Centro de mando para orquestación multiagente con vista Command Center, dock derecho dividido al 32% y barra de estado activa.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "command-center",
        "orchestration",
        "telemetry",
        "split-dock"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/mission-control.json",
      "downloadSizeBytes": 4191,
      "sha256": "f74ec5e8aaf881759f1ca4da1dc7ae81b79ddf9d08860e453f0cf9276f8bd19c",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/mission-control.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/mission-control.webp"
      },
      "previewImageSha256": "04118a4bc40e15e48b3c65d2995ecc83748abba1cd6ce239185609e9a7ec5c7b",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "flush-ide",
        "stagePreset": "command-center",
        "stageArrangement": "command-center",
        "readingMeasure": "fluid",
        "statusBar": "visible",
        "sidebarVariant": "compact-rail",
        "sidebarMode": "workspace-tree",
        "sideDockSplit": true,
        "bottomDrawerVisibility": "closed",
        "dockRatioPct": 32,
        "recommendedMods": [
          "approvals-triage",
          "swarm-mini-tree"
        ],
        "accent": "#38bdf8",
        "surface": "#090d14",
        "ink": "#f1f5f9",
        "muted": "#111927",
        "palette": [
          "#090d14",
          "#111927",
          "#38bdf8",
          "#f1f5f9"
        ],
        "badge": "Command"
      },
      "swatches": [
        "#090d14",
        "#111927",
        "#38bdf8",
        "#22d3ee",
        "#f1f5f9"
      ]
    },
    {
      "id": "plans-workspace",
      "name": "Plans & Board",
      "version": "2.0.0",
      "description": "Espacio orientado a planificación con tablero de specs y tareas, vista maestro-detalle en drawer inferior y barra de estado.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "plans",
        "board",
        "bottom-drawer",
        "specs",
        "master-detail"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/plans-workspace.json",
      "downloadSizeBytes": 4186,
      "sha256": "1c8a7e1ea7e9dd44f247abc508900e80d654503e8c07d94f3771db7d41fd9fca",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/plans-workspace.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/plans-workspace.webp"
      },
      "previewImageSha256": "d3a0e0442fdbb756b9fc780e65f683b9291adc00249a6411b402701bcb48f870",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "bottom",
        "surfaceStyle": "editorial-minimal",
        "stagePreset": "plans-board",
        "stageArrangement": "plans-board",
        "readingMeasure": "focused",
        "statusBar": "visible",
        "sidebarVariant": "full",
        "sidebarMode": "workspace-tree",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "open",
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
        "badge": "Plans"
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
      "id": "review-studio",
      "name": "Review Studio",
      "version": "1.0.0",
      "description": "Estudio de revisión centrado en diffs con bandeja de triaje, dock derecho al 34% para agentes, Show y archivos, y tira inferior desplegable.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "review",
        "diffs",
        "triage",
        "studio",
        "show"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/review-studio.json",
      "downloadSizeBytes": 4434,
      "sha256": "67fd784cf18356391f4b0c2e6a5a44a81af568bbcc241035c1a190040fb0086e",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/review-studio.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/review-studio.webp"
      },
      "previewImageSha256": "cfa489bb3ed3d7ae941397ad6751ef6ac843493f95fe5d5d900a7ff68db25c2a",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "editorial-minimal",
        "stagePreset": "review-studio",
        "stageArrangement": "single",
        "readingMeasure": "fluid",
        "statusBar": "visible",
        "sidebarVariant": "full",
        "sidebarMode": "triage-inbox",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "peek-strip",
        "dockRatioPct": 34,
        "recommendedMods": [
          "git-timeline",
          "quality-gate-pulse",
          "prompt-deck"
        ],
        "accent": "#f59e0b",
        "surface": "#14110b",
        "ink": "#fef3c7",
        "muted": "#211b12",
        "palette": [
          "#14110b",
          "#211b12",
          "#f59e0b",
          "#fef3c7"
        ],
        "badge": "Studio"
      },
      "swatches": [
        "#14110b",
        "#211b12",
        "#f59e0b",
        "#fbbf24",
        "#fef3c7"
      ]
    },
    {
      "id": "swarm-deck",
      "name": "Swarm Deck",
      "version": "1.0.0",
      "description": "Cubierta multiagente con rail de iconos de 52 px, hilo coordinador y worker en paralelo, dock derecho dividido al 32% y barra de estado.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "swarm",
        "multi-agent",
        "split-pair",
        "icon-rail",
        "split-dock"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/swarm-deck.json",
      "downloadSizeBytes": 3990,
      "sha256": "1bce8ae8a03007425d98aa62f2ec16f62cf074db510413bbd2845794110f99ed",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/swarm-deck.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/swarm-deck.webp"
      },
      "previewImageSha256": "81e30b3a1259df7b02499a15dca5083d3b34812664282e425f2fdb7d68a0928d",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "islands",
        "stagePreset": "default",
        "stageArrangement": "split-pair",
        "readingMeasure": "fluid",
        "statusBar": "visible",
        "sidebarVariant": "compact-rail",
        "sidebarMode": "icon-rail",
        "sideDockSplit": true,
        "bottomDrawerVisibility": "closed",
        "dockRatioPct": 32,
        "recommendedMods": [
          "swarm-mini-tree",
          "approvals-triage"
        ],
        "accent": "#fbbf24",
        "surface": "#100f14",
        "ink": "#f5f4f8",
        "muted": "#1b1922",
        "palette": [
          "#100f14",
          "#1b1922",
          "#fbbf24",
          "#f5f4f8"
        ],
        "badge": "Swarm"
      },
      "swatches": [
        "#100f14",
        "#1b1922",
        "#fbbf24",
        "#fcd34d",
        "#f5f4f8"
      ]
    },
    {
      "id": "threads-inbox",
      "name": "Threads & Review",
      "version": "2.0.0",
      "description": "Flujo de revisión con bandeja de triaje por prioridad, dock derecho amplio al 40% para diffs y tira inferior desplegable.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "tags": [
        "threads",
        "triage",
        "review",
        "diffs",
        "wide-dock"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/packs/threads-inbox.json",
      "downloadSizeBytes": 4372,
      "sha256": "946a20a664b8ae8530bf458b5d31a99f19ba3374562f66c801d969cc50f54579",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/layouts/threads-inbox.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/layouts/threads-inbox.webp"
      },
      "previewImageSha256": "51a7df3f6442aeec773a7d859c247db5bee4baf7fdadf357d98c7f863269ead1",
      "wireframe": {
        "sidebarPosition": "left",
        "dockPosition": "right",
        "surfaceStyle": "islands",
        "stagePreset": "default",
        "stageArrangement": "single",
        "readingMeasure": "fluid",
        "statusBar": "visible",
        "sidebarVariant": "full",
        "sidebarMode": "triage-inbox",
        "sideDockSplit": false,
        "bottomDrawerVisibility": "peek-strip",
        "dockRatioPct": 40,
        "recommendedMods": [
          "approvals-triage",
          "git-worktree-pulse"
        ],
        "accent": "#5c8fff",
        "surface": "#0b0d12",
        "ink": "#f3f4f6",
        "muted": "#141821",
        "palette": [
          "#0b0d12",
          "#141821",
          "#5c8fff",
          "#f3f4f6"
        ],
        "badge": "Review"
      },
      "swatches": [
        "#0b0d12",
        "#141821",
        "#5c8fff",
        "#60a5fa",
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
