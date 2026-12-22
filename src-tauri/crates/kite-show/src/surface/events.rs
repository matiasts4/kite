//! Unified surface `show` / `update` / `close` persistence and optimistic-version
//! user event delivery (`apply_surface_event_with`).

use std::path::Path;

use serde_json::Value;

use crate::store::{
    default_show_root, get_view_in, now_ms, persist_view_with_history, prune_stale_views_in,
    sanitize_thread_id, thread_dir_in, SEVEN_DAYS_MS,
};
use crate::types::{ShowPlacement, ShowUpsertResult, ShowViewSpec};
use crate::validation::is_valid_pane_slug;

use super::{
    normalize_surface_spec, patch_surface_spec, summarize_surface, SurfaceAction,
    SurfaceEventRecord, SurfaceEventRequest, SurfaceEventResult, SurfaceKind,
};

const MAX_SURFACE_EVENTS: usize = 30;

fn next_auto_surface_id(thread_dir: &Path) -> String {
    let mut max_n = 0u32;
    if let Ok(entries) = std::fs::read_dir(thread_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if let Some(rest) = stem.strip_prefix("ui-") {
                if let Ok(n) = rest.parse::<u32>() {
                    max_n = max_n.max(n);
                }
            }
        }
    }
    format!("ui-{}", max_n + 1)
}

