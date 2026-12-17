use crate::catalog::{
    bundled_offline_template_entries, fetch_bundled_offline_template_catalog_at,
    fetch_template_catalog_at, find_bundled_dist_file_in_exe_dir,
    install_template_from_catalog_at, is_trusted_https_url, HttpFetchError,
    BUNDLED_OFFLINE_TEMPLATE_SOURCE,
};
use crate::mod_catalog::{
    bundled_offline_mod_entries, fetch_bundled_offline_mod_catalog_at, fetch_mod_catalog_at,
    install_mod_from_catalog_at, resolve_mod_catalog_feed_url, BUNDLED_OFFLINE_MOD_SOURCE,
};
use crate::mod_schema::{
    check_min_kite_version, compare_semver, parse_and_validate_mod_manifest, parse_semver,
    ModCategory, ModDataSliceKey, ModDataSource, ModIconName, ModRegion, ModWidgetKind,
    CURRENT_KITE_VERSION, MAX_MOD_MANIFEST_BYTES,
};
use crate::mod_state::{
    delete_mod_state_at, mod_state_path_at, read_mod_state_at, write_mod_state_at,
};
use crate::mod_store::{
    install_mod_pack_bytes_at, list_installed_mods_at, list_installed_mods_with_warnings_at,
    read_installed_mod_manifest_at, sideload_local_mod_pack_at, uninstall_mod_pack_at,
    ModPackKind, MAX_MOD_ARCHIVE_BYTES,
};
use crate::preview_images::{
    detect_preview_image_mime, read_gallery_preview_image_at,
    read_gallery_preview_image_at_with_fetcher, resolve_dist_previews_dir_in_exe_dir,
    PreviewImageRoots, MAX_PREVIEW_IMAGE_BYTES,
};
use crate::schema::{
    parse_and_validate_manifest, LayoutBottomBand, LayoutTopBand, LayoutWorkspaceCompanion,
    DEFAULT_TEMPLATE_ID, MAX_MANIFEST_BYTES,
};
use crate::store::{
    install_template_pack_bytes_at, list_installed_templates_at,
    read_installed_template_manifest_at, resolve_active_template_id_at, sha256_hex,
    uninstall_template_pack_at, validate_active_template_id_at, TemplatePackKind,
    MAX_ARCHIVE_BYTES,
};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

struct TempTestDir {
    path: PathBuf,
}

impl TempTestDir {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "kite-template-test-{label}-{}-{}",
            std::process::id(),
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("create temp test dir");
        Self { path: dir }
    }
}

impl Drop for TempTestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn to_file_url(path: &Path) -> String {
    let normalized = path.to_string_lossy().replace('\\', "/");
    if normalized.starts_with('/') {
        format!("file://{normalized}")
    } else {
        format!("file:///{normalized}")
    }
}

fn sample_manifest_value(id: &str, version: &str, include_asset: bool) -> Value {
    let mut preview = json!({
        "wireframe": {
            "sidebarPosition": "left",
            "dockPosition": "right",
            "surfaceStyle": "islands",
            "accent": "#38bdf8",
            "surface": "#0f172a",
            "ink": "#f8fafc",
            "muted": "#94a3b8",
            "palette": ["#0f172a", "#1e293b", "#38bdf8"],
            "badge": "First-Party"
        },
        "swatches": ["#0f172a", "#38bdf8", "#f8fafc"],
        "previewImageUrl": "https://templates.kitecode.dev/previews/nord-slate.webp"
    });
    if include_asset {
        preview["previewImageAsset"] = json!("assets/preview.webp");
    }

    let mut manifest = json!({
        "schemaVersion": 1,
        "id": id,
        "name": format!("Template {id}"),
        "version": version,
        "description": "Clean-room declarative visual template pack.",
        "author": "Kite Design Team",
        "minKiteVersion": "0.1.100",
        "tags": ["minimal", "dark"],
        "preview": preview,
        "shapes": {
            "radiusPreset": "soft",
            "borderProfile": "hairline",
            "radiusOverrides": {
                "xs": 4.0,
                "sm": 6.0,
                "control": 8.0,
                "card": 12.0,
                "dialog": 14.0
            }
        },
        "density": "balanced",
        "spacing": {
            "panelGapPx": 8.0,
            "controlHeightSmPx": 26.0,
            "controlHeightMdPx": 32.0,
            "controlHeightLgPx": 38.0
        },
        "surfaceStyle": {
            "chrome": "islands",
            "tabStrip": "pills"
        },
        "iconProfile": "lucide-default",
        "layout": {
            "sidebarPosition": "left",
            "dockPosition": "right",
            "defaultDockPanels": ["dashboard", "files"]
        },
        "themeDefaults": {
            "appearanceMode": "dark",
            "darkThemeId": "kite-dark",
            "accent": "#38bdf8",
            "translucent": true,
            "opacity": 0.92,
            "blur": 16.0,
            "contrast": 1.0,
            "uiFont": "Inter"
        }
    });

    if include_asset {
        manifest["assets"] = json!({
            "previewImage": "assets/preview.webp",
            "thumbnail": "thumb.png"
        });
    }

    manifest
}

struct ZipInput<'a> {
    name: &'a str,
    data: &'a [u8],
    version_made_by: u16,
    external_attr: u32,
    override_uncompressed_size: Option<u32>,
}

impl<'a> ZipInput<'a> {
    fn file(name: &'a str, data: &'a [u8]) -> Self {
        Self {
            name,
            data,
            version_made_by: (3 << 8) | 20,
            external_attr: 0o100644 << 16,
            override_uncompressed_size: None,
        }
    }
}

fn build_stored_zip(entries: &[ZipInput<'_>]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central_dir = Vec::new();

    for item in entries {
        let local_offset = out.len() as u32;
        let name_bytes = item.name.as_bytes();
        let data_len = item.data.len() as u32;
        let reported_uncompressed = item.override_uncompressed_size.unwrap_or(data_len);

        // Local file header (30 bytes + filename)
        out.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04]);
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&0u16.to_le_bytes()); // method: stored
        out.extend_from_slice(&0u16.to_le_bytes()); // mod time
        out.extend_from_slice(&0u16.to_le_bytes()); // mod date
        out.extend_from_slice(&0u32.to_le_bytes()); // crc32
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&reported_uncompressed.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(item.data);

        // Central directory header (46 bytes + filename)
        central_dir.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02]);
        central_dir.extend_from_slice(&item.version_made_by.to_le_bytes());
        central_dir.extend_from_slice(&20u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u32.to_le_bytes());
        central_dir.extend_from_slice(&data_len.to_le_bytes());
        central_dir.extend_from_slice(&reported_uncompressed.to_le_bytes());
        central_dir.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&item.external_attr.to_le_bytes());
        central_dir.extend_from_slice(&local_offset.to_le_bytes());
        central_dir.extend_from_slice(name_bytes);
    }

    let cd_offset = out.len() as u32;
    let cd_size = central_dir.len() as u32;
    out.extend_from_slice(&central_dir);

    // End of Central Directory (22 bytes)
    out.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06]);
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[test]
fn schema_accepts_valid_manifest_and_rejects_unknown_fields_and_injections() {
    let valid_bytes = serde_json::to_vec(&sample_manifest_value("nord-slate", "1.0.0", false)).unwrap();
    let parsed = parse_and_validate_manifest(&valid_bytes, false).expect("valid manifest parses");
    assert_eq!(parsed.id, "nord-slate");
    assert_eq!(parsed.schema_version, 1);

    // Reserved default id cannot be used by downloaded packs.
    let default_bytes = serde_json::to_vec(&sample_manifest_value("default", "1.0.0", false)).unwrap();
    assert!(parse_and_validate_manifest(&default_bytes, false).is_err());
    assert!(parse_and_validate_manifest(&default_bytes, true).is_ok());

    // Wrong schemaVersion rejected (only 1, 2, and 3 are supported).
    for bad_schema_ver in [0, 4, 99] {
        let mut wrong_ver = sample_manifest_value("nord-slate", "1.0.0", false);
        wrong_ver["schemaVersion"] = json!(bad_schema_ver);
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&wrong_ver).unwrap(), false).is_err(),
            "expected schemaVersion {bad_schema_ver} to be rejected"
        );
    }

    // Unknown fields rejected (#[serde(deny_unknown_fields)]).
    let mut unknown_top = sample_manifest_value("nord-slate", "1.0.0", false);
    unknown_top["customCss"] = json!("body { display: none; }");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&unknown_top).unwrap(), false).is_err());

    let mut unknown_nested = sample_manifest_value("nord-slate", "1.0.0", false);
    unknown_nested["shapes"]["rawCss"] = json!("border-radius: 99px;");
    assert!(
        parse_and_validate_manifest(&serde_json::to_vec(&unknown_nested).unwrap(), false).is_err()
    );

    // CSS injection tokens rejected across strings.
    for payload in [
        "url(https://evil.test/x.png)",
        "@import 'evil.css'",
        "expression(alert(1))",
        "#fff; background: red",
        "#fff { color: red }",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
    ] {
        let mut inj = sample_manifest_value("nord-slate", "1.0.0", false);
        inj["themeDefaults"]["uiFont"] = json!(payload);
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&inj).unwrap(), false).is_err(),
            "expected injection payload '{payload}' to fail"
        );
    }

    // Non-https previewImageUrl rejected.
    let mut http_preview = sample_manifest_value("nord-slate", "1.0.0", false);
    http_preview["preview"]["previewImageUrl"] = json!("http://templates.kitecode.dev/p.webp");
    assert!(
        parse_and_validate_manifest(&serde_json::to_vec(&http_preview).unwrap(), false).is_err()
    );

    // Path traversal or disallowed extension in local asset rejected.
    for bad_asset in ["../secret.png", "assets\\evil.png", "/abs/evil.png", "assets/evil.svg", "assets/code.js"] {
        let mut bad = sample_manifest_value("nord-slate", "1.0.0", true);
        bad["preview"]["previewImageAsset"] = json!(bad_asset);
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad).unwrap(), false).is_err(),
            "expected bad asset path '{bad_asset}' to fail"
        );
    }

    // Out-of-bounds radii and spacing rejected.
    let mut bad_radius = sample_manifest_value("nord-slate", "1.0.0", false);
    bad_radius["shapes"]["radiusOverrides"]["control"] = json!(99.0);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_radius).unwrap(), false).is_err());

    let mut bad_spacing = sample_manifest_value("nord-slate", "1.0.0", false);
    bad_spacing["spacing"]["controlHeightMdPx"] = json!(10.0);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_spacing).unwrap(), false).is_err());

    // Oversized manifest (> 128 KiB) rejected.
    let mut oversized = sample_manifest_value("nord-slate", "1.0.0", false);
    oversized["description"] = json!("a".repeat(MAX_MANIFEST_BYTES + 10));
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&oversized).unwrap(), false).is_err());
}

#[test]
fn store_rejects_sha256_mismatch_zip_slip_symlinks_disallowed_types_and_oversized_packs() {
    let tmp = TempTestDir::new("security-gates");
    let templates_root = tmp.path.join("templates");

    let manifest_bytes = serde_json::to_vec(&sample_manifest_value("ocean-glass", "1.0.0", true)).unwrap();
    let webp_bytes = b"RIFF\x00\x00\x00\x00WEBPVP8 ";
    let png_bytes = b"\x89PNG\r\n\x1a\n";

    let valid_zip = build_stored_zip(&[
        ZipInput::file("template.json", &manifest_bytes),
        ZipInput::file("assets/preview.webp", webp_bytes),
        ZipInput::file("thumb.png", png_bytes),
    ]);

    // 1. SHA-256 mismatch rejected before unpacking.
    let wrong_hash = "0".repeat(64);
    let err = install_template_pack_bytes_at(
        &templates_root,
        "ocean-glass",
        &wrong_hash,
        TemplatePackKind::Zip,
        &valid_zip,
    )
    .expect_err("SHA-256 mismatch must fail");
    assert!(err.contains("SHA-256"));
    assert!(!templates_root.join("ocean-glass").exists());

    // 2. Zip-slip / absolute paths / Windows drive prefixes rejected.
    for bad_path in ["../evil.png", "/etc/passwd.png", "C:\\evil.png", "C:/evil.png", "assets\\evil.png", "assets/../../evil.png"] {
        let bad_zip = build_stored_zip(&[
            ZipInput::file("template.json", &manifest_bytes),
            ZipInput::file(bad_path, png_bytes),
        ]);
        let hash = sha256_hex(&bad_zip);
        let res = install_template_pack_bytes_at(
            &templates_root,
            "ocean-glass",
            &hash,
            TemplatePackKind::Zip,
            &bad_zip,
        );
        assert!(res.is_err(), "expected traversal entry '{bad_path}' to fail");
        assert!(!templates_root.join("ocean-glass").exists());
    }

    // 3. Symlink entry in ZIP rejected.
    let symlink_zip = build_stored_zip(&[
        ZipInput::file("template.json", &manifest_bytes),
        ZipInput {
            name: "assets/preview.webp",
            data: b"/etc/passwd",
            version_made_by: (3 << 8) | 20,
            external_attr: 0o120777 << 16,
            override_uncompressed_size: None,
        },
    ]);
    assert!(install_template_pack_bytes_at(
        &templates_root,
        "ocean-glass",
        &sha256_hex(&symlink_zip),
        TemplatePackKind::Zip,
        &symlink_zip,
    )
    .is_err());

    // 4. Disallowed file types rejected before writing.
    for bad_file in [
        "payload.js",
        "module.mjs",
        "legacy.cjs",
        "index.ts",
        "index.html",
        "page.htm",
        "icon.svg",
        "override.css",
        "module.wasm",
        "runner.exe",
        "hook.dll",
        "run.bat",
        "run.ps1",
        "run.sh",
        "README",
        "extra.json",
    ] {
        let bad_zip = build_stored_zip(&[
            ZipInput::file("template.json", &manifest_bytes),
            ZipInput::file("assets/preview.webp", webp_bytes),
            ZipInput::file("thumb.png", png_bytes),
            ZipInput::file(bad_file, b"unsafe"),
        ]);
        let res = install_template_pack_bytes_at(
            &templates_root,
            "ocean-glass",
            &sha256_hex(&bad_zip),
            TemplatePackKind::Zip,
            &bad_zip,
        );
        assert!(res.is_err(), "expected disallowed file '{bad_file}' to be rejected");
        assert!(!templates_root.join("ocean-glass").exists());
    }

    // 5. Zip-bomb / oversized unpacked size (> 15 MiB) rejected in Central Directory.
    let bomb_zip = build_stored_zip(&[
        ZipInput::file("template.json", &manifest_bytes),
        ZipInput {
            name: "assets/preview.webp",
            data: webp_bytes,
            version_made_by: (3 << 8) | 20,
            external_attr: 0o100644 << 16,
            override_uncompressed_size: Some((MAX_ARCHIVE_BYTES as u32) + 1),
        },
    ]);
    assert!(install_template_pack_bytes_at(
        &templates_root,
        "ocean-glass",
        &sha256_hex(&bomb_zip),
        TemplatePackKind::Zip,
        &bomb_zip,
    )
    .is_err());

    // 6. Oversized archive (> 15 MiB) rejected.
    let oversized_archive = vec![0u8; MAX_ARCHIVE_BYTES + 1];
    assert!(install_template_pack_bytes_at(
        &templates_root,
        "ocean-glass",
        &sha256_hex(&oversized_archive),
        TemplatePackKind::Zip,
        &oversized_archive,
    )
    .is_err());

    // 7. Valid ZIP installs cleanly and supports single-manifest lazy read + uninstall.
    let valid_hash = sha256_hex(&valid_zip);
    let installed = install_template_pack_bytes_at(
        &templates_root,
        "ocean-glass",
        &valid_hash,
        TemplatePackKind::Zip,
        &valid_zip,
    )
    .expect("valid zip installs");
    assert_eq!(installed.id, "ocean-glass");
    assert_eq!(
        installed.disk_size_bytes,
        (manifest_bytes.len() + webp_bytes.len() + png_bytes.len()) as u64
    );

    let list = list_installed_templates_at(&templates_root).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, "ocean-glass");

    let loaded = read_installed_template_manifest_at(&templates_root, "ocean-glass").unwrap();
    assert_eq!(loaded.manifest.id, "ocean-glass");
    assert_eq!(loaded.assets.len(), 2);
    assert!(loaded.assets.iter().any(|a| a.relative_path == "assets/preview.webp"));
    assert!(loaded.assets.iter().any(|a| a.relative_path == "thumb.png"));

    // Cannot uninstall reserved default.
    assert!(uninstall_template_pack_at(&templates_root, DEFAULT_TEMPLATE_ID, "ocean-glass").is_err());

    // Uninstall active pack reports reverted_to_default: true and deletes directory.
    let removed = uninstall_template_pack_at(&templates_root, "ocean-glass", "ocean-glass").unwrap();
    assert!(removed.removed);
    assert!(removed.reverted_to_default);
    assert_eq!(removed.active_template_id, "default");
    assert!(!templates_root.join("ocean-glass").exists());
}

