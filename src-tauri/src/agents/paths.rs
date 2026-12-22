use super::types::is_argos_primary_agent_id;
use crate::persist::{agents, db_connection, persist};
use std::path::{Component, Path, PathBuf};

pub fn normalize_lexical_path(path: &Path) -> PathBuf {
    let mut stack: Vec<Component<'_>> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(stack.last(), Some(Component::Normal(_))) {
                    stack.pop();
                } else {
                    stack.push(comp);
                }
            }
            other => stack.push(other),
        }
    }
    stack.iter().collect()
}

pub(crate) fn plain_display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(text.as_ref()).to_string()
}

pub(crate) fn normalize_comparable_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let p = Path::new(trimmed);
    let resolved = p
        .canonicalize()
        .unwrap_or_else(|_| normalize_lexical_path(p));
    let plain = plain_display_path(&resolved);
    let no_trail = plain.trim_end_matches(|c| c == '/' || c == '\\');
    if cfg!(windows) {
        no_trail.to_ascii_lowercase().replace('\\', "/")
    } else {
        no_trail.replace('\\', "/")
    }
}

pub(crate) fn path_within_or_equal(candidate: &str, root: &str) -> bool {
    if candidate.is_empty() || root.is_empty() {
        return false;
    }
    candidate == root || candidate.starts_with(&format!("{root}/"))
}

pub(crate) fn paths_equal_fs(a: &Path, b: &Path) -> bool {
    let ca = normalize_comparable_path(&a.to_string_lossy());
    let cb = normalize_comparable_path(&b.to_string_lossy());
    !ca.is_empty() && ca == cb
}

pub(crate) fn find_matching_workspace_id_for_place(place: &str) -> Option<String> {
    let clean = place.trim();
    if clean.is_empty() {
        return None;
    }
    let workspaces = crate::persist::workspaces()
        .lock()
        .ok()
        .map(|w| w.clone())
        .unwrap_or_default();
    workspaces.into_iter().find_map(|w| {
        let matches_meta = w.id == clean || w.display_name.eq_ignore_ascii_case(clean);
        let matches_path = crate::persist::workspace_path(&w.id)
            .as_deref()
            .is_some_and(|p| {
                p.eq_ignore_ascii_case(clean)
                    || paths_equal_fs(Path::new(p), Path::new(clean))
            });
        if matches_meta || matches_path {
            Some(w.id)
        } else {
            None
        }
    })
}

pub(crate) fn resolve_place_entry_path(
    workspaces: &[crate::persist::Workspace],
    raw_place: &str,
) -> Option<PathBuf> {
    let place = raw_place.trim();
    if place.is_empty() {
        return None;
    }
    if let Some(ws) = workspaces.iter().find(|w| {
        w.id == place
            || w.display_name.eq_ignore_ascii_case(place)
            || crate::persist::workspace_path(&w.id)
                .as_deref()
                .is_some_and(|p| {
                    p.eq_ignore_ascii_case(place)
                        || paths_equal_fs(Path::new(p), Path::new(place))
                })
    }) {
        return crate::persist::workspace_path(&ws.id).map(PathBuf::from);
    }
    let direct = PathBuf::from(place);
    if direct.is_dir() {
        Some(direct)
    } else {
        None
    }
}

pub(crate) fn is_path_allowed_for_explicit_places(
    place_roots: &[PathBuf],
    candidate: &Path,
) -> bool {
    if place_roots.is_empty() {
        return true;
    }
    let cand_cmp = normalize_comparable_path(&candidate.to_string_lossy());
    if cand_cmp.is_empty() {
        return false;
    }
    place_roots.iter().any(|root| {
        let root_cmp = normalize_comparable_path(&root.to_string_lossy());
        path_within_or_equal(&cand_cmp, &root_cmp)
    })
}

pub(crate) fn is_workspace_allowed_for_agent_places(
    agent_id: &str,
    session_ws_id: Option<&str>,
    routine_ws_id: Option<&str>,
) -> bool {
    let agent_opt = agents()
        .lock()
        .ok()
        .and_then(|list| list.iter().find(|a| a.id == agent_id).cloned());
    let Some(agent) = agent_opt else {
        return true;
    };
    let place_roots = resolve_agent_place_roots_only(&agent.place_display_names);
    let place_ws_ids: Vec<String> = agent
        .place_display_names
        .iter()
        .filter_map(|p| find_matching_workspace_id_for_place(p))
        .collect();
    if place_roots.is_empty() && place_ws_ids.is_empty() {
        return true;
    }
    let Some(target_ws) = session_ws_id
        .or(routine_ws_id)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return true;
    };
    if place_ws_ids.iter().any(|id| id == target_ws) {
        return true;
    }
    if let Some(ws_path) = crate::persist::workspace_path(target_ws) {
        return is_path_allowed_for_explicit_places(&place_roots, Path::new(&ws_path));
    }
    let direct = Path::new(target_ws);
    if direct.is_dir() {
        return is_path_allowed_for_explicit_places(&place_roots, direct);
    }
    false
}

