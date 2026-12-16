//! Atomic file writes with Windows transient lock retry and path fence helpers.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);
const RENAME_BACKOFF_MS: [u64; 5] = [5, 10, 20, 40, 80];
const MAX_WIN32_CLEAN_UTF16_LEN: usize = 240;

fn is_transient_lock_error(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::PermissionDenied
        || matches!(err.raw_os_error(), Some(5 | 32 | 33))
}

/// Atomically write `content` to `path` via a unique sibling temp file + flush + rename,
/// retrying transient Windows sharing/access errors (`ERROR_ACCESS_DENIED` / `SHARING_VIOLATION`
/// / `LOCK_VIOLATION`) up to 6 attempts with `5..80ms` exponential backoff.
pub fn write_atomic_safe(path: &Path, content: &[u8]) -> std::io::Result<()> {
    let file_name = path.file_name().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "target path must include a file name",
        )
    })?;

    if let Some(raw) = path.to_str() {
        if let Some(bad) = raw_win32_trailing_dot_or_space_segment(raw) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("invalid Windows path segment with trailing dot or space: '{bad}'"),
            ));
        }
    }

    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)?;

    let pid = std::process::id();
    let base_name = file_name.to_string_lossy();
    let mut tmp_path = PathBuf::new();
    let mut tmp_file: Option<File> = None;

    for _ in 0..8 {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".{base_name}.{pid}.{seq}.tmp"));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => {
                tmp_path = candidate;
                tmp_file = Some(file);
                break;
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }

    let mut file = tmp_file.ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "failed to allocate unique temporary file",
        )
    })?;

    if let Err(err) = file.write_all(content).and_then(|()| file.flush()) {
        drop(file);
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }
    drop(file);

    for (attempt, delay_ms) in RENAME_BACKOFF_MS.iter().enumerate() {
        match std::fs::rename(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(err) if is_transient_lock_error(&err) => {
                let _ = attempt;
                std::thread::sleep(Duration::from_millis(*delay_ms));
            }
            Err(err) => {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(err);
            }
        }
    }

    // 6th and final attempt
    match std::fs::rename(&tmp_path, path) {
        Ok(()) => Ok(()),
        Err(err) => {
            let _ = std::fs::remove_file(&tmp_path);
            Err(err)
        }
    }
}

#[cfg(windows)]
fn strip_verbatim_prefix(path: &Path, enforce_len_limit: bool) -> PathBuf {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    const VERBATIM: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    const VERBATIM_UNC: [u16; 8] = [
        b'\\' as u16,
        b'\\' as u16,
        b'?' as u16,
        b'\\' as u16,
        b'U' as u16,
        b'N' as u16,
        b'C' as u16,
        b'\\' as u16,
    ];

    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.starts_with(&VERBATIM_UNC) {
        let mut stripped = Vec::with_capacity(wide.len().saturating_sub(6));
        stripped.push(b'\\' as u16);
        stripped.push(b'\\' as u16);
        stripped.extend_from_slice(&wide[8..]);
        if !enforce_len_limit || stripped.len() <= MAX_WIN32_CLEAN_UTF16_LEN {
            return PathBuf::from(OsString::from_wide(&stripped));
        }
    } else if wide.starts_with(&VERBATIM) {
        let stripped = &wide[4..];
        if !enforce_len_limit || stripped.len() <= MAX_WIN32_CLEAN_UTF16_LEN {
            return PathBuf::from(OsString::from_wide(stripped));
        }
    }
    path.to_path_buf()
}

#[cfg(not(windows))]
fn strip_verbatim_prefix(path: &Path, _enforce_len_limit: bool) -> PathBuf {
    path.to_path_buf()
}

/// Canonicalize `path` and safely strip Windows `\\?\` / `\\?\UNC\` verbatim prefixes when
/// the resulting path fits within `240` UTF-16 code units.
pub fn canonicalize_clean(path: &Path) -> std::io::Result<PathBuf> {
    let canon = std::fs::canonicalize(path)?;
    Ok(strip_verbatim_prefix(&canon, true))
}

/// Detect Win32 path-aliasing segments ending in `.` or `' '` (ignoring `"."` and `".."`).
pub fn raw_win32_trailing_dot_or_space_segment(raw: &str) -> Option<&str> {
    for seg in raw.split(['/', '\\']) {
        if seg.is_empty() || seg == "." || seg == ".." {
            continue;
        }
        if seg.ends_with('.') || seg.ends_with(' ') {
            return Some(seg);
        }
    }
    None
}