#[test]
fn catalog_rejects_untrusted_origins_and_runs_full_file_feed_lifecycle() {
    let tmp = TempTestDir::new("catalog-lifecycle");
    let templates_root = tmp.path.join("templates");
    let feed_dir = tmp.path.join("feed");
    fs::create_dir_all(&feed_dir).unwrap();

    // Trust boundary checks.
    assert!(is_trusted_https_url("https://templates.kitecode.dev/v1/catalog.json"));
    assert!(!is_trusted_https_url("https://templates.kitecode.dev.evil.com/catalog.json"));
    assert!(!is_trusted_https_url("http://templates.kitecode.dev/v1/catalog.json"));
    assert!(fetch_template_catalog_at(&templates_root, Some("http://templates.kitecode.dev/v1/catalog.json")).is_err());
    assert!(fetch_template_catalog_at(&templates_root, Some("https://evil.example.com/catalog.json")).is_err());

    // Build a single-file manifest pack (v1.0.0) and a ZIP pack (v1.0.0).
    let manifest_only_bytes =
        serde_json::to_vec_pretty(&sample_manifest_value("editorial-ink", "1.0.0", false)).unwrap();
    let manifest_file = feed_dir.join("editorial-ink-1.0.0.json");
    fs::write(&manifest_file, &manifest_only_bytes).unwrap();
    let manifest_sha = sha256_hex(&manifest_only_bytes);

    let zip_manifest_v1 =
        serde_json::to_vec(&sample_manifest_value("nord-slate", "1.0.0", true)).unwrap();
    let webp_bytes = b"RIFF\x00\x00\x00\x00WEBPVP8 ";
    let png_bytes = b"\x89PNG\r\n\x1a\n";
    let zip_v1_bytes = build_stored_zip(&[
        ZipInput::file("nord-slate/template.json", &zip_manifest_v1),
        ZipInput::file("nord-slate/assets/preview.webp", webp_bytes),
        ZipInput::file("nord-slate/thumb.png", png_bytes),
    ]);
    let zip_v1_file = feed_dir.join("nord-slate-1.0.0.zip");
    fs::write(&zip_v1_file, &zip_v1_bytes).unwrap();
    let zip_v1_sha = sha256_hex(&zip_v1_bytes);

    let catalog_path = feed_dir.join("catalog.json");
    let write_catalog = |nord_ver: &str, nord_file: &str, nord_size: usize, nord_sha: &str| {
        let feed = json!({
            "schemaVersion": 1,
            "templates": [
                {
                    "id": "editorial-ink",
                    "name": "Editorial Ink",
                    "version": "1.0.0",
                    "description": "Manifest-only lightweight template.",
                    "author": "Kite Design Team",
                    "tags": ["editorial"],
                    "packKind": "manifest",
                    "downloadUrl": "editorial-ink-1.0.0.json",
                    "downloadSizeBytes": manifest_only_bytes.len(),
                    "sha256": manifest_sha,
                    "wireframe": {
                        "sidebarPosition": "left",
                        "dockPosition": "right",
                        "surfaceStyle": "editorial-minimal",
                        "accent": "#22d3ee"
                    },
                    "swatches": ["#0b1120", "#22d3ee"]
                },
                {
                    "id": "nord-slate",
                    "name": "Nord Slate",
                    "version": nord_ver,
                    "description": "Wrapper-directory ZIP pack with static raster assets.",
                    "author": "Kite Design Team",
                    "tags": ["nord", "dark"],
                    "packKind": "zip",
                    "downloadUrl": nord_file,
                    "downloadSizeBytes": nord_size,
                    "sha256": nord_sha,
                    "previewImageUrl": "https://templates.kitecode.dev/previews/nord-slate.webp",
                    "wireframe": {
                        "sidebarPosition": "left",
                        "dockPosition": "right",
                        "surfaceStyle": "islands",
                        "accent": "#38bdf8"
                    },
                    "swatches": ["#0f172a", "#38bdf8"]
                }
            ]
        });
        fs::write(&catalog_path, serde_json::to_vec_pretty(&feed).unwrap()).unwrap();
    };

    write_catalog("1.0.0", "nord-slate-1.0.0.zip", zip_v1_bytes.len(), &zip_v1_sha);
    let feed_url = to_file_url(&catalog_path);

    // 1. Fetch catalog before install -> neither installed.
    let initial = fetch_template_catalog_at(&templates_root, Some(&feed_url)).unwrap();
    assert!(!initial.offline);
    assert_eq!(initial.entries.len(), 2);
    assert!(initial.entries.iter().all(|e| !e.installed && !e.update_available));

    // 2. Install both single-manifest pack and ZIP pack.
    let ed = install_template_from_catalog_at(&templates_root, "editorial-ink", Some(&feed_url))
        .expect("manifest-only pack installs");
    assert_eq!(ed.id, "editorial-ink");
    let nord = install_template_from_catalog_at(&templates_root, "nord-slate", Some(&feed_url))
        .expect("zip pack installs");
    assert_eq!(nord.id, "nord-slate");
    assert_eq!(nord.version, "1.0.0");

    // Verify active template validation helper.
    assert!(validate_active_template_id_at(&templates_root, "missing-pack").is_err());
    assert_eq!(
        validate_active_template_id_at(&templates_root, "nord-slate").unwrap(),
        "nord-slate"
    );
    assert_eq!(
        resolve_active_template_id_at(&templates_root, Some("missing-pack")),
        ("default".to_string(), true)
    );

    // 3. Publish v1.2.0 in feed -> updateAvailable becomes true, then update cleanly.
    let zip_manifest_v2 =
        serde_json::to_vec(&sample_manifest_value("nord-slate", "1.2.0", true)).unwrap();
    let zip_v2_bytes = build_stored_zip(&[
        ZipInput::file("template.json", &zip_manifest_v2),
        ZipInput::file("assets/preview.webp", webp_bytes),
        ZipInput::file("thumb.png", png_bytes),
    ]);
    let zip_v2_file = feed_dir.join("nord-slate-1.2.0.zip");
    fs::write(&zip_v2_file, &zip_v2_bytes).unwrap();
    let zip_v2_sha = sha256_hex(&zip_v2_bytes);
    write_catalog("1.2.0", "nord-slate-1.2.0.zip", zip_v2_bytes.len(), &zip_v2_sha);

    let before_update = fetch_template_catalog_at(&templates_root, Some(&feed_url)).unwrap();
    let nord_entry = before_update
        .entries
        .iter()
        .find(|e| e.id == "nord-slate")
        .unwrap();
    assert!(nord_entry.installed);
    assert_eq!(nord_entry.installed_version.as_deref(), Some("1.0.0"));
    assert!(nord_entry.update_available);

    let updated =
        install_template_from_catalog_at(&templates_root, "nord-slate", Some(&feed_url)).unwrap();
    assert_eq!(updated.version, "1.2.0");

    let after_update = fetch_template_catalog_at(&templates_root, Some(&feed_url)).unwrap();
    let nord_after = after_update
        .entries
        .iter()
        .find(|e| e.id == "nord-slate")
        .unwrap();
    assert!(!nord_after.update_available);
    assert_eq!(nord_after.installed_version.as_deref(), Some("1.2.0"));
}

#[test]
fn first_party_template_packs_validate_and_install_from_local_catalog() {
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates dir")
        .parent()
        .expect("src-tauri dir")
        .parent()
        .expect("repo root");
    let packs_root = repo_root.join("template-packs").join("packs");
    if packs_root.is_dir() {
        let mut pack_dirs: Vec<_> = fs::read_dir(&packs_root)
            .expect("read template-packs/packs")
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .collect();
        pack_dirs.sort_by_key(|e| e.file_name());
        let pack_ids: Vec<String> = pack_dirs
            .iter()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            pack_ids,
            vec!["board", "plans", "threads", "workbench", "zen"],
            "expected the 5 flagship layout packs inside {}",
            packs_root.display()
        );
        for entry in pack_dirs {
            let id = entry.file_name().to_string_lossy().into_owned();
            let manifest_path = entry.path().join("template.json");
            let bytes = fs::read(&manifest_path)
                .unwrap_or_else(|e| panic!("failed reading {}: {e}", manifest_path.display()));
            let parsed = parse_and_validate_manifest(&bytes, false)
                .unwrap_or_else(|e| panic!("first-party pack '{id}' failed Rust schema validation: {e}"));
            assert_eq!(parsed.id, id);
        }
    }

    let mods_root = repo_root.join("template-packs").join("mods");
    if mods_root.is_dir() {
        let mut mod_dirs: Vec<_> = fs::read_dir(&mods_root)
            .expect("read template-packs/mods")
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .collect();
        mod_dirs.sort_by_key(|e| e.file_name());
        let mod_ids: Vec<String> = mod_dirs
            .iter()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            mod_ids,
            vec![
                "browser-annotator",
                "database-explorer",
                "decisions-inbox",
                "git-workbench",
                "interactive-docs",
                "kite-verse",
                "mcp-hub",
                "plan-blueprint-map",
                "quick-notes",
                "services-hub",
                "usage-insights",
            ],
            "expected the 11 active mod packs inside {}",
            mods_root.display()
        );
        for entry in mod_dirs {
            let id = entry.file_name().to_string_lossy().into_owned();
            let manifest_path = entry.path().join("mod.json");
            let bytes = fs::read(&manifest_path)
                .unwrap_or_else(|e| panic!("failed reading {}: {e}", manifest_path.display()));
            let parsed = parse_and_validate_mod_manifest(&bytes)
                .unwrap_or_else(|e| panic!("first-party mod '{id}' failed Rust schema validation: {e}"));
            assert_eq!(parsed.id, id);
        }
    }

    let dist_catalog = repo_root
        .join("template-packs")
        .join("dist")
        .join("catalog.json");
    if dist_catalog.is_file() {
        let sandbox = TempTestDir::new("first-party-tpl");
        let catalog =
            fetch_template_catalog_at(&sandbox.path, Some(dist_catalog.to_string_lossy().as_ref()))
                .expect("built first-party catalog should load cleanly");
        assert!(!catalog.offline);
        assert!(!catalog.entries.is_empty());
        for entry in &catalog.entries {
            let installed = install_template_from_catalog_at(
                &sandbox.path,
                &entry.id,
                Some(dist_catalog.to_string_lossy().as_ref()),
            )
            .unwrap_or_else(|e| panic!("failed installing '{}' from built catalog: {e}", entry.id));
            assert_eq!(installed.id, entry.id);
        }
    }

    let dist_mods_catalog = repo_root
        .join("template-packs")
        .join("dist")
        .join("mods-catalog.json");
    if dist_mods_catalog.is_file() {
        let sandbox = TempTestDir::new("first-party-mods");
        let catalog = fetch_mod_catalog_at(
            &sandbox.path,
            Some(dist_mods_catalog.to_string_lossy().as_ref()),
        )
        .expect("built first-party mods catalog should load cleanly");
        assert!(!catalog.offline_fallback);
        assert!(!catalog.entries.is_empty());
        for entry in &catalog.entries {
            let installed = install_mod_from_catalog_at(
                &sandbox.path,
                &entry.id,
                Some(dist_mods_catalog.to_string_lossy().as_ref()),
            )
            .unwrap_or_else(|e| panic!("failed installing mod '{}' from built catalog: {e}", entry.id));
            assert_eq!(installed.id, entry.id);
        }
    }
}

#[test]
fn template_schema_validates_structural_layout_fields_and_rejects_out_of_bounds() {
    let mut valid = sample_manifest_value("mission-control", "1.0.0", false);
    valid["preview"]["wireframe"]["stagePreset"] = json!("command-center");
    valid["preview"]["wireframe"]["statusBar"] = json!("visible");
    valid["preview"]["wireframe"]["sidebarVariant"] = json!("compact-rail");
    valid["preview"]["wireframe"]["dockRatioPct"] = json!(32);
    valid["preview"]["wireframe"]["recommendedMods"] = json!(["agent-pulse", "focus-hud"]);
    valid["layout"]["stagePreset"] = json!("command-center");
    valid["layout"]["sidebarVisibility"] = json!("visible");
    valid["layout"]["dockVisibility"] = json!("collapsed");
    valid["layout"]["statusBar"] = json!("visible");
    valid["layout"]["proportions"] = json!({
        "sidebarWidthPx": 204,
        "dockRatioPct": 32,
        "bottomDockHeightPx": 260
    });
    valid["layout"]["recommendedMods"] = json!(["agent-pulse", "focus-hud"]);
    valid["layout"]["regions"] = json!({
        "direction": "row",
        "regions": [
            { "role": "sidebar", "weight": 18 },
            { "role": "main-stage", "weight": 50 },
            { "role": "right-dock", "weight": 32, "panelIds": ["agents", "quotas", "diffs"] }
        ]
    });

    let parsed = parse_and_validate_manifest(&serde_json::to_vec(&valid).unwrap(), false)
        .expect("structural layout manifest should validate");
    assert_eq!(
        parsed.layout.recommended_mods.as_deref(),
        Some(&["agent-pulse".to_string(), "focus-hud".to_string()][..])
    );

    // Out-of-bounds proportions rejected.
    for (field, bad_val) in [
        ("sidebarWidthPx", 179.0),
        ("sidebarWidthPx", 361.0),
        ("dockRatioPct", 21.0),
        ("dockRatioPct", 53.0),
        ("bottomDockHeightPx", 199.0),
        ("bottomDockHeightPx", 421.0),
    ] {
        let mut bad = valid.clone();
        bad["layout"]["proportions"][field] = json!(bad_val);
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad).unwrap(), false).is_err(),
            "expected proportions.{field}={bad_val} to fail"
        );
    }

    // Wireframe dockRatioPct & recommendedMods bounds enforced.
    let mut bad_wf_ratio = valid.clone();
    bad_wf_ratio["preview"]["wireframe"]["dockRatioPct"] = json!(60.0);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_wf_ratio).unwrap(), false).is_err());

    let mut bad_wf_mods = valid.clone();
    bad_wf_mods["preview"]["wireframe"]["recommendedMods"] = json!(["Bad_Slug"]);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_wf_mods).unwrap(), false).is_err());

    // >8 recommendedMods rejected.
    let mut too_many_mods = valid.clone();
    too_many_mods["layout"]["recommendedMods"] = json!([
        "m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9"
    ]);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&too_many_mods).unwrap(), false).is_err());

    // 0 or >6 regions or out-of-bounds weight rejected.
    let mut empty_regions = valid.clone();
    empty_regions["layout"]["regions"]["regions"] = json!([]);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&empty_regions).unwrap(), false).is_err());

    let mut seven_regions = valid.clone();
    seven_regions["layout"]["regions"]["regions"] = json!([
        { "role": "sidebar", "weight": 15 },
        { "role": "main-stage", "weight": 20 },
        { "role": "right-dock", "weight": 15 },
        { "role": "bottom-drawer", "weight": 20 },
        { "role": "status-bar", "weight": 10 },
        { "role": "main-stage", "weight": 10 },
        { "role": "right-dock", "weight": 10 }
    ]);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&seven_regions).unwrap(), false).is_err());

    let mut bad_weight = valid.clone();
    bad_weight["layout"]["regions"]["regions"][0]["weight"] = json!(5.0);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_weight).unwrap(), false).is_err());

    // Unknown field in proportions rejected.
    let mut unknown_prop = valid;
    unknown_prop["layout"]["proportions"]["rawCss"] = json!("width: 999px");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&unknown_prop).unwrap(), false).is_err());
}

