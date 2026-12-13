use crate::preview_images::{
    detect_preview_image_mime, read_gallery_preview_image_at,
    read_gallery_preview_image_at_with_fetcher, PreviewImageRoots,
};
use crate::store::sha256_hex;
use crate::wallpaper_catalog::{
    fetch_wallpaper_catalog_at, fetch_wallpaper_catalog_in, install_wallpaper_from_catalog_at,
    install_wallpaper_from_catalog_in, BUNDLED_OFFLINE_WALLPAPER_SOURCE,
};
use crate::wallpaper_schema::{
    parse_and_validate_wallpaper_manifest, WallpaperCategory, WallpaperTone,
    MAX_WALLPAPER_MANIFEST_BYTES, RESERVED_WALLPAPER_IDS,
};
use crate::wallpaper_store::{
    detect_wallpaper_image_mime, install_wallpaper_pack_bytes_at, list_installed_wallpapers_at,
    resolve_wallpaper_asset_path_at, sideload_local_wallpaper_pack_at,
    sideload_local_wallpaper_pack_in, uninstall_wallpaper_pack_at, wallpapers_dir_at,
    WALLPAPER_MANIFEST_FILENAME,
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
            "kite-wallpaper-test-{label}-{}-{}",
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

fn minimal_jpeg_bytes() -> Vec<u8> {
    vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01, 0xFF, 0xD9]
}

fn minimal_png_bytes() -> Vec<u8> {
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR".to_vec()
}

fn minimal_webp_bytes() -> Vec<u8> {
    b"RIFF\x24\x00\x00\x00WEBPVP8 ".to_vec()
}

struct ZipEntry<'a> {
    name: &'a str,
    data: &'a [u8],
    version_made_by: u16,
    external_attr: u32,
}

impl<'a> ZipEntry<'a> {
    fn file(name: &'a str, data: &'a [u8]) -> Self {
        Self {
            name,
            data,
            version_made_by: (3 << 8) | 20,
            external_attr: 0o100644 << 16,
        }
    }
}

fn build_stored_zip(entries: &[ZipEntry<'_>]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central_dir = Vec::new();

    for item in entries {
        let local_offset = out.len() as u32;
        let name_bytes = item.name.as_bytes();
        let data_len = item.data.len() as u32;

        out.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04]);
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(item.data);

        central_dir.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02]);
        central_dir.extend_from_slice(&item.version_made_by.to_le_bytes());
        central_dir.extend_from_slice(&20u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u32.to_le_bytes());
        central_dir.extend_from_slice(&data_len.to_le_bytes());
        central_dir.extend_from_slice(&data_len.to_le_bytes());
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

fn sample_wallpaper_manifest_value(id: &str, version: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "id": id,
        "name": format!("Wallpaper {id}"),
        "version": version,
        "description": "Atmospheric high-resolution backdrop pack.",
        "author": "Kite Visual Studio",
        "minKiteVersion": "0.1.128",
        "category": "atmospheric",
        "tone": "dark",
        "tags": ["ambient", "dark", "minimal"],
        "image": "wallpaper.jpg",
        "previewImage": "preview.jpg",
        "width": 1920,
        "height": 1080,
        "previewGradient": "radial-gradient(circle at 20% 20%, #1e293b 0%, #020617 100%)",
        "swatches": ["#020617", "#1e293b", "#38bdf8"]
    })
}

fn build_valid_wallpaper_zip(id: &str, version: &str, wrapper_dir: Option<&str>) -> Vec<u8> {
    let manifest_bytes =
        serde_json::to_vec(&sample_wallpaper_manifest_value(id, version)).unwrap();
    let jpg = minimal_jpeg_bytes();
    let prefix = wrapper_dir.map(|w| format!("{w}/")).unwrap_or_default();

    let owned_files = vec![
        (format!("{prefix}{WALLPAPER_MANIFEST_FILENAME}"), manifest_bytes),
        (format!("{prefix}wallpaper.jpg"), jpg.clone()),
        (format!("{prefix}preview.jpg"), jpg),
    ];
    let entries: Vec<ZipEntry<'_>> = owned_files
        .iter()
        .map(|(name, data)| ZipEntry::file(name, data))
        .collect();
    build_stored_zip(&entries)
}

