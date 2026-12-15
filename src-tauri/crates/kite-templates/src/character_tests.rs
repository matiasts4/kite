use crate::character_catalog::{
    fetch_character_catalog_at, fetch_character_catalog_in, install_character_pack_from_catalog_at,
    install_character_pack_from_catalog_in, BUNDLED_OFFLINE_CHARACTER_SOURCE,
};
use crate::character_schema::{
    parse_and_validate_character_manifest, CharacterPackCategory, CANONICAL_ARCHETYPES,
    CANONICAL_AURA_PHASES, CANONICAL_STATES, MAX_CHARACTER_MANIFEST_BYTES,
    RESERVED_CHARACTER_PACK_IDS,
};
use crate::character_store::{
    characters_dir_at, install_character_pack_bytes_at, list_installed_character_packs_at,
    read_installed_character_pack_at, resolve_character_pack_sprite_path_at,
    sideload_local_character_pack_at, sideload_local_character_pack_in,
    uninstall_character_pack_at, CHARACTER_MANIFEST_FILENAME, MAX_CHARACTER_PACK_FILES,
};
use crate::preview_images::{
    read_gallery_preview_image_at, read_gallery_preview_image_at_with_fetcher, PreviewImageRoots,
};
use crate::store::sha256_hex;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

struct TempTestDir {
    path: PathBuf,
}

impl TempTestDir {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "kite-char-test-{label}-{}-{}",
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

fn sample_archetypes_value() -> Value {
    let mut map = Map::new();
    for &arch in CANONICAL_ARCHETYPES {
        map.insert(
            arch.to_string(),
            json!({
                "label": format!("Hero {arch}"),
                "subtitle": format!("Role {arch} specialist")
            }),
        );
    }
    Value::Object(map)
}

fn sample_sprites_value() -> Value {
    let mut outer = Map::new();
    for &arch in CANONICAL_ARCHETYPES {
        let mut inner = Map::new();
        for &state in CANONICAL_STATES {
            inner.insert(
                state.to_string(),
                json!(format!("sprites/{arch}_{state}.png")),
            );
        }
        outer.insert(arch.to_string(), Value::Object(inner));
    }
    Value::Object(outer)
}

fn sample_character_manifest_value(id: &str, version: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "id": id,
        "name": format!("Pack {id}"),
        "version": version,
        "description": "High-res 48x48 animated character pack.",
        "author": "Kite Pixel Craft",
        "minKiteVersion": "0.1.120",
        "category": "pets",
        "tags": ["pixel", "48x48", "animated"],
        "frameWidth": 48,
        "frameHeight": 48,
        "frames": 8,
        "fps": 10,
        "archetypes": sample_archetypes_value(),
        "sprites": sample_sprites_value(),
        "preview": {
            "previewImage": "preview.png",
            "swatches": ["#0f172a", "#38bdf8", "#f59e0b"]
        }
    })
}

fn build_valid_character_zip(
    id: &str,
    version: &str,
    wrapper_dir: Option<&str>,
    include_preview: bool,
) -> Vec<u8> {
    let manifest_bytes = serde_json::to_vec(&sample_character_manifest_value(id, version)).unwrap();
    let png = minimal_png_bytes();

    let mut owned_files: Vec<(String, Vec<u8>)> = Vec::new();
    let prefix = wrapper_dir.map(|w| format!("{w}/")).unwrap_or_default();
    owned_files.push((format!("{prefix}{CHARACTER_MANIFEST_FILENAME}"), manifest_bytes));
    if include_preview {
        owned_files.push((format!("{prefix}preview.png"), png.clone()));
    }
    for &arch in CANONICAL_ARCHETYPES {
        for &state in CANONICAL_STATES {
            owned_files.push((
                format!("{prefix}sprites/{arch}_{state}.png"),
                png.clone(),
            ));
        }
    }

    let entries: Vec<ZipEntry<'_>> = owned_files
        .iter()
        .map(|(name, data)| ZipEntry::file(name, data))
        .collect();
    build_stored_zip(&entries)
}

fn populate_local_character_folder(dir: &Path, id: &str, version: &str, include_preview: bool) {
    fs::create_dir_all(dir.join("sprites")).unwrap();
    let manifest_bytes =
        serde_json::to_vec_pretty(&sample_character_manifest_value(id, version)).unwrap();
    fs::write(dir.join(CHARACTER_MANIFEST_FILENAME), manifest_bytes).unwrap();
    let png = minimal_png_bytes();
    for &arch in CANONICAL_ARCHETYPES {
        for &state in CANONICAL_STATES {
            fs::write(dir.join("sprites").join(format!("{arch}_{state}.png")), &png).unwrap();
        }
    }
    if include_preview {
        fs::write(dir.join("preview.png"), &png).unwrap();
    }
}