#[test]
fn template_schema_v2_validates_layout_extensions_and_bounded_functional_options() {
    let mut v2 = sample_manifest_value("code-cockpit", "2.0.0", false);
    v2["schemaVersion"] = json!(2);
    v2["preview"]["wireframe"]["sidebarMode"] = json!("workspace-tree");
    v2["preview"]["wireframe"]["stageArrangement"] = json!("split-pair");
    v2["preview"]["wireframe"]["readingMeasure"] = json!("fluid");
    v2["preview"]["wireframe"]["sideDockSplit"] = json!(true);
    v2["preview"]["wireframe"]["bottomDrawerVisibility"] = json!("open");
    v2["layout"]["sidebarMode"] = json!("workspace-tree");
    v2["layout"]["stageArrangement"] = json!("split-pair");
    v2["layout"]["readingMeasure"] = json!("focused");
    v2["layout"]["sideDockSplit"] = json!(true);
    v2["layout"]["defaultDockPanels"] = json!(["browser", "show", "mcp-app", "sidecar"]);
    v2["layout"]["bottomDrawer"] = json!({
        "visibility": "open",
        "heightPx": 228,
        "defaultPanels": ["dashboard", "diffs", "odd-tracker", "tasks"]
    });
    v2["options"] = json!([
        {
            "id": "stage-arrangement",
            "label": "Stage",
            "kind": "choice",
            "defaultValue": "split-pair",
            "choices": [
                {
                    "value": "split-pair",
                    "label": "Split Par",
                    "patch": { "stageArrangement": "split-pair" }
                },
                {
                    "value": "single",
                    "label": "Simple",
                    "patch": { "stageArrangement": "single" }
                }
            ]
        },
        {
            "id": "zen-sidebar",
            "label": "Ocultar barra",
            "kind": "switch",
            "defaultValue": false,
            "truePatch": {
                "sidebarMode": "hidden",
                "sidebarVisibility": "hidden"
            },
            "falsePatch": {
                "sidebarMode": "icon-rail",
                "sidebarVisibility": "visible",
                "bottomDrawer": {
                    "visibility": "peek-strip",
                    "heightPx": 200,
                    "defaultPanels": ["subagents", "terminal"]
                }
            }
        }
    ]);

    let parsed = parse_and_validate_manifest(&serde_json::to_vec(&v2).unwrap(), false)
        .expect("valid v2 manifest with options should parse");
    assert_eq!(parsed.schema_version, 2);
    assert_eq!(parsed.layout.side_dock_split, Some(true));
    let drawer = parsed.layout.bottom_drawer.as_ref().expect("bottomDrawer present");
    assert_eq!(drawer.height_px, Some(228.0));
    assert_eq!(
        drawer.default_panels.as_deref(),
        Some(&["agents".to_string(), "diffs".to_string(), "odd-tracker".to_string(), "tasks".to_string()][..])
    );
    let options = parsed.options.as_ref().expect("options present");
    assert_eq!(options.len(), 2);
    let false_drawer = options[1]
        .false_patch
        .as_ref()
        .and_then(|p| p.bottom_drawer.as_ref())
        .and_then(|d| d.default_panels.as_deref());
    assert_eq!(
        false_drawer,
        Some(&["agents".to_string(), "terminal".to_string()][..])
    );

    // Reject > 3 options.
    let mut too_many_options = v2.clone();
    too_many_options["options"] = json!([
        { "id": "opt-1", "label": "One", "kind": "switch", "defaultValue": false, "truePatch": { "statusBar": "visible" } },
        { "id": "opt-2", "label": "Two", "kind": "switch", "defaultValue": false, "truePatch": { "sideDockSplit": true } },
        { "id": "opt-3", "label": "Three", "kind": "switch", "defaultValue": false, "truePatch": { "readingMeasure": "focused" } },
        { "id": "opt-4", "label": "Four", "kind": "switch", "defaultValue": false, "truePatch": { "dockVisibility": "collapsed" } }
    ]);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&too_many_options).unwrap(), false).is_err());

    // Reject duplicate option IDs.
    let mut dup_opt = v2.clone();
    dup_opt["options"] = json!([
        { "id": "dup", "label": "One", "kind": "switch", "defaultValue": false },
        { "id": "dup", "label": "Two", "kind": "switch", "defaultValue": true }
    ]);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&dup_opt).unwrap(), false).is_err());

    // Reject cosmetic/non-structural fields inside option patch.
    for forbidden_patch in [
        json!({ "accent": "#ff0000" }),
        json!({ "surfaceStyle": "flush-ide" }),
        json!({ "sidebarPosition": "right" }),
        json!({ "proportions": { "sidebarWidthPx": 220 } }),
    ] {
        let mut cosmetic = v2.clone();
        cosmetic["options"][1]["truePatch"] = forbidden_patch;
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&cosmetic).unwrap(), false).is_err(),
            "cosmetic/disallowed field in option patch must be rejected"
        );
    }

    // Reject switch with string defaultValue or choices.
    let mut bad_switch_val = v2.clone();
    bad_switch_val["options"][1]["defaultValue"] = json!("yes");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_switch_val).unwrap(), false).is_err());

    let mut bad_switch_choices = v2.clone();
    bad_switch_choices["options"][1]["choices"] = json!([
        { "value": "a", "label": "A", "patch": {} },
        { "value": "b", "label": "B", "patch": {} }
    ]);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_switch_choices).unwrap(), false).is_err());

    // Reject choice with defaultValue not matching choices, or boolean defaultValue, or <2 choices.
    let mut bad_choice_default = v2.clone();
    bad_choice_default["options"][0]["defaultValue"] = json!("missing-choice");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_choice_default).unwrap(), false).is_err());

    let mut bad_choice_bool = v2.clone();
    bad_choice_bool["options"][0]["defaultValue"] = json!(true);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_choice_bool).unwrap(), false).is_err());

    let mut single_choice = v2.clone();
    single_choice["options"][0]["choices"] = json!([
        { "value": "split-pair", "label": "Split Par", "patch": { "stageArrangement": "split-pair" } }
    ]);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&single_choice).unwrap(), false).is_err());

    // Reject out-of-bounds bottomDrawer.heightPx and unknown panel IDs.
    let mut bad_drawer_height = v2.clone();
    bad_drawer_height["layout"]["bottomDrawer"]["heightPx"] = json!(90);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_drawer_height).unwrap(), false).is_err());

    let mut bad_drawer_panel = v2.clone();
    bad_drawer_panel["layout"]["bottomDrawer"]["defaultPanels"] = json!(["unknown-panel"]);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_drawer_panel).unwrap(), false).is_err());

    // Reject CSS/script injection in option label.
    let mut inj_opt = v2;
    inj_opt["options"][0]["label"] = json!("<script>alert(1)</script>");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&inj_opt).unwrap(), false).is_err());
}

fn sample_mod_manifest_value(id: &str, version: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "id": id,
        "name": format!("Mod {id}"),
        "version": version,
        "description": "Clean-room declarative workspace region mod.",
        "author": "Kite Code",
        "minKiteVersion": "0.1.0",
        "category": "telemetry",
        "runtimeKind": "declarative",
        "tags": ["telemetry", "agents"],
        "iconName": "activity",
        "allowedRegions": ["status-bar", "right-dock"],
        "defaultRegion": "status-bar",
        "dataSources": ["agents", "tasks"],
        "widgets": [
            {
                "id": "running-agents",
                "kind": "metric-row",
                "label": "Running Agents",
                "dataKey": "agents.runningCount",
                "secondaryDataKey": "agents.needsYouCount",
                "tone": "accent",
                "action": "panel.open:agents",
                "actionLabel": "Open Agents",
                "compactInStatusBar": true
            }
        ]
    })
}

#[test]
fn mod_schema_validates_declarative_and_sandboxed_and_rejects_unsafe_payloads() {
    let valid_bytes = serde_json::to_vec(&sample_mod_manifest_value("agent-pulse", "1.0.0")).unwrap();
    let parsed = parse_and_validate_mod_manifest(&valid_bytes).expect("valid mod manifest parses");
    assert_eq!(parsed.id, "agent-pulse");

    // Sandboxed sidecar and sandboxed mcp with 0 widgets validate cleanly.
    let sidecar_mod = json!({
        "schemaVersion": 1,
        "id": "sidecar-monitor",
        "name": "Sidecar Monitor",
        "version": "1.2.0-rc.1",
        "description": "Isolated sidecar host mod.",
        "author": "Kite Code",
        "minKiteVersion": "0.1.0",
        "category": "extension",
        "runtimeKind": "sandboxed-sidecar",
        "iconName": "radar",
        "allowedRegions": ["right-dock"],
        "defaultRegion": "right-dock",
        "dataSources": [],
        "widgets": [],
        "sandboxRef": {
            "sidecarId": "telemetry-sidecar",
            "viewPath": "views/index.html"
        }
    });
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&sidecar_mod).unwrap()).is_ok());

    let mcp_mod = json!({
        "schemaVersion": 1,
        "id": "mcp-monitor",
        "name": "MCP Monitor",
        "version": "1.0.0",
        "description": "Isolated MCP app mod.",
        "author": "Kite Code",
        "minKiteVersion": "0.1.0",
        "category": "workflow",
        "runtimeKind": "sandboxed-mcp",
        "iconName": "puzzle",
        "allowedRegions": ["sidebar"],
        "defaultRegion": "sidebar",
        "sandboxRef": {
            "mcpServerName": "kite-dispatch",
            "mcpToolName": "kite_tasks"
        }
    });
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&mcp_mod).unwrap()).is_ok());

    // Reject reserved default id and invalid slugs.
    for bad_id in ["default", "AgentPulse", "-bad", "bad_id"] {
        let mut m = sample_mod_manifest_value("agent-pulse", "1.0.0");
        m["id"] = json!(bad_id);
        assert!(
            parse_and_validate_mod_manifest(&serde_json::to_vec(&m).unwrap()).is_err(),
            "expected id '{bad_id}' to fail"
        );
    }

    // Reject invalid semver.
    for bad_ver in ["1.0", "01.0.0", "1.0.0 ", "v1.0.0", "1.0.0;alert(1)"] {
        let mut m = sample_mod_manifest_value("agent-pulse", "1.0.0");
        m["version"] = json!(bad_ver);
        assert!(
            parse_and_validate_mod_manifest(&serde_json::to_vec(&m).unwrap()).is_err(),
            "expected version '{bad_ver}' to fail"
        );
    }

    // Reject unknown fields (deny_unknown_fields).
    let mut unknown = sample_mod_manifest_value("agent-pulse", "1.0.0");
    unknown["script"] = json!("alert(1)");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&unknown).unwrap()).is_err());

    // Reject defaultRegion not in allowedRegions.
    let mut bad_region = sample_mod_manifest_value("agent-pulse", "1.0.0");
    bad_region["defaultRegion"] = json!("sidebar");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&bad_region).unwrap()).is_err());

    // Reject duplicate allowedRegions / dataSources / widget ids.
    let mut dup_region = sample_mod_manifest_value("agent-pulse", "1.0.0");
    dup_region["allowedRegions"] = json!(["status-bar", "status-bar"]);
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&dup_region).unwrap()).is_err());

    let mut dup_source = sample_mod_manifest_value("agent-pulse", "1.0.0");
    dup_source["dataSources"] = json!(["agents", "agents"]);
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&dup_source).unwrap()).is_err());

    let mut dup_widget = sample_mod_manifest_value("agent-pulse", "1.0.0");
    dup_widget["widgets"] = json!([
        { "id": "w1", "kind": "metric-row", "label": "One" },
        { "id": "w1", "kind": "status-pill", "label": "Two" }
    ]);
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&dup_widget).unwrap()).is_err());

    // Reject 0 widgets on declarative mod.
    let mut zero_widgets = sample_mod_manifest_value("agent-pulse", "1.0.0");
    zero_widgets["widgets"] = json!([]);
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&zero_widgets).unwrap()).is_err());

    // Reject disallowed dataKey / action / injection in label.
    let mut bad_key = sample_mod_manifest_value("agent-pulse", "1.0.0");
    bad_key["widgets"][0]["dataKey"] = json!("process.env.SECRET");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&bad_key).unwrap()).is_err());

    let mut bad_action = sample_mod_manifest_value("agent-pulse", "1.0.0");
    bad_action["widgets"][0]["action"] = json!("shell.exec:rm -rf");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&bad_action).unwrap()).is_err());

    let mut xss_label = sample_mod_manifest_value("agent-pulse", "1.0.0");
    xss_label["widgets"][0]["label"] = json!("<script>alert(1)</script>");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&xss_label).unwrap()).is_err());

    // Reject missing sandboxRef or path traversal in sandboxRef.
    let mut missing_sandbox = sidecar_mod.clone();
    missing_sandbox.as_object_mut().unwrap().remove("sandboxRef");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&missing_sandbox).unwrap()).is_err());

    let mut traversal_sandbox = sidecar_mod;
    traversal_sandbox["sandboxRef"]["viewPath"] = json!("../../etc/passwd");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&traversal_sandbox).unwrap()).is_err());

    // Reject oversized (> 64 KiB) manifest.
    let big_bytes = vec![b' '; MAX_MOD_MANIFEST_BYTES + 1];
    assert!(parse_and_validate_mod_manifest(&big_bytes).is_err());
}

#[test]
fn interactive_mod_manifests_parse_and_validate_strictly() {
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates dir")
        .parent()
        .expect("src-tauri dir")
        .parent()
        .expect("repo root");
    let mods_root = repo_root.join("template-packs").join("mods");

    let expected = [
        (
            "decisions-inbox",
            3u32,
            "Decisions & Findings Inbox",
            ModCategory::Workflow,
            ModIconName::Radar,
            vec![
                ModRegion::RightDock,
                ModRegion::SidebarTopBar,
                ModRegion::TitlebarPill,
                ModRegion::BottomDrawer,
                ModRegion::StatusBar,
            ],
            vec![ModDataSource::Agents, ModDataSource::Threads, ModDataSource::Diffs],
        ),
        (
            "git-workbench",
            3u32,
            "Git Graph & PR Workbench",
            ModCategory::Workflow,
            ModIconName::FolderGit,
            vec![ModRegion::RightDock, ModRegion::Sidebar, ModRegion::StatusBar],
            vec![ModDataSource::Diffs, ModDataSource::Workspace],
        ),
        (
            "kite-verse",
            3u32,
            "KiteVerse Studio",
            ModCategory::Telemetry,
            ModIconName::Sparkles,
            vec![ModRegion::RightDock, ModRegion::Sidebar, ModRegion::StatusBar],
            vec![
                ModDataSource::Agents,
                ModDataSource::Subagents,
                ModDataSource::Threads,
                ModDataSource::Workspace,
                ModDataSource::Skills,
            ],
        ),
    ];

    for (id, schema_version, name, category, icon_name, allowed_regions, data_sources) in expected {
        let path = mods_root.join(id).join("mod.json");
        let bytes = fs::read(&path)
            .unwrap_or_else(|e| panic!("failed reading {}: {e}", path.display()));
        let parsed = parse_and_validate_mod_manifest(&bytes)
            .unwrap_or_else(|e| panic!("interactive mod '{id}' failed strict validation: {e}"));
        assert_eq!(parsed.schema_version, schema_version);
        assert_eq!(parsed.id, id);
        assert_eq!(parsed.name, name);
        assert_eq!(parsed.category, category);
        assert_eq!(parsed.icon_name, icon_name);
        assert_eq!(parsed.allowed_regions, allowed_regions);
        assert_eq!(parsed.default_region, ModRegion::RightDock);
        assert_eq!(parsed.data_sources, data_sources);
    }

    for retired in [
        "bomb-sprint",
        "focus-hud",
        "review-radar",
        "workspace-vitals",
        "agent-trail",
        "swarm-mini-tree",
        "agent-radar",
        "approvals-triage",
        "context-radar",
        "focus-timer",
        "git-timeline",
        "local-ports-watcher",
        "prompt-deck",
        "scratchpad",
        "scripts-runner",
    ] {
        assert!(
            !mods_root.join(retired).exists(),
            "retired mod pack '{retired}' must not remain under template-packs/mods/"
        );
    }

    // Validate flagship consolidated and titlebar.pill native mini-mods.
    for (id, expected_slot, expected_slice) in [
        ("plan-blueprint-map", ModRegion::SidebarModDock, ModDataSliceKey::Agents),
        ("decisions-inbox", ModRegion::TitlebarPill, ModDataSliceKey::Asks),
        ("mcp-hub", ModRegion::TitlebarPill, ModDataSliceKey::Mcp),
        ("usage-insights", ModRegion::TitlebarPill, ModDataSliceKey::Context),
    ] {
        let path = mods_root.join(id).join("mod.json");
        let bytes = fs::read(&path)
            .unwrap_or_else(|e| panic!("failed reading {}: {e}", path.display()));
        let parsed = parse_and_validate_mod_manifest(&bytes)
            .unwrap_or_else(|e| panic!("mod '{id}' failed strict validation: {e}"));
        assert_eq!(parsed.id, id);
        let slots = parsed.allowed_slots.as_deref().unwrap_or(&parsed.allowed_regions);
        assert!(slots.contains(&expected_slot), "mod '{id}' missing expected slot {expected_slot:?}");
        let slices = parsed.data_slices.as_deref().unwrap_or(&[]);
        assert!(slices.contains(&expected_slice), "mod '{id}' missing expected slice {expected_slice:?}");
    }
}

