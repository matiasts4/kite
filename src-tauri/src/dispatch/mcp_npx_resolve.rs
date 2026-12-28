use serde_json::Value;
use std::path::{Path, PathBuf};

fn is_npx_command(command: &str) -> bool {
    let file_name = Path::new(command)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(command);
    matches!(
        file_name.to_ascii_lowercase().as_str(),
        "npx" | "npx.cmd" | "npx.exe"
    )
}

fn strip_npm_version_suffix(spec: &str) -> &str {
    let trimmed = spec.trim();
    if let Some(rest) = trimmed.strip_prefix('@') {
        if let Some(slash_idx) = rest.find('/') {
            let after_slash = &rest[slash_idx + 1..];
            if let Some(at_idx) = after_slash.find('@') {
                return &trimmed[..1 + slash_idx + 1 + at_idx];
            }
        }
        return trimmed;
    }
    trimmed.split('@').next().unwrap_or(trimmed)
}

fn parse_npx_package_and_trailing_args(args: &[String]) -> Option<(String, Vec<String>)> {
    let mut idx = 0usize;
    while idx < args.len() {
        let arg = args[idx].trim();
        if matches!(arg, "-y" | "--yes" | "-q" | "--quiet" | "--no-install") {
            idx += 1;
            continue;
        }
        if arg == "--" {
            idx += 1;
            break;
        }
        // Any other flag (e.g. -p / --package / --node-arg) falls back to normal npx.
        if arg.starts_with('-') {
            return None;
        }
        break;
    }
    let raw_pkg = args.get(idx)?.trim();
    if raw_pkg.is_empty() || raw_pkg.starts_with('.') || raw_pkg.contains("://") {
        return None;
    }
    let pkg_name = strip_npm_version_suffix(raw_pkg);
    if pkg_name.is_empty() || pkg_name.contains("..") || pkg_name.contains('\\') {
        return None;
    }
    let trailing = args[idx + 1..].to_vec();
    Some((pkg_name.to_string(), trailing))
}

fn resolve_pkg_bin_js(pkg_dir: &Path, pkg_name: &str) -> Option<PathBuf> {
    let pkg_json_raw = std::fs::read_to_string(pkg_dir.join("package.json")).ok()?;
    let pkg_json: Value = serde_json::from_str(&pkg_json_raw).ok()?;
    let bin = pkg_json.get("bin")?;
    let rel = match bin {
        Value::String(s) => Some(s.as_str()),
        Value::Object(map) => {
            let short = pkg_name.rsplit('/').next().unwrap_or(pkg_name);
            map.get(short)
                .and_then(Value::as_str)
                .or_else(|| (map.len() == 1).then(|| map.values().next().and_then(Value::as_str)).flatten())
        }
        _ => None,
    }?;
    let norm_rel = rel
        .trim_start_matches("./")
        .replace('/', std::path::MAIN_SEPARATOR_STR);
    let candidate = pkg_dir.join(norm_rel);
    if !candidate.is_file() {
        return None;
    }
    let ext = candidate
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)?;
    if matches!(ext.as_str(), "js" | "mjs" | "cjs") {
        Some(candidate)
    } else {
        None
    }
}

pub(crate) fn resolve_cached_npx_in_cache_dir(
    npx_cache_dir: &Path,
    args: &[String],
    node_bin: &Path,
) -> Option<(PathBuf, Vec<String>)> {
    let (pkg_name, trailing) = parse_npx_package_and_trailing_args(args)?;
    let entries = std::fs::read_dir(npx_cache_dir).ok()?;
    let mut dirs: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.is_dir() {
                return None;
            }
            let modified = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .unwrap_or(std::time::UNIX_EPOCH);
            Some((modified, p))
        })
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));

    let pkg_rel = pkg_name.replace('/', std::path::MAIN_SEPARATOR_STR);
    for (_, hash_dir) in dirs {
        let pkg_dir = hash_dir.join("node_modules").join(&pkg_rel);
        if let Some(entry_js) = resolve_pkg_bin_js(&pkg_dir, &pkg_name) {
            let mut next_args = Vec::with_capacity(1 + trailing.len());
            next_args.push(entry_js.to_string_lossy().to_string());
            next_args.extend(trailing);
            return Some((node_bin.to_path_buf(), next_args));
        }
    }
    None
}

fn default_npx_cache_dir() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("npm_config_cache") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed).join("_npx"));
        }
    }
    #[cfg(windows)]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let trimmed = local_app_data.trim();
            if !trimmed.is_empty() {
                return Some(PathBuf::from(trimmed).join("npm-cache").join("_npx"));
            }
        }
    }
    std::env::var("HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(|h| PathBuf::from(h).join(".npm").join("_npx"))
}

/// Resolves cached `npx -y <pkg> ...` invocations directly to `node <cached-entry.js> ...`
/// to avoid spawning intermediate `cmd.exe` + `npx-cli.js` wrapper processes (~85 MB RAM).
pub(crate) fn resolve_direct_node_for_npx(
    command: &str,
    args: &[String],
) -> Option<(PathBuf, Vec<String>)> {
    if !is_npx_command(command) {
        return None;
    }
    let cache_dir = default_npx_cache_dir()?;
    if !cache_dir.is_dir() {
        return None;
    }
    let node_bin = crate::chat::utils::find_in_path("node")?;
    resolve_cached_npx_in_cache_dir(&cache_dir, args, &node_bin)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_cached_scoped_npx_package_directly_to_node_and_falls_back_on_miss() {
        let tmp = std::env::temp_dir().join(format!(
            "kite-npx-resolve-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let pkg_dir = tmp
            .join("deadbeef")
            .join("node_modules")
            .join("@upstash")
            .join("context7-mcp");
        std::fs::create_dir_all(pkg_dir.join("dist")).unwrap();
        let entry = pkg_dir.join("dist").join("index.js");
        std::fs::write(&entry, "console.log('ok');").unwrap();
        std::fs::write(
            pkg_dir.join("package.json"),
            r#"{"name":"@upstash/context7-mcp","bin":{"context7-mcp":"./dist/index.js"}}"#,
        )
        .unwrap();

        let node = PathBuf::from("C:/Program Files/nodejs/node.exe");
        let args = vec![
            "-y".to_string(),
            "@upstash/context7-mcp@1.0.21".to_string(),
            "--transport".to_string(),
            "stdio".to_string(),
        ];
        let resolved =
            resolve_cached_npx_in_cache_dir(&tmp, &args, &node).expect("should resolve cached pkg");
        assert_eq!(resolved.0, node);
        assert_eq!(resolved.1[0], entry.to_string_lossy());
        assert_eq!(&resolved.1[1..], &["--transport", "stdio"]);

        // Cache miss returns None so caller falls back to normal npx.
        let miss = resolve_cached_npx_in_cache_dir(
            &tmp,
            &["-y".to_string(), "@upstash/nonexistent-mcp".to_string()],
            &node,
        );
        assert!(miss.is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