fn populate_local_wallpaper_folder(dir: &Path, id: &str, version: &str) {
    fs::create_dir_all(dir).unwrap();
    let manifest_bytes =
        serde_json::to_vec_pretty(&sample_wallpaper_manifest_value(id, version)).unwrap();
    fs::write(dir.join(WALLPAPER_MANIFEST_FILENAME), manifest_bytes).unwrap();
    let jpg = minimal_jpeg_bytes();
    fs::write(dir.join("wallpaper.jpg"), &jpg).unwrap();
    fs::write(dir.join("preview.jpg"), &jpg).unwrap();
}

#[test]
fn wallpaper_schema_validates_manifest_and_rejects_reserved_ids_and_unsafe_inputs() {
    let valid_bytes =
        serde_json::to_vec(&sample_wallpaper_manifest_value("aurora-mist", "1.0.0")).unwrap();
    let parsed = parse_and_validate_wallpaper_manifest(&valid_bytes).expect("valid manifest parses");
    assert_eq!(parsed.id, "aurora-mist");
    assert_eq!(parsed.category, WallpaperCategory::Atmospheric);
    assert_eq!(parsed.tone, WallpaperTone::Dark);
    assert_eq!(parsed.width, 1920);
    assert_eq!(parsed.height, 1080);

    // Slug-named raster image filename also accepted.
    let mut slug_image = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
    slug_image["image"] = json!("aurora-mist.webp");
    slug_image["previewImage"] = json!("preview.png");
    assert!(
        parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&slug_image).unwrap()).is_ok()
    );

    // All 5 categories and both tones deserialize cleanly.
    for (raw_cat, expected) in [
        ("atmospheric", WallpaperCategory::Atmospheric),
        ("cosmos", WallpaperCategory::Cosmos),
        ("nature", WallpaperCategory::Nature),
        ("pack", WallpaperCategory::Pack),
        ("light", WallpaperCategory::Light),
    ] {
        let mut v = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
        v["category"] = json!(raw_cat);
        let m = parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&v).unwrap()).unwrap();
        assert_eq!(m.category, expected);
    }

    for (raw_tone, expected) in [("dark", WallpaperTone::Dark), ("light", WallpaperTone::Light)] {
        let mut v = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
        v["tone"] = json!(raw_tone);
        let m = parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&v).unwrap()).unwrap();
        assert_eq!(m.tone, expected);
    }

    // Reserved IDs rejected.
    for &reserved in RESERVED_WALLPAPER_IDS {
        let v = sample_wallpaper_manifest_value(reserved, "1.0.0");
        assert!(
            parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&v).unwrap()).is_err(),
            "reserved id '{reserved}' must be rejected"
        );
    }

    // Wrong schemaVersion & unknown fields rejected.
    let mut bad_schema = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
    bad_schema["schemaVersion"] = json!(2);
    assert!(
        parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&bad_schema).unwrap()).is_err()
    );

    let mut unknown_field = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
    unknown_field["customCss"] = json!("body { background: red }");
    assert!(
        parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&unknown_field).unwrap()).is_err()
    );

    // Unsafe previewGradient values rejected.
    for bad_gradient in [
        "",
        "   ",
        "url(https://evil.example/a.png)",
        "linear-gradient(#000, #111); background: red",
        "linear-gradient(#000, #111) { color: red }",
        "<script>alert(1)</script>",
        "linear-gradient(#000,\n#111)",
        "linear-gradient(#000,\t#111)",
        &"a".repeat(241),
    ] {
        let mut bad = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
        bad["previewGradient"] = json!(bad_gradient);
        assert!(
            parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "expected unsafe gradient '{bad_gradient}' to be rejected"
        );
    }

    // Unsafe image & preview filenames rejected.
    for bad_img in [
        "../wallpaper.jpg",
        "sub/wallpaper.jpg",
        "/wallpaper.jpg",
        "wallpaper\\a.jpg",
        "wallpaper.svg",
        "Wallpaper.jpg",
        "%2e%2e.jpg",
        ".hidden.jpg",
    ] {
        let mut bad = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
        bad["image"] = json!(bad_img);
        assert!(
            parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "expected bad image '{bad_img}' to be rejected"
        );
    }

    for bad_preview in ["thumb.jpg", "sub/preview.jpg", "../preview.jpg", "preview.svg"] {
        let mut bad = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
        bad["previewImage"] = json!(bad_preview);
        assert!(
            parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "expected bad previewImage '{bad_preview}' to be rejected"
        );
    }

    // Out-of-bounds dimensions, swatches, tags, and oversized manifest rejected.
    for (field, val) in [
        ("width", 319),
        ("width", 7681),
        ("height", 179),
        ("height", 4321),
    ] {
        let mut bad = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
        bad[field] = json!(val);
        assert!(
            parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "expected {field}={val} to be rejected"
        );
    }

    let mut bad_swatch = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
    bad_swatch["swatches"] = json!(["#fff"]);
    assert!(
        parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&bad_swatch).unwrap()).is_err()
    );

    let mut too_many_tags = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
    too_many_tags["tags"] = json!(["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9"]);
    assert!(
        parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&too_many_tags).unwrap()).is_err()
    );

    let mut huge = sample_wallpaper_manifest_value("aurora-mist", "1.0.0");
    huge["description"] = json!("a".repeat(MAX_WALLPAPER_MANIFEST_BYTES + 16));
    assert!(parse_and_validate_wallpaper_manifest(&serde_json::to_vec(&huge).unwrap()).is_err());
}