#[test]
fn mod_store_rejects_sha_mismatch_zip_slip_symlinks_disallowed_types_and_oversized_packs() {
    let tmp = TempTestDir::new("mod-security-gates");
    let mods_root = tmp.path.join("mods");

    let manifest_bytes = serde_json::to_vec(&sample_mod_manifest_value("agent-pulse", "1.0.0")).unwrap();
    let png_bytes = b"\x89PNG\r\n\x1a\n";

    let valid_zip = build_stored_zip(&[
        ZipInput::file("mod.json", &manifest_bytes),
        ZipInput::file("assets/icon.png", png_bytes),
    ]);

    // 1. SHA-256 mismatch rejected.
    let wrong_hash = "0".repeat(64);
    assert!(install_mod_pack_bytes_at(
        &mods_root,
        "agent-pulse",
        &wrong_hash,
        ModPackKind::Zip,
        &valid_zip,
    )
    .is_err());
    assert!(!mods_root.join("agent-pulse").exists());

    // 2. Zip-slip / absolute / backslash paths rejected.
    for bad_path in ["../evil.png", "/etc/evil.png", "C:\\evil.png", "assets\\evil.png"] {
        let bad_zip = build_stored_zip(&[
            ZipInput::file("mod.json", &manifest_bytes),
            ZipInput::file(bad_path, png_bytes),
        ]);
        assert!(install_mod_pack_bytes_at(
            &mods_root,
            "agent-pulse",
            &sha256_hex(&bad_zip),
            ModPackKind::Zip,
            &bad_zip,
        )
        .is_err());
    }

    // 3. Symlink entry rejected.
    let symlink_zip = build_stored_zip(&[
        ZipInput::file("mod.json", &manifest_bytes),
        ZipInput {
            name: "assets/icon.png",
            data: b"/etc/passwd",
            version_made_by: (3 << 8) | 20,
            external_attr: 0o120777 << 16,
            override_uncompressed_size: None,
        },
    ]);
    assert!(install_mod_pack_bytes_at(
        &mods_root,
        "agent-pulse",
        &sha256_hex(&symlink_zip),
        ModPackKind::Zip,
        &symlink_zip,
    )
    .is_err());

    // 4. Disallowed file types rejected.
    for bad_file in [
        "payload.js",
        "mod.mjs",
        "index.ts",
        "index.html",
        "style.css",
        "icon.svg",
        "bin.wasm",
        "run.exe",
        "hook.dll",
        "run.bat",
        "run.ps1",
        "run.sh",
        "template.json",
        "extra.json",
    ] {
        let bad_zip = build_stored_zip(&[
            ZipInput::file("mod.json", &manifest_bytes),
            ZipInput::file(bad_file, b"unsafe"),
        ]);
        assert!(
            install_mod_pack_bytes_at(
                &mods_root,
                "agent-pulse",
                &sha256_hex(&bad_zip),
                ModPackKind::Zip,
                &bad_zip,
            )
            .is_err(),
            "expected disallowed mod file '{bad_file}' to fail"
        );
    }

    // 5. Oversized archive (> 5 MiB) and zip-bomb (> 5 MiB unpacked) rejected.
    let oversized_archive = vec![0u8; MAX_MOD_ARCHIVE_BYTES + 1];
    assert!(install_mod_pack_bytes_at(
        &mods_root,
        "agent-pulse",
        &sha256_hex(&oversized_archive),
        ModPackKind::Zip,
        &oversized_archive,
    )
    .is_err());

    let bomb_zip = build_stored_zip(&[
        ZipInput::file("mod.json", &manifest_bytes),
        ZipInput {
            name: "assets/icon.png",
            data: png_bytes,
            version_made_by: (3 << 8) | 20,
            external_attr: 0o100644 << 16,
            override_uncompressed_size: Some((MAX_MOD_ARCHIVE_BYTES as u32) + 1),
        },
    ]);
    assert!(install_mod_pack_bytes_at(
        &mods_root,
        "agent-pulse",
        &sha256_hex(&bomb_zip),
        ModPackKind::Zip,
        &bomb_zip,
    )
    .is_err());

    // 6. Valid ZIP installs, lists, reads, and uninstalls cleanly.
    let installed = install_mod_pack_bytes_at(
        &mods_root,
        "agent-pulse",
        &sha256_hex(&valid_zip),
        ModPackKind::Zip,
        &valid_zip,
    )
    .expect("valid mod zip installs");
    assert_eq!(installed.id, "agent-pulse");
    assert_eq!(
        installed.disk_size_bytes,
        (manifest_bytes.len() + png_bytes.len()) as u64
    );

    let list = list_installed_mods_at(&mods_root).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].sha256, installed.sha256);

    let loaded = read_installed_mod_manifest_at(&mods_root, "agent-pulse").unwrap();
    assert_eq!(loaded.manifest.id, "agent-pulse");
    assert_eq!(loaded.manifest.widgets.len(), 1);

    let removed = uninstall_mod_pack_at(&mods_root, "agent-pulse").unwrap();
    assert!(removed.removed);
    assert!(!mods_root.join("agent-pulse").exists());
}

#[test]
fn mod_catalog_runs_full_lifecycle_and_rejects_untrusted_origins() {
    let tmp = TempTestDir::new("mod-catalog-lifecycle");
    let mods_root = tmp.path.join("mods");
    let feed_dir = tmp.path.join("feed");
    fs::create_dir_all(&feed_dir).unwrap();

    assert!(fetch_mod_catalog_at(&mods_root, Some("http://templates.kitecode.dev/v1/mods-catalog.json")).is_err());
    assert!(fetch_mod_catalog_at(&mods_root, Some("https://evil.example.com/mods-catalog.json")).is_err());
    assert_eq!(
        resolve_mod_catalog_feed_url(Some("https://templates.kitecode.dev/v1/custom-mods.json")),
        "https://templates.kitecode.dev/v1/custom-mods.json"
    );

    let mod_id = format!("cmd-mod-{}", Uuid::new_v4().simple());
    let v1_bytes = serde_json::to_vec_pretty(&sample_mod_manifest_value(&mod_id, "1.0.0")).unwrap();
    let v1_file = feed_dir.join("mod-v1.json");
    fs::write(&v1_file, &v1_bytes).unwrap();
    let v1_sha = sha256_hex(&v1_bytes);

    let v2_bytes = serde_json::to_vec_pretty(&sample_mod_manifest_value(&mod_id, "1.1.0")).unwrap();
    let v2_file = feed_dir.join("mod-v2.json");
    fs::write(&v2_file, &v2_bytes).unwrap();
    let v2_sha = sha256_hex(&v2_bytes);

    let catalog_path = feed_dir.join("mods-catalog.json");
    let write_feed = |version: &str, file: &str, size: usize, sha: &str| {
        let feed = json!({
            "schemaVersion": 1,
            "mods": [{
                "id": mod_id,
                "name": format!("Mod {mod_id}"),
                "version": version,
                "description": "Clean-room declarative workspace region mod.",
                "author": "Kite Code",
                "minKiteVersion": "0.1.0",
                "category": "telemetry",
                "runtimeKind": "declarative",
                "iconName": "activity",
                "allowedRegions": ["status-bar", "right-dock"],
                "defaultRegion": "status-bar",
                "dataSources": ["agents", "tasks"],
                "tags": ["telemetry", "agents"],
                "packKind": "manifest",
                "downloadUrl": file,
                "downloadSizeBytes": size,
                "sha256": sha
            }]
        });
        fs::write(&catalog_path, serde_json::to_vec_pretty(&feed).unwrap()).unwrap();
    };

    write_feed("1.0.0", "mod-v1.json", v1_bytes.len(), &v1_sha);
    let feed_url = to_file_url(&catalog_path);

    let fetched_v1 = fetch_mod_catalog_at(&mods_root, Some(&feed_url)).unwrap();
    assert!(!fetched_v1.offline_fallback);
    assert_eq!(fetched_v1.entries.len(), 1);
    assert!(!fetched_v1.entries[0].installed);
    assert!(!fetched_v1.entries[0].update_available);

    let installed_v1 = install_mod_from_catalog_at(&mods_root, &mod_id, Some(&feed_url)).unwrap();
    assert_eq!(installed_v1.version, "1.0.0");

    write_feed("1.1.0", "mod-v2.json", v2_bytes.len(), &v2_sha);
    let fetched_v2 = fetch_mod_catalog_at(&mods_root, Some(&feed_url)).unwrap();
    assert!(fetched_v2.entries[0].installed);
    assert_eq!(fetched_v2.entries[0].installed_version.as_deref(), Some("1.0.0"));
    assert!(fetched_v2.entries[0].update_available);

    let installed_v2 = install_mod_from_catalog_at(&mods_root, &mod_id, Some(&feed_url)).unwrap();
    assert_eq!(installed_v2.version, "1.1.0");
}

#[test]
fn mod_schema_allows_presentation_icon_and_panel_open_show_action() {
    let mut manifest = sample_mod_manifest_value("show-launcher", "1.0.0");
    manifest["iconName"] = json!("presentation");
    manifest["widgets"][0]["action"] = json!("panel.open:show");
    let bytes = serde_json::to_vec(&manifest).unwrap();
    let parsed = parse_and_validate_mod_manifest(&bytes).expect("show icon & action allowed");
    assert_eq!(parsed.icon_name, ModIconName::Presentation);
    assert_eq!(
        parsed.widgets[0].action.as_ref().and_then(|a| a.as_str()),
        Some("panel.open:show")
    );
}

#[test]
fn mod_schema_v2_validates_extended_slots_widgets_intents_config_and_real_semver() {
    let v2 = json!({
        "schemaVersion": 2,
        "id": "approvals-triage",
        "name": "Approvals Triage",
        "version": "2.0.0",
        "description": "Centralized approvals and attention queue across threads.",
        "author": "Kite Code",
        "minKiteVersion": CURRENT_KITE_VERSION,
        "category": "workflow",
        "runtimeKind": "declarative",
        "tags": ["approvals", "triage"],
        "iconName": "activity",
        "allowedRegions": [
            "right-dock",
            "bottom-drawer",
            "sidebar",
            "status-bar",
            "sidebar.top-bar",
            "sidebar.mod-dock",
            "sidebar.footer-slot",
            "thread-row.badge",
            "workspace-row.badge",
            "agent-row.badge",
            "composer.toolbar",
            "command-palette.commands"
        ],
        "defaultRegion": "sidebar.top-bar",
        "dataSources": [
            "quotas",
            "oddSpecs",
            "tasks",
            "skills",
            "git",
            "agents",
            "asks",
            "threads",
            "ports",
            "session"
        ],
        "widgets": [
            {
                "id": "asks-list",
                "kind": "item-list",
                "label": "Pending Asks",
                "itemsSource": "asks",
                "maxItems": 6,
                "itemAction": {
                    "kind": "approval.resolve",
                    "threadId": "{{item.threadId}}",
                    "requestId": "{{item.requestId}}",
                    "decision": "allowOnce"
                },
                "showWhen": {
                    "key": "asks.length",
                    "op": "gt",
                    "value": 0
                },
                "toneRules": [
                    {
                        "when": { "key": "asks.length", "op": "gte", "value": 3 },
                        "tone": "danger"
                    },
                    {
                        "when": { "key": "asks.length", "op": "gt", "value": 0 },
                        "tone": "warn"
                    }
                ]
            },
            {
                "id": "git-kv",
                "kind": "kv-grid",
                "label": "Git Summary",
                "dataKey": "git.branch",
                "action": "file.open:odd/tasks/layouts-and-mods-v2-platform.md"
            },
            {
                "id": "quota-spark",
                "kind": "sparkline",
                "label": "Quota Trend",
                "dataKey": "quotas.lowestRemainingPct",
                "action": {
                    "kind": "url.openBrowser",
                    "url": "http://localhost:5173/dashboard"
                }
            },
            {
                "id": "quick-prompt",
                "kind": "action-bar",
                "label": "Continue",
                "action": {
                    "kind": "prompt.insert",
                    "text": "Continue task {{item.title}}"
                }
            },
            {
                "id": "focus-links",
                "kind": "status-pill",
                "label": "Open Dock",
                "action": "mod.openDock:approvals-triage"
            }
        ],
        "configSchema": [
            {
                "key": "autoCollapse",
                "label": "Auto collapse when empty",
                "kind": "boolean",
                "defaultValue": true,
                "scope": "global"
            },
            {
                "key": "densityMode",
                "label": "Density",
                "kind": "enum",
                "defaultValue": "compact",
                "options": [
                    { "value": "compact", "label": "Compact" },
                    { "value": "comfortable", "label": "Comfortable" }
                ],
                "scope": "workspace"
            },
            {
                "key": "maxVisible",
                "label": "Max visible items",
                "kind": "number",
                "defaultValue": 5,
                "min": 1,
                "max": 8
            },
            {
                "key": "branchFilter",
                "label": "Branch filter",
                "kind": "string",
                "defaultValue": ""
            }
        ]
    });

    let parsed = parse_and_validate_mod_manifest(&serde_json::to_vec(&v2).unwrap())
        .expect("full v2 manifest should validate");
    assert_eq!(parsed.schema_version, 2);
    assert_eq!(parsed.allowed_regions.len(), 12);
    assert_eq!(parsed.default_region, ModRegion::SidebarTopBar);
    assert_eq!(parsed.data_sources.len(), 10);
    assert!(parsed.data_sources.contains(&ModDataSource::OddSpecs));
    assert_eq!(parsed.widgets[0].items_source, Some(ModDataSliceKey::Asks));
    assert_eq!(parsed.widgets[0].max_items, Some(6));
    assert_eq!(parsed.widgets[1].kind, ModWidgetKind::KvGrid);
    assert_eq!(parsed.widgets[2].kind, ModWidgetKind::Sparkline);
    assert_eq!(parsed.config_schema.len(), 4);

    // Real semver comparison checks.
    assert_eq!(
        compare_semver(
            &parse_semver("a", "0.1.105-rc.1").unwrap(),
            &parse_semver("b", "0.1.105").unwrap()
        ),
        std::cmp::Ordering::Less
    );
    assert_eq!(
        compare_semver(
            &parse_semver("a", "0.1.105+build.1").unwrap(),
            &parse_semver("b", "0.1.105+build.99").unwrap()
        ),
        std::cmp::Ordering::Equal
    );
    assert!(check_min_kite_version("0.1.0", "0.1.105").is_ok());
    assert!(check_min_kite_version("0.1.105", "0.1.105").is_ok());
    let too_new_err = check_min_kite_version("0.2.0", "0.1.105").unwrap_err();
    assert!(too_new_err.contains("0.2.0") && too_new_err.contains("0.1.105"));

    let mut future_mod = v2.clone();
    future_mod["minKiteVersion"] = json!("99.0.0");
    let err = parse_and_validate_mod_manifest(&serde_json::to_vec(&future_mod).unwrap())
        .expect_err("minKiteVersion > current must fail");
    assert!(err.contains("99.0.0") && err.contains(CURRENT_KITE_VERSION));

    // Reject maxItems = 0 or > 8.
    for bad_max in [0, 9, 25] {
        let mut m = v2.clone();
        m["widgets"][0]["maxItems"] = json!(bad_max);
        assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&m).unwrap()).is_err());
    }

    // Reject unsafe url.openBrowser schemes (javascript:, data:, file:, non-local http://).
    for bad_url in [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///C:/Windows/win.ini",
        "http://evil.example.com/phish",
    ] {
        let mut m = v2.clone();
        m["widgets"][2]["action"] = json!({ "kind": "url.openBrowser", "url": bad_url });
        assert!(
            parse_and_validate_mod_manifest(&serde_json::to_vec(&m).unwrap()).is_err(),
            "expected bad url '{bad_url}' to fail"
        );
    }

    // Reject file.open traversal and disallowed command.run.
    let mut bad_file = v2.clone();
    bad_file["widgets"][1]["action"] = json!("file.open:../../etc/passwd");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&bad_file).unwrap()).is_err());

    let mut bad_cmd = v2.clone();
    bad_cmd["widgets"][1]["action"] = json!({ "kind": "command.run", "command": "rm -rf /" });
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&bad_cmd).unwrap()).is_err());

    // Reject invalid configSchema values (out-of-range number, mismatched enum, duplicate key).
    let mut bad_num = v2.clone();
    bad_num["configSchema"][2]["defaultValue"] = json!(99);
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&bad_num).unwrap()).is_err());

    let mut bad_enum = v2.clone();
    bad_enum["configSchema"][1]["defaultValue"] = json!("unknown-mode");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&bad_enum).unwrap()).is_err());

    let mut dup_cfg = v2;
    dup_cfg["configSchema"][3]["key"] = json!("autoCollapse");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&dup_cfg).unwrap()).is_err());
}

