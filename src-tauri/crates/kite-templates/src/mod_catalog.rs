//! Trusted first-party region mod catalog feed client and download resolver.

use crate::catalog::{
    classify_feed_source, find_bundled_dist_file, http_get_bytes, is_file_url,
    is_trusted_https_url, now_unix_ms, parse_file_url_to_path, read_local_bounded,
    resolve_entry_download_location, FeedSourceKind, HttpFetchError, CATALOG_HTTP_TIMEOUT_SECS,
    MAX_CATALOG_JSON_BYTES, PACK_DOWNLOAD_TIMEOUT_SECS,
};
use crate::mod_schema::{
    validate_mod_regions_and_sources, validate_semver, ModCategory, ModDataSliceKey, ModDataSource,
    ModIconName, ModRegion, ModRuntimeKind, MAX_MOD_ALLOWED_REGIONS, MAX_MOD_DATA_SOURCES,
    MAX_MOD_TAGS, SUPPORTED_MOD_SCHEMA_VERSIONS,
};
use crate::mod_store::{
    install_mod_pack_bytes_at, list_installed_mods_at, mods_dir_at, InstalledModDto, ModPackKind,
    MAX_MOD_ARCHIVE_BYTES,
};
use crate::schema::{
    is_valid_strict_slug, validate_preview_image_ref, validate_preview_image_sha256,
    validate_preview_images_map, validate_safe_text, DEFAULT_TEMPLATE_ID,
};
use crate::store::{default_roaming_app_dir, normalize_sha256_hex};
use crate::version::is_newer_version;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

pub const DEFAULT_OFFICIAL_MOD_FEED_URL: &str =
    "https://templates.kitecode.dev/v1/mods-catalog.json";