#[test]
fn wallpaper_store_zip_install_security_gates_jail_and_lifecycle() {
    let tmp = TempTestDir::new("zip-security");
    let wp_dir = tmp.path.join("wallpapers");

    // Magic byte detector accepts JPEG/PNG/WebP and rejects everything else.
    assert_eq!(detect_wallpaper_image_mime(&minimal_jpeg_bytes()).unwrap(), "image/jpeg");
    assert_eq!(detect_wallpaper_image_mime(&minimal_png_bytes()).unwrap(), "image/png");
    assert_eq!(detect_wallpaper_image_mime(&minimal_webp_bytes()).unwrap(), "image/webp");
    assert!(detect_wallpaper_image_mime(b"").is_err());
    assert!(detect_wallpaper_image_mime(b"<svg onload=alert(1)></svg>").is_err());
    assert!(detect_wallpaper_image_mime(b"GIF89a\x01\x00").is_err());

    let valid_zip = build_valid_wallpaper_zip("aurora-mist", "1.0.0", None);
    let valid_sha = sha256_hex(&valid_zip);

    // 1. SHA-256 mismatch rejected.
    let err = install_wallpaper_pack_bytes_at(&wp_dir, "aurora-mist", &"0".repeat(64), &valid_zip)
        .expect_err("SHA-256 mismatch must fail");
    assert!(err.contains("SHA-256"));
    assert!(!wp_dir.join("aurora-mist").exists());

    // 2. Zip-slip traversal rejected.
    let manifest_bytes =
        serde_json::to_vec(&sample_wallpaper_manifest_value("aurora-mist", "1.0.0")).unwrap();
    let jpg = minimal_jpeg_bytes();
    for bad_path in ["../evil.jpg", "/etc/passwd.jpg", "C:\\evil.jpg", "sub/../../evil.jpg"] {
        let bad_zip = build_stored_zip(&[
            ZipEntry::file(WALLPAPER_MANIFEST_FILENAME, &manifest_bytes),
            ZipEntry::file("wallpaper.jpg", &jpg),
            ZipEntry::file("preview.jpg", &jpg),
            ZipEntry::file(bad_path, &jpg),
        ]);
        let res = install_wallpaper_pack_bytes_at(
            &wp_dir,
            "aurora-mist",
            &sha256_hex(&bad_zip),
            &bad_zip,
        );
        assert!(res.is_err(), "traversal path '{bad_path}' must be rejected");
    }

    // 3. Symlink entry rejected.
    let symlink_zip = build_stored_zip(&[
        ZipEntry::file(WALLPAPER_MANIFEST_FILENAME, &manifest_bytes),
        ZipEntry::file("preview.jpg", &jpg),
        ZipEntry {
            name: "wallpaper.jpg",
            data: b"/etc/passwd",
            version_made_by: (3 << 8) | 20,
            external_attr: 0o120777 << 16,
        },
    ]);
    assert!(install_wallpaper_pack_bytes_at(
        &wp_dir,
        "aurora-mist",
        &sha256_hex(&symlink_zip),
        &symlink_zip,
    )
    .is_err());

    // 4. Disallowed file types and nested subdirectories rejected.
    for bad_file in [
        "payload.exe",
        "script.js",
        "index.html",
        "icon.svg",
        "assets/nested.jpg",
        "sub/wallpaper.png",
    ] {
        let bad_zip = build_stored_zip(&[
            ZipEntry::file(WALLPAPER_MANIFEST_FILENAME, &manifest_bytes),
            ZipEntry::file("wallpaper.jpg", &jpg),
            ZipEntry::file("preview.jpg", &jpg),
            ZipEntry::file(bad_file, &jpg),
        ]);
        assert!(
            install_wallpaper_pack_bytes_at(&wp_dir, "aurora-mist", &sha256_hex(&bad_zip), &bad_zip)
                .is_err(),
            "disallowed entry '{bad_file}' must be rejected"
        );
    }

    // 5. Bad magic bytes and mismatched extension magic bytes rejected.
    let spoofed_zip = build_stored_zip(&[
        ZipEntry::file(WALLPAPER_MANIFEST_FILENAME, &manifest_bytes),
        ZipEntry::file("wallpaper.jpg", b"<html>not an image</html>"),
        ZipEntry::file("preview.jpg", &jpg),
    ]);
    let err = install_wallpaper_pack_bytes_at(
        &wp_dir,
        "aurora-mist",
        &sha256_hex(&spoofed_zip),
        &spoofed_zip,
    )
    .expect_err("spoofed image bytes must fail");
    assert!(err.contains("magic-byte"));

    let mismatched_ext_zip = build_stored_zip(&[
        ZipEntry::file(WALLPAPER_MANIFEST_FILENAME, &manifest_bytes),
        ZipEntry::file("wallpaper.jpg", &minimal_png_bytes()),
        ZipEntry::file("preview.jpg", &jpg),
    ]);
    assert!(install_wallpaper_pack_bytes_at(
        &wp_dir,
        "aurora-mist",
        &sha256_hex(&mismatched_ext_zip),
        &mismatched_ext_zip,
    )
    .is_err());

    // 6. Missing previewImage rejected.
    let missing_preview_zip = build_stored_zip(&[
        ZipEntry::file(WALLPAPER_MANIFEST_FILENAME, &manifest_bytes),
        ZipEntry::file("wallpaper.jpg", &jpg),
    ]);
    assert!(install_wallpaper_pack_bytes_at(
        &wp_dir,
        "aurora-mist",
        &sha256_hex(&missing_preview_zip),
        &missing_preview_zip,
    )
    .is_err());

    // 7. Valid ZIP installs cleanly, lists, and passes strict protocol jail checks.
    let installed = install_wallpaper_pack_bytes_at(&wp_dir, "aurora-mist", &valid_sha, &valid_zip)
        .expect("valid wallpaper zip installs");
    assert_eq!(installed.id, "aurora-mist");
    assert_eq!(installed.version, "1.0.0");
    assert_eq!(installed.image, "wallpaper.jpg");
    assert_eq!(installed.preview_image, "preview.jpg");
    assert_eq!(installed.width, 1920);
    assert_eq!(installed.height, 1080);

    let list = list_installed_wallpapers_at(&wp_dir).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, "aurora-mist");

    let resolved_wp = resolve_wallpaper_asset_path_at(&wp_dir, "aurora-mist", "wallpaper.jpg")
        .expect("valid wallpaper image resolves");
    assert!(resolved_wp.is_file());
    let resolved_preview = resolve_wallpaper_asset_path_at(&wp_dir, "aurora-mist", "preview.jpg")
        .expect("valid wallpaper preview resolves");
    assert!(resolved_preview.is_file());

    for bad_rel in [
        "wallpaper.json",
        "../aurora-mist/wallpaper.jpg",
        "sub/wallpaper.jpg",
        "wallpaper.svg",
        "/etc/passwd",
        "missing.jpg",
    ] {
        assert!(
            resolve_wallpaper_asset_path_at(&wp_dir, "aurora-mist", bad_rel).is_err(),
            "jail resolver must reject '{bad_rel}'"
        );
    }
    for &reserved in RESERVED_WALLPAPER_IDS {
        assert!(
            resolve_wallpaper_asset_path_at(&wp_dir, reserved, "wallpaper.jpg").is_err(),
            "jail resolver must reject reserved id '{reserved}'"
        );
    }

    // 8. Wrapper-directory ZIP installs cleanly; uninstall reports reverted_to_default accurately.
    let wrapper_zip = build_valid_wallpaper_zip("deep-nebula", "1.0.0", Some("deep-nebula-pack"));
    install_wallpaper_pack_bytes_at(
        &wp_dir,
        "deep-nebula",
        &sha256_hex(&wrapper_zip),
        &wrapper_zip,
    )
    .expect("wrapper-dir wallpaper zip installs");

    for &reserved in RESERVED_WALLPAPER_IDS {
        assert!(uninstall_wallpaper_pack_at(&wp_dir, reserved, reserved).is_err());
    }

    let uninst_inactive = uninstall_wallpaper_pack_at(&wp_dir, "deep-nebula", "aurora-mist").unwrap();
    assert!(uninst_inactive.removed);
    assert!(!uninst_inactive.reverted_to_default);

    let uninst_active = uninstall_wallpaper_pack_at(&wp_dir, "aurora-mist", "aurora-mist").unwrap();
    assert!(uninst_active.removed);
    assert!(uninst_active.reverted_to_default);
    assert!(!wp_dir.join("aurora-mist").exists());
}