#[test]
fn mod_state_persists_global_and_workspace_scopes_and_cleans_up_on_uninstall() {
    let tmp = TempTestDir::new("mod-state-lifecycle");
    let mods_root = tmp.path.join("mods");

    // Empty read returns empty map without error.
    let empty = read_mod_state_at(&mods_root, "odd-tracker", None).unwrap();
    assert!(empty.values.is_empty());
    assert_eq!(empty.updated_at_ms, 0);

    // Install a valid mod so we can test uninstall cleanup.
    let manifest_bytes =
        serde_json::to_vec_pretty(&sample_mod_manifest_value("odd-tracker", "1.0.0")).unwrap();
    install_mod_pack_bytes_at(
        &mods_root,
        "odd-tracker",
        &sha256_hex(&manifest_bytes),
        ModPackKind::Manifest,
        &manifest_bytes,
    )
    .expect("install mod");

    // Write global + two workspace scopes.
    let mut global_vals = serde_json::Map::new();
    global_vals.insert("includeInternal".to_string(), json!(true));
    let saved_global = write_mod_state_at(&mods_root, "odd-tracker", global_vals, None).unwrap();
    assert_eq!(saved_global.values.get("includeInternal"), Some(&json!(true)));
    assert!(mod_state_path_at(&mods_root).is_file());

    let mut ws_a_vals = serde_json::Map::new();
    ws_a_vals.insert("includeInternal".to_string(), json!(false));
    write_mod_state_at(&mods_root, "odd-tracker", ws_a_vals, Some("ws-alpha")).unwrap();

    let mut ws_b_vals = serde_json::Map::new();
    ws_b_vals.insert("pinnedOnly".to_string(), json!(true));
    write_mod_state_at(&mods_root, "odd-tracker", ws_b_vals, Some("ws-beta")).unwrap();

    // Another mod's state must remain untouched when odd-tracker is uninstalled.
    let mut other_vals = serde_json::Map::new();
    other_vals.insert("theme".to_string(), json!("compact"));
    write_mod_state_at(&mods_root, "agent-pulse", other_vals, None).unwrap();

    // state.json must NOT produce a broken-pack warning in list_installed_mods_with_warnings_at.
    let inventory = list_installed_mods_with_warnings_at(&mods_root).unwrap();
    assert_eq!(inventory.mods.len(), 1);
    assert!(inventory.warnings.is_empty());

    // Delete single workspace scope only.
    let del_ws = delete_mod_state_at(&mods_root, "odd-tracker", Some("ws-alpha")).unwrap();
    assert!(del_ws.removed);
    assert!(read_mod_state_at(&mods_root, "odd-tracker", Some("ws-alpha"))
        .unwrap()
        .values
        .is_empty());
    assert_eq!(
        read_mod_state_at(&mods_root, "odd-tracker", Some("ws-beta"))
            .unwrap()
            .values
            .get("pinnedOnly"),
        Some(&json!(true))
    );

    // Reject prototype-pollution keys and reserved mod ids.
    let mut proto_map = serde_json::Map::new();
    proto_map.insert("__proto__".to_string(), json!("bad"));
    assert!(write_mod_state_at(&mods_root, "odd-tracker", proto_map, None).is_err());
    assert!(read_mod_state_at(&mods_root, "default", None).is_err());

    // Uninstalling odd-tracker automatically purges ALL global + workspace state for it!
    let removed = uninstall_mod_pack_at(&mods_root, "odd-tracker").unwrap();
    assert!(removed.removed);
    assert!(read_mod_state_at(&mods_root, "odd-tracker", None)
        .unwrap()
        .values
        .is_empty());
    assert!(read_mod_state_at(&mods_root, "odd-tracker", Some("ws-beta"))
        .unwrap()
        .values
        .is_empty());

    // Unrelated mod state remains intact.
    assert_eq!(
        read_mod_state_at(&mods_root, "agent-pulse", None)
            .unwrap()
            .values
            .get("theme"),
        Some(&json!("compact"))
    );
}

#[test]
fn catalogs_provide_bundled_offline_fallback_and_store_surfaces_warnings_and_sideload() {
    let tmp = TempTestDir::new("hardening-sideload");
    let templates_root = tmp.path.join("templates");
    let mods_root = tmp.path.join("mods");

    // 1. Bundled offline fallback catalogs contain validated entries & reconcile installed state.
    let offline_templates =
        fetch_template_catalog_at(&templates_root, Some(BUNDLED_OFFLINE_TEMPLATE_SOURCE)).unwrap();
    assert!(offline_templates.offline);
    assert_eq!(offline_templates.entries.len(), 5);
    assert!(offline_templates.entries.iter().any(|e| e.id == "board"));
    assert!(offline_templates.entries.iter().any(|e| e.id == "plans"));
    assert!(offline_templates.entries.iter().any(|e| e.id == "threads"));
    assert!(offline_templates.entries.iter().any(|e| e.id == "workbench"));
    assert!(offline_templates.entries.iter().any(|e| e.id == "zen"));
    for entry in &offline_templates.entries {
        let preview_url = entry
            .preview_image_url
            .as_deref()
            .expect("offline layout entry has previewImageUrl");
        assert!(
            preview_url.starts_with("https://templates.kitecode.dev/v1/previews/layouts/"),
            "unexpected layout previewImageUrl: {preview_url}"
        );
        let preview_map = entry
            .preview_images
            .as_ref()
            .expect("offline layout entry has previewImages");
        assert!(
            !preview_map.is_empty() && preview_map.contains_key("default"),
            "offline layout entry '{}' missing default previewImages entry",
            entry.id
        );
        let preview_sha = entry
            .preview_image_sha256
            .as_deref()
            .expect("offline layout entry has previewImageSha256");
        assert_eq!(preview_sha.len(), 64);
        assert!(preview_sha.bytes().all(|b| b.is_ascii_hexdigit()));
    }
    assert_eq!(
        bundled_offline_template_entries(&[]).len(),
        offline_templates.entries.len()
    );

    let offline_mods =
        fetch_mod_catalog_at(&mods_root, Some(BUNDLED_OFFLINE_MOD_SOURCE)).unwrap();
    assert!(offline_mods.offline_fallback);
    assert_eq!(offline_mods.entries.len(), 11);
    for expected_id in [
        "browser-annotator",
        "database-explorer",
        "decisions-inbox",
        "git-workbench",
        "interactive-docs",
        "kite-verse",
        "mcp-hub",
        "plan-blueprint-map",
        "quick-notes",
        "services-hub",
        "usage-insights",
    ] {
        assert!(
            offline_mods.entries.iter().any(|e| e.id == expected_id),
            "offline mod catalog missing '{expected_id}'"
        );
    }
    for ghost_id in [
        "agent-pulse",
        "agent-trail",
        "git-worktree-pulse",
        "quality-gate-pulse",
        "context-cost-meter",
        "session-radar",
        "swarm-mini-tree",
        "agent-radar",
        "approvals-triage",
        "context-radar",
        "focus-timer",
        "git-timeline",
        "local-ports-watcher",
        "prompt-deck",
        "scratchpad",
        "scripts-runner",
    ] {
        assert!(
            !offline_mods.entries.iter().any(|e| e.id == ghost_id),
            "ghost or retired mod '{ghost_id}' must not appear in offline mod catalog"
        );
    }
    for entry in &offline_mods.entries {
        let preview_url = entry
            .preview_image_url
            .as_deref()
            .expect("offline mod entry has previewImageUrl");
        assert!(
            preview_url.starts_with("https://templates.kitecode.dev/v1/previews/mods/"),
            "unexpected mod previewImageUrl: {preview_url}"
        );
        let preview_map = entry
            .preview_images
            .as_ref()
            .expect("offline mod entry has previewImages");
        assert!(
            !preview_map.is_empty() && preview_map.contains_key("default"),
            "offline mod entry '{}' missing default previewImages entry",
            entry.id
        );
        let preview_sha = entry
            .preview_image_sha256
            .as_deref()
            .expect("offline mod entry has previewImageSha256");
        assert_eq!(preview_sha.len(), 64);
        assert!(preview_sha.bytes().all(|b| b.is_ascii_hexdigit()));
    }
    assert_eq!(
        bundled_offline_mod_entries(&[]).len(),
        offline_mods.entries.len()
    );

    let direct_tpl = fetch_bundled_offline_template_catalog_at(&templates_root, None).unwrap();
    assert!(direct_tpl.offline && !direct_tpl.entries.is_empty());
    let direct_mod = fetch_bundled_offline_mod_catalog_at(&mods_root, None).unwrap();
    assert!(direct_mod.offline_fallback && !direct_mod.entries.is_empty());

    // 2. Sideload valid local folder with mod.json + static raster asset.
    let valid_folder = tmp.path.join("local-sideload-ok");
    fs::create_dir_all(valid_folder.join("assets")).unwrap();
    let sideload_manifest = sample_mod_manifest_value("local-pulse", "1.0.0");
    fs::write(
        valid_folder.join("mod.json"),
        serde_json::to_vec_pretty(&sideload_manifest).unwrap(),
    )
    .unwrap();
    fs::write(valid_folder.join("assets").join("badge.png"), b"\x89PNG\r\n\x1a\n").unwrap();

    let sideloaded = sideload_local_mod_pack_at(&mods_root, &valid_folder)
        .expect("valid local mod folder sideloads");
    assert_eq!(sideloaded.id, "local-pulse");
    assert!(mods_root.join("local-pulse").join("mod.json").is_file());
    assert!(mods_root
        .join("local-pulse")
        .join("assets")
        .join("badge.png")
        .is_file());

    // 3. Sideload rejects folder containing disallowed JS file, missing mod.json, or future semver.
    let js_folder = tmp.path.join("local-sideload-js");
    fs::create_dir_all(&js_folder).unwrap();
    fs::write(
        js_folder.join("mod.json"),
        serde_json::to_vec_pretty(&sample_mod_manifest_value("evil-js", "1.0.0")).unwrap(),
    )
    .unwrap();
    fs::write(js_folder.join("inject.js"), b"alert(1)").unwrap();
    assert!(sideload_local_mod_pack_at(&mods_root, &js_folder).is_err());
    assert!(!mods_root.join("evil-js").exists());

    let missing_manifest_folder = tmp.path.join("local-sideload-empty");
    fs::create_dir_all(&missing_manifest_folder).unwrap();
    assert!(sideload_local_mod_pack_at(&mods_root, &missing_manifest_folder).is_err());

    let future_folder = tmp.path.join("local-sideload-future");
    fs::create_dir_all(&future_folder).unwrap();
    let mut future_manifest = sample_mod_manifest_value("future-mod", "1.0.0");
    future_manifest["minKiteVersion"] = json!("99.0.0");
    fs::write(
        future_folder.join("mod.json"),
        serde_json::to_vec_pretty(&future_manifest).unwrap(),
    )
    .unwrap();
    assert!(sideload_local_mod_pack_at(&mods_root, &future_folder).is_err());

    // 4. Broken installed packs surface clear warnings while valid packs still list cleanly.
    let broken_json_dir = mods_root.join("broken-json");
    fs::create_dir_all(&broken_json_dir).unwrap();
    fs::write(broken_json_dir.join("mod.json"), b"{ not valid json").unwrap();

    let mismatch_dir = mods_root.join("wrong-slug-dir");
    fs::create_dir_all(&mismatch_dir).unwrap();
    fs::write(
        mismatch_dir.join("mod.json"),
        serde_json::to_vec_pretty(&sample_mod_manifest_value("actual-slug", "1.0.0")).unwrap(),
    )
    .unwrap();

    let inventory = list_installed_mods_with_warnings_at(&mods_root).unwrap();
    assert_eq!(inventory.mods.len(), 1);
    assert_eq!(inventory.mods[0].id, "local-pulse");
    assert_eq!(inventory.warnings.len(), 2);
    assert!(inventory.warnings.iter().any(|w| w.dir_name == "broken-json"));
    assert!(inventory.warnings.iter().any(|w| w.dir_name == "wrong-slug-dir"));

    // Backward-compatible list_installed_mods_at still returns only the valid Vec<InstalledModDto>.
    let compat_list = list_installed_mods_at(&mods_root).unwrap();
    assert_eq!(compat_list.len(), 1);
    assert_eq!(compat_list[0].id, "local-pulse");
}

fn minimal_webp_bytes() -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&12u32.to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(b"VP8 ");
    out.extend_from_slice(&0u32.to_le_bytes());
    out
}

fn minimal_png_bytes() -> Vec<u8> {
    vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]
}