#[test]
fn character_schema_validates_complete_manifest_and_rejects_invalid_inputs() {
    let valid_bytes = serde_json::to_vec(&sample_character_manifest_value("kittens", "1.0.0")).unwrap();
    let parsed = parse_and_validate_character_manifest(&valid_bytes).expect("valid manifest parses");
    assert_eq!(parsed.id, "kittens");
    assert_eq!(parsed.category, CharacterPackCategory::Pets);
    assert_eq!(parsed.archetypes.len(), 7);
    assert_eq!(parsed.sprites.len(), 7);

    // All 6 categories deserialize cleanly.
    for (raw_cat, expected) in [
        ("pets", CharacterPackCategory::Pets),
        ("scifi", CharacterPackCategory::Scifi),
        ("anime", CharacterPackCategory::Anime),
        ("monsters", CharacterPackCategory::Monsters),
        ("figurines", CharacterPackCategory::Figurines),
        ("fantasy", CharacterPackCategory::Fantasy),
    ] {
        let mut v = sample_character_manifest_value("kittens", "1.0.0");
        v["category"] = json!(raw_cat);
        let m = parse_and_validate_character_manifest(&serde_json::to_vec(&v).unwrap()).unwrap();
        assert_eq!(m.category, expected);
    }

    // Reserved IDs rejected.
    for &reserved in RESERVED_CHARACTER_PACK_IDS {
        let v = sample_character_manifest_value(reserved, "1.0.0");
        assert!(
            parse_and_validate_character_manifest(&serde_json::to_vec(&v).unwrap()).is_err(),
            "reserved id '{reserved}' must be rejected"
        );
    }

    // Wrong schema version rejected.
    let mut bad_schema = sample_character_manifest_value("kittens", "1.0.0");
    bad_schema["schemaVersion"] = json!(2);
    assert!(parse_and_validate_character_manifest(&serde_json::to_vec(&bad_schema).unwrap()).is_err());

    // Unknown field rejected.
    let mut unknown_field = sample_character_manifest_value("kittens", "1.0.0");
    unknown_field["customScript"] = json!("alert(1)");
    assert!(
        parse_and_validate_character_manifest(&serde_json::to_vec(&unknown_field).unwrap()).is_err()
    );

    // Missing archetype rejected.
    let mut missing_arch = sample_character_manifest_value("kittens", "1.0.0");
    missing_arch["archetypes"].as_object_mut().unwrap().remove("watcher");
    assert!(
        parse_and_validate_character_manifest(&serde_json::to_vec(&missing_arch).unwrap()).is_err()
    );

    // Missing state in sprites rejected.
    let mut missing_state = sample_character_manifest_value("kittens", "1.0.0");
    missing_state["sprites"]["coordinator"]
        .as_object_mut()
        .unwrap()
        .remove("retired");
    assert!(
        parse_and_validate_character_manifest(&serde_json::to_vec(&missing_state).unwrap()).is_err()
    );

    // Traversal / unsafe / non-PNG sprite paths rejected.
    for bad_sprite in [
        "../secret.png",
        "sprites/../secret.png",
        "/sprites/coordinator_working.png",
        "sprites\\coordinator_working.png",
        "sprites/sub/coordinator_working.png",
        "sprites/coordinator_working.svg",
        "sprites/coordinator_working.webp",
        "sprites/BadUpper.png",
        "sprites/%2e%2e.png",
        "preview.png",
    ] {
        let mut bad = sample_character_manifest_value("kittens", "1.0.0");
        bad["sprites"]["coordinator"]["working"] = json!(bad_sprite);
        assert!(
            parse_and_validate_character_manifest(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "expected bad sprite path '{bad_sprite}' to be rejected"
        );
    }

    // Invalid preview path and swatches rejected.
    let mut bad_preview = sample_character_manifest_value("kittens", "1.0.0");
    bad_preview["preview"]["previewImage"] = json!("../preview.png");
    assert!(
        parse_and_validate_character_manifest(&serde_json::to_vec(&bad_preview).unwrap()).is_err()
    );

    let mut bad_swatch = sample_character_manifest_value("kittens", "1.0.0");
    bad_swatch["preview"]["swatches"] = json!(["#fff"]);
    assert!(
        parse_and_validate_character_manifest(&serde_json::to_vec(&bad_swatch).unwrap()).is_err()
    );

    // Out-of-bounds frame/fps limits rejected.
    for (field, val) in [
        ("frameWidth", 23),
        ("frameWidth", 97),
        ("frameHeight", 16),
        ("frames", 0),
        ("frames", 17),
        ("fps", 0),
        ("fps", 25),
    ] {
        let mut bad = sample_character_manifest_value("kittens", "1.0.0");
        bad[field] = json!(val);
        assert!(
            parse_and_validate_character_manifest(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "expected {field}={val} to be rejected"
        );
    }

    // Oversized manifest rejected.
    let mut huge = sample_character_manifest_value("kittens", "1.0.0");
    huge["description"] = json!("a".repeat(MAX_CHARACTER_MANIFEST_BYTES + 16));
    assert!(parse_and_validate_character_manifest(&serde_json::to_vec(&huge).unwrap()).is_err());
}

#[test]
fn character_store_zip_install_security_gates_and_lifecycle() {
    let tmp = TempTestDir::new("zip-security");
    let chars_dir = tmp.path.join("characters");

    let valid_zip = build_valid_character_zip("kittens", "1.0.0", None, true);
    let valid_sha = sha256_hex(&valid_zip);

    // 1. SHA-256 mismatch rejected.
    let err = install_character_pack_bytes_at(&chars_dir, "kittens", &"0".repeat(64), &valid_zip)
        .expect_err("SHA-256 mismatch must fail");
    assert!(err.contains("SHA-256"));
    assert!(!chars_dir.join("kittens").exists());

    // 2. Zip-slip traversal rejected.
    let manifest_bytes =
        serde_json::to_vec(&sample_character_manifest_value("kittens", "1.0.0")).unwrap();
    let png = minimal_png_bytes();
    for bad_path in ["../evil.png", "/etc/passwd.png", "C:\\evil.png", "sprites/../../evil.png"] {
        let bad_zip = build_stored_zip(&[
            ZipEntry::file(CHARACTER_MANIFEST_FILENAME, &manifest_bytes),
            ZipEntry::file(bad_path, &png),
        ]);
        let res = install_character_pack_bytes_at(
            &chars_dir,
            "kittens",
            &sha256_hex(&bad_zip),
            &bad_zip,
        );
        assert!(res.is_err(), "traversal path '{bad_path}' must be rejected");
    }

    // 3. Symlink entry rejected.
    let symlink_zip = build_stored_zip(&[
        ZipEntry::file(CHARACTER_MANIFEST_FILENAME, &manifest_bytes),
        ZipEntry {
            name: "sprites/coordinator_working.png",
            data: b"/etc/passwd",
            version_made_by: (3 << 8) | 20,
            external_attr: 0o120777 << 16,
        },
    ]);
    assert!(install_character_pack_bytes_at(
        &chars_dir,
        "kittens",
        &sha256_hex(&symlink_zip),
        &symlink_zip
    )
    .is_err());

    // 4. Disallowed file types rejected (including .exe, .js, .html, .svg, .jpg, stray files).
    for bad_file in [
        "payload.exe",
        "script.js",
        "index.html",
        "icon.svg",
        "photo.jpg",
        "stray.png",
        "sprites/sub/a.png",
    ] {
        let mut owned: Vec<(String, Vec<u8>)> = vec![
            (CHARACTER_MANIFEST_FILENAME.to_string(), manifest_bytes.clone()),
            (bad_file.to_string(), png.clone()),
        ];
        for &arch in CANONICAL_ARCHETYPES {
            for &state in CANONICAL_STATES {
                owned.push((format!("sprites/{arch}_{state}.png"), png.clone()));
            }
        }
        let entries: Vec<ZipEntry<'_>> = owned
            .iter()
            .map(|(n, d)| ZipEntry::file(n, d))
            .collect();
        let bad_zip = build_stored_zip(&entries);
        assert!(
            install_character_pack_bytes_at(&chars_dir, "kittens", &sha256_hex(&bad_zip), &bad_zip)
                .is_err(),
            "disallowed file '{bad_file}' must be rejected"
        );
    }

    // 5. Non-PNG bytes disguised as a sprite PNG rejected.
    let mut bad_magic_owned: Vec<(String, Vec<u8>)> =
        vec![(CHARACTER_MANIFEST_FILENAME.to_string(), manifest_bytes.clone())];
    for &arch in CANONICAL_ARCHETYPES {
        for &state in CANONICAL_STATES {
            let bytes = if arch == "coordinator" && state == "working" {
                b"<html>not a png</html>".to_vec()
            } else {
                png.clone()
            };
            bad_magic_owned.push((format!("sprites/{arch}_{state}.png"), bytes));
        }
    }
    let bad_magic_entries: Vec<ZipEntry<'_>> = bad_magic_owned
        .iter()
        .map(|(n, d)| ZipEntry::file(n, d))
        .collect();
    let bad_magic_zip = build_stored_zip(&bad_magic_entries);
    let err = install_character_pack_bytes_at(
        &chars_dir,
        "kittens",
        &sha256_hex(&bad_magic_zip),
        &bad_magic_zip,
    )
    .expect_err("non-PNG sprite bytes must be rejected");
    assert!(err.contains("PNG magic-byte"));

    // 6. Valid ZIP installs cleanly, lists, reads, and resolves sprites.
    let installed = install_character_pack_bytes_at(&chars_dir, "kittens", &valid_sha, &valid_zip)
        .expect("valid character pack zip installs");
    assert_eq!(installed.id, "kittens");
    assert_eq!(installed.version, "1.0.0");
    assert_eq!(installed.frame_width, 48);
    assert_eq!(installed.archetypes.len(), 7);

    let list = list_installed_character_packs_at(&chars_dir).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, "kittens");

    let read_back = read_installed_character_pack_at(&chars_dir, "kittens").unwrap();
    assert_eq!(read_back.id, "kittens");
    assert_eq!(read_back.manifest.version, "1.0.0");

    // 7. Strict jail check for kite-char-pack protocol resolver.
    let resolved_sprite = resolve_character_pack_sprite_path_at(
        &chars_dir,
        "kittens",
        "sprites/coordinator_working.png",
    )
    .expect("valid sprite resolves");
    assert!(resolved_sprite.is_file());
    let resolved_preview =
        resolve_character_pack_sprite_path_at(&chars_dir, "kittens", "preview.png")
            .expect("valid preview resolves");
    assert!(resolved_preview.is_file());

    for bad_rel in [
        "../kittens/preview.png",
        "sprites/../character-pack.json",
        "character-pack.json",
        "sprites/sub/x.png",
        "sprites/x.svg",
        "/etc/passwd",
    ] {
        assert!(
            resolve_character_pack_sprite_path_at(&chars_dir, "kittens", bad_rel).is_err(),
            "jail resolver must reject '{bad_rel}'"
        );
    }
    assert!(
        resolve_character_pack_sprite_path_at(&chars_dir, "pack", "preview.png").is_err(),
        "jail resolver must reject reserved pack id"
    );

    // 8. Uninstall reports reverted_to_default accurately and forbids reserved IDs.
    assert!(uninstall_character_pack_at(&chars_dir, "pack", "pack").is_err());
    assert!(uninstall_character_pack_at(&chars_dir, "default", "default").is_err());

    let wrapper_zip = build_valid_character_zip("owls", "1.0.0", Some("owls-pack"), false);
    install_character_pack_bytes_at(&chars_dir, "owls", &sha256_hex(&wrapper_zip), &wrapper_zip)
        .expect("wrapper-dir zip installs cleanly");

    let uninst_inactive = uninstall_character_pack_at(&chars_dir, "owls", "kittens").unwrap();
    assert!(uninst_inactive.removed);
    assert!(!uninst_inactive.reverted_to_default);

    let uninst_active = uninstall_character_pack_at(&chars_dir, "kittens", "kittens").unwrap();
    assert!(uninst_active.removed);
    assert!(uninst_active.reverted_to_default);
    assert!(!chars_dir.join("kittens").exists());
}

#[test]
fn character_store_sideloads_local_folder_and_copies_only_allowlisted_files() {
    let tmp = TempTestDir::new("sideload");
    let app_dir = tmp.path.join("appdata");
    let source_dir = tmp.path.join("my-local-pack");

    populate_local_character_folder(&source_dir, "anime-legends", "1.0.0", true);
    // Drop extra non-allowlisted dev files in source folder — sideload must NOT copy them.
    fs::write(source_dir.join("README.txt"), b"dev notes").unwrap();
    fs::write(source_dir.join("evil.js"), b"console.log(1)").unwrap();

    let installed = sideload_local_character_pack_in(&app_dir, source_dir.to_string_lossy().as_ref())
        .expect("valid local character pack sideloads");
    assert_eq!(installed.id, "anime-legends");

    let installed_dir = characters_dir_at(&app_dir).join("anime-legends");
    assert!(installed_dir.join(CHARACTER_MANIFEST_FILENAME).is_file());
    assert!(installed_dir.join("preview.png").is_file());
    assert!(installed_dir.join("sprites/coordinator_working.png").is_file());
    assert!(!installed_dir.join("README.txt").exists());
    assert!(!installed_dir.join("evil.js").exists());

    // Optional preview.png omitted still succeeds.
    let no_preview_dir = tmp.path.join("no-preview-pack");
    populate_local_character_folder(&no_preview_dir, "pocket-monsters", "1.0.0", false);
    let installed_no_preview =
        sideload_local_character_pack_at(&characters_dir_at(&app_dir), &no_preview_dir)
            .expect("sideload without optional preview.png succeeds");
    assert_eq!(installed_no_preview.id, "pocket-monsters");

    // Non-PNG sprite in local folder fails.
    let corrupt_dir = tmp.path.join("corrupt-pack");
    populate_local_character_folder(&corrupt_dir, "bad-sprites", "1.0.0", false);
    fs::write(corrupt_dir.join("sprites/watcher_retired.png"), b"not png").unwrap();
    assert!(sideload_local_character_pack_at(&characters_dir_at(&app_dir), &corrupt_dir).is_err());
}

#[test]
fn character_catalog_fetches_installs_updates_and_rejects_untrusted_origins() {
    let tmp = TempTestDir::new("catalog");
    let app_dir = tmp.path.join("appdata");
    let chars_dir = characters_dir_at(&app_dir);
    let feed_dir = tmp.path.join("feed");
    fs::create_dir_all(&feed_dir).unwrap();

    // Untrusted HTTP/HTTPS origins rejected.
    assert!(
        fetch_character_catalog_at(&chars_dir, Some("http://templates.kitecode.dev/v1/characters-catalog.json"))
            .is_err()
    );
    assert!(
        fetch_character_catalog_at(&chars_dir, Some("https://evil.example.com/characters-catalog.json"))
            .is_err()
    );

    let zip_v1 = build_valid_character_zip("spirits", "1.0.0", Some("spirits"), true);
    let zip_v1_sha = sha256_hex(&zip_v1);
    fs::write(feed_dir.join("spirits-1.0.0.zip"), &zip_v1).unwrap();

    let catalog_path = feed_dir.join("characters-catalog.json");
    let write_feed = |version: &str, file: &str, size: usize, sha: &str| {
        let feed = json!({
            "schemaVersion": 1,
            "characters": [
                {
                    "id": "spirits",
                    "name": "Cozy Spirits",
                    "version": version,
                    "description": "Collectible folk-spirit figurines.",
                    "author": "Kite Pixel Craft",
                    "minKiteVersion": "0.1.120",
                    "category": "figurines",
                    "tags": ["cozy", "figurines"],
                    "frameWidth": 48,
                    "frameHeight": 48,
                    "frames": 8,
                    "fps": 10,
                    "archetypes": sample_archetypes_value(),
                    "swatches": ["#0f172a", "#38bdf8"],
                    "downloadUrl": file,
                    "downloadSizeBytes": size,
                    "sha256": sha,
                    "previewImageUrl": "https://templates.kitecode.dev/v1/previews/characters/spirits.png"
                }
            ]
        });
        fs::write(&catalog_path, serde_json::to_vec_pretty(&feed).unwrap()).unwrap();
    };

    write_feed("1.0.0", "spirits-1.0.0.zip", zip_v1.len(), &zip_v1_sha);
    let feed_url = to_file_url(&catalog_path);

    let initial = fetch_character_catalog_in(&app_dir, Some(&feed_url)).unwrap();
    assert!(!initial.offline_fallback);
    assert_eq!(initial.entries.len(), 1);
    assert!(!initial.entries[0].installed);
    assert!(!initial.entries[0].update_available);

    let installed =
        install_character_pack_from_catalog_in(&app_dir, "spirits", Some(&feed_url)).unwrap();
    assert_eq!(installed.id, "spirits");
    assert_eq!(installed.version, "1.0.0");

    // Publish v1.1.0 -> updateAvailable flips true -> update cleanly.
    let zip_v2 = build_valid_character_zip("spirits", "1.1.0", None, true);
    let zip_v2_sha = sha256_hex(&zip_v2);
    fs::write(feed_dir.join("spirits-1.1.0.zip"), &zip_v2).unwrap();
    write_feed("1.1.0", "spirits-1.1.0.zip", zip_v2.len(), &zip_v2_sha);

    let before_update = fetch_character_catalog_at(&chars_dir, Some(&feed_url)).unwrap();
    assert!(before_update.entries[0].installed);
    assert_eq!(before_update.entries[0].installed_version.as_deref(), Some("1.0.0"));
    assert!(before_update.entries[0].update_available);

    let updated =
        install_character_pack_from_catalog_at(&chars_dir, "spirits", Some(&feed_url)).unwrap();
    assert_eq!(updated.version, "1.1.0");

    let after_update = fetch_character_catalog_at(&chars_dir, Some(&feed_url)).unwrap();
    assert!(!after_update.entries[0].update_available);
    assert_eq!(after_update.entries[0].installed_version.as_deref(), Some("1.1.0"));

    // Bundled offline sentinel resolves cleanly without error.
    let offline =
        fetch_character_catalog_at(&chars_dir, Some(BUNDLED_OFFLINE_CHARACTER_SOURCE)).unwrap();
    assert!(offline.offline_fallback);
    assert!(!offline.entries.is_empty());
}

#[test]
fn gallery_preview_images_support_character_kind_across_dist_installed_and_remote_cache() {
    let tmp = TempTestDir::new("char-previews");
    let dist_previews = tmp.path.join("dist-previews");
    let templates_root = tmp.path.join("templates");
    let mods_root = tmp.path.join("mods");
    let characters_root = tmp.path.join("characters");
    let cache_root = tmp.path.join("cache");
    fs::create_dir_all(dist_previews.join("characters")).unwrap();
    fs::create_dir_all(&templates_root).unwrap();
    fs::create_dir_all(&mods_root).unwrap();
    fs::create_dir_all(&characters_root).unwrap();
    fs::create_dir_all(&cache_root).unwrap();

    let roots = PreviewImageRoots {
        dist_previews_root: Some(dist_previews.clone()),
        templates_root,
        mods_root,
        characters_root: characters_root.clone(),
        wallpapers_root: tmp.path.join("wallpapers"),
        cache_root: cache_root.clone(),
    };

    let png = minimal_png_bytes();
    let webp = minimal_webp_bytes();

    // Reserved & traversal character IDs rejected.
    assert!(read_gallery_preview_image_at(&roots, "character", "default", None, None, None).is_err());
    assert!(read_gallery_preview_image_at(&roots, "character", "pack", None, None, None).is_err());
    assert!(read_gallery_preview_image_at(&roots, "character", "prowl", None, None, None).is_err());
    assert!(
        read_gallery_preview_image_at(&roots, "character", "../escape", None, None, None).is_err()
    );

    // 1. local-dist resolution under previews/characters/<id>.png
    fs::write(dist_previews.join("characters").join("kittens.png"), &png).unwrap();
    let dist_dto = read_gallery_preview_image_at(&roots, "character", "kittens", None, None, None)
        .unwrap()
        .expect("dist character preview resolves");
    assert_eq!(dist_dto.source, "local-dist");
    assert_eq!(dist_dto.mime_type, "image/png");

    // 2. installed-pack resolution under characters_root/<id>/preview.webp
    let installed_pack_dir = characters_root.join("anime-legends");
    fs::create_dir_all(&installed_pack_dir).unwrap();
    fs::write(installed_pack_dir.join("preview.webp"), &webp).unwrap();
    let installed_dto =
        read_gallery_preview_image_at(&roots, "character", "anime-legends", None, None, None)
            .unwrap()
            .expect("installed character preview resolves");
    assert_eq!(installed_dto.source, "installed-pack");
    assert_eq!(installed_dto.mime_type, "image/webp");

    // Spoofed preview bytes in installed pack fail magic-byte guard.
    let spoofed_dir = characters_root.join("spoofed-pack");
    fs::create_dir_all(&spoofed_dir).unwrap();
    fs::write(spoofed_dir.join("preview.png"), b"<svg onload=alert(1)></svg>").unwrap();
    assert!(
        read_gallery_preview_image_at(&roots, "character", "spoofed-pack", None, None, None)
            .is_err()
    );

    // 3. Trusted HTTPS fetch -> atomic cache -> cache hit.
    let trusted_url = "https://templates.kitecode.dev/v1/previews/characters/pocket-monsters.png";
    let remote_dto = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "character",
        "pocket-monsters",
        None,
        Some(trusted_url),
        None,
        |url, _, _| {
            assert_eq!(url, trusted_url);
            Ok(png.clone())
        },
    )
    .unwrap()
    .expect("remote character preview resolves");
    assert_eq!(remote_dto.source, "remote");
    assert_eq!(remote_dto.mime_type, "image/png");
    assert!(cache_root
        .join("characters")
        .join("pocket-monsters")
        .join("pocket-monsters.png")
        .is_file());

    let cached_dto = read_gallery_preview_image_at_with_fetcher(
        &roots,
        "character",
        "pocket-monsters",
        None,
        Some(trusted_url),
        None,
        |_, _, _| panic!("fetcher must not run on cache hit"),
    )
    .unwrap()
    .expect("cached character preview resolves");
    assert_eq!(cached_dto.source, "cache");
    assert_eq!(cached_dto.data_url, remote_dto.data_url);
}