#[test]
fn wallpaper_store_sideloads_local_folder_and_copies_only_allowlisted_files() {
    let tmp = TempTestDir::new("sideload");
    let app_dir = tmp.path.join("appdata");
    let source_dir = tmp.path.join("my-local-wallpaper");

    populate_local_wallpaper_folder(&source_dir, "midnight-forest", "1.0.0");
    // Extra dev files must NOT be copied into installed pack dir.
    fs::write(source_dir.join("README.txt"), b"notes").unwrap();
    fs::write(source_dir.join("evil.js"), b"alert(1)").unwrap();

    let installed =
        sideload_local_wallpaper_pack_in(&app_dir, source_dir.to_string_lossy().as_ref())
            .expect("valid local wallpaper folder sideloads");
    assert_eq!(installed.id, "midnight-forest");

    let installed_dir = wallpapers_dir_at(&app_dir).join("midnight-forest");
    assert!(installed_dir.join(WALLPAPER_MANIFEST_FILENAME).is_file());
    assert!(installed_dir.join("wallpaper.jpg").is_file());
    assert!(installed_dir.join("preview.jpg").is_file());
    assert!(!installed_dir.join("README.txt").exists());
    assert!(!installed_dir.join("evil.js").exists());

    // Corrupt image magic bytes in local folder fail sideload.
    let corrupt_dir = tmp.path.join("corrupt-wallpaper");
    populate_local_wallpaper_folder(&corrupt_dir, "bad-backdrop", "1.0.0");
    fs::write(corrupt_dir.join("wallpaper.jpg"), b"not a jpeg").unwrap();
    assert!(sideload_local_wallpaper_pack_at(&wallpapers_dir_at(&app_dir), &corrupt_dir).is_err());
}

