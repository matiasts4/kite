use super::*;

#[test]
fn test_parse_line_and_strip_plain() {
    let (path, line, col) = parse_line_and_strip("README.md");
    assert_eq!(path, "README.md");
    assert_eq!(line, None);
    assert_eq!(col, None);
}

#[test]
fn test_parse_line_and_strip_with_line_and_col() {
    let (path, line, col) = parse_line_and_strip("src/components/views/FilesView.tsx:120:5");
    assert_eq!(path, "src/components/views/FilesView.tsx");
    assert_eq!(line, Some(120));
    assert_eq!(col, Some(5));
}

#[test]
fn test_parse_line_and_strip_with_quotes_and_brackets() {
    let (path, line, col) = parse_line_and_strip("(\"src/App.tsx:42\")");
    assert_eq!(path, "src/App.tsx");
    assert_eq!(line, Some(42));
    assert_eq!(col, None);
}

#[test]
fn test_parse_line_and_strip_markdown_anchor() {
    let (path, line, col) = parse_line_and_strip("src/main.rs#L85-L100");
    assert_eq!(path, "src/main.rs");
    assert_eq!(line, Some(85));
    assert_eq!(col, None);
}

#[test]
fn test_locate_candidate_with_root_bare_and_case_insensitive() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();
    let canon_root = root.canonicalize().unwrap();

    // Direct root file
    let direct = locate_candidate_with_root(&canon_root, "README.md");
    assert!(direct.is_some(), "README.md should be located");

    // Relative path with line
    let rel = locate_candidate_with_root(&canon_root, "src/App.tsx:10");
    assert!(rel.is_some(), "src/App.tsx should be located");
    let (path, line, _) = rel.unwrap();
    assert!(path.ends_with("App.tsx"));
    assert_eq!(line, Some(10));

    // Bare filename without directory
    let bare = locate_candidate_with_root(&canon_root, "FilesView.tsx");
    assert!(bare.is_some(), "Bare FilesView.tsx should be found via tree search");

    // Case-insensitive bare filename
    let lower = locate_candidate_with_root(&canon_root, "filesview.tsx");
    assert!(lower.is_some(), "Case-insensitive filesview.tsx should be found");
}

#[test]
fn test_resolve_link_and_preview_external_temp_image() {
    let temp_dir = std::env::temp_dir();
    let sub_dir = temp_dir.join("kite-clipboard-test");
    let _ = fs::create_dir_all(&sub_dir);
    let test_file = sub_dir.join("sample-preview-test.png");
    let dummy_png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82";
    fs::write(&test_file, dummy_png_bytes).unwrap();

    let req = json!({
        "supportedSchemaVersion": 1,
        "origin": { "kind": "global" },
        "candidate": format!("'{}'", test_file.to_string_lossy())
    });

    let res = resolve_link(&req).expect("External temp image should resolve");
    assert_eq!(res.get("kind").unwrap().as_str().unwrap(), "file");
    assert_eq!(res.get("displayName").unwrap().as_str().unwrap(), "sample-preview-test.png");
    let ws_id = res.get("workspaceId").unwrap().as_str().unwrap();
    let resource_id = res.get("resourceId").unwrap().as_str().unwrap();
    let entry_id = res.get("entryId").unwrap().as_str().unwrap();

    let preview = read_preview(ws_id, resource_id, entry_id).expect("Preview should be readable");
    assert_eq!(preview.get("mime").unwrap().as_str().unwrap(), "image/png");
    assert!(!preview.get("base64").unwrap().as_str().unwrap().is_empty());

    let _ = fs::remove_file(test_file);
    let _ = fs::remove_dir(sub_dir);
}

fn register_temp_resource(prefix: &str) -> (String, String, String, PathBuf) {
    let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let canon = dir.canonicalize().unwrap();
    let ws_id = format!("test-ws-{}", Uuid::new_v4());
    let res_id = Uuid::new_v4().to_string();
    let root_id = entry_id(&res_id, "");
    let mut entries = HashMap::new();
    entries.insert(root_id.clone(), (canon.clone(), true));
    files_resources().lock().unwrap().insert(
        res_id.clone(),
        FilesResource {
            workspace_id: ws_id.clone(),
            root: canon.clone(),
            root_entry_id: root_id.clone(),
            entries,
        },
    );
    (ws_id, res_id, root_id, canon)
}

