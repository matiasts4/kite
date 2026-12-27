//! Trusted first-party region mod catalog feed client and download resolver.

use crate::catalog::{classify_feed_source, find_bundled_dist_file, http_get_bytes, is_file_url, is_trusted_https_url, now_unix_ms, parse_file_url_to_path, read_local_bounded, resolve_entry_download_location, FeedSourceKind, HttpFetchError, CATALOG_HTTP_TIMEOUT_SECS, MAX_CATALOG_JSON_BYTES, PACK_DOWNLOAD_TIMEOUT_SECS};
use crate::mod_schema::{validate_mod_regions_and_sources, validate_semver, ModCategory, ModDataSliceKey, ModDataSource, ModIconName, ModRegion, ModRuntimeKind, MAX_MOD_ALLOWED_REGIONS, MAX_MOD_DATA_SOURCES, MAX_MOD_TAGS, SUPPORTED_MOD_SCHEMA_VERSIONS};
use crate::mod_store::{install_mod_pack_bytes_at, list_installed_mods_at, mods_dir_at, InstalledModDto, ModPackKind, MAX_MOD_ARCHIVE_BYTES};
use crate::schema::{is_valid_strict_slug, validate_preview_image_ref, validate_preview_image_sha256, validate_preview_images_map, validate_safe_text, DEFAULT_TEMPLATE_ID};
use crate::store::{default_roaming_app_dir, normalize_sha256_hex};
use crate::version::is_newer_version;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