#[test]
fn wallpaper_catalog_fetches_installs_updates_and_rejects_untrusted_origins() {
    let tmp = TempTestDir::new("catalog");
    let app_dir = tmp.path.join("appdata");
    let wp_dir = wallpapers_dir_at(&app_dir);
    let feed_dir = tmp.path.join("feed");
    fs::create_dir_all(&feed_dir).unwrap();

    // Untrusted origins rejected.
    assert!(fetch_wallpaper_catalog_at(
        &wp_dir,
        Some("http://templates.kitecode.dev/v1/wallpapers-catalog.json"),
    )
    .is_err());
    assert!(fetch_wallpaper_catalog_at(
        &wp_dir,
        Some("https://evil.example.com/wallpapers-catalog.json"),
    )
    .is_err());

    let zip_v1 = build_valid_wallpaper_zip("solar-dusk", "1.0.0", Some("solar-dusk"));
    let zip_v1_sha = sha256_hex(&zip_v1);
    fs::write(feed_dir.join("solar-dusk-1.0.0.zip"), &zip_v1).unwrap();

    let catalog_path = feed_dir.join("wallpapers-catalog.json");
    let write_feed = |version: &str, file: &str, size: usize, sha: &str| {
        let feed = json!({
            "schemaVersion": 1,
            "wallpapers": [
                {
                    "id": "solar-dusk",
                    "name": "Solar Dusk",
                    "version": version,
                    "description": "Warm horizon backdrop with soft indigo twilight.",
                    "author": "Kite Visual Studio",
                    "minKiteVersion": "0.1.128",
                    "category": "cosmos",
                    "tone": "dark",
                    "tags": ["cosmos", "dusk"],
                    "image": "wallpaper.jpg",
                    "width": 1920,
                    "height": 1080,
                    "previewGradient": "linear-gradient(135deg, #0f172a 0%, #312e81 60%, #7c2d12 100%)",
                    "swatches": ["#0f172a", "#312e81", "#7c2d12"],
                    "downloadUrl": file,
                    "downloadSizeBytes": size,
                    "sha256": sha,
                    "previewImageUrl": "https://templates.kitecode.dev/v1/previews/wallpapers/solar-dusk.jpg"
                }
            ]
        });
        fs::write(&catalog_path, serde_json::to_vec_pretty(&feed).unwrap()).unwrap();
    };

    write_feed("1.0.0", "solar-dusk-1.0.0.zip", zip_v1.len(), &zip_v1_sha);
    let feed_url = to_file_url(&catalog_path);

    let initial = fetch_wallpaper_catalog_in(&app_dir, Some(&feed_url)).unwrap();
    assert!(!initial.offline_fallback);
    assert_eq!(initial.entries.len(), 1);
    assert!(!initial.entries[0].installed);
    assert!(!initial.entries[0].update_available);

    let installed =
        install_wallpaper_from_catalog_in(&app_dir, "solar-dusk", Some(&feed_url)).unwrap();
    assert_eq!(installed.id, "solar-dusk");
    assert_eq!(installed.version, "1.0.0");

    // Publish v1.1.0 -> updateAvailable flips true -> update cleanly.
    let zip_v2 = build_valid_wallpaper_zip("solar-dusk", "1.1.0", None);
    let zip_v2_sha = sha256_hex(&zip_v2);
    fs::write(feed_dir.join("solar-dusk-1.1.0.zip"), &zip_v2).unwrap();
    write_feed("1.1.0", "solar-dusk-1.1.0.zip", zip_v2.len(), &zip_v2_sha);

    let before_update = fetch_wallpaper_catalog_at(&wp_dir, Some(&feed_url)).unwrap();
    assert!(before_update.entries[0].installed);
    assert_eq!(
        before_update.entries[0].installed_version.as_deref(),
        Some("1.0.0")
    );
    assert!(before_update.entries[0].update_available);

    let updated =
        install_wallpaper_from_catalog_at(&wp_dir, "solar-dusk", Some(&feed_url)).unwrap();
    assert_eq!(updated.version, "1.1.0");

    let after_update = fetch_wallpaper_catalog_at(&wp_dir, Some(&feed_url)).unwrap();
    assert!(!after_update.entries[0].update_available);
    assert_eq!(
        after_update.entries[0].installed_version.as_deref(),
        Some("1.1.0")
    );

    // Offline sentinel resolves cleanly without error.
    let offline =
        fetch_wallpaper_catalog_at(&wp_dir, Some(BUNDLED_OFFLINE_WALLPAPER_SOURCE)).unwrap();
    assert!(offline.offline_fallback);
    assert!(!offline.entries.is_empty());
}