fn sample_special_character_manifest_value(id: &str, version: &str) -> Value {
    let mut manifest = sample_character_manifest_value(id, version);
    manifest["specialFrames"] = json!(12);
    manifest["specialFps"] = json!(12);
    for &arch in CANONICAL_ARCHETYPES {
        manifest["archetypes"][arch]["power"] = json!({
            "name": format!("{arch} Surge"),
            "accent": "#38bdf8"
        });
        manifest["sprites"][arch]["special"] = json!(format!("sprites/{arch}_special.png"));
    }
    manifest
}

#[test]
fn character_pack_special_power_and_backwards_compatibility() {
    // (a) Existing schemaVersion 1 pack without `special` or `power` still passes cleanly.
    let legacy_bytes =
        serde_json::to_vec(&sample_character_manifest_value("legacy-pets", "1.0.0")).unwrap();
    let legacy = parse_and_validate_character_manifest(&legacy_bytes)
        .expect("legacy manifest without special/power passes");
    assert_eq!(legacy.special_frames, None);
    assert_eq!(legacy.special_fps, None);
    assert_eq!(legacy.archetypes["coordinator"].power, None);

    // (b) Pack with `sprites.<arch>.special`, `specialFrames`, `specialFps`, and `power`
    // passes validation, installs from ZIP, and sideloads with `special` PNG preserved on disk.
    let special_manifest = sample_special_character_manifest_value("power-pets", "1.0.0");
    let special_bytes = serde_json::to_vec(&special_manifest).unwrap();
    let parsed_special = parse_and_validate_character_manifest(&special_bytes)
        .expect("special manifest with power passes");
    assert_eq!(parsed_special.special_frames, Some(12));
    assert_eq!(parsed_special.special_fps, Some(12));
    let coord_power = parsed_special.archetypes["coordinator"]
        .power
        .as_ref()
        .expect("power metadata present");
    assert_eq!(coord_power.name, "coordinator Surge");
    assert_eq!(coord_power.accent.as_deref(), Some("#38bdf8"));

    let png = minimal_png_bytes();
    let mut zip_files: Vec<(String, Vec<u8>)> = vec![
        (CHARACTER_MANIFEST_FILENAME.to_string(), special_bytes.clone()),
        ("preview.png".to_string(), png.clone()),
    ];
    for &arch in CANONICAL_ARCHETYPES {
        for &state in CANONICAL_STATES {
            zip_files.push((format!("sprites/{arch}_{state}.png"), png.clone()));
        }
        zip_files.push((format!("sprites/{arch}_special.png"), png.clone()));
    }
    let zip_entries: Vec<ZipEntry<'_>> = zip_files
        .iter()
        .map(|(n, d)| ZipEntry::file(n, d))
        .collect();
    let special_zip = build_stored_zip(&zip_entries);
    let special_sha = sha256_hex(&special_zip);

    let tmp = TempTestDir::new("special-power");
    let chars_dir = tmp.path.join("characters");
    let installed = install_character_pack_bytes_at(&chars_dir, "power-pets", &special_sha, &special_zip)
        .expect("special pack zip installs");
    assert_eq!(installed.special_frames, Some(12));
    assert_eq!(installed.special_fps, Some(12));
    assert!(chars_dir.join("power-pets/sprites/coordinator_special.png").is_file());
    assert!(resolve_character_pack_sprite_path_at(
        &chars_dir,
        "power-pets",
        "sprites/coordinator_special.png"
    )
    .is_ok());

    // Sideloading preserves `special` PNGs on disk too.
    let sideload_src = tmp.path.join("sideload-special");
    populate_local_character_folder(&sideload_src, "sideload-power", "1.0.0", true);
    let sideload_manifest = sample_special_character_manifest_value("sideload-power", "1.0.0");
    fs::write(
        sideload_src.join(CHARACTER_MANIFEST_FILENAME),
        serde_json::to_vec_pretty(&sideload_manifest).unwrap(),
    )
    .unwrap();
    for &arch in CANONICAL_ARCHETYPES {
        fs::write(
            sideload_src.join("sprites").join(format!("{arch}_special.png")),
            &png,
        )
        .unwrap();
    }
    let sideloaded = sideload_local_character_pack_at(&chars_dir, &sideload_src)
        .expect("sideload with special sprites succeeds");
    assert_eq!(sideloaded.special_frames, Some(12));
    assert_eq!(sideloaded.special_fps, Some(12));
    assert!(chars_dir
        .join("sideload-power/sprites/coordinator_special.png")
        .is_file());

    // (c) Missing referenced `special` PNG file fails install and sideload.
    let mut missing_zip_files: Vec<(String, Vec<u8>)> = vec![
        (CHARACTER_MANIFEST_FILENAME.to_string(), special_bytes.clone()),
        ("preview.png".to_string(), png.clone()),
    ];
    for &arch in CANONICAL_ARCHETYPES {
        for &state in CANONICAL_STATES {
            missing_zip_files.push((format!("sprites/{arch}_{state}.png"), png.clone()));
        }
        if arch != "watcher" {
            missing_zip_files.push((format!("sprites/{arch}_special.png"), png.clone()));
        }
    }
    let missing_entries: Vec<ZipEntry<'_>> = missing_zip_files
        .iter()
        .map(|(n, d)| ZipEntry::file(n, d))
        .collect();
    let missing_zip = build_stored_zip(&missing_entries);
    let err = install_character_pack_bytes_at(
        &chars_dir,
        "power-pets",
        &sha256_hex(&missing_zip),
        &missing_zip,
    )
    .expect_err("missing referenced special PNG must fail install");
    assert!(err.contains("watcher_special.png"));

    fs::remove_file(sideload_src.join("sprites/watcher_special.png")).unwrap();
    let err = sideload_local_character_pack_at(&chars_dir, &sideload_src)
        .expect_err("missing referenced special PNG must fail sideload");
    assert!(err.contains("watcher_special.png"));

    // (d) Invalid `power.accent`, out-of-range `specialFrames` / `specialFps`, and unknown state key are rejected.
    let mut bad_accent = sample_special_character_manifest_value("power-pets", "1.0.0");
    bad_accent["archetypes"]["coordinator"]["power"]["accent"] = json!("not-hex");
    assert!(parse_and_validate_character_manifest(&serde_json::to_vec(&bad_accent).unwrap()).is_err());

    for bad_frames in [0, 20] {
        let mut bad = sample_special_character_manifest_value("power-pets", "1.0.0");
        bad["specialFrames"] = json!(bad_frames);
        assert!(
            parse_and_validate_character_manifest(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "specialFrames={bad_frames} must be rejected"
        );
    }

    for bad_fps in [0, 25] {
        let mut bad = sample_special_character_manifest_value("power-pets", "1.0.0");
        bad["specialFps"] = json!(bad_fps);
        assert!(
            parse_and_validate_character_manifest(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "specialFps={bad_fps} must be rejected"
        );
    }

    let mut unknown_state = sample_special_character_manifest_value("power-pets", "1.0.0");
    unknown_state["sprites"]["coordinator"]["dancing"] = json!("sprites/coordinator_dancing.png");
    assert!(
        parse_and_validate_character_manifest(&serde_json::to_vec(&unknown_state).unwrap()).is_err()
    );
}

fn sample_aura_character_manifest_value(id: &str, version: &str) -> Value {
    let mut manifest = sample_special_character_manifest_value(id, version);
    manifest["auraWidth"] = json!(84);
    manifest["auraHeight"] = json!(84);
    manifest["auraFrames"] = json!(8);
    manifest["auraFps"] = json!(10);
    let mut auras_outer = Map::new();
    for &arch in CANONICAL_ARCHETYPES {
        let mut phases = Map::new();
        for &phase in CANONICAL_AURA_PHASES {
            phases.insert(
                phase.to_string(),
                json!({
                    "back": format!("auras/{arch}-{phase}-back.png"),
                    "front": format!("auras/{arch}-{phase}-front.png"),
                    "accent": "#38bdf8"
                }),
            );
        }
        auras_outer.insert(arch.to_string(), Value::Object(phases));
    }
    manifest["auras"] = Value::Object(auras_outer);
    manifest
}

#[test]
fn character_pack_auras_install_sideload_resolve_and_backwards_compatibility() {
    let tmp = TempTestDir::new("auras-lifecycle");
    let chars_dir = tmp.path.join("characters");

    // (a) Backwards compatibility: existing manifest without `auras` installs & reads cleanly.
    let legacy_zip = build_valid_character_zip("legacy-no-auras", "1.0.0", None, true);
    install_character_pack_bytes_at(
        &chars_dir,
        "legacy-no-auras",
        &sha256_hex(&legacy_zip),
        &legacy_zip,
    )
    .expect("legacy pack without auras installs cleanly");
    let legacy_read = read_installed_character_pack_at(&chars_dir, "legacy-no-auras")
        .expect("legacy pack reads back cleanly");
    assert_eq!(legacy_read.manifest.aura_width, None);
    assert_eq!(legacy_read.manifest.aura_height, None);
    assert_eq!(legacy_read.manifest.aura_frames, None);
    assert_eq!(legacy_read.manifest.aura_fps, None);
    assert_eq!(legacy_read.manifest.auras, None);

    // (b) Full pack WITH `auras` across all 7 archetypes x 4 phases x 2 layers (107 total files > 64):
    // 1 manifest + 1 preview + 49 sprites (7x6 canonical + 7 special) + 56 auras (7x4x2) = 107 files.
    let aura_manifest = sample_aura_character_manifest_value("aura-legends", "1.0.0");
    let aura_manifest_bytes = serde_json::to_vec(&aura_manifest).unwrap();
    let png = minimal_png_bytes();

    let mut owned_files: Vec<(String, Vec<u8>)> = vec![
        (CHARACTER_MANIFEST_FILENAME.to_string(), aura_manifest_bytes.clone()),
        ("preview.png".to_string(), png.clone()),
    ];
    for &arch in CANONICAL_ARCHETYPES {
        for &state in CANONICAL_STATES {
            owned_files.push((format!("sprites/{arch}_{state}.png"), png.clone()));
        }
        owned_files.push((format!("sprites/{arch}_special.png"), png.clone()));
        for &phase in CANONICAL_AURA_PHASES {
            owned_files.push((format!("auras/{arch}-{phase}-back.png"), png.clone()));
            owned_files.push((format!("auras/{arch}-{phase}-front.png"), png.clone()));
        }
    }
    assert_eq!(owned_files.len(), 107);

    let entries: Vec<ZipEntry<'_>> = owned_files
        .iter()
        .map(|(n, d)| ZipEntry::file(n, d))
        .collect();
    let aura_zip = build_stored_zip(&entries);
    let installed = install_character_pack_bytes_at(
        &chars_dir,
        "aura-legends",
        &sha256_hex(&aura_zip),
        &aura_zip,
    )
    .expect("107-file character pack with auras installs cleanly from ZIP");
    assert_eq!(installed.id, "aura-legends");

    let read_back = read_installed_character_pack_at(&chars_dir, "aura-legends")
        .expect("installed aura pack reads back cleanly");
    assert_eq!(read_back.manifest.aura_width, Some(84));
    assert_eq!(read_back.manifest.aura_height, Some(84));
    assert_eq!(read_back.manifest.aura_frames, Some(8));
    assert_eq!(read_back.manifest.aura_fps, Some(10));
    let auras_map = read_back.manifest.auras.as_ref().expect("auras map present");
    assert_eq!(auras_map.len(), 7);
    assert_eq!(
        auras_map["coordinator"]["active"].back.as_deref(),
        Some("auras/coordinator-active-back.png")
    );
    assert_eq!(
        auras_map["coordinator"]["active"].front.as_deref(),
        Some("auras/coordinator-active-front.png")
    );

    let resolved_aura = resolve_character_pack_sprite_path_at(
        &chars_dir,
        "aura-legends",
        "auras/coordinator-active-back.png",
    )
    .expect("aura PNG resolves through protocol jail check");
    assert!(resolved_aura.is_file());

    // Sideloading a 107-file folder with `auras/` succeeds and preserves all aura files.
    let sideload_src = tmp.path.join("sideload-auras");
    fs::create_dir_all(sideload_src.join("sprites")).unwrap();
    fs::create_dir_all(sideload_src.join("auras")).unwrap();
    let sideload_manifest = sample_aura_character_manifest_value("aura-sideload", "1.0.0");
    fs::write(
        sideload_src.join(CHARACTER_MANIFEST_FILENAME),
        serde_json::to_vec_pretty(&sideload_manifest).unwrap(),
    )
    .unwrap();
    fs::write(sideload_src.join("preview.png"), &png).unwrap();
    for &arch in CANONICAL_ARCHETYPES {
        for &state in CANONICAL_STATES {
            fs::write(
                sideload_src.join("sprites").join(format!("{arch}_{state}.png")),
                &png,
            )
            .unwrap();
        }
        fs::write(
            sideload_src.join("sprites").join(format!("{arch}_special.png")),
            &png,
        )
        .unwrap();
        for &phase in CANONICAL_AURA_PHASES {
            fs::write(
                sideload_src.join("auras").join(format!("{arch}-{phase}-back.png")),
                &png,
            )
            .unwrap();
            fs::write(
                sideload_src.join("auras").join(format!("{arch}-{phase}-front.png")),
                &png,
            )
            .unwrap();
        }
    }
    let sideloaded = sideload_local_character_pack_at(&chars_dir, &sideload_src)
        .expect("107-file local character pack with auras sideloads cleanly");
    assert_eq!(sideloaded.id, "aura-sideload");
    let resolved_sideload_aura = resolve_character_pack_sprite_path_at(
        &chars_dir,
        "aura-sideload",
        "auras/coordinator-active-back.png",
    )
    .expect("sideloaded aura PNG resolves through protocol jail check");
    assert!(resolved_sideload_aura.is_file());
}

#[test]
fn character_pack_auras_security_rejections() {
    let tmp = TempTestDir::new("auras-security");
    let chars_dir = tmp.path.join("characters");
    let png = minimal_png_bytes();

    // 1. Traversal / unsafe paths in `auras` rejected by schema.
    for bad_aura in [
        "../secret.png",
        "auras/../secret.png",
        "/auras/coordinator-active-back.png",
        "auras\\coordinator-active-back.png",
        "auras/sub/coordinator-active-back.png",
        "auras/coordinator-active-back.svg",
        "auras/BadUpper.png",
        "auras/%2e%2e.png",
        "sprites/coordinator_working.png",
    ] {
        let mut bad = sample_aura_character_manifest_value("aura-sec", "1.0.0");
        bad["auras"]["coordinator"]["active"]["back"] = json!(bad_aura);
        assert!(
            parse_and_validate_character_manifest(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "unsafe aura path '{bad_aura}' must be rejected"
        );
    }

    // 2. Unknown aura phase rejected.
    let mut bad_phase = sample_aura_character_manifest_value("aura-sec", "1.0.0");
    bad_phase["auras"]["coordinator"]["supernova"] = json!({
        "back": "auras/coordinator-supernova-back.png"
    });
    assert!(
        parse_and_validate_character_manifest(&serde_json::to_vec(&bad_phase).unwrap()).is_err(),
        "unknown aura phase must be rejected"
    );

    // 3. Empty layer spec (neither back nor front) rejected.
    let mut empty_layer = sample_aura_character_manifest_value("aura-sec", "1.0.0");
    empty_layer["auras"]["coordinator"]["active"] = json!({ "accent": "#38bdf8" });
    assert!(
        parse_and_validate_character_manifest(&serde_json::to_vec(&empty_layer).unwrap()).is_err(),
        "empty aura layer spec without back or front must be rejected"
    );

    // 4. Invalid hex accent rejected.
    let mut bad_accent = sample_aura_character_manifest_value("aura-sec", "1.0.0");
    bad_accent["auras"]["coordinator"]["active"]["accent"] = json!("#xyz");
    assert!(
        parse_and_validate_character_manifest(&serde_json::to_vec(&bad_accent).unwrap()).is_err(),
        "invalid hex accent in aura layer must be rejected"
    );

    // 5. Out-of-bounds aura dimensions/timing rejected.
    for (field, val) in [
        ("auraWidth", 47),
        ("auraWidth", 129),
        ("auraHeight", 32),
        ("auraHeight", 200),
        ("auraFrames", 0),
        ("auraFrames", 17),
        ("auraFps", 0),
        ("auraFps", 25),
    ] {
        let mut bad = sample_aura_character_manifest_value("aura-sec", "1.0.0");
        bad[field] = json!(val);
        assert!(
            parse_and_validate_character_manifest(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "out-of-bounds {field}={val} must be rejected"
        );
    }

    // 6. Non-PNG magic bytes in `auras/` rejected during ZIP install.
    let aura_manifest = sample_aura_character_manifest_value("aura-bad-magic", "1.0.0");
    let aura_manifest_bytes = serde_json::to_vec(&aura_manifest).unwrap();
    let mut bad_magic_files: Vec<(String, Vec<u8>)> = vec![
        (CHARACTER_MANIFEST_FILENAME.to_string(), aura_manifest_bytes.clone()),
        ("preview.png".to_string(), png.clone()),
    ];
    for &arch in CANONICAL_ARCHETYPES {
        for &state in CANONICAL_STATES {
            bad_magic_files.push((format!("sprites/{arch}_{state}.png"), png.clone()));
        }
        bad_magic_files.push((format!("sprites/{arch}_special.png"), png.clone()));
        for &phase in CANONICAL_AURA_PHASES {
            let back_bytes = if arch == "coordinator" && phase == "active" {
                b"<svg>not a png</svg>".to_vec()
            } else {
                png.clone()
            };
            bad_magic_files.push((format!("auras/{arch}-{phase}-back.png"), back_bytes));
            bad_magic_files.push((format!("auras/{arch}-{phase}-front.png"), png.clone()));
        }
    }
    let bad_magic_entries: Vec<ZipEntry<'_>> = bad_magic_files
        .iter()
        .map(|(n, d)| ZipEntry::file(n, d))
        .collect();
    let bad_magic_zip = build_stored_zip(&bad_magic_entries);
    let err = install_character_pack_bytes_at(
        &chars_dir,
        "aura-bad-magic",
        &sha256_hex(&bad_magic_zip),
        &bad_magic_zip,
    )
    .expect_err("non-PNG magic bytes in auras/ must be rejected");
    assert!(err.contains("PNG magic-byte"));

    // 7. Exceeding MAX_CHARACTER_PACK_FILES (161 files) rejected during ZIP install.
    let mut over_limit_files: Vec<(String, Vec<u8>)> = vec![
        (CHARACTER_MANIFEST_FILENAME.to_string(), aura_manifest_bytes),
        ("preview.png".to_string(), png.clone()),
    ];
    for idx in 0..(MAX_CHARACTER_PACK_FILES - 1) {
        over_limit_files.push((format!("auras/extra-{idx:03}.png"), png.clone()));
    }
    assert_eq!(over_limit_files.len(), MAX_CHARACTER_PACK_FILES + 1);
    let over_limit_entries: Vec<ZipEntry<'_>> = over_limit_files
        .iter()
        .map(|(n, d)| ZipEntry::file(n, d))
        .collect();
    let over_limit_zip = build_stored_zip(&over_limit_entries);
    let err = install_character_pack_bytes_at(
        &chars_dir,
        "aura-bad-magic",
        &sha256_hex(&over_limit_zip),
        &over_limit_zip,
    )
    .expect_err("ZIP with 161 files must exceed MAX_CHARACTER_PACK_FILES");
    assert!(err.contains("maximum file count"));

    // 8. Protocol jail resolver rejects traversal in auras/ paths.
    for bad_rel in [
        "auras/../character-pack.json",
        "auras/sub/x.png",
        "auras/x.svg",
    ] {
        assert!(
            resolve_character_pack_sprite_path_at(&chars_dir, "aura-bad-magic", bad_rel).is_err(),
            "protocol resolver must reject '{bad_rel}'"
        );
    }
}
