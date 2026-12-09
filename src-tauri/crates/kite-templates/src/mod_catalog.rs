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
      "id": "agent-pulse",
      "name": "Pulso de Agentes",
      "version": "2.0.0",
      "description": "Alerta condicional que aparece solo cuando hay agentes o aprobaciones esperando tu intervención, con salto directo.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "telemetry",
      "runtimeKind": "declarative",
      "iconName": "activity",
      "allowedRegions": [
        "status-bar",
        "right-dock"
      ],
      "defaultRegion": "status-bar",
      "allowedSlots": [
        "status-bar",
        "sidebar.top-bar",
        "right-dock"
      ],
      "defaultSlots": [
        "status-bar"
      ],
      "dataSources": [
        "agents",
        "subagents",
        "workspace"
      ],
      "dataSlices": [
        "agents",
        "asks"
      ],
      "tags": [
        "agentes",
        "telemetria",
        "alertas",
        "estado"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/agent-pulse.json",
      "downloadSizeBytes": 2518,
      "sha256": "c78492e8c8437a53cd9b9b68f105e0a53c6ec0544b960e18f0bee506ade43f07",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/agent-pulse.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/agent-pulse.webp",
        "right-dock": "https://templates.kitecode.dev/v1/previews/mods/agent-pulse--right-dock.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/agent-pulse--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/agent-pulse--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/agent-pulse--context.webp"
      },
      "previewImageSha256": "832bdb401f22544b849b401a65f255e642e0d004e5be3814e6bea818d2160257"
    },
    {
      "id": "agent-trail",
      "name": "Mapa de Actividad",
      "version": "1.0.0",
      "description": "Línea temporal de pasos, archivos tocados y duración de agentes y subagentes activos con salto directo al hilo o archivo.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "telemetry",
      "runtimeKind": "declarative",
      "iconName": "activity",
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
        "status-bar"
      ],
      "defaultSlots": [
        "right-dock",
        "status-bar"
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
        "agentes",
        "actividad",
        "traza",
        "subagentes",
        "archivos"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/agent-trail.json",
      "downloadSizeBytes": 3040,
      "sha256": "8df776342ee1fb9b188327b6eab50dcb6b8694458b683309c69bac3af52f4145",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/agent-trail.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/agent-trail.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/agent-trail--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/agent-trail--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/agent-trail--context.webp"
      },
      "previewImageSha256": "593d70ca45ced99cfdbd52ca7625332a5f41c1d2f1f84a4a54deba8ccaa2b5a1"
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
        "bottom-drawer"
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
      "downloadSizeBytes": 3336,
      "sha256": "fe0e96911456a333c49a83b58fefe04cc44fa668246d14669db3c4e34816c935",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/approvals-triage--context.webp"
      },
      "previewImageSha256": "84a07ba14c3eec83b44b14b5efa4a4bfb14aa8b34011fd1fa5d4e9a5bee4f343"
    },
    {
      "id": "context-cost-meter",
      "name": "Medidor de Contexto y Cuota",
      "version": "1.0.0",
      "description": "Muestra ocupación de ventana de contexto y margen de cuota con alertas tempranas y compactación rápida.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "telemetry",
      "runtimeKind": "declarative",
      "iconName": "gauge",
      "allowedRegions": [
        "sidebar",
        "status-bar"
      ],
      "defaultRegion": "sidebar",
      "allowedSlots": [
        "thread-row.badge",
        "sidebar.footer-slot",
        "status-bar"
      ],
      "defaultSlots": [
        "thread-row.badge",
        "sidebar.footer-slot"
      ],
      "dataSources": [
        "quotas",
        "threads"
      ],
      "dataSlices": [
        "quotas",
        "threads"
      ],
      "tags": [
        "contexto",
        "cuotas",
        "telemetria",
        "compactar",
        "status-bar"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/context-cost-meter.json",
      "downloadSizeBytes": 4065,
      "sha256": "88a0fb3eb282e516823b336adf3b4209dd9e197b6fe9c9c200639541b4bab088",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/context-cost-meter.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/context-cost-meter.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/context-cost-meter--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/context-cost-meter--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/context-cost-meter--context.webp"
      },
      "previewImageSha256": "295dc4dec5d1661a985d192ef2f4f328276ff43561ead19533d88513b0813604"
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
        "status-bar"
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
      "downloadSizeBytes": 1490,
      "sha256": "96c6c896c2c287ab1d8776aafe2bfd977c94a2cfcc81ba5b9f3e8a17521a169f",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/focus-timer.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/focus-timer.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/focus-timer--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/focus-timer--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/focus-timer--context.webp"
      },
      "previewImageSha256": "ebca246bb39e85652fbf2a250c3822d98b99119da65223d1aadcc9697b4d6a5a"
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
        "sidebar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "bottom-drawer",
        "sidebar.mod-dock",
        "workspace-row.badge"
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
      "downloadSizeBytes": 2722,
      "sha256": "ca8c7512d2f19d7a478d39dbbb96b14591cf2f7f011a0aa01ddfdca23ec75a05",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/git-timeline.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/git-timeline.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/git-timeline--sidebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/git-timeline--context.webp"
      },
      "previewImageSha256": "5d9f8b5833c0976e91e08b6cc0b5764a2173c6399d814b5bf1385484f1c59e1e"
    },
    {
      "id": "git-worktree-pulse",
      "name": "Pulso Git y Worktrees",
      "version": "1.0.0",
      "description": "Estado en vivo de la rama actual, sincronización, worktrees y archivos modificados con salto directo a Diffs.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "navigation",
      "runtimeKind": "declarative",
      "iconName": "folder-git",
      "allowedRegions": [
        "sidebar",
        "status-bar",
        "right-dock"
      ],
      "defaultRegion": "sidebar",
      "allowedSlots": [
        "sidebar.mod-dock",
        "workspace-row.badge",
        "status-bar",
        "right-dock",
        "bottom-drawer"
      ],
      "defaultSlots": [
        "sidebar.mod-dock",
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
        "worktrees",
        "diffs",
        "sidebar",
        "navegacion"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/git-worktree-pulse.json",
      "downloadSizeBytes": 2876,
      "sha256": "0ebcad9a0eebed5519c72e611f1d1c7426fc5bc679ea2c9adb2400964711c5d0",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/git-worktree-pulse.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/git-worktree-pulse.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/git-worktree-pulse--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/git-worktree-pulse--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/git-worktree-pulse--context.webp"
      },
      "previewImageSha256": "276b9daad8d69ea9e6365612d66d3a2220cb35f1f3d17b81d208f072c03f15c7"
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
      "sha256": "a74c1f2b7f046aa72bd32ec297f4e6912a274db1e061039c53d7ca3a3e072bcc",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/kite-verse.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/kite-verse.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/kite-verse--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/kite-verse--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/kite-verse--context.webp"
      },
      "previewImageSha256": "ae46e05aa2b509a513700f6c03affc8fac94e13b502bbfc1bcb02a8034cc1084"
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
        "right-dock"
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
      "downloadSizeBytes": 1930,
      "sha256": "d7f24299020de96a8df429a980613a6a3b7422307262c7270e112118971ee668",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/local-ports-watcher.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/local-ports-watcher.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/local-ports-watcher--sidebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/local-ports-watcher--context.webp"
      },
      "previewImageSha256": "2158a18d5cc6bec58e6886a8a9eb24d5f5db87e6965c49ea569be9c9b3169500"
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
      "sha256": "b57bd4f61010be2d7e163691267784dbb0eb5440ed99ba94355e3d0ea5e1a8e4",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck.webp",
        "right-dock": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--right-dock.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--sidebar.webp",
        "composer": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--composer.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--context.webp"
      },
      "previewImageSha256": "6211e8488f07f32323abdd65fe81797c034a191a868dea95a578419b41924fa6"
    },
    {
      "id": "quality-gate-pulse",
      "name": "Pulso de Quality Gate",
      "version": "1.0.0",
      "description": "Monitorea el último estado de verificación y pruebas con reejecución en un clic y envío directo de fallos al hilo.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
      "runtimeKind": "declarative",
      "iconName": "activity",
      "allowedRegions": [
        "sidebar",
        "status-bar"
      ],
      "defaultRegion": "sidebar",
      "allowedSlots": [
        "sidebar.mod-dock",
        "workspace-row.badge",
        "status-bar",
        "composer.toolbar"
      ],
      "defaultSlots": [
        "sidebar.mod-dock",
        "composer.toolbar"
      ],
      "dataSources": [
        "tasks",
        "diffs"
      ],
      "dataSlices": [
        "tasks",
        "git"
      ],
      "tags": [
        "calidad",
        "tests",
        "gate",
        "composer",
        "sidebar"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/quality-gate-pulse.json",
      "downloadSizeBytes": 3555,
      "sha256": "ed72e6fda2a4611507fa92b6bb681f95a4d3e62fcd253763aa77bad954c31baa",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/quality-gate-pulse.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/quality-gate-pulse.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/quality-gate-pulse--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/quality-gate-pulse--status-bar.webp",
        "composer": "https://templates.kitecode.dev/v1/previews/mods/quality-gate-pulse--composer.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/quality-gate-pulse--context.webp"
      },
      "previewImageSha256": "f9f431b742d07c84dbc83abcf8bc2fc321a8d5a679b5e90d124f16befce4d8e9"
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
      "sha256": "0399f83e5eab2937e0a78ed83b66d764865d88a513e43fd97650bc67fcf771ea",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/scratchpad.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/scratchpad.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/scratchpad--sidebar.webp",
        "composer": "https://templates.kitecode.dev/v1/previews/mods/scratchpad--composer.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/scratchpad--context.webp"
      },
      "previewImageSha256": "5e881d4fa99a93417cbe961ce4d9efbceffaa80def25bfb2899214a7b79a17cf"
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
      "downloadSizeBytes": 2955,
      "sha256": "5c19396acf8e4eb321d441070e161297c87c182a58c1a7fa17f77a4689c50883",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner--sidebar.webp",
        "composer": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner--composer.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/scripts-runner--context.webp"
      },
      "previewImageSha256": "5011c77487f7e79cbb3411f25f6e2e038c75057f8c83a47e5b2c9aee833da660"
    },
    {
      "id": "session-radar",
      "name": "Radar de Sesión y Cuotas",
      "version": "1.0.0",
      "description": "Tablero interactivo de presión de contexto, margen de cuotas por proveedor, tendencia de actividad y compactación rápida /compact.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "telemetry",
      "runtimeKind": "declarative",
      "iconName": "gauge",
      "allowedRegions": [
        "right-dock",
        "sidebar",
        "status-bar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "sidebar.footer-slot",
        "status-bar",
        "thread-row.badge"
      ],
      "defaultSlots": [
        "right-dock",
        "status-bar"
      ],
      "dataSources": [
        "quotas",
        "threads",
        "workspace"
      ],
      "dataSlices": [
        "quotas",
        "threads",
        "session"
      ],
      "tags": [
        "cuotas",
        "contexto",
        "radar",
        "sesion",
        "compactar"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/session-radar.json",
      "downloadSizeBytes": 3374,
      "sha256": "fcf4824636b2bf3e9ceb77c576f6f2f9054d82415dc63d292954d91be29a0b54",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/session-radar.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/session-radar.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/session-radar--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/session-radar--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/session-radar--context.webp"
      },
      "previewImageSha256": "312779a6cb6a7296fb1d876f4288f21500b9d9180826525e147e5532cbc71920"
    },
    {
      "id": "swarm-mini-tree",
      "name": "Árbol de Subagentes",
      "version": "1.0.0",
      "description": "Vista jerárquica de coordinador y workers activos con modelo, herramienta en curso, reloj y salto en un clic.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "telemetry",
      "runtimeKind": "declarative",
      "iconName": "layers",
      "allowedRegions": [
        "sidebar",
        "status-bar",
        "right-dock"
      ],
      "defaultRegion": "sidebar",
      "allowedSlots": [
        "sidebar.mod-dock",
        "agent-row.badge",
        "status-bar",
        "right-dock"
      ],
      "defaultSlots": [
        "sidebar.mod-dock",
        "agent-row.badge"
      ],
      "dataSources": [
        "agents",
        "subagents",
        "threads"
      ],
      "dataSlices": [
        "agents",
        "threads"
      ],
      "tags": [
        "agentes",
        "subagentes",
        "swarm",
        "telemetria",
        "sidebar"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/swarm-mini-tree.json",
      "downloadSizeBytes": 2906,
      "sha256": "65c88d400125b567cf18b030b04ad33bc60385c52da6fcf712fe77ac7118091b",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/swarm-mini-tree.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/swarm-mini-tree.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/swarm-mini-tree--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/swarm-mini-tree--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/swarm-mini-tree--context.webp"
      },
      "previewImageSha256": "74f0cf773837969768a6f5a741128273fadaa2831d951b6dd3e8fa15a00badbd"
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