fn extract_surface_slug(root: &serde_json::Map<String, Value>) -> Option<String> {
    root.get("id")
        .or_else(|| root.get("pane"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn extract_action(root: &serde_json::Map<String, Value>) -> Result<SurfaceAction, String> {
    match root.get("action") {
        None | Some(Value::Null) => Ok(SurfaceAction::Show),
        Some(Value::String(s)) => SurfaceAction::parse(s).ok_or_else(|| {
            format!("at /action: invalid action '{s}'; expected show, update, or close")
        }),
        Some(_) => Err("at /action: expected string (show, update, close)".to_string()),
    }
}

pub fn validate_surface_input(input: &Value) -> Result<(), String> {
    let root = input
        .as_object()
        .ok_or_else(|| "at /: expected JSON object".to_string())?;
    let action = extract_action(root)?;

    if let Some(slug) = extract_surface_slug(root) {
        if !is_valid_pane_slug(&slug) {
            return Err(format!(
                "at /id: invalid surface id '{slug}'; expected lowercase alphanumeric/hyphen slug"
            ));
        }
    } else if action != SurfaceAction::Show {
        return Err(format!(
            "at /id: action '{}' requires an existing surface 'id' or 'pane'",
            action.as_str()
        ));
    }

    if let Some(placement) = root.get("placement").and_then(Value::as_str) {
        if ShowPlacement::from_opt_str(Some(placement)).is_none() {
            return Err(format!(
                "at /placement: invalid placement '{placement}'; expected inline, right, down, zoomed, browser"
            ));
        }
    }

    let workspace_root = root
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(Path::new);

    match action {
        SurfaceAction::Show => {
            let kind_str = root
                .get("kind")
                .and_then(Value::as_str)
                .ok_or_else(|| "at /kind: show action requires a surface 'kind'".to_string())?;
            let kind = SurfaceKind::parse(kind_str)
                .ok_or_else(|| format!("at /kind: unknown surface kind '{kind_str}'"))?;
            let title = root
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "at /title: show action requires a non-empty 'title'".to_string())?;
            if title.chars().count() > 200 {
                return Err("at /title: title must be at most 200 characters".to_string());
            }
            let raw_spec = root
                .get("spec")
                .ok_or_else(|| "at /spec: show action requires a 'spec' object".to_string())?;
            let normalized = normalize_surface_spec(kind, raw_spec, workspace_root)?;
            if let Some(patch) = root.get("patch").filter(|v| !v.is_null()) {
                patch_surface_spec(kind, &normalized, patch, workspace_root)?;
            }
        }
        SurfaceAction::Update => {
            if let Some(kind_str) = root.get("kind").and_then(Value::as_str) {
                if SurfaceKind::parse(kind_str).is_none() {
                    return Err(format!("at /kind: unknown surface kind '{kind_str}'"));
                }
            }
            if root.get("spec").is_none()
                && root.get("patch").is_none()
                && root.get("title").is_none()
            {
                return Err(
                    "at /: update action requires at least one of 'spec', 'patch', or 'title'"
                        .to_string(),
                );
            }
        }
        SurfaceAction::Close => {}
    }

    Ok(())
}

pub fn upsert_surface_in(base_dir: &Path, input: &Value) -> Result<ShowUpsertResult, String> {
    validate_surface_input(input)?;
    let root = input
        .as_object()
        .ok_or_else(|| "at /: expected JSON object".to_string())?;
    let action = extract_action(root)?;

    let thread_id_raw = root
        .get("thread_id")
        .or_else(|| root.get("threadId"))
        .and_then(Value::as_str)
        .unwrap_or("default");
    let thread_id = sanitize_thread_id(thread_id_raw);
    let t_dir = thread_dir_in(base_dir, &thread_id);
    std::fs::create_dir_all(&t_dir)
        .map_err(|e| format!("Failed to create show directory {}: {e}", t_dir.display()))?;

    let cwd_str = root
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let workspace_root = cwd_str.as_deref().map(Path::new);

    let ts = now_ms();

    match action {
        SurfaceAction::Show => {
            let pane = extract_surface_slug(root).unwrap_or_else(|| next_auto_surface_id(&t_dir));
            let kind_str = root
                .get("kind")
                .and_then(Value::as_str)
                .ok_or_else(|| "at /kind: required".to_string())?;
            let kind = SurfaceKind::parse(kind_str)
                .ok_or_else(|| format!("at /kind: unknown surface kind '{kind_str}'"))?;
            let title = root
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let placement = ShowPlacement::from_opt_str(
                root.get("placement").and_then(Value::as_str),
            )
            .ok_or_else(|| "at /placement: invalid placement".to_string())?;

            let raw_spec = root
                .get("spec")
                .ok_or_else(|| "at /spec: required".to_string())?;
            let mut normalized = normalize_surface_spec(kind, raw_spec, workspace_root)?;
            if let Some(patch) = root.get("patch").filter(|v| !v.is_null()) {
                normalized = patch_surface_spec(kind, &normalized, patch, workspace_root)?;
            }

            let existing = get_view_in(base_dir, &thread_id, &pane)?;
            let updated = existing.is_some();
            let created_at = existing.as_ref().map(|v| v.at).unwrap_or(ts);
            let existing_events = existing
                .as_ref()
                .map(|v| v.events.clone())
                .unwrap_or_default();

            let view = ShowViewSpec {
                pane: pane.clone(),
                title: title.clone(),
                thread_id: thread_id.clone(),
                placement,
                at: created_at,
                updated_at: ts,
                version: 1,
                version_count: 1,
                url: None,
                cwd: cwd_str,
                blueprint_path: None,
                blocks: Vec::new(),
                surface_kind: Some(kind),
                surface_spec: Some(normalized.clone()),
                closed: false,
                events: existing_events,
            };

            let saved = persist_view_with_history(&t_dir, existing, view)?;
            prune_stale_views_in(base_dir, ts.saturating_sub(SEVEN_DAYS_MS));
            let message = summarize_surface(kind, &pane, &title, saved.version, &normalized);

            Ok(ShowUpsertResult {
                view: saved,
                updated,
                blueprint_path: None,
                browser_url: None,
                message,
                closed: false,
                surface_kind: Some(kind),
            })
        }
        SurfaceAction::Update => {
            let pane = extract_surface_slug(root)
                .ok_or_else(|| "at /id: update requires 'id' or 'pane'".to_string())?;
            let existing = get_view_in(base_dir, &thread_id, &pane)?.ok_or_else(|| {
                format!("Surface '{pane}' not found in thread '{thread_id}'.")
            })?;
            if existing.closed {
                return Err(format!(
                    "Surface '{pane}' is closed; call action 'show' to open a new surface."
                ));
            }
            let kind = existing.surface_kind.ok_or_else(|| {
                format!("View '{pane}' is a legacy block view, not a unified surface.")
            })?;
            if let Some(req_kind_str) = root.get("kind").and_then(Value::as_str) {
                let req_kind = SurfaceKind::parse(req_kind_str)
                    .ok_or_else(|| format!("at /kind: unknown surface kind '{req_kind_str}'"))?;
                if req_kind != kind {
                    return Err(format!(
                        "at /kind: surface '{pane}' is '{}', cannot update as '{}'",
                        kind.as_str(),
                        req_kind.as_str()
                    ));
                }
            }

            let effective_cwd = cwd_str.clone().or_else(|| existing.cwd.clone());
            let effective_ws = effective_cwd.as_deref().map(Path::new);
            let mut next_spec = existing
                .surface_spec
                .clone()
                .ok_or_else(|| format!("Surface '{pane}' has no persisted spec."))?;

            if let Some(raw_spec) = root.get("spec").filter(|v| !v.is_null()) {
                next_spec = normalize_surface_spec(kind, raw_spec, effective_ws)?;
            }
            if let Some(patch) = root.get("patch").filter(|v| !v.is_null()) {
                next_spec = patch_surface_spec(kind, &next_spec, patch, effective_ws)?;
            }

            let title = root
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| existing.title.clone());
            let placement = match root.get("placement").and_then(Value::as_str) {
                Some(p) => ShowPlacement::from_opt_str(Some(p))
                    .ok_or_else(|| "at /placement: invalid placement".to_string())?,
                None => existing.placement,
            };

            let mut next_view = existing.clone();
            next_view.title = title.clone();
            next_view.placement = placement;
            next_view.updated_at = ts;
            next_view.cwd = effective_cwd;
            next_view.surface_spec = Some(next_spec.clone());

            let saved = persist_view_with_history(&t_dir, Some(existing), next_view)?;
            let message = summarize_surface(kind, &pane, &title, saved.version, &next_spec);

            Ok(ShowUpsertResult {
                view: saved,
                updated: true,
                blueprint_path: None,
                browser_url: None,
                message,
                closed: false,
                surface_kind: Some(kind),
            })
        }
        SurfaceAction::Close => {
            let pane = extract_surface_slug(root)
                .ok_or_else(|| "at /id: close requires 'id' or 'pane'".to_string())?;
            let existing = get_view_in(base_dir, &thread_id, &pane)?.ok_or_else(|| {
                format!("Surface '{pane}' not found in thread '{thread_id}'.")
            })?;
            let kind = existing.surface_kind;
            let noun = kind.map(|k| k.noun()).unwrap_or("view");

            let mut closed_view = existing.clone();
            closed_view.closed = true;
            closed_view.updated_at = ts;

            let saved = persist_view_with_history(&t_dir, Some(existing), closed_view)?;
            let message = format!("Closed {noun} \"{}\" ({pane}).", saved.title);

            Ok(ShowUpsertResult {
                view: saved,
                updated: true,
                blueprint_path: None,
                browser_url: None,
                message,
                closed: true,
                surface_kind: kind,
            })
        }
    }
}

fn format_docs_prompt(view: &ShowViewSpec, req: &SurfaceEventRequest) -> String {
    let payload = req.payload.as_ref().and_then(Value::as_object);
    let format_name = payload
        .and_then(|p| p.get("format").and_then(Value::as_str))
        .unwrap_or("markdown");
    let fence = payload
        .and_then(|p| p.get("fence").and_then(Value::as_str))
        .unwrap_or(format_name);
    let content = payload
        .and_then(|p| p.get("content").and_then(Value::as_str))
        .unwrap_or("");
    let mut prompt = format!(
        "Add the exported {format_name} from surface \"{}\" ({}, v{}) to the project documentation.\n",
        view.title, view.pane, view.version
    );
    if let Some(note) = req.note.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        prompt.push_str(&format!("Note: {note}\n"));
    }
    if !content.is_empty() {
        prompt.push_str(&format!("\n```{fence}\n{content}\n```"));
    }
    prompt
}