#[test]
fn preview_metadata_schema_and_catalog_parity_accepts_valid_and_rejects_unsafe() {
    let sha = "a".repeat(64);

    // 1. Template manifest accepts relative previewImageUrl, allowlisted previewImages, and sha256.
    let mut tpl = sample_manifest_value("focus-preview", "2.0.0", false);
    tpl["preview"]["previewImageUrl"] = json!("previews/layouts/focus-preview.webp");
    tpl["preview"]["previewImages"] = json!({
        "default": "previews/layouts/focus-preview.webp",
        "thread": "previews/layouts/focus-preview.webp",
        "code": "https://templates.kitecode.dev/v1/previews/layouts/focus-preview--code.webp"
    });
    tpl["preview"]["previewImageSha256"] = json!(sha.to_uppercase());
    let parsed_tpl = parse_and_validate_manifest(&serde_json::to_vec(&tpl).unwrap(), false)
        .expect("template manifest with relative previewImageUrl and previewImages validates");
    assert_eq!(
        parsed_tpl.preview.preview_image_url.as_deref(),
        Some("previews/layouts/focus-preview.webp")
    );
    assert_eq!(
        parsed_tpl
            .preview
            .preview_images
            .as_ref()
            .and_then(|m| m.get("code"))
            .map(String::as_str),
        Some("https://templates.kitecode.dev/v1/previews/layouts/focus-preview--code.webp")
    );

    // Rejects unknown variant key, traversal, javascript:, data:, untrusted https host, and bad sha256.
    let mut bad_variant = tpl.clone();
    bad_variant["preview"]["previewImages"] = json!({ "invalid-region": "previews/layouts/x.webp" });
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_variant).unwrap(), false).is_err());

    for bad_ref in [
        "../secret.webp",
        "previews/../secret.webp",
        "javascript:alert(1)",
        "data:image/webp;base64,AA==",
        "https://evil.example/x.webp",
        "http://templates.kitecode.dev/x.webp",
    ] {
        let mut bad_map = tpl.clone();
        bad_map["preview"]["previewImages"] = json!({ "default": bad_ref });
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad_map).unwrap(), false).is_err(),
            "expected template previewImages value '{bad_ref}' to be rejected"
        );
    }

    let mut bad_sha = tpl.clone();
    bad_sha["preview"]["previewImageSha256"] = json!("not-a-sha256");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_sha).unwrap(), false).is_err());

    // 2. Mod manifest accepts previewImageUrl, previewImages, and previewImageSha256.
    let mut mod_json = sample_mod_manifest_value("focus-timer", "2.0.0");
    mod_json["previewImageUrl"] = json!("previews/mods/focus-timer.webp");
    mod_json["previewImages"] = json!({
        "default": "previews/mods/focus-timer.webp",
        "right-dock": "previews/mods/focus-timer.webp",
        "sidebar": "previews/mods/focus-timer--sidebar.webp",
        "status-bar": "https://cdn.kitecode.dev/v1/previews/mods/focus-timer--status-bar.webp"
    });
    mod_json["previewImageSha256"] = json!(sha);
    let parsed_mod = parse_and_validate_mod_manifest(&serde_json::to_vec(&mod_json).unwrap())
        .expect("mod manifest with preview metadata validates");
    assert_eq!(
        parsed_mod.preview_image_url.as_deref(),
        Some("previews/mods/focus-timer.webp")
    );
    assert_eq!(parsed_mod.preview_images.as_ref().map(|m| m.len()), Some(4));

    let mut bad_mod_variant = mod_json.clone();
    bad_mod_variant["previewImages"] = json!({ "bottom-secret": "previews/mods/focus-timer.webp" });
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&bad_mod_variant).unwrap()).is_err());

    let mut bad_mod_url = mod_json.clone();
    bad_mod_url["previewImageUrl"] = json!("https://untrusted.example/mod.webp");
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&bad_mod_url).unwrap()).is_err());

    // 3. Template & Mod local catalog feeds preserve relative previewImageUrl + previewImages.
    let tmp = TempTestDir::new("preview-catalog-parity");
    let tpl_pack_bytes = serde_json::to_vec(&tpl).unwrap();
    let tpl_pack_sha = sha256_hex(&tpl_pack_bytes);
    fs::write(tmp.path.join("focus-preview.json"), &tpl_pack_bytes).unwrap();
    let tpl_feed_path = tmp.path.join("catalog.json");
    fs::write(
        &tpl_feed_path,
        serde_json::to_vec_pretty(&json!({
            "schemaVersion": 2,
            "templates": [{
                "id": "focus-preview",
                "name": "Focus Preview",
                "version": "2.0.0",
                "description": "Catalog preview parity check.",
                "packKind": "manifest",
                "downloadUrl": "focus-preview.json",
                "downloadSizeBytes": tpl_pack_bytes.len(),
                "sha256": tpl_pack_sha,
                "previewImageUrl": "previews/layouts/focus-preview.webp",
                "previewImages": {
                    "default": "previews/layouts/focus-preview.webp",
                    "code": "previews/layouts/focus-preview--code.webp"
                },
                "previewImageSha256": sha,
                "wireframe": { "surfaceStyle": "islands" },
                "swatches": ["#090a0c", "#5c8fff"]
            }]
        }))
        .unwrap(),
    )
    .unwrap();
    let tpl_catalog = fetch_template_catalog_at(
        &tmp.path.join("templates"),
        Some(&to_file_url(&tpl_feed_path)),
    )
    .expect("template catalog with relative previewImageUrl parses");
    assert_eq!(tpl_catalog.entries.len(), 1);
    assert_eq!(
        tpl_catalog.entries[0].preview_image_url.as_deref(),
        Some("previews/layouts/focus-preview.webp")
    );
    assert_eq!(
        tpl_catalog.entries[0]
            .preview_images
            .as_ref()
            .and_then(|m| m.get("code"))
            .map(String::as_str),
        Some("previews/layouts/focus-preview--code.webp")
    );
    assert_eq!(
        tpl_catalog.entries[0].preview_image_sha256.as_deref(),
        Some(sha.as_str())
    );

    let mod_pack_bytes = serde_json::to_vec(&mod_json).unwrap();
    let mod_pack_sha = sha256_hex(&mod_pack_bytes);
    fs::write(tmp.path.join("focus-timer.json"), &mod_pack_bytes).unwrap();
    let mod_feed_path = tmp.path.join("mods-catalog.json");
    fs::write(
        &mod_feed_path,
        serde_json::to_vec_pretty(&json!({
            "schemaVersion": 2,
            "mods": [{
                "id": "focus-timer",
                "name": "Focus Timer",
                "version": "2.0.0",
                "description": "Mod catalog preview parity check.",
                "author": "Kite Code",
                "minKiteVersion": "0.1.0",
                "category": "workflow",
                "runtimeKind": "declarative",
                "iconName": "timer",
                "allowedRegions": ["right-dock", "sidebar"],
                "defaultRegion": "right-dock",
                "dataSources": ["workspace"],
                "tags": ["focus"],
                "packKind": "manifest",
                "downloadUrl": "focus-timer.json",
                "downloadSizeBytes": mod_pack_bytes.len(),
                "sha256": mod_pack_sha,
                "previewImageUrl": "previews/mods/focus-timer.webp",
                "previewImages": {
                    "default": "previews/mods/focus-timer.webp",
                    "sidebar": "previews/mods/focus-timer--sidebar.webp"
                },
                "previewImageSha256": sha
            }]
        }))
        .unwrap(),
    )
    .unwrap();
    let mod_catalog = fetch_mod_catalog_at(
        &tmp.path.join("mods"),
        Some(&to_file_url(&mod_feed_path)),
    )
    .expect("mod catalog with relative previewImageUrl parses");
    assert_eq!(mod_catalog.entries.len(), 1);
    assert_eq!(
        mod_catalog.entries[0].preview_image_url.as_deref(),
        Some("previews/mods/focus-timer.webp")
    );
    assert_eq!(
        mod_catalog.entries[0]
            .preview_images
            .as_ref()
            .and_then(|m| m.get("sidebar"))
            .map(String::as_str),
        Some("previews/mods/focus-timer--sidebar.webp")
    );
}

#[test]
fn read_gallery_preview_image_enforces_security_boundaries_and_resolution_cascade() {
    let tmp = TempTestDir::new("gallery-preview-ipc");
    let dist_previews = tmp.path.join("dist-previews");
    let templates_root = tmp.path.join("templates");
    let mods_root = tmp.path.join("mods");
    let cache_root = tmp.path.join("cache");
    fs::create_dir_all(dist_previews.join("layouts")).unwrap();
    fs::create_dir_all(dist_previews.join("mods")).unwrap();
    fs::create_dir_all(&templates_root).unwrap();
    fs::create_dir_all(&mods_root).unwrap();
    fs::create_dir_all(&cache_root).unwrap();

    let roots = PreviewImageRoots {
        dist_previews_root: Some(dist_previews.clone()),
        templates_root: templates_root.clone(),
        mods_root: mods_root.clone(),
        characters_root: tmp.path.join("characters"),
        wallpapers_root: tmp.path.join("wallpapers"),
        cache_root: cache_root.clone(),
    };

    let webp = minimal_webp_bytes();
    let png = minimal_png_bytes();

    // 1. Magic-byte & size cap validation.
    assert_eq!(detect_preview_image_mime(&webp).unwrap(), "image/webp");
    assert_eq!(detect_preview_image_mime(&png).unwrap(), "image/png");
    assert!(detect_preview_image_mime(b"<svg onload=alert(1)></svg>").is_err());
    assert!(detect_preview_image_mime(b"").is_err());
    let mut oversized = minimal_webp_bytes();
    oversized.resize(MAX_PREVIEW_IMAGE_BYTES + 1, 0);
    assert!(detect_preview_image_mime(&oversized).is_err());

    // 2. Fail-loud input & traversal guards.
    assert!(read_gallery_preview_image_at(&roots, "theme", "default", None, None, None).is_err());
    assert!(read_gallery_preview_image_at(&roots, "mod", "default", None, None, None).is_err());
    assert!(read_gallery_preview_image_at(&roots, "layout", "../escape", None, None, None).is_err());
    assert!(read_gallery_preview_image_at(&roots, "layout", "a/b", None, None, None).is_err());
    assert!(read_gallery_preview_image_at(&roots, "layout", "default", Some("bogus"), None, None).is_err());
    assert!(read_gallery_preview_image_at(
        &roots,
        "layout",
        "default",
        None,
        Some("https://evil.example/preview.webp"),
        None,
    )
    .is_err());
    assert!(read_gallery_preview_image_at(
        &roots,
        "layout",
        "default",
        None,
        Some("javascript:alert(1)"),
        None,
    )
    .is_err());
    let outside_file = tmp.path.join("outside.webp");
    fs::write(&outside_file, &webp).unwrap();
    assert!(read_gallery_preview_image_at(
        &roots,
        "layout",
        "default",
        None,
        Some(&to_file_url(&outside_file)),
        None,
    )
    .is_err());

    // 3. Step 1: local-dist resolution + variant mapping (no silent wrong-variant substitution).
    fs::write(dist_previews.join("layouts").join("default.webp"), &webp).unwrap();
    fs::write(dist_previews.join("layouts").join("focus-studio.webp"), &webp).unwrap();
    fs::write(dist_previews.join("layouts").join("focus-studio--code.png"), &png).unwrap();

    let default_dto = read_gallery_preview_image_at(&roots, "layout", "default", None, None, None)
        .unwrap()
        .expect("default layout preview resolves from local-dist");
    assert_eq!(default_dto.source, "local-dist");
    assert_eq!(default_dto.mime_type, "image/webp");
    assert_eq!(default_dto.variant, "default");
    assert!(default_dto.data_url.starts_with("data:image/webp;base64,"));

    // Thread variant falls back cleanly to base layout capture; code variant only matches --code.
    let thread_dto =
        read_gallery_preview_image_at(&roots, "layout", "focus-studio", Some("thread"), None, None)
            .unwrap()
            .expect("thread variant falls back to base focus-studio.webp");
    assert_eq!(thread_dto.mime_type, "image/webp");
    assert_eq!(thread_dto.variant, "thread");

    let code_dto =
        read_gallery_preview_image_at(&roots, "layout", "focus-studio", Some("code"), None, None)
            .unwrap()
            .expect("code variant loads focus-studio--code.png");
    assert_eq!(code_dto.mime_type, "image/png");
    assert_eq!(code_dto.variant, "code");

    let missing_default_code =
        read_gallery_preview_image_at(&roots, "layout", "default", Some("code"), None, None).unwrap();
    assert!(
        missing_default_code.is_none(),
        "missing code variant must NOT silently substitute default.webp"
    );

    // file:// strictly inside dist_previews succeeds.
    let inside_file_url = to_file_url(&dist_previews.join("layouts").join("default.webp"));
    let inside_dto =
        read_gallery_preview_image_at(&roots, "layout", "default", None, Some(&inside_file_url), None)
            .unwrap()
            .expect("file:// inside dist/previews resolves");
    assert_eq!(inside_dto.source, "local-dist");

    // 4. Step 2: installed-pack resolution + non-image rejection.
    let installed_mod_dir = mods_root.join("local-pulse");
    fs::create_dir_all(&installed_mod_dir).unwrap();
    fs::write(installed_mod_dir.join("preview.webp"), &webp).unwrap();
    fs::write(installed_mod_dir.join("preview--sidebar.png"), &png).unwrap();

    let mod_dock =
        read_gallery_preview_image_at(&roots, "mod", "local-pulse", Some("right-dock"), None, None)
            .unwrap()
            .expect("right-dock falls back to installed preview.webp");
    assert_eq!(mod_dock.source, "installed-pack");
    assert_eq!(mod_dock.mime_type, "image/webp");

    let mod_sidebar =
        read_gallery_preview_image_at(&roots, "mod", "local-pulse", Some("sidebar"), None, None)
            .unwrap()
            .expect("sidebar resolves preview--sidebar.png");
    assert_eq!(mod_sidebar.source, "installed-pack");
    assert_eq!(mod_sidebar.mime_type, "image/png");

    assert!(
        read_gallery_preview_image_at(&roots, "mod", "local-pulse", Some("status-bar"), None, None)
            .unwrap()
            .is_none()
    );

    // Spoofed HTML bytes disguised as preview.png fail magic-byte guard.
    let spoofed_dir = mods_root.join("spoofed-mod");
    fs::create_dir_all(&spoofed_dir).unwrap();
    fs::write(spoofed_dir.join("preview.png"), b"<html>not a png</html>").unwrap();
    assert!(read_gallery_preview_image_at(&roots, "mod", "spoofed-mod", None, None, None).is_err());

    // 5. Step 3 & Step 4: trusted HTTPS fetch -> atomic disk cache -> subsequent cache hit.
    let trusted_url = "https://templates.kitecode.dev/v1/previews/mods/remote-mod.webp";
    let mut fetch_calls = 0usize;
    let remote_dto = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "mod",
        "remote-mod",
        Some("default"),
        Some(trusted_url),
        None,
        |url, timeout, max_bytes| {
            fetch_calls += 1;
            assert_eq!(url, trusted_url);
            assert_eq!(timeout, 15);
            assert_eq!(max_bytes, MAX_PREVIEW_IMAGE_BYTES);
            Ok(webp.clone())
        },
    )
    .unwrap()
    .expect("remote trusted HTTPS fetch returns image");
    assert_eq!(fetch_calls, 1);
    assert_eq!(remote_dto.source, "remote");
    assert!(cache_root.join("mods").join("remote-mod").join("remote-mod.webp").is_file());

    // Second call hits AppData disk cache without invoking fetcher.
    let cached_dto = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "mod",
        "remote-mod",
        Some("default"),
        Some(trusted_url),
        None,
        |_url, _t, _m| panic!("fetcher should not be called on cache hit"),
    )
    .unwrap()
    .expect("subsequent call resolves from disk cache");
    assert_eq!(cached_dto.source, "cache");
    assert_eq!(cached_dto.data_url, remote_dto.data_url);

    // Offline / 404 remote degrades cleanly to Ok(None); PayloadLimit / bad magic fails loud.
    let offline = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "mod",
        "offline-mod",
        None,
        Some("https://templates.kitecode.dev/v1/previews/mods/offline-mod.webp"),
        None,
        |_, _, _| Err(HttpFetchError::HttpStatus("HTTP 404".to_string())),
    )
    .unwrap();
    assert!(offline.is_none());

    assert!(read_gallery_preview_image_at_with_fetcher(
        &roots,
        "mod",
        "bad-remote-mod",
        None,
        Some("https://templates.kitecode.dev/v1/previews/mods/bad-remote-mod.webp"),
        None,
        |_, _, _| Ok(b"<svg></svg>".to_vec()),
    )
    .is_err());
}

#[test]
fn template_schema_v2_accepts_agent_board_review_studio_and_files_first_enums() {
    use crate::schema::{SidebarMode, StagePreset};

    let mut agent_kanban = sample_manifest_value("agent-kanban", "2.0.0", false);
    agent_kanban["schemaVersion"] = json!(2);
    agent_kanban["preview"]["wireframe"]["stagePreset"] = json!("agent-board");
    agent_kanban["preview"]["wireframe"]["sidebarMode"] = json!("icon-rail");
    agent_kanban["layout"]["stagePreset"] = json!("agent-board");
    agent_kanban["layout"]["sidebarMode"] = json!("icon-rail");

    let parsed_agent = parse_and_validate_manifest(&serde_json::to_vec(&agent_kanban).unwrap(), false)
        .expect("agent-board stagePreset should parse");
    assert_eq!(parsed_agent.layout.stage_preset, Some(StagePreset::AgentBoard));
    assert_eq!(
        parsed_agent.preview.wireframe.stage_preset,
        Some(StagePreset::AgentBoard)
    );

    let mut ide_workbench = sample_manifest_value("ide-workbench", "2.0.0", false);
    ide_workbench["schemaVersion"] = json!(2);
    ide_workbench["preview"]["wireframe"]["sidebarMode"] = json!("files-first");
    ide_workbench["layout"]["sidebarMode"] = json!("files-first");
    ide_workbench["layout"]["stageArrangement"] = json!("split-pair");
    ide_workbench["options"] = json!([
        {
            "id": "sidebar-mode",
            "label": "Sidebar",
            "kind": "choice",
            "defaultValue": "files-first",
            "choices": [
                {
                    "value": "files-first",
                    "label": "Files First",
                    "patch": { "sidebarMode": "files-first" }
                },
                {
                    "value": "workspace-tree",
                    "label": "Workspaces",
                    "patch": { "sidebarMode": "workspace-tree" }
                }
            ]
        }
    ]);

    let parsed_ide = parse_and_validate_manifest(&serde_json::to_vec(&ide_workbench).unwrap(), false)
        .expect("files-first sidebarMode should parse");
    assert_eq!(parsed_ide.layout.sidebar_mode, Some(SidebarMode::FilesFirst));
    assert_eq!(
        parsed_ide.preview.wireframe.sidebar_mode,
        Some(SidebarMode::FilesFirst)
    );

    let mut review_studio = sample_manifest_value("review-studio", "2.0.0", false);
    review_studio["schemaVersion"] = json!(2);
    review_studio["preview"]["wireframe"]["stagePreset"] = json!("review-studio");
    review_studio["preview"]["wireframe"]["sidebarMode"] = json!("triage-inbox");
    review_studio["layout"]["stagePreset"] = json!("review-studio");
    review_studio["layout"]["sidebarMode"] = json!("triage-inbox");

    let parsed_review = parse_and_validate_manifest(&serde_json::to_vec(&review_studio).unwrap(), false)
        .expect("review-studio stagePreset should parse");
    assert_eq!(
        parsed_review.layout.stage_preset,
        Some(StagePreset::ReviewStudio)
    );
    assert_eq!(
        parsed_review.preview.wireframe.stage_preset,
        Some(StagePreset::ReviewStudio)
    );
}