/// Verify that `candidate` stays confined inside `root` by resolving symlinks and NTFS
/// junctions eagerly step-by-step, rejecting `..` escapes and Win32 trailing-dot/space
/// aliasing segments on writes (and on Windows reads).
pub fn check_path_within_root(
    root: &Path,
    candidate: &Path,
    allow_missing_leaf: bool,
) -> Result<PathBuf, String> {
    if allow_missing_leaf || cfg!(windows) {
        if let Some(raw) = candidate.to_str() {
            if let Some(bad) = raw_win32_trailing_dot_or_space_segment(raw) {
                return Err(format!(
                    "path segment '{bad}' ends with a trailing dot or space"
                ));
            }
        }
    }

    let canon_root = canonicalize_clean(root)
        .map_err(|e| format!("cannot canonicalize root {}: {e}", root.display()))?;
    let cmp_root = strip_verbatim_prefix(&canon_root, false);

    let mut cur = if candidate.is_absolute() {
        PathBuf::new()
    } else {
        // Reject drive-relative Windows paths such as `C:foo.txt`.
        if matches!(candidate.components().next(), Some(Component::Prefix(_))) {
            return Err("drive-relative paths are not permitted".to_string());
        }
        canon_root.clone()
    };

    for comp in candidate.components() {
        match comp {
            Component::Prefix(p) => {
                cur.push(p.as_os_str());
            }
            Component::RootDir => {
                cur.push(Component::RootDir.as_os_str());
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if let Ok(meta) = std::fs::symlink_metadata(&cur) {
                    let _ = meta;
                    cur = canonicalize_clean(&cur)
                        .map_err(|e| format!("cannot canonicalize {}: {e}", cur.display()))?;
                }
                if !cur.pop() {
                    return Err(format!(
                        "path escapes root {} via '..'",
                        canon_root.display()
                    ));
                }
            }
            Component::Normal(seg) => {
                cur.push(seg);
                match std::fs::symlink_metadata(&cur) {
                    Ok(_meta) => {
                        // Resolve symlinks and NTFS junctions eagerly (dangling symlinks fail closed).
                        cur = canonicalize_clean(&cur)
                            .map_err(|e| format!("cannot resolve {}: {e}", cur.display()))?;
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                        if !allow_missing_leaf {
                            return Err(format!("path does not exist: {}", cur.display()));
                        }
                    }
                    Err(err) => {
                        return Err(format!("cannot inspect {}: {err}", cur.display()));
                    }
                }
            }
        }
    }

    if !allow_missing_leaf {
        cur = canonicalize_clean(&cur)
            .map_err(|e| format!("cannot canonicalize {}: {e}", cur.display()))?;
    }

    let cmp_cur = strip_verbatim_prefix(&cur, false);
    if !cmp_cur.starts_with(&cmp_root) {
        return Err(format!(
            "path '{}' escapes workspace root '{}'",
            cur.display(),
            canon_root.display()
        ));
    }

    Ok(cur)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_atomic_safe_creates_and_replaces_without_leftover_tmp() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("nested").join("config.json");

        write_atomic_safe(&target, br#"{"v":1}"#).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), br#"{"v":1}"#);

        write_atomic_safe(&target, br#"{"v":2}"#).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), br#"{"v":2}"#);

        let entries: Vec<_> = std::fs::read_dir(target.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].file_name(), "config.json");
    }

    #[test]
    fn raw_win32_trailing_dot_or_space_segment_ignores_dot_and_dotdot() {
        assert_eq!(raw_win32_trailing_dot_or_space_segment("src/lib.rs"), None);
        assert_eq!(raw_win32_trailing_dot_or_space_segment("./../src/a.rs"), None);
        assert_eq!(
            raw_win32_trailing_dot_or_space_segment(r"sub\file.txt "),
            Some("file.txt ")
        );
        assert_eq!(
            raw_win32_trailing_dot_or_space_segment("dir./file.txt"),
            Some("dir.")
        );
        assert_eq!(raw_win32_trailing_dot_or_space_segment("foo."), Some("foo."));
    }

    #[test]
    fn check_path_within_root_enforces_root_and_missing_leaf_rules() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("ws");
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(root.join("sub/hello.txt"), b"hi").unwrap();
        std::fs::write(outside.join("secret.txt"), b"nope").unwrap();

        let ok_existing = check_path_within_root(&root, Path::new("sub/hello.txt"), false).unwrap();
        assert!(ok_existing.ends_with(Path::new("sub").join("hello.txt")));

        // Missing leaf allowed on write, rejected on read
        assert!(check_path_within_root(&root, Path::new("sub/new.txt"), false).is_err());
        let ok_missing = check_path_within_root(&root, Path::new("sub/new.txt"), true).unwrap();
        assert!(ok_missing.ends_with(Path::new("sub").join("new.txt")));

        // Traversal escape rejected
        assert!(check_path_within_root(&root, Path::new("../outside/secret.txt"), false).is_err());
        assert!(check_path_within_root(&root, Path::new("sub/../../outside/new.txt"), true).is_err());

        // Trailing dot/space rejected on writes
        assert!(check_path_within_root(&root, Path::new("sub/bad. "), true).is_err());
        assert!(check_path_within_root(&root, Path::new("sub/bad."), true).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn canonicalize_clean_strips_verbatim_prefix_for_short_paths() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.txt");
        std::fs::write(&file, b"ok").unwrap();
        let clean = canonicalize_clean(&file).unwrap();
        let rendered = clean.to_string_lossy();
        assert!(!rendered.starts_with(r"\\?\"), "unexpected verbatim prefix: {rendered}");
    }
}