pub const MOD_CATALOG_URL_ENV: &str = "KITE_MOD_CATALOG_URL";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModCatalogEntryDto {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub author: String,
    pub min_kite_version: String,
    pub category: ModCategory,
    pub runtime_kind: ModRuntimeKind,
    pub icon_name: ModIconName,
    pub allowed_regions: Vec<ModRegion>,
    pub default_region: ModRegion,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_slots: Option<Vec<ModRegion>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_slots: Option<Vec<ModRegion>>,
    pub data_sources: Vec<ModDataSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_slices: Option<Vec<ModDataSliceKey>>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub pack_kind: ModPackKind,
    pub download_url: String,
    pub download_size_bytes: u64,
    pub sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_images: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_sha256: Option<String>,
    pub installed: bool,
    pub installed_version: Option<String>,
    pub update_available: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModCatalogFetchResult {
    pub source_url: String,
    pub fetched_at_ms: i64,
    pub entries: Vec<ModCatalogEntryDto>,
    pub offline_fallback: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RawModFeed {
    schema_version: u32,
    mods: Vec<RawModFeedEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RawModFeedEntry {
    id: String,
    name: String,
    version: String,
    description: String,
    author: String,
    min_kite_version: String,
    category: ModCategory,
    runtime_kind: ModRuntimeKind,
    icon_name: ModIconName,
    allowed_regions: Vec<ModRegion>,
    default_region: ModRegion,
    #[serde(default)]
    allowed_slots: Option<Vec<ModRegion>>,
    #[serde(default)]
    default_slots: Option<Vec<ModRegion>>,
    #[serde(default)]
    data_sources: Vec<ModDataSource>,
    #[serde(default)]
    data_slices: Option<Vec<ModDataSliceKey>>,
    #[serde(default)]
    tags: Vec<String>,
    pack_kind: ModPackKind,
    download_url: String,
    download_size_bytes: u64,
    sha256: String,
    #[serde(default)]
    preview_image_url: Option<String>,
    #[serde(default)]
    preview_images: Option<BTreeMap<String, String>>,
    #[serde(default)]
    preview_image_sha256: Option<String>,
}

fn validate_and_convert_mod_feed_entry(
    raw: RawModFeedEntry,
    feed_base_dir: Option<&Path>,
    installed: &[InstalledModDto],
) -> Result<ModCatalogEntryDto, String> {
    if !is_valid_strict_slug(&raw.id) || raw.id == DEFAULT_TEMPLATE_ID {
        return Err(format!(
            "Mod catalog entry has invalid or reserved id '{}'.",
            raw.id
        ));
    }
    validate_safe_text("modCatalog.entry.name", &raw.name, 64, false)?;
    validate_semver("modCatalog.entry.version", &raw.version)?;
    validate_safe_text("modCatalog.entry.description", &raw.description, 280, false)?;
    validate_safe_text("modCatalog.entry.author", &raw.author, 64, false)?;
    validate_semver("modCatalog.entry.minKiteVersion", &raw.min_kite_version)?;

    if raw.tags.len() > MAX_MOD_TAGS {
        return Err(format!(
            "Mod catalog entry '{}' exceeds maximum tag count ({MAX_MOD_TAGS}).",
            raw.id
        ));
    }
    for (idx, tag) in raw.tags.iter().enumerate() {
        validate_safe_text(&format!("modCatalog.entry.tags[{idx}]"), tag, 32, false)?;
    }

    validate_mod_regions_and_sources(&raw.allowed_regions, raw.default_region, &raw.data_sources)?;

    if let Some(allowed_slots) = raw.allowed_slots.as_deref() {
        if allowed_slots.is_empty() || allowed_slots.len() > MAX_MOD_ALLOWED_REGIONS {
            return Err(format!(
                "Mod catalog entry '{}' allowedSlots must contain between 1 and {MAX_MOD_ALLOWED_REGIONS} entries.",
                raw.id
            ));
        }
        let mut seen_slots = HashSet::new();
        for slot in allowed_slots {
            if !seen_slots.insert(*slot) {
                return Err(format!(
                    "Mod catalog entry '{}' allowedSlots cannot contain duplicate slots.",
                    raw.id
                ));
            }
        }
        if let Some(default_slots) = raw.default_slots.as_deref() {
            for slot in default_slots {
                if !seen_slots.contains(slot) {
                    return Err(format!(
                        "Mod catalog entry '{}' defaultSlots must be a subset of allowedSlots.",
                        raw.id
                    ));
                }
            }
        }
    } else if let Some(default_slots) = raw.default_slots.as_deref() {
        let allowed_set: HashSet<ModRegion> = raw.allowed_regions.iter().copied().collect();
        for slot in default_slots {
            if !allowed_set.contains(slot) {
                return Err(format!(
                    "Mod catalog entry '{}' defaultSlots must be a subset of allowedRegions.",
                    raw.id
                ));
            }
        }
    }

    if let Some(data_slices) = raw.data_slices.as_deref() {
        if data_slices.len() > MAX_MOD_DATA_SOURCES {
            return Err(format!(
                "Mod catalog entry '{}' dataSlices exceeds maximum of {MAX_MOD_DATA_SOURCES} entries.",
                raw.id
            ));
        }
        let mut seen_slices = HashSet::new();
        for slice in data_slices {
            if !seen_slices.insert(*slice) {
                return Err(format!(
                    "Mod catalog entry '{}' dataSlices cannot contain duplicate entries.",
                    raw.id
                ));
            }
        }
    }

    if raw.download_size_bytes == 0 || raw.download_size_bytes > MAX_MOD_ARCHIVE_BYTES as u64 {
        return Err(format!(
            "Mod catalog entry '{}' downloadSizeBytes ({}) is outside [1, {MAX_MOD_ARCHIVE_BYTES}].",
            raw.id, raw.download_size_bytes
        ));
    }

    let sha256 = normalize_sha256_hex(&raw.sha256)?;
    let download_url = resolve_entry_download_location(&raw.download_url, feed_base_dir)?;

    let preview_image_url = match raw.preview_image_url.as_deref() {
        Some(preview_url) => Some(validate_preview_image_ref(
            "modCatalog.entry.previewImageUrl",
            preview_url,
            true,
        )?),
        None => None,
    };
    let preview_images = match raw.preview_images {
        Some(map) => {
            validate_preview_images_map("modCatalog.entry.previewImages", &map)?;
            let mut normalized = BTreeMap::new();
            for (k, v) in map {
                let clean = validate_preview_image_ref(
                    &format!("modCatalog.entry.previewImages.{k}"),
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
            "modCatalog.entry.previewImageSha256",
            sha,
        )?),
        None => None,
    };

    let local_match = installed.iter().find(|item| item.id == raw.id);
    let (is_installed, installed_version, update_available) = match local_match {
        Some(local) => (
            true,
            Some(local.version.clone()),
            is_newer_version(&raw.version, &local.version),
        ),
        None => (false, None, false),
    };

    Ok(ModCatalogEntryDto {
        id: raw.id,
        name: raw.name,
        version: raw.version,
        description: raw.description,
        author: raw.author,
        min_kite_version: raw.min_kite_version,
        category: raw.category,
        runtime_kind: raw.runtime_kind,
        icon_name: raw.icon_name,
        allowed_regions: raw.allowed_regions,
        default_region: raw.default_region,
        allowed_slots: raw.allowed_slots,
        default_slots: raw.default_slots,
        data_sources: raw.data_sources,
        data_slices: raw.data_slices,
        tags: raw.tags,
        pack_kind: raw.pack_kind,
        download_url,
        download_size_bytes: raw.download_size_bytes,
        sha256,
        preview_image_url,
        preview_images,
        preview_image_sha256,
        installed: is_installed,
        installed_version,
        update_available,
    })
}

pub const BUNDLED_OFFLINE_MOD_SOURCE: &str = "bundled://mods/mods-catalog.json";

const BUNDLED_OFFLINE_MOD_CATALOG_JSON: &str = r#"{
  "schemaVersion": 1,
  "mods": [
    {
      "id": "agent-radar",
      "name": "Agent Radar",
      "version": "1.0.0",
      "description": "Unified hierarchy tree and live activity trail for active agents, subagents, touched files, and thread focus.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "telemetry",
      "runtimeKind": "declarative",
      "iconName": "radar",
      "allowedRegions": [
        "sidebar",
        "right-dock",
        "status-bar"
      ],
      "defaultRegion": "sidebar",
      "allowedSlots": [
        "sidebar.mod-dock",
        "right-dock",
        "bottom-drawer",
        "status-bar",
        "agent-row.badge"
      ],
      "defaultSlots": [
        "sidebar.mod-dock",
        "right-dock"
      ],
      "dataSources": [
        "agents",
        "subagents",
        "threads",
        "diffs"
      ],
      "dataSlices": [
        "agents",
        "threads",
        "git"
      ],
      "tags": [
        "agents",
        "subagents",
        "swarm",
        "trail",
        "telemetry"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/agent-radar.json",
      "downloadSizeBytes": 3694,
      "sha256": "60ea6edf3d2869bad99c45dac5e79476d300a36a79b287f0bb59dd7123496f8f",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/agent-radar.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/agent-radar.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/agent-radar--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/agent-radar--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/agent-radar--context.webp"
      },
      "previewImageSha256": "72f1ae23143cc54c5dc2855369276d2f9e2984459eaef558809be03579cb5f65"
    },
    {
      "id": "approvals-triage",
      "name": "Cola de Aprobaciones",
      "version": "1.0.0",
      "description": "Cola centralizada de aprobaciones pendientes, errores y preguntas de Show en todos los hilos con resolución en un clic.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
      "runtimeKind": "declarative",
      "iconName": "radar",
      "allowedRegions": [
        "sidebar",
        "status-bar",
        "right-dock"
      ],
      "defaultRegion": "sidebar",
      "allowedSlots": [
        "sidebar.top-bar",
        "status-bar",
        "right-dock",
        "bottom-drawer",
        "titlebar.pill"
      ],
      "defaultSlots": [
        "sidebar.top-bar",
        "status-bar"
      ],
      "dataSources": [
        "agents",
        "threads"
      ],
      "dataSlices": [
        "asks",
        "agents",
        "threads"
      ],
      "tags": [
        "aprobaciones",
        "triage",
        "permisos",
        "sidebar",
        "status-bar"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/approvals-triage.json",
      "downloadSizeBytes": 3422,
      "sha256": "625c60d8acec3995fcc982de01e533b6486b4378f41633a67627082b16be2bde",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage--status-bar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage--context.webp"
      },
      "previewImageSha256": "13fde35ed34d3941e09bc8b0efbfc8e9b3c7cb07ddb3fa51d57d000536cbf9f0"
    },
    {
      "id": "context-radar",
      "name": "Context Radar",
      "version": "1.0.0",
      "description": "Compact TitleBar pill and popover tracking active thread context occupancy, token savings, and one-click compaction.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "telemetry",
      "runtimeKind": "declarative",
      "iconName": "gauge",
      "allowedRegions": [
        "status-bar",
        "sidebar"
      ],
      "defaultRegion": "status-bar",
      "allowedSlots": [
        "titlebar.pill",
        "status-bar",
        "sidebar.mod-dock"
      ],
      "defaultSlots": [
        "titlebar.pill"
      ],
      "dataSources": [
        "context",
        "session",
        "threads"
      ],
      "dataSlices": [
        "context",
        "session",
        "threads"
      ],
      "tags": [
        "context",
        "tokens",
        "compact",
        "titlebar",
        "mini-mod"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/context-radar.json",
      "downloadSizeBytes": 2680,
      "sha256": "0aeb2a159fc4570429e195f69564b0c8b47294849576df4d2bf618c80f2e92aa",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/context-radar.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/context-radar.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/context-radar--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/context-radar--status-bar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/context-radar--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/context-radar--context.webp"
      },
      "previewImageSha256": "cd90613460af6bd0fab6b0e53e109273698e8943b40cc17864d2a3625aab447a"
    },
    {
      "id": "focus-timer",
      "name": "Focus Timer y Sprints",
      "version": "2.0.0",
      "description": "Temporizador Pomodoro, Sprints de 3 a 15 min con racha diaria y cronómetro etiquetado con tu hilo y ODD activo.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
      "runtimeKind": "declarative",
      "iconName": "timer",
      "allowedRegions": [
        "right-dock",
        "status-bar",
        "sidebar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "bottom-drawer",
        "sidebar.mod-dock",
        "status-bar",
        "titlebar.pill"
      ],
      "defaultSlots": [
        "right-dock"
      ],
      "dataSources": [
        "workspace",
        "threads"
      ],
      "dataSlices": [
        "session",
        "oddSpecs"
      ],
      "tags": [
        "enfoque",
        "pomodoro",
        "sprint",
        "temporizador"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/focus-timer.json",
      "downloadSizeBytes": 1571,
      "sha256": "0b8c8f936c1ca52d37ca61d4c4485bfb83a1ea8409cd03e2e67579d45a975170",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/focus-timer.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/focus-timer.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/focus-timer--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/focus-timer--status-bar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/focus-timer--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/focus-timer--context.webp"
      },
      "previewImageSha256": "b395ed873e2137cd33dc3ea72c3d09081866605cd0a08f7fcf884f1b3e1446f3"
    },
    {
      "id": "git-timeline",
      "name": "Historial y Ramas Git",
      "version": "1.0.0",
      "description": "Grafo visual de commits, ramas locales, worktrees activos y estado dirty con salto directo a Diffs y análisis asistido.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "navigation",
      "runtimeKind": "declarative",
      "iconName": "folder-git",
      "allowedRegions": [
        "right-dock",
        "sidebar",
        "status-bar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "bottom-drawer",
        "sidebar.mod-dock",
        "workspace-row.badge",
        "status-bar",
        "titlebar.pill"
      ],
      "defaultSlots": [
        "right-dock",
        "workspace-row.badge"
      ],
      "dataSources": [
        "diffs",
        "workspace"
      ],
      "dataSlices": [
        "git"
      ],
      "tags": [
        "git",
        "commits",
        "ramas",
        "worktrees",
        "historial"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/git-timeline.json",
      "downloadSizeBytes": 2869,
      "sha256": "4ef9906c77d983c22adb874e7af8910e4dd8288e98b0fe262586c4f3da98857b",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/git-timeline.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/git-timeline.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/git-timeline--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/git-timeline--status-bar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/git-timeline--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/git-timeline--context.webp"
      },
      "previewImageSha256": "f35633f913c5fb35c7309a468b663df43fe3208cd4167397a79eac72b21c155a"
    },
    {
      "id": "kite-verse",
      "name": "KiteVerse (Showcase)",
      "version": "2.0.0",
      "description": "Observatorio visual opcional en modo Showcase conectado a agentes y aprobaciones en vivo con salto directo en 1 clic.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "telemetry",
      "runtimeKind": "declarative",
      "iconName": "sparkles",
      "allowedRegions": [
        "right-dock",
        "sidebar",
        "status-bar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "sidebar.mod-dock",
        "status-bar"
      ],
      "defaultSlots": [
        "right-dock"
      ],
      "dataSources": [
        "agents",
        "subagents",
        "threads",
        "workspace"
      ],
      "dataSlices": [
        "agents",
        "asks",
        "threads"
      ],
      "tags": [
        "showcase",
        "observatorio",
        "agentes",
        "telemetria"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/kite-verse.json",
      "downloadSizeBytes": 2034,
      "sha256": "a2d25ac225e8e247c2832a85c3686550a78a7cbb12e80880542204d147c261b0",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/kite-verse.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/kite-verse.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/kite-verse--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/kite-verse--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/kite-verse--context.webp"
      },
      "previewImageSha256": "dbe55a004033e1c83ad76d78986a0c962b694c732f2d516a3b4f36e796e2cfa8"
    },
    {
      "id": "local-ports-watcher",
      "name": "Monitor de Puertos Locales",
      "version": "1.0.0",
      "description": "Detecta servidores de desarrollo locales activos con apertura en un clic en Kite Browser y copia rápida de URL.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "navigation",
      "runtimeKind": "declarative",
      "iconName": "git-diff",
      "allowedRegions": [
        "sidebar",
        "right-dock"
      ],
      "defaultRegion": "sidebar",
      "allowedSlots": [
        "sidebar.mod-dock",
        "sidebar.footer-slot",
        "right-dock",
        "titlebar.pill"
      ],
      "defaultSlots": [
        "sidebar.mod-dock"
      ],
      "dataSources": [
        "workspace"
      ],
      "dataSlices": [
        "ports"
      ],
      "tags": [
        "puertos",
        "localhost",
        "browser",
        "servidor",
        "sidebar"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/local-ports-watcher.json",
      "downloadSizeBytes": 2019,
      "sha256": "3ab05a749eda428692672c7fc99c9463176005e387e069a73e8851627a36e30d",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/local-ports-watcher.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/local-ports-watcher.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/local-ports-watcher--sidebar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/local-ports-watcher--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/local-ports-watcher--context.webp"
      },
      "previewImageSha256": "a3376e1f491d49d7b84aab2bf28a6f19c96ec3b238faf7e9772565ec8b03c051"
    },
    {
      "id": "mcp-hub",
      "name": "MCP Hub",
      "version": "1.0.0",
      "description": "Compact TitleBar pill and popover showing active MCP servers, real tool counts, live connection tests, and quick custom MCP setup.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "extension",
      "runtimeKind": "declarative",
      "iconName": "puzzle",
      "allowedRegions": [
        "status-bar",
        "right-dock"
      ],
      "defaultRegion": "status-bar",
      "allowedSlots": [
        "titlebar.pill",
        "status-bar",
        "right-dock"
      ],
      "defaultSlots": [
        "titlebar.pill"
      ],
      "dataSources": [
        "mcp"
      ],
      "dataSlices": [
        "mcp"
      ],
      "tags": [
        "mcp",
        "plugins",
        "tools",
        "titlebar",
        "mini-mod"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/mcp-hub.json",
      "downloadSizeBytes": 2814,
      "sha256": "06d843edb1177f964b66149d4317b9802fa31ac929a0abd2b72bad554a665707",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub.webp",
        "right-dock": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub--right-dock.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub--status-bar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub--context.webp"
      },
      "previewImageSha256": "7b3471631d82a1b03611d885ff2f3599240bf87d1f9837b8578438898383d34f"
    },
    {
      "id": "prompt-deck",
      "name": "Biblioteca de Prompts",
      "version": "1.0.0",
      "description": "Macros y prompts reutilizables por workspace o globales con variables dinámicas de rama y archivo, edición rápida e inserción en un clic.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
      "runtimeKind": "declarative",
      "iconName": "sparkles",
      "allowedRegions": [
        "status-bar",
        "sidebar",
        "right-dock"
      ],
      "defaultRegion": "status-bar",
      "allowedSlots": [
        "composer.toolbar",
        "sidebar.mod-dock",
        "right-dock",
        "command-palette.commands"
      ],
      "defaultSlots": [
        "composer.toolbar",
        "right-dock"
      ],
      "dataSources": [
        "workspace",
        "threads"
      ],
      "dataSlices": [
        "git",
        "session",
        "threads"
      ],
      "tags": [
        "prompts",
        "macros",
        "composer",
        "plantillas",
        "atajos"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/prompt-deck.json",
      "downloadSizeBytes": 2904,
      "sha256": "ab6d5cc5c320925f5ffce0a7dca301d2ae2d1fec27c02b4ef00066c529631726",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck.webp",
        "right-dock": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--right-dock.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--sidebar.webp",
        "composer": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--composer.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--context.webp"
      },
      "previewImageSha256": "3dd63eb2152ec3cadb8f8423b1d01d29df74e4b0c5b605798f1bd5d56eb35074"
    },
    {
      "id": "scratchpad",
      "name": "Tablero del Workspace",
      "version": "2.0.0",
      "description": "Marcadores archivo:línea y notas Markdown por workspace o globales, checkboxes interactivos, exportación .md y adjunto @archivo.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
      "runtimeKind": "declarative",
      "iconName": "notebook-pen",
      "allowedRegions": [
        "right-dock",
        "sidebar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "bottom-drawer",
        "sidebar.mod-dock",
        "composer.toolbar"
      ],
      "defaultSlots": [
        "right-dock"
      ],
      "dataSources": [
        "workspace"
      ],
      "dataSlices": [
        "session",
        "git"
      ],
      "tags": [
        "notas",
        "marcadores",
        "markdown",
        "pinboard"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/scratchpad.json",
      "downloadSizeBytes": 1471,
      "sha256": "5ade406d8654967bcaa8c40b25b1b31c82c16dbf6059bea4f09d847b07f5daf2",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/scratchpad.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/scratchpad.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/scratchpad--sidebar.webp",
        "composer": "https://templates.kitecode.dev/v1/previews/mods/scratchpad--composer.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/scratchpad--context.webp"
      },
      "previewImageSha256": "460ed8577306b632dfdd51fba0781ab768676a37d8d179eb8f363e3c03ff7823"
    },
    {
      "id": "scripts-runner",
      "name": "Ejecutor de Scripts",
      "version": "1.0.0",
      "description": "Detecta scripts de package.json, Cargo.toml y Makefile para ejecutarlos en terminal o pedirle al agente que los depure en un clic.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
      "runtimeKind": "declarative",
      "iconName": "flame",
      "allowedRegions": [
        "right-dock",
        "sidebar",
        "status-bar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "bottom-drawer",
        "sidebar.mod-dock",
        "workspace-row.badge",
        "status-bar",
        "composer.toolbar"
      ],
      "defaultSlots": [
        "right-dock",
        "sidebar.mod-dock"
      ],
      "dataSources": [
        "workspace",
        "tasks"
      ],
      "dataSlices": [
        "tasks",
        "session"
      ],
      "tags": [
        "scripts",
        "npm",
        "cargo",
        "makefile",
        "terminal"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/scripts-runner.json",
      "downloadSizeBytes": 3052,
      "sha256": "7c30e69f726b4b023570a5521800e2f00b8a08af2dd8f091e686eb69ffec7f74",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner--status-bar.webp",
        "composer": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner--composer.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner--context.webp"
      },
      "previewImageSha256": "772e692860fcc7742852072f66006cbace472aa85a8b56ad826a20f95c3a6f31"
    }
  ]
}"#;

fn parse_mod_catalog_bytes(
    raw_bytes: &[u8],
    feed_base_dir: Option<&Path>,
    installed: &[InstalledModDto],
) -> Result<Vec<ModCatalogEntryDto>, String> {
    let raw_text = std::str::from_utf8(raw_bytes)
        .map_err(|err| format!("Mod catalog feed is not valid UTF-8: {err}"))?;
    let parsed: RawModFeed =
        serde_json::from_str(raw_text).map_err(|err| format!("Invalid mod catalog JSON: {err}"))?;
    if !SUPPORTED_MOD_SCHEMA_VERSIONS.contains(&parsed.schema_version) {
        return Err(format!(
            "Unsupported mod catalog schemaVersion {} (expected 1 or 2).",
            parsed.schema_version
        ));
    }

    let mut seen_ids = HashSet::new();
    let mut entries = Vec::with_capacity(parsed.mods.len());
    for raw_entry in parsed.mods {
        let dto = validate_and_convert_mod_feed_entry(raw_entry, feed_base_dir, installed)?;
        if !seen_ids.insert(dto.id.clone()) {
            return Err(format!("Duplicate mod id '{}' in catalog feed.", dto.id));
        }
        entries.push(dto);
    }
    Ok(entries)
}

pub fn bundled_offline_mod_entries(installed: &[InstalledModDto]) -> Vec<ModCatalogEntryDto> {
    parse_mod_catalog_bytes(BUNDLED_OFFLINE_MOD_CATALOG_JSON.as_bytes(), None, installed)
        .unwrap_or_default()
}

pub fn fetch_bundled_offline_mod_catalog_at(
    mods_dir: &Path,
    reason: Option<String>,
) -> Result<ModCatalogFetchResult, String> {
    let installed = list_installed_mods_at(mods_dir)?;
    Ok(ModCatalogFetchResult {
        source_url: BUNDLED_OFFLINE_MOD_SOURCE.to_string(),
        fetched_at_ms: now_unix_ms(),
        entries: bundled_offline_mod_entries(&installed),
        offline_fallback: true,
        warning: reason,
    })
}

pub fn resolve_mod_catalog_feed_url(override_url: Option<&str>) -> String {
    if let Some(explicit) = override_url.map(str::trim).filter(|s| !s.is_empty()) {
        return explicit.to_string();
    }
    if let Ok(env_val) = std::env::var(MOD_CATALOG_URL_ENV) {
        let trimmed = env_val.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(local_catalog) = find_bundled_dist_file("mods-catalog.json") {
        return local_catalog.to_string_lossy().into_owned();
    }
    DEFAULT_OFFICIAL_MOD_FEED_URL.to_string()
}

pub fn fetch_mod_catalog_at(
    mods_dir: &Path,
    feed_url_override: Option<&str>,
) -> Result<ModCatalogFetchResult, String> {
    let source_url = resolve_mod_catalog_feed_url(feed_url_override);
    if source_url == BUNDLED_OFFLINE_MOD_SOURCE {
        return fetch_bundled_offline_mod_catalog_at(
            mods_dir,
            Some("Using bundled offline mod catalog.".to_string()),
        );
    }
    let source_kind = classify_feed_source(&source_url)?;
    let installed = list_installed_mods_at(mods_dir)?;

    let (raw_bytes, feed_base_dir): (Vec<u8>, Option<PathBuf>) = match source_kind {
        FeedSourceKind::TrustedHttps => {
            match http_get_bytes(&source_url, CATALOG_HTTP_TIMEOUT_SECS, MAX_CATALOG_JSON_BYTES) {
                Ok(bytes) => (bytes, None),
                Err(HttpFetchError::PayloadLimit(msg)) => return Err(msg),
                Err(err @ (HttpFetchError::Transport(_) | HttpFetchError::HttpStatus(_))) => {
                    return Ok(ModCatalogFetchResult {
                        source_url,
                        fetched_at_ms: now_unix_ms(),
                        entries: bundled_offline_mod_entries(&installed),
                        offline_fallback: true,
                        warning: Some(err.into_message()),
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
            let bytes = read_local_bounded(&path, MAX_CATALOG_JSON_BYTES, "Mod catalog feed")?;
            let base = path.parent().map(Path::to_path_buf);
            (bytes, base)
        }
    };

    let entries = parse_mod_catalog_bytes(&raw_bytes, feed_base_dir.as_deref(), &installed)?;

    Ok(ModCatalogFetchResult {
        source_url,
        fetched_at_ms: now_unix_ms(),
        entries,
        offline_fallback: false,
        warning: None,
    })
}

pub fn fetch_mod_catalog_in(
    roaming_root: &Path,
    feed_url_override: Option<&str>,
) -> Result<ModCatalogFetchResult, String> {
    fetch_mod_catalog_at(&mods_dir_at(roaming_root), feed_url_override)
}

pub fn fetch_mod_catalog(feed_url_override: Option<&str>) -> Result<ModCatalogFetchResult, String> {
    fetch_mod_catalog_in(&default_roaming_app_dir(), feed_url_override)
}

pub fn install_mod_from_catalog_at(
    mods_dir: &Path,
    id: &str,
    feed_url_override: Option<&str>,
) -> Result<InstalledModDto, String> {
    let trimmed_id = id.trim();
    if !is_valid_strict_slug(trimmed_id) || trimmed_id == DEFAULT_TEMPLATE_ID {
        return Err(format!("Invalid or reserved mod id '{id}'."));
    }

    let catalog = fetch_mod_catalog_at(mods_dir, feed_url_override)?;
    if catalog.offline_fallback {
        return Err(catalog.warning.unwrap_or_else(|| {
            "Mod Gallery is offline; could not fetch catalog.".to_string()
        }));
    }

    let entry = catalog
        .entries
        .into_iter()
        .find(|item| item.id == trimmed_id)
        .ok_or_else(|| format!("Mod '{trimmed_id}' was not found in the catalog."))?;

    let pack_bytes = if entry.download_url.to_ascii_lowercase().starts_with("https://") {
        if !is_trusted_https_url(&entry.download_url) {
            return Err(format!(
                "Refusing untrusted mod download URL '{}'.",
                entry.download_url
            ));
        }
        http_get_bytes(
            &entry.download_url,
            PACK_DOWNLOAD_TIMEOUT_SECS,
            MAX_MOD_ARCHIVE_BYTES,
        )
        .map_err(HttpFetchError::into_message)?
    } else {
        let local_path = if is_file_url(&entry.download_url) {
            parse_file_url_to_path(&entry.download_url)?
        } else {
            PathBuf::from(&entry.download_url)
        };
        read_local_bounded(&local_path, MAX_MOD_ARCHIVE_BYTES, "Mod pack")?
    };

    if pack_bytes.len() as u64 != entry.download_size_bytes {
        return Err(format!(
            "Downloaded mod pack size ({} bytes) does not match catalog metadata ({} bytes).",
            pack_bytes.len(),
            entry.download_size_bytes
        ));
    }

    install_mod_pack_bytes_at(
        mods_dir,
        &entry.id,
        &entry.sha256,
        entry.pack_kind,
        &pack_bytes,
    )
}

pub fn install_mod_from_catalog_in(
    roaming_root: &Path,
    id: &str,
    feed_url_override: Option<&str>,
) -> Result<InstalledModDto, String> {
    install_mod_from_catalog_at(&mods_dir_at(roaming_root), id, feed_url_override)
}

pub fn install_mod_from_catalog(
    id: &str,
    feed_url_override: Option<&str>,
) -> Result<InstalledModDto, String> {
    install_mod_from_catalog_in(&default_roaming_app_dir(), id, feed_url_override)
}