#[test]
fn gallery_preview_sha256_cache_validation_and_composer_context_variants() {
    let tmp = TempTestDir::new("gallery-preview-sha256");
    let dist_previews = tmp.path.join("dist-previews");
    let templates_root = tmp.path.join("templates");
    let mods_root = tmp.path.join("mods");
    let cache_root = tmp.path.join("cache");
    fs::create_dir_all(dist_previews.join("layouts")).unwrap();
    fs::create_dir_all(dist_previews.join("mods")).unwrap();
    fs::create_dir_all(&templates_root).unwrap();
    fs::create_dir_all(&mods_root).unwrap();
    fs::create_dir_all(&cache_root).unwrap();

    let roots = PreviewImageRoots {
        dist_previews_root: Some(dist_previews.clone()),
        templates_root,
        mods_root,
        characters_root: tmp.path.join("characters"),
        wallpapers_root: tmp.path.join("wallpapers"),
        cache_root: cache_root.clone(),
    };

    let webp_v1 = minimal_webp_bytes();
    let mut webp_v2 = minimal_webp_bytes();
    webp_v2.extend_from_slice(b"v2-payload");
    let sha_v1 = sha256_hex(&webp_v1);
    let sha_v2 = sha256_hex(&webp_v2);
    assert_ne!(sha_v1, sha_v2);

    let trusted_url = "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--composer.webp";

    // (d) Malformed expected_sha256 -> rejected cleanly with Err.
    assert!(read_gallery_preview_image_at_with_fetcher(
        &roots,
        "mod",
        "prompt-deck",
        Some("composer"),
        Some(trusted_url),
        Some("not-a-valid-sha256"),
        |_, _, _| panic!("fetcher must not run for malformed expected_sha256"),
    )
    .is_err());

    // Seed disk cache with v1 bytes.
    let cached_path = cache_root
        .join("mods")
        .join("prompt-deck")
        .join("prompt-deck--composer.webp");
    fs::create_dir_all(cached_path.parent().unwrap()).unwrap();
    fs::write(&cached_path, &webp_v1).unwrap();

    // (a) SHA-256 disk cache hit (source == "cache", fetcher NOT called).
    let hit = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "mod",
        "prompt-deck",
        Some("composer"),
        Some(trusted_url),
        Some(&sha_v1.to_ascii_uppercase()),
        |_, _, _| panic!("fetcher should not be called when SHA-256 matches"),
    )
    .unwrap()
    .expect("matching SHA-256 should hit disk cache");
    assert_eq!(hit.source, "cache");
    assert_eq!(hit.variant, "composer");

    // (b) SHA-256 disk cache mismatch -> re-fetches from trusted HTTPS, atomically overwrites stale cache, returns source == "remote".
    let mut fetch_calls = 0usize;
    let refreshed = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "mod",
        "prompt-deck",
        Some("composer"),
        Some(trusted_url),
        Some(&sha_v2),
        |url, _, _| {
            fetch_calls += 1;
            assert_eq!(url, trusted_url);
            Ok(webp_v2.clone())
        },
    )
    .unwrap()
    .expect("stale cache should re-fetch from trusted HTTPS");
    assert_eq!(fetch_calls, 1);
    assert_eq!(refreshed.source, "remote");
    assert_eq!(fs::read(&cached_path).unwrap(), webp_v2);

    // Subsequent call with sha_v2 hits "cache".
    let hit_v2 = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "mod",
        "prompt-deck",
        Some("composer"),
        Some(trusted_url),
        Some(&sha_v2),
        |_, _, _| panic!("fetcher should not be called after atomic cache overwrite"),
    )
    .unwrap()
    .expect("subsequent call with updated SHA-256 hits cache");
    assert_eq!(hit_v2.source, "cache");
    assert_eq!(hit_v2.data_url, refreshed.data_url);

    // (c) SHA-256 mismatch with offline/failed remote -> falls back cleanly (Ok(None)) and drops stale cache.
    let stale_other = sha256_hex(b"completely-different-bytes");
    let offline_mismatch = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "mod",
        "prompt-deck",
        Some("composer"),
        Some(trusted_url),
        Some(&stale_other),
        |_, _, _| Err(HttpFetchError::Transport("offline".to_string())),
    )
    .unwrap();
    assert!(offline_mismatch.is_none());
    assert!(!cached_path.exists(), "stale cache file should be removed on mismatch + offline");

    // (e) "composer", "titlebar", and "context" variants accepted by schema & read_gallery_preview_image_at.
    fs::write(
        dist_previews.join("mods").join("prompt-deck--composer.webp"),
        &webp_v1,
    )
    .unwrap();
    fs::write(
        dist_previews.join("mods").join("mcp-hub--titlebar.webp"),
        &webp_v1,
    )
    .unwrap();
    fs::write(
        dist_previews.join("mods").join("prompt-deck--context.png"),
        minimal_png_bytes(),
    )
    .unwrap();
    let composer_dto = read_gallery_preview_image_at(
        &roots,
        "mod",
        "prompt-deck",
        Some("composer"),
        None,
        None,
    )
    .unwrap()
    .expect("composer variant resolves");
    assert_eq!(composer_dto.variant, "composer");
    assert_eq!(composer_dto.source, "local-dist");

    let titlebar_dto = read_gallery_preview_image_at(
        &roots,
        "mod",
        "mcp-hub",
        Some("titlebar"),
        None,
        None,
    )
    .unwrap()
    .expect("titlebar variant resolves");
    assert_eq!(titlebar_dto.variant, "titlebar");
    assert_eq!(titlebar_dto.source, "local-dist");

    let context_dto = read_gallery_preview_image_at(
        &roots,
        "mod",
        "prompt-deck",
        Some("context"),
        None,
        None,
    )
    .unwrap()
    .expect("context variant resolves");
    assert_eq!(context_dto.variant, "context");
    assert_eq!(context_dto.mime_type, "image/png");

    let mut manifest = sample_manifest_value("composer-context-schema", "2.0.0", false);
    manifest["preview"]["previewImages"] = json!({
        "default": "https://templates.kitecode.dev/v1/previews/layouts/default.webp",
        "composer": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--composer.webp",
        "titlebar": "https://templates.kitecode.dev/v1/previews/mods/mcp-hub--titlebar.webp",
        "context": "https://templates.kitecode.dev/v1/previews/mods/prompt-deck--context.webp"
    });
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&manifest).unwrap(), false).is_ok());

    // (f) TemplateThemeDefaults accepts both surfaceTranslucent/surfaceOpacity/surfaceBlur/surfaceContrast AND legacy translucent/opacity/blur/contrast.
    let mut canonical_theme = sample_manifest_value("canonical-theme", "2.0.0", false);
    canonical_theme["themeDefaults"] = json!({
        "appearanceMode": "dark",
        "surfaceTranslucent": true,
        "surfaceOpacity": 88.5,
        "surfaceBlur": 20.0,
        "surfaceContrast": 45.0
    });
    let parsed_canonical =
        parse_and_validate_manifest(&serde_json::to_vec(&canonical_theme).unwrap(), false)
            .expect("canonical surface* themeDefaults should parse");
    let td_canonical = parsed_canonical.theme_defaults.unwrap();
    assert_eq!(td_canonical.surface_translucent, Some(true));
    assert_eq!(td_canonical.surface_opacity, Some(88.5));
    assert_eq!(td_canonical.surface_blur, Some(20.0));
    assert_eq!(td_canonical.surface_contrast, Some(45.0));

    let mut legacy_theme = sample_manifest_value("legacy-theme", "1.0.0", false);
    legacy_theme["themeDefaults"] = json!({
        "appearanceMode": "dark",
        "translucent": false,
        "opacity": 0.92,
        "blur": 16.0,
        "contrast": 1.0
    });
    let parsed_legacy =
        parse_and_validate_manifest(&serde_json::to_vec(&legacy_theme).unwrap(), false)
            .expect("legacy themeDefaults aliases should parse");
    let td_legacy = parsed_legacy.theme_defaults.unwrap();
    assert_eq!(td_legacy.surface_translucent, Some(false));
    assert_eq!(td_legacy.surface_opacity, Some(0.92));
    assert_eq!(td_legacy.surface_blur, Some(16.0));
    assert_eq!(td_legacy.surface_contrast, Some(1.0));
}

#[test]
fn template_and_mod_schemas_allow_project_roadmap_panel_and_action() {
    assert!(crate::schema::KNOWN_DOCK_PANEL_IDS.contains(&"project-roadmap"));
    assert!(crate::schema::is_known_dock_panel_id("project-roadmap"));

    let mut tpl = sample_manifest_value("roadmap-layout", "2.0.0", false);
    tpl["schemaVersion"] = json!(2);
    tpl["layout"]["defaultDockPanels"] = json!(["agents", "project-roadmap", "odd-tracker"]);
    tpl["layout"]["bottomDrawer"] = json!({
        "visibility": "open",
        "heightPx": 240,
        "defaultPanels": ["project-roadmap", "tasks"]
    });
    let parsed_tpl = parse_and_validate_manifest(&serde_json::to_vec(&tpl).unwrap(), false)
        .expect("template manifest with project-roadmap panel should validate");
    assert_eq!(
        parsed_tpl.layout.default_dock_panels,
        vec!["agents", "project-roadmap", "odd-tracker"]
    );
    assert_eq!(
        parsed_tpl
            .layout
            .bottom_drawer
            .as_ref()
            .and_then(|d| d.default_panels.as_deref()),
        Some(&["project-roadmap".to_string(), "tasks".to_string()][..])
    );

    let mut mod_v1 = sample_mod_manifest_value("project-roadmap", "1.0.0");
    mod_v1["widgets"][0]["action"] = json!("panel.open:project-roadmap");
    let parsed_v1 = parse_and_validate_mod_manifest(&serde_json::to_vec(&mod_v1).unwrap())
        .expect("v1 mod manifest with panel.open:project-roadmap should validate");
    assert_eq!(
        parsed_v1.widgets[0].action.as_ref().and_then(|a| a.as_str()),
        Some("panel.open:project-roadmap")
    );

    let mod_v2 = json!({
        "schemaVersion": 2,
        "id": "project-roadmap",
        "name": "Project Roadmap",
        "version": "2.0.0",
        "description": "Living product roadmap, module progress, and shared project memory.",
        "author": "Kite Code",
        "minKiteVersion": CURRENT_KITE_VERSION,
        "category": "workflow",
        "runtimeKind": "declarative",
        "tags": ["roadmap", "planning"],
        "iconName": "layers",
        "allowedRegions": ["right-dock", "sidebar", "status-bar"],
        "defaultRegion": "right-dock",
        "dataSources": ["oddSpecs", "tasks"],
        "widgets": [
            {
                "id": "open-roadmap",
                "kind": "action-bar",
                "label": "Open Project Roadmap",
                "intent": {
                    "type": "panel.open",
                    "panelId": "project-roadmap"
                }
            }
        ]
    });
    assert!(parse_and_validate_mod_manifest(&serde_json::to_vec(&mod_v2).unwrap()).is_ok());
}

#[test]
fn hybrid_release_exe_dir_resolves_webp_previews_offline_without_catalog_json() {
    let webp_bytes = b"RIFF\x00\x00\x00\x00WEBPVP8 ";

    // (a) Windows NSIS $RESOURCE layout: exe_dir/template-packs/dist/previews/{layouts,mods}/*.webp
    let nsis_exe = TempTestDir::new("hybrid-nsis-exe");
    let layouts_dir = nsis_exe.path.join("template-packs/dist/previews/layouts");
    let mods_dir = nsis_exe.path.join("template-packs/dist/previews/mods");
    fs::create_dir_all(&layouts_dir).unwrap();
    fs::create_dir_all(&mods_dir).unwrap();
    fs::write(layouts_dir.join("default.webp"), webp_bytes).unwrap();
    fs::write(mods_dir.join("agent-pulse.webp"), webp_bytes).unwrap();

    assert_eq!(find_bundled_dist_file_in_exe_dir(&nsis_exe.path, "catalog.json"), None);
    assert_eq!(
        find_bundled_dist_file_in_exe_dir(&nsis_exe.path, "mods-catalog.json"),
        None
    );
    assert!(
        find_bundled_dist_file_in_exe_dir(&nsis_exe.path, "previews/layouts/default.webp")
            .is_some()
    );
    assert!(
        find_bundled_dist_file_in_exe_dir(&nsis_exe.path, "previews/mods/agent-pulse.webp")
            .is_some()
    );

    let resolved_previews = resolve_dist_previews_dir_in_exe_dir(&nsis_exe.path)
        .expect("NSIS exe_dir should resolve template-packs/dist/previews");
    let roots = PreviewImageRoots {
        dist_previews_root: Some(resolved_previews),
        templates_root: nsis_exe.path.join("templates"),
        mods_root: nsis_exe.path.join("mods"),
        characters_root: nsis_exe.path.join("characters"),
        wallpapers_root: nsis_exe.path.join("wallpapers"),
        cache_root: nsis_exe.path.join("cache"),
    };

    let layout_dto = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "layout",
        "default",
        None,
        Some("https://templates.kitecode.dev/v1/previews/layouts/default.webp"),
        None,
        |_url, _timeout, _max| Err(HttpFetchError::Transport("offline".to_string())),
    )
    .expect("offline layout preview should not error")
    .expect("offline layout preview should resolve from local-dist");
    assert_eq!(layout_dto.source, "local-dist");
    assert_eq!(layout_dto.mime_type, "image/webp");

    let mod_dto = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "mod",
        "agent-pulse",
        None,
        Some("https://templates.kitecode.dev/v1/previews/mods/agent-pulse.webp"),
        None,
        |_url, _timeout, _max| Err(HttpFetchError::Transport("offline".to_string())),
    )
    .expect("offline mod preview should not error")
    .expect("offline mod preview should resolve from local-dist");
    assert_eq!(mod_dto.source, "local-dist");
    assert_eq!(mod_dto.mime_type, "image/webp");

    // (b) Linux/macOS resources subfolder & _up_ fallback
    let res_exe = TempTestDir::new("hybrid-resources-exe");
    let res_layouts = res_exe
        .path
        .join("resources/template-packs/dist/previews/layouts");
    fs::create_dir_all(&res_layouts).unwrap();
    fs::write(res_layouts.join("code-cockpit.webp"), webp_bytes).unwrap();
    assert!(resolve_dist_previews_dir_in_exe_dir(&res_exe.path).is_some());
    assert!(find_bundled_dist_file_in_exe_dir(
        &res_exe.path,
        "previews/layouts/code-cockpit.webp"
    )
    .is_some());
    assert_eq!(
        find_bundled_dist_file_in_exe_dir(&res_exe.path, "catalog.json"),
        None
    );

    let up_exe = TempTestDir::new("hybrid-up-exe");
    let up_mods = up_exe.path.join("_up_/template-packs/dist/previews/mods");
    fs::create_dir_all(&up_mods).unwrap();
    fs::write(up_mods.join("agent-pulse.webp"), webp_bytes).unwrap();
    assert!(resolve_dist_previews_dir_in_exe_dir(&up_exe.path).is_some());
    assert!(find_bundled_dist_file_in_exe_dir(
        &up_exe.path,
        "previews/mods/agent-pulse.webp"
    )
    .is_some());
}