fn format_surface_event_prompt(
    kind: SurfaceKind,
    view: &ShowViewSpec,
    req: &SurfaceEventRequest,
    updated_spec: &Value,
) -> String {
    let op = req.op.trim().to_ascii_lowercase();
    let id = &view.pane;
    let title = &view.title;
    let v = view.version;
    let note_line = req
        .note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|n| format!("\nUser note: {n}"))
        .unwrap_or_default();
    let payload = req.payload.as_ref().and_then(Value::as_object);

    match (kind, op.as_str()) {
        (SurfaceKind::Checklist, "run" | "stop" | "run_mode") => {
            let mode = payload
                .and_then(|p| p.get("mode").and_then(Value::as_str))
                .or_else(|| updated_spec.get("run").and_then(Value::as_str))
                .unwrap_or(op.as_str());
            let summary = summarize_surface(kind, id, title, v, updated_spec);
            format!(
                "Checklist \"{title}\" ({id}, v{v}) Run Plan action: `{op}` (mode: {mode}).{note_line}\n\
                 Execute the pending plan steps accordingly and update progress via \
                 `kite_show` action `update` with `{{id: \"{id}\", patch: {{items: [{{id, status: \"done\"}}]}}}}`.\n\
                 {summary}"
            )
        }
        (SurfaceKind::Kanban, "dispatch") => {
            let card_id = payload
                .and_then(|p| p.get("cardId").and_then(Value::as_str))
                .unwrap_or("unknown");
            let card_title = payload
                .and_then(|p| p.get("title").and_then(Value::as_str))
                .unwrap_or(card_id);
            let task = payload
                .and_then(|p| {
                    p.get("task")
                        .or_else(|| p.get("description"))
                        .and_then(Value::as_str)
                })
                .unwrap_or("");
            let agent_name = payload
                .and_then(|p| p.get("agentName").and_then(Value::as_str))
                .unwrap_or("hunter");
            format!(
                "Kanban \"{title}\" ({id}, v{v}) dispatch request for card `{card_id}` (\"{card_title}\").{note_line}\n\
                 Task: {task}\n\
                 Dispatch a subagent via `kite_subagent_run` (role: `{agent_name}`), then record its ID on the board with \
                 `kite_show` action `update` `{{id: \"{id}\", patch: {{cards: [{{id: \"{card_id}\", agentId: \"<thread_id>\"}}]}}}}`."
            )
        }
        (SurfaceKind::Review, "decide") => {
            let mut accepted = Vec::new();
            let mut rejected = Vec::new();
            let mut comments = Vec::new();
            let mut undecided = Vec::new();
            if let Some(files) = updated_spec.get("files").and_then(Value::as_array) {
                for f in files {
                    let fpath = f.get("path").and_then(Value::as_str).unwrap_or("?");
                    if let Some(hunks) = f.get("hunks").and_then(Value::as_array) {
                        for h in hunks {
                            let hid = h.get("id").and_then(Value::as_str).unwrap_or("?");
                            let loc = format!("{hid} ({fpath})");
                            match h.get("decision").and_then(Value::as_str) {
                                Some("accepted") => accepted.push(loc.clone()),
                                Some("rejected") => rejected.push(loc.clone()),
                                _ => undecided.push(loc.clone()),
                            }
                            if let Some(c) = h
                                .get("comment")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                            {
                                comments.push(format!("- {loc}: {c}"));
                            }
                        }
                    }
                }
            }
            let mut out = format!("Code review decisions for \"{title}\" ({id}, v{v}):{note_line}\n");
            out.push_str(&format!(
                "- Accepted (apply ONLY these): {}\n",
                if accepted.is_empty() { "none".to_string() } else { accepted.join(", ") }
            ));
            out.push_str(&format!(
                "- Rejected (do NOT apply): {}\n",
                if rejected.is_empty() { "none".to_string() } else { rejected.join(", ") }
            ));
            if !comments.is_empty() {
                out.push_str(&format!("Comments to address:\n{}\n", comments.join("\n")));
            }
            if !undecided.is_empty() {
                out.push_str(&format!("- Undecided: {}\n", undecided.join(", ")));
            }
            out.push_str(&format!(
                "After applying accepted hunks, call `kite_show` action `update` with `{{id: \"{id}\", patch: {{applied: [...]}}}}`."
            ));
            out
        }
        (SurfaceKind::Form, "submit") | (SurfaceKind::Form, "edit") => {
            let mut answers = Vec::new();
            if let Some(vals) = updated_spec.get("values").and_then(Value::as_object) {
                for (k, val) in vals {
                    answers.push(format!("- {k}: {val}"));
                }
            }
            format!(
                "Form \"{title}\" ({id}, v{v}) submitted:{note_line}\n{}",
                if answers.is_empty() {
                    "(no values)".to_string()
                } else {
                    answers.join("\n")
                }
            )
        }
        (SurfaceKind::Html, "message") => {
            let text = payload
                .and_then(|p| p.get("text").and_then(Value::as_str))
                .or(req.note.as_deref())
                .unwrap_or("");
            let ctx = payload
                .and_then(|p| p.get("context"))
                .filter(|v| !v.is_null())
                .map(|c| format!("\nShared context: {c}"))
                .unwrap_or_default();
            format!(
                "Message from interactive HTML surface \"{title}\" ({id}, v{v}):\n{text}{ctx}"
            )
        }
        _ => {
            let mut out = format!(
                "User edited {} \"{title}\" ({id}, now v{v}):",
                kind.noun()
            );
            if !req.summary.is_empty() {
                for line in &req.summary {
                    out.push_str(&format!("\n- {line}"));
                }
            }
            if !note_line.is_empty() {
                out.push_str(&note_line);
            }
            if let Some(changes) = &req.changes {
                if !changes.is_null() {
                    out.push_str(&format!("\nChanges: {changes}"));
                }
            }
            out.push_str(&format!(
                "\n\nUpdated state:\n{}",
                summarize_surface(kind, id, title, v, updated_spec)
            ));
            out
        }
    }
}