#[test]
fn test_parse_byte_range_variants() {
    assert_eq!(parse_byte_range("bytes=0-9", 100), Ok(Some((0, 9))));
    assert_eq!(parse_byte_range("bytes=10-", 100), Ok(Some((10, 99))));
    assert_eq!(parse_byte_range("bytes=-5", 100), Ok(Some((95, 99))));
    assert_eq!(parse_byte_range("bytes=0-500", 100), Ok(Some((0, 99))));
    assert_eq!(parse_byte_range("items=0-5", 100), Ok(None));
    assert_eq!(parse_byte_range("bytes=100-110", 100), Err(()));
    assert_eq!(parse_byte_range("bytes=20-10", 100), Err(()));
    assert_eq!(parse_byte_range("bytes=0-0", 0), Err(()));
    assert_eq!(parse_byte_range("bytes=-0", 100), Err(()));
}

#[test]
fn test_parse_media_protocol_segments_encoded_and_raw() {
    assert_eq!(
        parse_media_protocol_segments("/res-1%2Fent-2%2Fmy%20video.mp4"),
        Some(("res-1".to_string(), "ent-2".to_string()))
    );
    assert_eq!(
        parse_media_protocol_segments("/res-1/ent-2/demo.webm"),
        Some(("res-1".to_string(), "ent-2".to_string()))
    );
    assert_eq!(parse_media_protocol_segments("/../secret"), None);
    assert_eq!(parse_media_protocol_segments("/only-one"), None);
}