pub(crate) fn resolve_agent_place_roots_only(place_display_names: &[String]) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let workspaces = crate::persist::workspaces()
        .lock()
        .ok()
        .map(|w| w.clone())
        .unwrap_or_default();
    for raw_place in place_display_names {
        if let Some(p) = resolve_place_entry_path(&workspaces, raw_place) {
            let norm = normalize_lexical_path(&p.canonicalize().unwrap_or(p));
            if !roots.contains(&norm) {
                roots.push(norm);
            }
        }
    }
    roots
}

pub fn resolve_agent_authorized_roots(
    agent_id: Option<&str>,
    bound_workspace: Option<&Path>,
) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut push_root = |p: PathBuf| {
        let norm = normalize_lexical_path(&p.canonicalize().unwrap_or(p));
        if !roots.iter().any(|existing| existing == &norm) {
            roots.push(norm);
        }
    };

    if let Some(ws) = bound_workspace {
        if ws.is_dir() {
            push_root(ws.to_path_buf());
        }
    }

    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        let home = crate::agent_mind::get_agent_home_dir(aid);
        push_root(home);
        let place_names: Vec<String> = agents()
            .lock()
            .ok()
            .and_then(|list| list.iter().find(|a| a.id == aid).map(|a| a.place_display_names.clone()))
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if !place_names.is_empty() {
            let workspaces = crate::persist::workspaces()
                .lock()
                .map(|w| w.clone())
                .unwrap_or_default();
            for place in place_names {
                if let Some(resolved) = resolve_place_entry_path(&workspaces, &place) {
                    push_root(resolved);
                }
            }
        } else if is_argos_primary_agent_id(aid) {
            let workspaces = crate::persist::workspaces()
                .lock()
                .map(|w| w.clone())
                .unwrap_or_default();
            for ws in workspaces {
                if let Some(ws_path) = crate::persist::workspace_path(&ws.id) {
                    let p = PathBuf::from(ws_path.trim());
                    if p.is_dir() {
                        push_root(p);
                    }
                }
            }
        }
    }

    roots
}

pub fn validate_path_within_authorized_roots(
    target: &Path,
    roots: &[PathBuf],
) -> Result<PathBuf, String> {
    if roots.is_empty() {
        return Err("No authorized workspace or Places roots are configured for path access.".to_string());
    }
    let candidate = if target.is_absolute() {
        target.to_path_buf()
    } else {
        roots[0].join(target)
    };
    let normalized_candidate = if candidate.exists() {
        candidate.canonicalize().map_err(|e| format!("Invalid target path: {e}"))?
    } else if let Some(parent) = candidate.parent() {
        if parent.exists() {
            let canon_parent = parent.canonicalize().map_err(|e| format!("Invalid parent path: {e}"))?;
            match candidate.file_name() {
                Some(name) => canon_parent.join(name),
                None => canon_parent,
            }
        } else {
            normalize_lexical_path(&candidate)
        }
    } else {
        normalize_lexical_path(&candidate)
    };

    for root in roots {
        let norm_root = normalize_lexical_path(&root.canonicalize().unwrap_or_else(|_| root.clone()));
        if normalized_candidate == norm_root || normalized_candidate.starts_with(&norm_root) {
            return Ok(normalized_candidate);
        }
        #[cfg(windows)]
        {
            let cand_lower = normalized_candidate.to_string_lossy().to_ascii_lowercase();
            let root_lower = norm_root.to_string_lossy().to_ascii_lowercase();
            if cand_lower == root_lower
                || cand_lower.starts_with(&format!("{}\\", root_lower.trim_end_matches('\\')))
            {
                return Ok(normalized_candidate);
            }
        }
    }

    Err(format!(
        "Path '{}' is outside the agent's bound workspace and authorized Places roots.",
        target.display()
    ))
}