pub fn apply_surface_event_with<F>(
    base_dir: &Path,
    req: &SurfaceEventRequest,
    deliver: F,
) -> Result<SurfaceEventResult, String>
where
    F: FnOnce(&str, &str) -> Result<Option<String>, String>,
{
    let clean_pane = req.pane.trim();
    let existing = get_view_in(base_dir, &req.thread_id, clean_pane)?.ok_or_else(|| {
        format!(
            "Surface '{clean_pane}' not found for thread '{}'.",
            req.thread_id
        )
    })?;
    let kind = existing.surface_kind.ok_or_else(|| {
        format!("View '{clean_pane}' is not a unified interactive surface.")
    })?;
    let t_dir = thread_dir_in(base_dir, &existing.thread_id);
    let op = req.op.trim().to_ascii_lowercase();
    let ts = now_ms();

    if op == "docs" {
        let prompt = format_docs_prompt(&existing, req);
        let mut updated_view = existing.clone();
        updated_view.updated_at = ts;
        updated_view.events.push(SurfaceEventRecord {
            id: uuid::Uuid::new_v4().simple().to_string(),
            at: ts,
            version: existing.version,
            op: "docs".to_string(),
            summary: req.summary.clone(),
            note: req.note.clone(),
            prompt: prompt.clone(),
        });
        if updated_view.events.len() > MAX_SURFACE_EVENTS {
            let excess = updated_view.events.len() - MAX_SURFACE_EVENTS;
            updated_view.events.drain(0..excess);
        }
        let json_path = t_dir.join(format!("{clean_pane}.json"));
        let serialized = serde_json::to_string_pretty(&updated_view)
            .map_err(|e| format!("Failed to serialize surface view: {e}"))?;
        std::fs::write(&json_path, serialized)
            .map_err(|e| format!("Failed to write surface view {}: {e}", json_path.display()))?;

        let (delivered, delivery_note) = match deliver(&updated_view.thread_id, &prompt) {
            Ok(note) => (true, note),
            Err(err) => (false, Some(err)),
        };
        return Ok(SurfaceEventResult {
            ok: true,
            conflict: None,
            current_version: updated_view.version,
            error: None,
            formatted_prompt: Some(prompt),
            delivered_to_thread: delivered,
            delivery_note,
            view: Some(updated_view),
        });
    }

    // Optimistic version check for non-HTML surfaces
    if kind != SurfaceKind::Html {
        if let Some(base_ver) = req.base_version {
            if base_ver != existing.version {
                return Ok(SurfaceEventResult {
                    ok: false,
                    conflict: Some(true),
                    current_version: existing.version,
                    error: Some(format!(
                        "The agent updated this surface meanwhile (now v{}); review your edits and retry.",
                        existing.version
                    )),
                    formatted_prompt: None,
                    delivered_to_thread: false,
                    delivery_note: None,
                    view: Some(existing),
                });
            }
        }
    }

    let ws_root = existing.cwd.as_deref().map(Path::new);
    let next_spec = if kind == SurfaceKind::Html {
        existing
            .surface_spec
            .clone()
            .unwrap_or_else(|| Value::Object(Default::default()))
    } else if let Some(ref raw_spec) = req.spec {
        normalize_surface_spec(kind, raw_spec, ws_root)?
    } else {
        existing
            .surface_spec
            .clone()
            .ok_or_else(|| format!("Surface '{clean_pane}' has no spec"))?
    };

    let mut next_view = existing.clone();
    next_view.updated_at = ts;
    next_view.surface_spec = Some(next_spec.clone());
    // Compute the version that persist_view_with_history will assign (existing.version + 1 for non-html)
    let saved = if kind == SurfaceKind::Html {
        let prompt = format_surface_event_prompt(kind, &next_view, req, &next_spec);
        next_view.events.push(SurfaceEventRecord {
            id: uuid::Uuid::new_v4().simple().to_string(),
            at: ts,
            version: next_view.version,
            op: op.clone(),
            summary: req.summary.clone(),
            note: req.note.clone(),
            prompt: prompt.clone(),
        });
        if next_view.events.len() > MAX_SURFACE_EVENTS {
            let excess = next_view.events.len() - MAX_SURFACE_EVENTS;
            next_view.events.drain(0..excess);
        }
        let json_path = t_dir.join(format!("{clean_pane}.json"));
        let serialized = serde_json::to_string_pretty(&next_view)
            .map_err(|e| format!("Failed to serialize surface view: {e}"))?;
        std::fs::write(&json_path, serialized)
            .map_err(|e| format!("Failed to write surface view {}: {e}", json_path.display()))?;
        (next_view, prompt)
    } else {
        let predicted_v = existing.version.saturating_add(1).max(2);
        next_view.version = predicted_v;
        let prompt = format_surface_event_prompt(kind, &next_view, req, &next_spec);
        next_view.events.push(SurfaceEventRecord {
            id: uuid::Uuid::new_v4().simple().to_string(),
            at: ts,
            version: predicted_v,
            op: op.clone(),
            summary: req.summary.clone(),
            note: req.note.clone(),
            prompt: prompt.clone(),
        });
        if next_view.events.len() > MAX_SURFACE_EVENTS {
            let excess = next_view.events.len() - MAX_SURFACE_EVENTS;
            next_view.events.drain(0..excess);
        }
        let persisted = persist_view_with_history(&t_dir, Some(existing), next_view)?;
        (persisted, prompt)
    };

    let (saved_view, prompt) = saved;
    let (delivered, delivery_note) = match deliver(&saved_view.thread_id, &prompt) {
        Ok(note) => (true, note),
        Err(err) => (false, Some(err)),
    };

    Ok(SurfaceEventResult {
        ok: true,
        conflict: None,
        current_version: saved_view.version,
        error: None,
        formatted_prompt: Some(prompt),
        delivered_to_thread: delivered,
        delivery_note,
        view: Some(saved_view),
    })
}

pub fn apply_surface_event<F>(
    req: &SurfaceEventRequest,
    deliver: F,
) -> Result<SurfaceEventResult, String>
where
    F: FnOnce(&str, &str) -> Result<Option<String>, String>,
{
    apply_surface_event_with(&default_show_root(), req, deliver)
}