#[test]
fn gallery_preview_images_support_wallpaper_kind_and_jpeg_magic_bytes() {
    let tmp = TempTestDir::new("wallpaper-previews");
    let dist_previews = tmp.path.join("dist-previews");
    let templates_root = tmp.path.join("templates");
    let mods_root = tmp.path.join("mods");
    let characters_root = tmp.path.join("characters");
    let wallpapers_root = tmp.path.join("wallpapers");
    let cache_root = tmp.path.join("cache");
    fs::create_dir_all(dist_previews.join("wallpapers")).unwrap();
    fs::create_dir_all(&templates_root).unwrap();
    fs::create_dir_all(&mods_root).unwrap();
    fs::create_dir_all(&characters_root).unwrap();
    fs::create_dir_all(&wallpapers_root).unwrap();
    fs::create_dir_all(&cache_root).unwrap();

    let roots = PreviewImageRoots {
        dist_previews_root: Some(dist_previews.clone()),
        templates_root,
        mods_root,
        characters_root,
        wallpapers_root: wallpapers_root.clone(),
        cache_root: cache_root.clone(),
    };

    let jpg = minimal_jpeg_bytes();
    assert_eq!(detect_preview_image_mime(&jpg).unwrap(), "image/jpeg");

    // Reserved & traversal wallpaper IDs rejected.
    for &reserved in RESERVED_WALLPAPER_IDS {
        assert!(
            read_gallery_preview_image_at(&roots, "wallpaper", reserved, None, None, None).is_err(),
            "reserved wallpaper id '{reserved}' must be rejected"
        );
    }
    assert!(
        read_gallery_preview_image_at(&roots, "wallpaper", "../escape", None, None, None).is_err()
    );

    // 1. local-dist resolution under previews/wallpapers/<id>.jpg
    fs::write(dist_previews.join("wallpapers").join("aurora-mist.jpg"), &jpg).unwrap();
    let dist_dto =
        read_gallery_preview_image_at(&roots, "wallpaper", "aurora-mist", None, None, None)
            .unwrap()
            .expect("dist wallpaper JPEG preview resolves");
    assert_eq!(dist_dto.source, "local-dist");
    assert_eq!(dist_dto.mime_type, "image/jpeg");
    assert!(dist_dto.data_url.starts_with("data:image/jpeg;base64,"));

    // 2. installed-pack resolution under wallpapers_root/<id>/preview.jpg
    let installed_wp_dir = wallpapers_root.join("midnight-forest");
    fs::create_dir_all(&installed_wp_dir).unwrap();
    fs::write(installed_wp_dir.join("preview.jpg"), &jpg).unwrap();
    let installed_dto =
        read_gallery_preview_image_at(&roots, "wallpaper", "midnight-forest", None, None, None)
            .unwrap()
            .expect("installed wallpaper JPEG preview resolves");
    assert_eq!(installed_dto.source, "installed-pack");
    assert_eq!(installed_dto.mime_type, "image/jpeg");

    // Spoofed bytes in installed wallpaper preview fail magic-byte guard.
    let spoofed_dir = wallpapers_root.join("spoofed-wp");
    fs::create_dir_all(&spoofed_dir).unwrap();
    fs::write(spoofed_dir.join("preview.jpg"), b"<svg onload=alert(1)></svg>").unwrap();
    assert!(
        read_gallery_preview_image_at(&roots, "wallpaper", "spoofed-wp", None, None, None).is_err()
    );

    // 3. Trusted HTTPS JPEG fetch -> atomic cache as .jpg -> cache hit.
    let trusted_url = "https://templates.kitecode.dev/v1/previews/wallpapers/solar-dusk.jpg";
    let remote_dto = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "wallpaper",
        "solar-dusk",
        None,
        Some(trusted_url),
        None,
        |url, _, _| {
            assert_eq!(url, trusted_url);
            Ok(jpg.clone())
        },
    )
    .unwrap()
    .expect("remote wallpaper JPEG preview resolves");
    assert_eq!(remote_dto.source, "remote");
    assert_eq!(remote_dto.mime_type, "image/jpeg");
    assert!(cache_root
        .join("wallpapers")
        .join("solar-dusk")
        .join("solar-dusk.jpg")
        .is_file());

    let cached_dto = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "wallpaper",
        "solar-dusk",
        None,
        Some(trusted_url),
        None,
        |_, _, _| panic!("fetcher must not run on cache hit"),
    )
    .unwrap()
    .expect("cached wallpaper JPEG preview resolves");
    assert_eq!(cached_dto.source, "cache");
    assert_eq!(cached_dto.data_url, remote_dto.data_url);
}

#[test]
fn real_repo_wallpapers_catalog_parses_all_14_entries_and_installs_tokyo_rain() {
    let dir = crate::store::TempDirGuard::create_in(&std::env::temp_dir(), "kite-wp-real-repo-test").unwrap();
    let wp_dir = dir.path.join("wallpapers");
    let fetched = fetch_wallpaper_catalog_at(&wp_dir, None)
        .expect("real repo wallpapers-catalog.json should parse cleanly");
    assert_eq!(
        fetched.entries.len(),
        14,
        "expected 14 real repo wallpapers, got {} (source={}, warning={:?})",
        fetched.entries.len(),
        fetched.source_url,
        fetched.warning
    );
    let installed = install_wallpaper_from_catalog_at(&wp_dir, "tokyo-rain", None)
        .expect("tokyo-rain should install cleanly from real repo dist zip");
    assert_eq!(installed.id, "tokyo-rain");
    assert_eq!(installed.image, "wallpaper.jpg");
    assert_eq!(installed.preview_image, "preview.jpg");
    assert!(resolve_wallpaper_asset_path_at(&wp_dir, "tokyo-rain", "wallpaper.jpg").is_ok());
}