#[test]
fn test_handle_media_protocol_range_head_and_security() {
    let (ws_id, res_id, root_id, root) = register_temp_resource("kite-media-test");
    let mp4_path = root.join("demo.mp4");
    let txt_path = root.join("secret.env");
    let payload = b"0123456789ABCDEFGHIJ";
    fs::write(&mp4_path, payload).unwrap();
    fs::write(&txt_path, b"SECRET=1").unwrap();

    let listed = list_files(&ws_id, &res_id, Some(&root_id)).unwrap();
    let entries = listed["entries"].as_array().unwrap();
    let mp4_id = entries
        .iter()
        .find(|e| e["displayName"] == "demo.mp4")
        .unwrap()["entryId"]
        .as_str()
        .unwrap()
        .to_string();
    let env_id = entries
        .iter()
        .find(|e| e["displayName"] == "secret.env")
        .unwrap()["entryId"]
        .as_str()
        .unwrap()
        .to_string();

    // read_media_info succeeds for mp4 and rejects .env
    let info = read_media_info(&ws_id, &res_id, &mp4_id).unwrap();
    assert_eq!(info["kind"], "video");
    assert_eq!(info["mime"], "video/mp4");
    assert_eq!(info["byteSize"], payload.len() as u64);
    assert!(read_media_info(&ws_id, &res_id, &env_id).is_err());

    // Range 206 Partial Content
    let req = tauri::http::Request::builder()
        .method("GET")
        .uri(format!("http://kite-media.localhost/{res_id}%2F{mp4_id}%2Fdemo.mp4"))
        .header(tauri::http::header::RANGE, "bytes=4-9")
        .body(Vec::new())
        .unwrap();
    let resp = handle_media_protocol_request(req);
    assert_eq!(resp.status(), tauri::http::StatusCode::PARTIAL_CONTENT);
    assert_eq!(resp.body().as_slice(), b"456789");
    assert_eq!(
        resp.headers().get(tauri::http::header::CONTENT_RANGE).unwrap(),
        "bytes 4-9/20"
    );
    assert_eq!(
        resp.headers().get(tauri::http::header::CONTENT_TYPE).unwrap(),
        "video/mp4"
    );

    // HEAD returns headers and empty body
    let head_req = tauri::http::Request::builder()
        .method("HEAD")
        .uri(format!("http://kite-media.localhost/{res_id}/{mp4_id}/demo.mp4"))
        .body(Vec::new())
        .unwrap();
    let head_resp = handle_media_protocol_request(head_req);
    assert_eq!(head_resp.status(), tauri::http::StatusCode::OK);
    assert!(head_resp.body().is_empty());
    assert_eq!(
        head_resp.headers().get(tauri::http::header::CONTENT_LENGTH).unwrap(),
        "20"
    );

    // Out-of-bounds range -> 416
    let bad_range = tauri::http::Request::builder()
        .method("GET")
        .uri(format!("http://kite-media.localhost/{res_id}/{mp4_id}"))
        .header(tauri::http::header::RANGE, "bytes=999-1000")
        .body(Vec::new())
        .unwrap();
    assert_eq!(
        handle_media_protocol_request(bad_range).status(),
        tauri::http::StatusCode::RANGE_NOT_SATISFIABLE
    );

    // Non-media file (.env) -> 415 Unsupported Media Type
    let env_req = tauri::http::Request::builder()
        .method("GET")
        .uri(format!("http://kite-media.localhost/{res_id}/{env_id}"))
        .body(Vec::new())
        .unwrap();
    assert_eq!(
        handle_media_protocol_request(env_req).status(),
        tauri::http::StatusCode::UNSUPPORTED_MEDIA_TYPE
    );

    // Unknown entry -> 404
    let missing_req = tauri::http::Request::builder()
        .method("GET")
        .uri(format!("http://kite-media.localhost/{res_id}/does-not-exist"))
        .body(Vec::new())
        .unwrap();
    assert_eq!(
        handle_media_protocol_request(missing_req).status(),
        tauri::http::StatusCode::NOT_FOUND
    );

    close_files(&res_id);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn test_list_files_sorts_folders_first_alphabetically() {
    let (ws_id, res_id, root_id, root) = register_temp_resource("kite-sort-test");
    fs::write(root.join("zebra.txt"), b"z").unwrap();
    fs::write(root.join("Alpha.txt"), b"a").unwrap();
    fs::create_dir(root.join("zeta-dir")).unwrap();
    fs::create_dir(root.join("Beta-dir")).unwrap();

    let listed = list_files(&ws_id, &res_id, Some(&root_id)).unwrap();
    let names: Vec<&str> = listed["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["displayName"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["Beta-dir", "zeta-dir", "Alpha.txt", "zebra.txt"]);

    close_files(&res_id);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn test_create_rename_and_delete_entries_with_guards() {
    let (ws_id, res_id, root_id, root) = register_temp_resource("kite-crud-test");

    // Reject invalid / traversal names
    assert!(create_entry(&ws_id, &res_id, Some(&root_id), "../escape.txt", "file").is_err());
    assert!(create_entry(&ws_id, &res_id, Some(&root_id), "bad:name.txt", "file").is_err());

    // Create folder and nested file
    let created_dir = create_entry(&ws_id, &res_id, Some(&root_id), "assets", "directory").unwrap();
    let dir_id = created_dir["entry"]["entryId"].as_str().unwrap().to_string();
    let created_file = create_entry(&ws_id, &res_id, Some(&dir_id), "clip.mp4", "file").unwrap();
    let file_id = created_file["entry"]["entryId"].as_str().unwrap().to_string();
    assert!(root.join("assets").join("clip.mp4").is_file());

    // Duplicate rejected
    assert!(create_entry(&ws_id, &res_id, Some(&dir_id), "clip.mp4", "file").is_err());

    // Rename file
    let renamed_file = rename_entry(&ws_id, &res_id, &file_id, "intro.mp4").unwrap();
    let new_file_id = renamed_file["entry"]["entryId"].as_str().unwrap().to_string();
    assert_eq!(renamed_file["relativePath"], "assets/intro.mp4");
    assert!(root.join("assets").join("intro.mp4").is_file());

    // Rename folder remaps descendant entries
    let renamed_dir = rename_entry(&ws_id, &res_id, &dir_id, "media").unwrap();
    let new_dir_id = renamed_dir["entry"]["entryId"].as_str().unwrap().to_string();
    let moved_file_id = entry_id(&res_id, "media/intro.mp4");
    assert!(read_media_info(&ws_id, &res_id, &moved_file_id).is_ok());
    assert!(read_media_info(&ws_id, &res_id, &new_file_id).is_err());

    // Root cannot be renamed or deleted
    assert!(rename_entry(&ws_id, &res_id, &root_id, "other").is_err());
    assert!(delete_entry(&ws_id, &res_id, &root_id).is_err());

    // Delete file then folder
    let del_file = delete_entry(&ws_id, &res_id, &moved_file_id).unwrap();
    assert_eq!(del_file["deleted"], true);
    assert!(!root.join("media").join("intro.mp4").exists());

    let del_dir = delete_entry(&ws_id, &res_id, &new_dir_id).unwrap();
    assert_eq!(del_dir["deleted"], true);
    assert!(!root.join("media").exists());

    close_files(&res_id);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn test_locate_candidate_resolves_workspace_folders_and_blocks_escape() {
    let (ws_id, res_id, root_id, root) = register_temp_resource("kite-folder-link-test");
    fs::create_dir_all(root.join("src").join("components").join("views").join("files")).unwrap();
    fs::create_dir_all(root.join("docs")).unwrap();
    fs::create_dir_all(root.join(".agents").join("skills")).unwrap();
    fs::write(root.join("src").join("App.tsx"), b"export const App = () => null;").unwrap();

    // Relative multi-segment folder
    let (views_path, line, col) = locate_candidate_with_root(&root, "src/components/views")
        .expect("Relative nested folder should resolve");
    assert!(views_path.is_dir());
    assert_eq!(views_path, root.join("src").join("components").join("views"));
    assert_eq!((line, col), (None, None));

    // Trailing slash top-level folder and dotted folder
    let (docs_path, _, _) = locate_candidate_with_root(&root, "docs/")
        .expect("Trailing slash top-level folder should resolve");
    assert!(docs_path.is_dir());
    assert_eq!(docs_path, root.join("docs"));

    let (skills_path, _, _) = locate_candidate_with_root(&root, ".agents/skills/")
        .expect("Hidden folder path should resolve");
    assert!(skills_path.is_dir());
    assert_eq!(skills_path, root.join(".agents").join("skills"));

    // Suffix folder match in tree
    let (suffix_dir, _, _) = locate_candidate_with_root(&root, "views/files")
        .expect("Nested suffix folder should resolve via tree search");
    assert!(suffix_dir.is_dir());
    assert_eq!(suffix_dir, root.join("src").join("components").join("views").join("files"));

    // Workspace root itself
    let (root_match, _, _) = locate_candidate_with_root(&root, ".")
        .expect("Workspace root '.' should resolve");
    assert_eq!(root_match, root);

    // Reject traversal escape outside workspace root
    assert!(
        locate_candidate_with_root(&root, "..").is_none(),
        "Parent traversal outside workspace root must be rejected"
    );

    // Remember folder and root in resource entries cleanly
    let (dir_id, dir_rel, dir_name) =
        remember_file(&res_id, &root, &views_path).expect("Folder should be remembered");
    assert_eq!(dir_rel, "src/components/views");
    assert_eq!(dir_name, "views");
    assert!(!dir_id.is_empty());

    let (rem_root_id, root_rel, _) =
        remember_file(&res_id, &root, &root).expect("Workspace root should be remembered");
    assert_eq!(rem_root_id, root_id);
    assert_eq!(root_rel, "");

    // Listed directory entries via remembered folder entryId should work
    let listed = list_files(&ws_id, &res_id, Some(&dir_id)).expect("Remembered folder should list");
    let names: Vec<&str> = listed["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["displayName"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["files"]);

    close_files(&res_id);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn test_resolve_link_rejects_external_directory_outside_workspaces() {
    let external_dir = std::env::temp_dir().join(format!("kite-ext-dir-{}", Uuid::new_v4()));
    fs::create_dir_all(&external_dir).unwrap();

    let req = json!({
        "supportedSchemaVersion": 1,
        "origin": { "kind": "global" },
        "candidate": external_dir.to_string_lossy().to_string()
    });
    assert!(
        resolve_link(&req).is_err(),
        "External directory outside registered workspaces should not resolve into Files"
    );

    let _ = fs::remove_dir_all(&external_dir);
}

#[test]
fn test_locate_candidate_trailing_slash_prefers_directory_and_root_name() {
    let (_ws_id, res_id, _root_id, root) = register_temp_resource("kite-dir-pref");
    fs::create_dir_all(root.join("src").join("docs")).unwrap();
    fs::write(root.join("src").join("docs.ts"), "export {};").unwrap();
    fs::create_dir_all(root.join(".agents").join("skills")).unwrap();

    // Trailing slash prefers directory `src/docs` over file `src/docs.ts`
    let (dir_match, _, _) =
        locate_candidate_with_root(&root, "docs/").expect("docs/ should resolve to directory");
    assert!(dir_match.is_dir());
    assert_eq!(dir_match, root.join("src").join("docs"));

    // Matching the workspace root's own name resolves to root directory
    let root_name = root.file_name().unwrap().to_string_lossy().to_string();
    let (root_by_name, _, _) = locate_candidate_with_root(&root, &format!("{root_name}/"))
        .expect("Workspace root name with slash should resolve to root");
    assert_eq!(root_by_name, root);

    close_files(&res_id);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn test_list_workspace_entries_collects_folders_files_and_skips_heavy_dirs() {
    let (_ws_id, res_id, _root_id, root) = register_temp_resource("kite-ws-entries");
    fs::create_dir_all(root.join("src").join("components").join("views")).unwrap();
    fs::create_dir_all(root.join(".agents").join("skills")).unwrap();
    fs::create_dir_all(root.join("node_modules").join("pkg")).unwrap();
    fs::create_dir_all(root.join(".git").join("objects")).unwrap();
    fs::create_dir_all(root.join("target").join("debug")).unwrap();
    fs::write(root.join("README.md"), "# Test").unwrap();
    fs::write(root.join("src").join("App.tsx"), "export {};").unwrap();
    fs::write(root.join("node_modules").join("pkg").join("index.js"), "").unwrap();

    let (top_level, folders, files, truncated) = list_workspace_entries_for_root(&root, 100, 100);
    assert!(!truncated);
    assert_eq!(top_level, vec![".agents".to_string(), "src".to_string()]);
    assert!(folders.contains(&"src".to_string()));
    assert!(folders.contains(&"src/components".to_string()));
    assert!(folders.contains(&"src/components/views".to_string()));
    assert!(folders.contains(&".agents/skills".to_string()));
    assert!(!folders.iter().any(|f| f.starts_with("node_modules") || f.starts_with(".git") || f.starts_with("target")));
    assert!(files.contains(&"README.md".to_string()));
    assert!(files.contains(&"src/App.tsx".to_string()));
    assert!(!files.iter().any(|f| f.starts_with("node_modules")));

    close_files(&res_id);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn test_list_workspace_entries_skips_kite_internal_bloat_and_prioritizes_source_dirs() {
    let (_ws_id, res_id, _root_id, root) = register_temp_resource("kite-ws-entries-priority");
    fs::create_dir_all(root.join(".kite").join("worktrees").join("wt-1").join("src")).unwrap();
    fs::create_dir_all(root.join(".kite").join("scratch").join("tmp-run")).unwrap();
    fs::create_dir_all(root.join(".kite").join("tools").join("logo-lib")).unwrap();
    fs::create_dir_all(root.join(".kite").join("tasks")).unwrap();
    fs::create_dir_all(root.join(".codegraph").join("shards")).unwrap();
    fs::create_dir_all(root.join("src").join("components")).unwrap();
    fs::create_dir_all(root.join("docs")).unwrap();
    fs::write(root.join(".kite").join("worktrees").join("wt-1").join("src").join("dup.ts"), "").unwrap();
    fs::write(root.join(".kite").join("scratch").join("tmp-run").join("dump.txt"), "").unwrap();
    fs::write(root.join(".kite").join("tools").join("logo-lib").join("a.svg"), "").unwrap();
    fs::write(root.join(".kite").join("tasks").join("plan.md"), "# Plan").unwrap();
    fs::write(root.join("src").join("components").join("App.tsx"), "export {};").unwrap();
    fs::write(root.join("docs").join("guide.md"), "# Guide").unwrap();

    let (_top_level, folders, files, truncated) = list_workspace_entries_for_root(&root, 100, 100);
    assert!(!truncated);
    assert!(folders.contains(&"src".to_string()));
    assert!(folders.contains(&"src/components".to_string()));
    assert!(folders.contains(&"docs".to_string()));
    assert!(folders.contains(&".kite".to_string()));
    assert!(folders.contains(&".kite/tasks".to_string()));
    assert!(!folders.iter().any(|f| {
        f.starts_with(".kite/worktrees")
            || f.starts_with(".kite/scratch")
            || f.starts_with(".kite/tools")
            || f.starts_with(".codegraph")
    }));
    assert!(!files.iter().any(|f| {
        f.starts_with(".kite/worktrees")
            || f.starts_with(".kite/scratch")
            || f.starts_with(".kite/tools")
    }));

    // When capped tightly, non-hidden folders (docs, src) must be indexed BEFORE hidden dot-folders (.kite)
    let (_tl2, capped_folders, _f2, capped_trunc) = list_workspace_entries_for_root(&root, 2, 100);
    assert!(capped_trunc);
    assert_eq!(capped_folders, vec!["docs".to_string(), "src".to_string()]);

    close_files(&res_id);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn test_locate_candidate_absolute_external_path_never_matches_workspace_sibling() {
    let (_ws_id, res_id, _root_id, root) = register_temp_resource("kite-abs-ext-no-walk");
    fs::write(root.join("README.md"), "# Workspace README").unwrap();
    fs::create_dir_all(root.join(".kite").join("cache")).unwrap();
    fs::write(root.join(".kite").join("cache").join("board.md"), "# Decoy").unwrap();

    let external_root = std::env::temp_dir().join(format!("kite-ext-brain-{}", Uuid::new_v4()));
    let external_dot_dir = external_root.join(".gemini").join("brain");
    fs::create_dir_all(&external_dot_dir).unwrap();
    let external_readme = external_dot_dir.join("README.md");
    let external_board = external_dot_dir.join("board.md");
    let missing_abs = external_dot_dir.join("missing.md");
    fs::write(&external_readme, "# External README").unwrap();
    fs::write(&external_board, "# External Board").unwrap();

    // Absolute paths outside the workspace must NOT fall back to walking the workspace
    // and accidentally matching a same-named file inside the workspace.
    assert!(
        locate_candidate_with_root(&root, &external_readme.to_string_lossy()).is_none(),
        "External absolute README.md must not match workspace README.md via tree walk"
    );
    assert!(
        locate_candidate_with_root(&root, &external_board.to_string_lossy()).is_none(),
        "External absolute .gemini/brain/board.md must not match workspace .kite/cache/board.md"
    );
    assert!(
        locate_candidate_with_root(&root, &missing_abs.to_string_lossy()).is_none(),
        "Non-existent external absolute path must not fall back to workspace tree walk"
    );

    close_files(&res_id);
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&external_root);
}

#[test]
fn test_resolve_link_external_absolute_path_with_dot_segment_resolves_to_exact_external_file() {
    let external_root = std::env::temp_dir().join(format!("kite-ext-resolve-{}", Uuid::new_v4()));
    let external_dot_dir = external_root.join(".gemini").join("brain");
    fs::create_dir_all(&external_dot_dir).unwrap();
    let external_md = external_dot_dir.join("README.md");
    let external_img = external_dot_dir.join("keyart.png");
    fs::write(&external_md, "# External Visual Board\n").unwrap();
    fs::write(
        &external_img,
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82",
    )
    .unwrap();

    let md_req = json!({
        "supportedSchemaVersion": 1,
        "origin": { "kind": "global" },
        "candidate": format!("file:///{}", external_md.to_string_lossy().replace('\\', "/"))
    });
    let md_res = resolve_link(&md_req).expect("External markdown file should resolve directly");
    let md_ws_id = md_res["workspaceId"].as_str().unwrap();
    let md_res_id = md_res["resourceId"].as_str().unwrap();
    let md_entry_id = md_res["entryId"].as_str().unwrap();
    let md_path = files_entry_path(md_ws_id, md_res_id, md_entry_id).unwrap();
    assert_eq!(
        md_path,
        external_md.canonicalize().unwrap(),
        "Resolved path must point to the exact external README.md, not a workspace sibling"
    );

    let img_req = json!({
        "supportedSchemaVersion": 1,
        "origin": { "kind": "global" },
        "candidate": external_img.to_string_lossy().replace('\\', "/")
    });
    let img_res = resolve_link(&img_req).expect("External image file should resolve directly");
    let img_ws_id = img_res["workspaceId"].as_str().unwrap();
    let img_res_id = img_res["resourceId"].as_str().unwrap();
    let img_entry_id = img_res["entryId"].as_str().unwrap();
    let img_path = files_entry_path(img_ws_id, img_res_id, img_entry_id).unwrap();
    assert_eq!(img_path, external_img.canonicalize().unwrap());

    // Non-existent absolute path sharing a common filename must fail cleanly.
    let missing_req = json!({
        "supportedSchemaVersion": 1,
        "origin": { "kind": "global" },
        "candidate": external_dot_dir.join("Cargo.toml").to_string_lossy().to_string()
    });
    assert!(
        resolve_link(&missing_req).is_err(),
        "Non-existent absolute path must fail fast instead of matching workspace Cargo.toml"
    );

    let _ = fs::remove_dir_all(&external_root);
}

#[test]
fn test_find_entry_in_tree_skips_heavy_hidden_dirs_like_dot_kite() {
    let (_ws_id, res_id, _root_id, root) = register_temp_resource("kite-skip-heavy-dirs");
    fs::create_dir_all(root.join(".kite").join("cache")).unwrap();
    fs::create_dir_all(root.join(".cargo").join("registry")).unwrap();
    fs::create_dir_all(root.join("docs")).unwrap();
    fs::write(root.join(".kite").join("cache").join("internal-noise.md"), "noise").unwrap();
    fs::write(root.join(".cargo").join("registry").join("crate.rs"), "noise").unwrap();
    fs::write(root.join("docs").join("guide.md"), "# Guide").unwrap();

    // Heavy dot-directories should never be walked for bare filename lookups.
    assert!(
        find_entry_in_tree(&root, "internal-noise.md", false).is_none(),
        ".kite cache files must be skipped during tree search"
    );
    assert!(
        find_entry_in_tree(&root, "crate.rs", false).is_none(),
        ".cargo files must be skipped during tree search"
    );
    // Normal workspace files remain resolvable.
    let found = find_entry_in_tree(&root, "guide.md", false)
        .expect("Normal docs/guide.md must remain resolvable via tree search");
    assert_eq!(found, root.join("docs").join("guide.md"));

    // Explicit path into .kite still resolves directly via root.join without tree walk.
    let explicit = locate_candidate_with_root(&root, ".kite/cache/internal-noise.md")
        .expect("Explicit relative path into .kite must still resolve directly");
    assert_eq!(explicit.0, root.join(".kite").join("cache").join("internal-noise.md"));

    close_files(&res_id);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn test_resolve_link_rejects_unc_and_temp_traversal_and_marks_external_read_only() {
    let unc_req = json!({
        "supportedSchemaVersion": 1,
        "origin": { "kind": "global" },
        "candidate": "\\\\attacker.example\\share\\secret.md"
    });
    assert!(resolve_link(&unc_req).is_err(), "UNC path must be rejected");

    let unc_fwd_req = json!({
        "supportedSchemaVersion": 1,
        "origin": { "kind": "global" },
        "candidate": "//attacker.example/share/secret.md"
    });
    assert!(resolve_link(&unc_fwd_req).is_err(), "Forward-slash UNC path must be rejected");

    let (_ws_id, res_id, _root_id, root) = register_temp_resource("kite-sec-ext-ro");
    let external_root = std::env::temp_dir().join(format!("kite-sec-ext-{}", Uuid::new_v4()));
    fs::create_dir_all(&external_root).unwrap();
    let external_file = external_root.join("outside.md");
    fs::write(&external_file, "# Outside\n").unwrap();

    // Temp traversal attempt using ../ from temp_dir must not resolve.
    let traversal_req = json!({
        "supportedSchemaVersion": 1,
        "origin": { "kind": "global" },
        "candidate": "../outside-nonexistent-escape.md"
    });
    assert!(resolve_link(&traversal_req).is_err());

    let ext_req = json!({
        "supportedSchemaVersion": 1,
        "origin": { "kind": "global" },
        "candidate": external_file.to_string_lossy().to_string()
    });
    let ext_res = resolve_link(&ext_req).expect("External file should resolve read-only");
    let ext_ws_id = ext_res["workspaceId"].as_str().unwrap();
    let ext_res_id = ext_res["resourceId"].as_str().unwrap();
    let ext_entry_id = ext_res["entryId"].as_str().unwrap();

    let payload = read_text(ext_ws_id, ext_res_id, ext_entry_id).expect("read_text on external file");
    assert_eq!(payload["editable"], json!(false), "External file must be marked editable: false");

    let save_err = save_text(ext_ws_id, ext_res_id, ext_entry_id, "", "pwned")
        .expect_err("save_text must refuse external non-workspace file");
    assert_eq!(save_err.code, "files_root_protected");

    close_files(&res_id);
    close_files(ext_res_id);
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&external_root);
}