#[test]
fn template_schema_validates_shell_composition_and_rejects_invalid_values() {
    // 1. Legacy manifest without shellComposition or wireframe composition fields remains valid.
    let legacy = sample_manifest_value("legacy-shell", "1.0.0", false);
    let parsed_legacy = parse_and_validate_manifest(&serde_json::to_vec(&legacy).unwrap(), false)
        .expect("legacy manifest without shellComposition should validate");
    assert_eq!(parsed_legacy.layout.shell_composition, None);
    assert_eq!(parsed_legacy.preview.wireframe.top_band, None);
    assert_eq!(parsed_legacy.preview.wireframe.bottom_band, None);
    assert_eq!(parsed_legacy.preview.wireframe.workspace_companion, None);
    assert_eq!(parsed_legacy.preview.wireframe.frame_workspace, None);

    // 2. Valid shellComposition in layout, options[].choices[].patch, and wireframe fields.
    let mut valid = sample_manifest_value("shell-comp-valid", "2.0.0", false);
    valid["schemaVersion"] = json!(2);
    valid["preview"]["wireframe"]["topBand"] = json!("agent-board");
    valid["preview"]["wireframe"]["bottomBand"] = json!("mission-array");
    valid["preview"]["wireframe"]["workspaceCompanion"] = json!("review-diff-left");
    valid["preview"]["wireframe"]["frameWorkspace"] = json!(true);
    valid["layout"]["shellComposition"] = json!({
        "topBand": "mission-header",
        "topBandHeightPx": 120.0,
        "bottomBand": "zen-dots",
        "bottomBandHeightPx": 48.0,
        "workspaceCompanion": "spec-preview-right",
        "companionRatioPct": 42.0,
        "frameWorkspace": true
    });
    valid["options"] = json!([
        {
            "id": "band-preset",
            "label": "Band Preset",
            "kind": "choice",
            "defaultValue": "zen",
            "choices": [
                {
                    "value": "zen",
                    "label": "Zen",
                    "patch": {
                        "shellComposition": {
                            "topBand": "zen-bar",
                            "topBandHeightPx": 36.0,
                            "bottomBand": "ide-status-strip",
                            "bottomBandHeightPx": 26.0,
                            "workspaceCompanion": "code-editor-top",
                            "companionRatioPct": 28.0,
                            "frameWorkspace": false
                        }
                    }
                },
                {
                    "value": "plans",
                    "label": "Plans",
                    "patch": {
                        "shellComposition": {
                            "topBand": "plans-strip",
                            "topBandHeightPx": 420.0,
                            "bottomBand": "none",
                            "bottomBandHeightPx": 320.0,
                            "workspaceCompanion": "none",
                            "companionRatioPct": 65.0
                        }
                    }
                },
                {
                    "value": "threads",
                    "label": "Threads",
                    "patch": {
                        "shellComposition": {
                            "topBand": "threads-header"
                        }
                    }
                }
            ]
        }
    ]);

    let parsed = parse_and_validate_manifest(&serde_json::to_vec(&valid).unwrap(), false)
        .expect("manifest with valid shellComposition should validate");
    assert_eq!(parsed.preview.wireframe.top_band, Some(LayoutTopBand::AgentBoard));
    assert_eq!(parsed.preview.wireframe.bottom_band, Some(LayoutBottomBand::MissionArray));
    assert_eq!(
        parsed.preview.wireframe.workspace_companion,
        Some(LayoutWorkspaceCompanion::ReviewDiffLeft)
    );
    assert_eq!(parsed.preview.wireframe.frame_workspace, Some(true));

    let comp = parsed.layout.shell_composition.as_ref().expect("shellComposition present");
    assert_eq!(comp.top_band, Some(LayoutTopBand::MissionHeader));
    assert_eq!(comp.top_band_height_px, Some(120.0));
    assert_eq!(comp.bottom_band, Some(LayoutBottomBand::ZenDots));
    assert_eq!(comp.bottom_band_height_px, Some(48.0));
    assert_eq!(comp.workspace_companion, Some(LayoutWorkspaceCompanion::SpecPreviewRight));
    assert_eq!(comp.companion_ratio_pct, Some(42.0));
    assert_eq!(comp.frame_workspace, Some(true));

    // 3. Out-of-bounds numeric fields in layout.shellComposition rejected.
    for (field, bad_val) in [
        ("topBandHeightPx", 35.9),
        ("topBandHeightPx", 420.1),
        ("bottomBandHeightPx", 25.9),
        ("bottomBandHeightPx", 320.1),
        ("companionRatioPct", 21.9),
        ("companionRatioPct", 68.1),
    ] {
        let mut bad = valid.clone();
        bad["layout"]["shellComposition"][field] = json!(bad_val);
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad).unwrap(), false).is_err(),
            "expected layout.shellComposition.{field}={bad_val} to fail"
        );
    }

    // 3b. Side-by-side companion variants deserialize cleanly.
    for (raw_variant, expected_variant) in [
        ("code-editor-left", LayoutWorkspaceCompanion::CodeEditorLeft),
        ("agent-board-left", LayoutWorkspaceCompanion::AgentBoardLeft),
        ("mission-array-right", LayoutWorkspaceCompanion::MissionArrayRight),
        ("zen-rail-left", LayoutWorkspaceCompanion::ZenRailLeft),
        ("plans-split", LayoutWorkspaceCompanion::PlansSplit),
    ] {
        let mut side = valid.clone();
        side["layout"]["shellComposition"]["workspaceCompanion"] = json!(raw_variant);
        side["preview"]["wireframe"]["workspaceCompanion"] = json!(raw_variant);
        let parsed_side = parse_and_validate_manifest(&serde_json::to_vec(&side).unwrap(), false)
            .expect("side-by-side companion should validate");
        assert_eq!(
            parsed_side.layout.shell_composition.as_ref().and_then(|c| c.workspace_companion),
            Some(expected_variant)
        );
    }

    // 4. Out-of-bounds numeric fields in options[].choices[].patch.shellComposition rejected.
    for (field, bad_val) in [
        ("topBandHeightPx", 10.0),
        ("bottomBandHeightPx", 500.0),
        ("companionRatioPct", 80.0),
    ] {
        let mut bad = valid.clone();
        bad["options"][0]["choices"][0]["patch"]["shellComposition"][field] = json!(bad_val);
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad).unwrap(), false).is_err(),
            "expected patch.shellComposition.{field}={bad_val} to fail"
        );
    }

    // 5. Unknown band enum values rejected in shellComposition and wireframe.
    for (field, bad_enum) in [
        ("topBand", "unknown-top"),
        ("bottomBand", "unknown-bottom"),
        ("workspaceCompanion", "unknown-companion"),
    ] {
        let mut bad_layout = valid.clone();
        bad_layout["layout"]["shellComposition"][field] = json!(bad_enum);
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad_layout).unwrap(), false).is_err(),
            "expected unknown {field}='{bad_enum}' in shellComposition to fail"
        );

        let mut bad_wf = valid.clone();
        bad_wf["preview"]["wireframe"][field] = json!(bad_enum);
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad_wf).unwrap(), false).is_err(),
            "expected unknown {field}='{bad_enum}' in wireframe to fail"
        );
    }

    // 6. Unknown keys inside shellComposition rejected (#[serde(deny_unknown_fields)]).
    let mut unknown_key = valid.clone();
    unknown_key["layout"]["shellComposition"]["extraField"] = json!(true);
    assert!(
        parse_and_validate_manifest(&serde_json::to_vec(&unknown_key).unwrap(), false).is_err(),
        "expected unknown key in shellComposition to fail"
    );
}

#[test]
fn template_schema_v3_validates_surface_tree_and_enforces_invariants() {
    let mut manifest = sample_manifest_value("workbench-v3", "3.0.0", false);
    manifest["schemaVersion"] = json!(3);
    manifest["layout"]["surfaceTree"] = json!({
        "kind": "row",
        "id": "root-row",
        "gapPx": 8.0,
        "chrome": "canvas",
        "children": [
            {
                "kind": "surface",
                "id": "files-pane",
                "surface": "files",
                "title": "Explorer",
                "size": { "px": 320.0 },
                "minPx": 220.0,
                "maxPx": 640.0,
                "resizable": true,
                "props": { "showHidden": false, "tabLimit": 8 },
                "paneHeader": { "visible": true, "revealOnHover": true }
            },
            {
                "kind": "column",
                "id": "main-col",
                "size": { "weight": 2.0 },
                "children": [
                    {
                        "kind": "surface",
                        "id": "primary-stage",
                        "surface": "workspace",
                        "size": { "weight": 1.0 }
                    },
                    {
                        "kind": "stack",
                        "id": "aux-stack",
                        "activeId": "diffs-tab",
                        "stateKey": "workbench.aux.tab",
                        "size": { "px": 240.0 },
                        "children": [
                            {
                                "kind": "surface",
                                "id": "diffs-tab",
                                "surface": "diffs"
                            },
                            {
                                "kind": "surface",
                                "id": "mod-tab",
                                "surface": "mod:git-radar"
                            }
                        ]
                    }
                ]
            }
        ]
    });

    let parsed = parse_and_validate_manifest(&serde_json::to_vec(&manifest).unwrap(), false)
        .expect("valid v3 surfaceTree manifest should pass");
    assert_eq!(parsed.schema_version, 3);
    assert!(parsed.layout.surface_tree.is_some());

    // Reject schemaVersion 4.
    let mut bad_ver = manifest.clone();
    bad_ver["schemaVersion"] = json!(4);
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_ver).unwrap(), false).is_err());

    // Reject missing workspace surface.
    let mut no_ws = manifest.clone();
    no_ws["layout"]["surfaceTree"]["children"][1]["children"][0]["surface"] = json!("browser");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&no_ws).unwrap(), false).is_err());

    // Reject duplicate workspace surface.
    let mut dup_ws = manifest.clone();
    dup_ws["layout"]["surfaceTree"]["children"][0]["surface"] = json!("workspace");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&dup_ws).unwrap(), false).is_err());

    // Reject duplicate node id.
    let mut dup_id = manifest.clone();
    dup_id["layout"]["surfaceTree"]["children"][1]["children"][0]["id"] = json!("files-pane");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&dup_id).unwrap(), false).is_err());

    // Reject invalid surface target.
    let mut bad_surface = manifest.clone();
    bad_surface["layout"]["surfaceTree"]["children"][0]["surface"] = json!("unknown:foo");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_surface).unwrap(), false).is_err());

    // Reject Stack activeId mismatch.
    let mut bad_stack = manifest.clone();
    bad_stack["layout"]["surfaceTree"]["children"][1]["children"][1]["activeId"] = json!("missing");
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&bad_stack).unwrap(), false).is_err());

    // Reject depth > 5.
    let deep_tree = json!({
        "kind": "row", "id": "d1", "children": [{
            "kind": "column", "id": "d2", "children": [{
                "kind": "row", "id": "d3", "children": [{
                    "kind": "column", "id": "d4", "children": [{
                        "kind": "row", "id": "d5", "children": [{
                            "kind": "surface", "id": "d6", "surface": "workspace"
                        }]
                    }]
                }]
            }]
        }]
    });
    let mut too_deep = manifest.clone();
    too_deep["layout"]["surfaceTree"] = deep_tree;
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&too_deep).unwrap(), false).is_err());

    // Reject > 24 nodes.
    let mut many_children = vec![json!({ "kind": "surface", "id": "ws", "surface": "workspace" })];
    for i in 0..24 {
        many_children.push(json!({ "kind": "surface", "id": format!("s-{i}"), "surface": "files" }));
    }
    let mut too_many = manifest.clone();
    too_many["layout"]["surfaceTree"] = json!({
        "kind": "row", "id": "root", "children": many_children
    });
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&too_many).unwrap(), false).is_err());

    // Reject prototype pollution key in props.
    let mut proto_prop = manifest.clone();
    proto_prop["layout"]["surfaceTree"]["children"][0]["props"] = json!({ "__proto__": "bad" });
    assert!(parse_and_validate_manifest(&serde_json::to_vec(&proto_prop).unwrap(), false).is_err());
}

#[test]
fn mod_schema_v3_validates_overlay_palette_commands_and_new_intents() {
    let valid_v3_mod = json!({
        "schemaVersion": 3,
        "id": "git-radar-v3",
        "name": "Git Radar",
        "version": "1.0.0",
        "description": "Live git telemetry and quick overlay.",
        "author": "Kite",
        "minKiteVersion": "0.1.0",
        "category": "telemetry",
        "runtimeKind": "declarative",
        "iconName": "radar",
        "allowedRegions": ["right-dock"],
        "defaultRegion": "right-dock",
        "widgets": [
            {
                "id": "open-radar",
                "kind": "action-bar",
                "label": "Open Overlay",
                "action": {
                    "type": "overlay.open",
                    "modId": "git-radar-v3",
                    "overlayKind": "dialog",
                    "widthPx": 540,
                    "heightPx": 380,
                    "anchor": "center"
                }
            },
            {
                "id": "set-filter",
                "kind": "action-bar",
                "label": "Filter",
                "action": {
                    "type": "shared.set",
                    "key": "git.radar.filter",
                    "value": { "branch": "main", "dirtyOnly": true }
                }
            }
        ],
        "overlay": {
            "kind": "dialog",
            "widthPx": 640,
            "heightPx": 420,
            "anchor": "center",
            "closeOnBackdrop": true
        },
        "paletteCommands": [
            {
                "id": "toggle-radar-overlay",
                "title": "Toggle Git Radar Overlay",
                "subtitle": "Inspect repository status",
                "keywords": ["git", "radar", "overlay"],
                "intent": {
                    "type": "overlay.open",
                    "modId": "git-radar-v3"
                }
            },
            {
                "id": "close-radar-overlay",
                "title": "Close Git Radar Overlay",
                "intent": {
                    "type": "overlay.close",
                    "overlayId": "git-radar-v3"
                }
            }
        ]
    });

    let parsed = crate::mod_schema::parse_and_validate_mod_manifest(
        &serde_json::to_vec(&valid_v3_mod).unwrap(),
    )
    .expect("valid v3 mod manifest should pass");
    assert_eq!(parsed.schema_version, 3);
    assert!(parsed.overlay.is_some());
    assert_eq!(parsed.palette_commands.len(), 2);

    // Reject out-of-bounds overlay widthPx.
    let mut bad_width = valid_v3_mod.clone();
    bad_width["overlay"]["widthPx"] = json!(100);
    assert!(
        crate::mod_schema::parse_and_validate_mod_manifest(
            &serde_json::to_vec(&bad_width).unwrap()
        )
        .is_err()
    );

    // Reject > 8 paletteCommands.
    let mut too_many_cmds = valid_v3_mod.clone();
    let cmds: Vec<Value> = (0..9)
        .map(|i| {
            json!({
                "id": format!("cmd-{i}"),
                "title": format!("Cmd {i}"),
                "intent": { "type": "overlay.close" }
            })
        })
        .collect();
    too_many_cmds["paletteCommands"] = Value::Array(cmds);
    assert!(
        crate::mod_schema::parse_and_validate_mod_manifest(
            &serde_json::to_vec(&too_many_cmds).unwrap()
        )
        .is_err()
    );

    // Reject prototype key in shared.set value.
    let mut proto_shared = valid_v3_mod.clone();
    proto_shared["widgets"][1]["action"]["value"] = json!({ "__proto__": { "polluted": true } });
    assert!(
        crate::mod_schema::parse_and_validate_mod_manifest(
            &serde_json::to_vec(&proto_shared).unwrap()
        )
        .is_err()
    );

    // Reject invalid shared.set key.
    let mut bad_key = valid_v3_mod.clone();
    bad_key["widgets"][1]["action"]["key"] = json!("BAD KEY!");
    assert!(
        crate::mod_schema::parse_and_validate_mod_manifest(
            &serde_json::to_vec(&bad_key).unwrap()
        )
        .is_err()
    );
}