pub const DEFAULT_OFFICIAL_MOD_FEED_URL: &str = "https://templates.kitecode.dev/v1/mods-catalog.json";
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
    #[serde(default, skip_serializing_if = "Option::is_none")] pub allowed_slots: Option<Vec<ModRegion>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub default_slots: Option<Vec<ModRegion>>,
    pub data_sources: Vec<ModDataSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub data_slices: Option<Vec<ModDataSliceKey>>,
    #[serde(default)] pub tags: Vec<String>,
    pub pack_kind: ModPackKind,
    pub download_url: String,
    pub download_size_bytes: u64,
    pub sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub preview_image_url: Option<String>,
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
      "id": "browser-annotator",
      "name": "Browser DOM Annotator",
      "version": "1.1.0",
      "description": "Inspect live browser elements, drop numbered DOM notes with intent and priority, track agent-inspected bounding boxes, and dispatch annotations directly to the active thread.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
      "runtimeKind": "declarative",
      "iconName": "layers",
      "allowedRegions": [
        "right-dock",
        "sidebar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "bottom-drawer",
        "sidebar.mod-dock"
      ],
      "defaultSlots": [
        "right-dock"
      ],
      "dataSources": [
        "agents",
        "threads",
        "workspace"
      ],
      "dataSlices": [
        "agents",
        "threads",
        "session"
      ],
      "tags": [
        "browser",
        "dom",
        "annotator",
        "inspector",
        "qa"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/browser-annotator.json",
      "downloadSizeBytes": 3490,
      "sha256": "4f6a84fa0c80077a55372f09c00db93f8601dc11ad383255687fab8d3c5ee695",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/browser-annotator.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/browser-annotator.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/browser-annotator--sidebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/browser-annotator--context.webp"
      },
      "previewImageSha256": "a83e357c863d8eb859949235d5eb7f37a9d9a85777d2cd85d3b6760b34d96f2b"
    },
    {
      "id": "database-explorer",
      "name": "Database Explorer",
      "version": "1.1.0",
      "description": "Auto-discovers local SQLite, DuckDB, and redacted Postgres config databases with schema inspection, safe read-only SQL queries, and a crisp monospace data grid.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
      "runtimeKind": "declarative",
      "iconName": "layers",
      "allowedRegions": [
        "right-dock",
        "sidebar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "bottom-drawer",
        "sidebar.mod-dock"
      ],
      "defaultSlots": [
        "right-dock"
      ],
      "dataSources": [
        "workspace"
      ],
      "dataSlices": [
        "session"
      ],
      "tags": [
        "database",
        "sqlite",
        "postgres",
        "duckdb",
        "sql",
        "schema"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/database-explorer.json",
      "downloadSizeBytes": 2473,
      "sha256": "762cb33f9343d08ed4fa5b4cc888ddedea87d21e321b92ddfab402bd77680e76",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/database-explorer.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/database-explorer.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/database-explorer--sidebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/database-explorer--context.webp"
      },
      "previewImageSha256": "055f21ca7c81d97919ba05f717b5252faa9cf1ed8bbc575f9ad62e6ea00f854b"
    },
    {
      "id": "decisions-inbox",
      "name": "Decisions & Findings Inbox",
      "version": "1.1.0",
      "description": "Structured 3-tab supervision console for agent approvals, non-blocking findings, and PR reviews with 1-9 instant keys and snooze persistence.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
      "runtimeKind": "declarative",
      "iconName": "radar",
      "allowedRegions": [
        "right-dock",
        "sidebar",
        "status-bar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "sidebar.top-bar",
        "titlebar.pill",
        "bottom-drawer",
        "status-bar"
      ],
      "defaultSlots": [
        "right-dock",
        "sidebar.top-bar"
      ],
      "dataSources": [
        "agents",
        "threads",
        "diffs"
      ],
      "dataSlices": [
        "asks",
        "agents",
        "threads",
        "git"
      ],
      "tags": [
        "decisions",
        "approvals",
        "findings",
        "supervision",
        "inbox"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/decisions-inbox.json",
      "downloadSizeBytes": 4328,
      "sha256": "905b9ef4ed5ba773f798aeb65ca321a1e5820b38c39f275dda1fe7f3f165536b",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/decisions-inbox.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/decisions-inbox.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/decisions-inbox--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/decisions-inbox--status-bar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/decisions-inbox--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/decisions-inbox--context.webp"
      },
      "previewImageSha256": "2a80138ebae75b4890da40c3a62a0336833becdc3a35b00106f5372da8bfdcc9"
    },
    {
      "id": "git-workbench",
      "name": "Git Graph & PR Workbench",
      "version": "1.1.0",
      "description": "Multi-lane SVG commit graph, pinned working tree card, commit search, guarded git actions, GitHub PR review & CI workbench, and compact status bar popover.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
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
        "status-bar",
        "titlebar.pill"
      ],
      "defaultSlots": [
        "right-dock"
      ],
      "dataSources": [
        "diffs",
        "workspace"
      ],
      "dataSlices": [
        "git",
        "session"
      ],
      "tags": [
        "git",
        "graph",
        "commits",
        "branches",
        "pr",
        "ci",
        "diffs"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/git-workbench.json",
      "downloadSizeBytes": 3803,
      "sha256": "af9b59f2a9bc35b86f5a316b0a53a78128b77a781d86cc70a41915b0dd9fb294",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/git-workbench.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/git-workbench.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/git-workbench--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/git-workbench--status-bar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/git-workbench--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/git-workbench--context.webp"
      },
      "previewImageSha256": "6ab6b0c14de6d8a2854a376edc5ca13808095c515c6ff7e2408898e43dff4142"
    },
    {
      "id": "interactive-docs",
      "name": "Interactive Docs & Guided Tour",
      "version": "1.1.0",
      "description": "Floating Markdown, Mermaid, and Math viewer with double-click inline block editing, agent-conflict protection, agent notes, and stop-by-stop Guided Code Tours.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "navigation",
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
        "sidebar.mod-dock"
      ],
      "defaultSlots": [
        "right-dock"
      ],
      "dataSources": [
        "tasks",
        "diffs",
        "workspace"
      ],
      "dataSlices": [
        "oddSpecs",
        "git",
        "session"
      ],
      "tags": [
        "docs",
        "markdown",
        "mermaid",
        "math",
        "guided-tour",
        "specs"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/interactive-docs.json",
      "downloadSizeBytes": 3723,
      "sha256": "389d214e30230384eebfec7f005d636f731a9ecf22c2b642a74cc8667e2b6e5d",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/interactive-docs.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/interactive-docs.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/interactive-docs--sidebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/interactive-docs--context.webp"
      },
      "previewImageSha256": "bd564a6f9cf6f3cc72c55560ed6a4d0602bc0bcb24eb9ea8903901dcee18e64f"
    },
    {
      "id": "kite-verse",
      "name": "KiteVerse Studio",
      "version": "3.1.0",
      "description": "Living tiled pixel engineering studio with coordinator desks, intern subagent stools, 7-slot escalation states, search dimming, and an optional 72px ambient companion strip.",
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
        "bottom-drawer",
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
        "workspace",
        "skills"
      ],
      "dataSlices": [
        "agents",
        "asks",
        "threads",
        "mcp",
        "session"
      ],
      "tags": [
        "studio",
        "observatory",
        "agents",
        "telemetry",
        "ambient-strip"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/kite-verse.json",
      "downloadSizeBytes": 3167,
      "sha256": "ce32809599e5faf25df425d87101630cf7bf16d58ac23e41e3e01d780ef12e6c",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/kite-verse.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/kite-verse.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/kite-verse--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/kite-verse--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/kite-verse--context.webp"
      },
      "previewImageSha256": "2229765b185be5a34a52aa22bb225817e571d499078d13c87e4c79fd20060624"
    },
    {
      "id": "mcp-hub",
      "name": "MCP Hub",
      "version": "1.1.0",
      "description": "Compact status bar pill and popover showing active MCP servers, real tool counts, live connection tests, and quick custom MCP setup.",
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
      "downloadSizeBytes": 2816,
      "sha256": "b6be316759f1200020be871ed2ca0aafea41a989c6ad20a366923fac96bee095",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub.webp",
        "right-dock": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub--right-dock.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub--status-bar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub--context.webp"
      },
      "previewImageSha256": "bd9dd9ec5aec189dc935470aaa0bee665df558d05dee2eb4ca3abd98ee908675"
    },
    {
      "id": "plan-blueprint-map",
      "name": "Live Plan & Blueprint Map",
      "version": "1.1.0",
      "description": "Interactive pan/zoom ODD plan DAG with git-inferred fallback, live agent editing arcs, dashed recent trails, and Mermaid architecture blueprint node edit dispatch.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "navigation",
      "runtimeKind": "declarative",
      "iconName": "layers",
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
        "sidebar.mod-dock"
      ],
      "dataSources": [
        "tasks",
        "agents",
        "threads",
        "diffs"
      ],
      "dataSlices": [
        "oddSpecs",
        "agents",
        "threads",
        "git"
      ],
      "tags": [
        "plan",
        "odd",
        "dag",
        "blueprint",
        "mermaid",
        "agents",
        "architecture"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/plan-blueprint-map.json",
      "downloadSizeBytes": 3369,
      "sha256": "0db220b257da2e97cd297e1a3ffc177b2370bdbe2422f99e47b10233c80b64a3",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/plan-blueprint-map.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/plan-blueprint-map.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/plan-blueprint-map--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/plan-blueprint-map--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/plan-blueprint-map--context.webp"
      },
      "previewImageSha256": "50b7ada958c8f0b4857be6c5103d66af8889db39668369ae23fbbfbd41ad46f5"
    },
    {
      "id": "quick-notes",
      "name": "Quick Notes & Ideas",
      "version": "1.1.0",
      "description": "Fast status bar and Dock idea-capture inbox synced with Kite Mobile and visible to Evolution Architect & Argos for investigation and suggestion handoff.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
      "runtimeKind": "declarative",
      "iconName": "notebook-pen",
      "allowedRegions": [
        "right-dock",
        "sidebar",
        "status-bar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "titlebar.pill",
        "right-dock",
        "sidebar.mod-dock",
        "bottom-drawer",
        "status-bar"
      ],
      "defaultSlots": [
        "titlebar.pill",
        "right-dock"
      ],
      "dataSources": [
        "agents",
        "threads"
      ],
      "dataSlices": [
        "agents",
        "threads",
        "session"
      ],
      "tags": [
        "notes",
        "ideas",
        "inbox",
        "mobile",
        "evolution",
        "argos",
        "titlebar"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/quick-notes.json",
      "downloadSizeBytes": 3526,
      "sha256": "1871c47db25343af0d8e9113a2dc347e794f63c5520b9cdaa837bb5d2d7bd156",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/quick-notes.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/quick-notes.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/quick-notes--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/quick-notes--status-bar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/quick-notes--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/quick-notes--context.webp"
      },
      "previewImageSha256": "212946b053638cee51accdc13995975556122ad8343b3a9c2a2c05eeebfbcfb2"
    },
    {
      "id": "services-hub",
      "name": "Services & Process Hub",
      "version": "1.1.0",
      "description": "Unified workspace service runner and live port monitor with start/stop/restart controls, exit codes, 1-click Browser launch, and inline stdout/stderr log streaming.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "workflow",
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
        "workspace"
      ],
      "dataSlices": [
        "ports",
        "session"
      ],
      "tags": [
        "services",
        "processes",
        "scripts",
        "ports",
        "logs",
        "dev"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/services-hub.json",
      "downloadSizeBytes": 2602,
      "sha256": "5d31c01c1d32644fef9b19f4adff1eb7c33ed99e7fa0cce169bdeb9d8e62011c",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/services-hub.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/services-hub.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/services-hub--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/services-hub--status-bar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/services-hub--context.webp"
      },
      "previewImageSha256": "06f9edcec1b00988df90eb7795ed26ec5c1b248740f7c148cc44ff3294c93c02"
    },
    {
      "id": "usage-insights",
      "name": "Usage Insights & Cache Radar",
      "version": "1.1.0",
      "description": "53-week local token activity heatmap, 26-week stacked model chart, pace-ticked quota bars, cost leaderboard, and status bar prompt-cache expiry countdown.",
      "author": "Kite Code",
      "minKiteVersion": "0.1.0",
      "category": "telemetry",
      "runtimeKind": "declarative",
      "iconName": "flame",
      "allowedRegions": [
        "right-dock",
        "status-bar",
        "sidebar"
      ],
      "defaultRegion": "right-dock",
      "allowedSlots": [
        "right-dock",
        "titlebar.pill",
        "bottom-drawer",
        "sidebar.mod-dock",
        "status-bar"
      ],
      "defaultSlots": [
        "right-dock",
        "titlebar.pill"
      ],
      "dataSources": [
        "quotas",
        "context",
        "session",
        "threads"
      ],
      "dataSlices": [
        "quotas",
        "context",
        "session",
        "threads"
      ],
      "tags": [
        "usage",
        "heatmap",
        "quotas",
        "cache",
        "tokens",
        "telemetry"
      ],
      "packKind": "manifest",
      "downloadUrl": "https://templates.kitecode.dev/v1/mods/usage-insights.json",
      "downloadSizeBytes": 4007,
      "sha256": "25a2158a8ee737b387f5c7e09758ab0537c7031b9fb5d489b89422a8b14ea3a6",
      "previewImageUrl": "https://templates.kitecode.dev/v1/previews/mods/usage-insights.webp",
      "previewImages": {
        "default": "https://templates.kitecode.dev/v1/previews/mods/usage-insights.webp",
        "sidebar": "https://templates.kitecode.dev/v1/previews/mods/usage-insights--sidebar.webp",
        "status-bar": "https://templates.kitecode.dev/v1/previews/mods/usage-insights--status-bar.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/usage-insights--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/usage-insights--context.webp"
      },
      "previewImageSha256": "9d3512d85a1f2c8211e0e3530dd048ee106f2b3a6b59aeead641c97e4e9226b3"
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
