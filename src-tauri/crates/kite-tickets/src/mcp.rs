// Kite Code — Tickets MCP Server Implementation (STDIO JSON-RPC)
// Provides list_tasks, get_task, create_task, update_task, add_task_comment tools to AI agents

use super::document::*;
use super::storage::*;
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::Path;
use uuid::Uuid;

fn optional_trimmed_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn normalize_odd_path(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let norm = trimmed.replace('\\', "/");
    if norm.starts_with('/') {
        return Err(
            "Invalid oddPath: absolute paths are not allowed (expected relative path under odd/)."
                .to_string(),
        );
    }
    let bytes = norm.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(
            "Invalid oddPath: drive-qualified absolute paths are not allowed (expected relative path under odd/)."
                .to_string(),
        );
    }
    let mut stripped = norm.as_str();
    while let Some(rest) = stripped.strip_prefix("./") {
        stripped = rest;
    }
    let mut segments: Vec<&str> = Vec::new();
    for seg in stripped.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err("Invalid oddPath: '..' path traversal segments are not allowed.".to_string());
        }
        segments.push(seg);
    }
    if segments.is_empty() {
        return Ok(None);
    }
    if !matches!(segments[0], "odd" | ".kite") {
        return Err(format!(
            "Invalid oddPath '{}': path must stay under 'odd/' (or '.kite/').",
            segments.join("/")
        ));
    }
    Ok(Some(segments.join("/")))
}

pub fn resolve_source_thread_id(explicit: Option<String>) -> Option<String> {
    explicit.or_else(|| {
        std::env::var("KITE_ADDRESS")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    })
}

pub fn get_mcp_tools() -> Vec<Value> {
    vec![
        json!({
            "name": "list_tasks",
            "description": "List tasks from the Kite Tasks board. Filter by state ('To Do', 'In Progress', 'Review', 'Done'), priority, or label.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "state": {
                        "type": "string",
                        "description": "Filter by state: 'To Do', 'In Progress', 'Review', 'Done'"
                    },
                    "priority": {
                        "type": "string",
                        "description": "Filter by priority: 'Urgent', 'High', 'Medium', 'Low', 'No priority'"
                    },
                    "label": {
                        "type": "string",
                        "description": "Filter by tag/label name"
                    },
                    "includeArchived": {
                        "type": "boolean",
                        "description": "Whether to include archived tasks (default false)"
                    }
                }
            }
        }),
        json!({
            "name": "get_task",
            "description": "Retrieve complete details of a specific task by its ID (e.g. 'KITE-101') or UUID.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {
                        "type": "string",
                        "description": "The task ID (e.g. 'KITE-101') or UUID"
                    }
                },
                "required": ["id"]
            }
        }),
        json!({
            "name": "create_task",
            "description": "Create a new task on the Kite Tasks board. Note: Keep titles simple, concise, and verifiable in under 1 minute.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "Short, clear, verifiable task title"
                    },
                    "description": {
                        "type": "string",
                        "description": "Requirements and acceptance criteria"
                    },
                    "state": {
                        "type": "string",
                        "enum": ["To Do", "In Progress", "Review", "Done"],
                        "description": "Initial state (default 'To Do')"
                    },
                    "priority": {
                        "type": "string",
                        "enum": ["Urgent", "High", "Medium", "Low", "No priority"],
                        "description": "Priority (default 'Medium')"
                    },
                    "labels": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Labels or tags"
                    },
                    "assignee": {
                        "type": "string",
                        "description": "Assignee name or agent handle"
                    },
                    "oddPath": {
                        "type": "string",
                        "description": "Repository-relative ODD spec path (e.g. \"odd/tasks/seth-voice-roadmap.md\")"
                    },
                    "sourceAgent": {
                        "type": "string",
                        "description": "Agent/provider name creating the task (e.g. \"antigravity\", \"opencode\", \"claude-code\", \"codex\")"
                    },
                    "sourceThreadId": {
                        "type": "string",
                        "description": "Originating Kite thread ID/address (\"thread:<id>\") or external conversation/session ID"
                    },
                    "branch": {
                        "type": "string",
                        "description": "Associated git branch"
                    },
                    "projectId": {
                        "type": "string",
                        "description": "Project ID (default \"proj-kite\" on create)"
                    }
                },
                "required": ["title"]
            }
        }),
        json!({
            "name": "update_task",
            "description": "Update state, priority, description, title, assignee, or traceability attributes of an existing task.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {
                        "type": "string",
                        "description": "Task ID (e.g. 'KITE-101') or UUID"
                    },
                    "state": {
                        "type": "string",
                        "enum": ["To Do", "In Progress", "Review", "Done"],
                        "description": "New state"
                    },
                    "priority": {
                        "type": "string",
                        "enum": ["Urgent", "High", "Medium", "Low", "No priority"],
                        "description": "New priority"
                    },
                    "title": {
                        "type": "string",
                        "description": "Updated title"
                    },
                    "description": {
                        "type": "string",
                        "description": "Updated description"
                    },
                    "labels": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Updated labels"
                    },
                    "assignee": {
                        "type": "string",
                        "description": "Updated assignee"
                    },
                    "oddPath": {
                        "type": "string",
                        "description": "Repository-relative ODD spec path (e.g. \"odd/tasks/seth-voice-roadmap.md\")"
                    },
                    "sourceAgent": {
                        "type": "string",
                        "description": "Agent/provider name creating the task (e.g. \"antigravity\", \"opencode\", \"claude-code\", \"codex\")"
                    },
                    "sourceThreadId": {
                        "type": "string",
                        "description": "Originating Kite thread ID/address (\"thread:<id>\") or external conversation/session ID"
                    },
                    "branch": {
                        "type": "string",
                        "description": "Associated git branch"
                    },
                    "projectId": {
                        "type": "string",
                        "description": "Project ID (default \"proj-kite\" on create)"
                    }
                },
                "required": ["id"]
            }
        }),
        json!({
            "name": "add_task_comment",
            "description": "Add a comment, progress note, or execution update to a task.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {
                        "type": "string",
                        "description": "Task ID (e.g. 'KITE-101') or UUID"
                    },
                    "body": {
                        "type": "string",
                        "description": "Markdown comment text"
                    },
                    "author": {
                        "type": "string",
                        "description": "Name of the agent or user adding the comment"
                    }
                },
                "required": ["id", "body"]
            }
        }),
    ]
}

pub fn handle_mcp_tool_call_in(base_dir: &Path, name: &str, args: &Value, read_only: bool) -> Value {
    if read_only && matches!(name, "create_task" | "update_task" | "add_task_comment") {
        return json!({
            "isError": true,
            "content": [
                {
                    "type": "text",
                    "text": "Permission denied: Kite Tasks MCP connection is configured as read-only."
                }
            ]
        });
    }

    let _lock = doc_lock().lock().unwrap();
    let mut doc = load_ticket_document_locked_in(base_dir);
    let now = now_iso();

    match name {
        "list_tasks" => {
            let filter_state = args.get("state").and_then(|v| v.as_str());
            let filter_priority = args.get("priority").and_then(|v| v.as_str());
            let filter_label = args.get("label").and_then(|v| v.as_str());
            let include_archived = args.get("includeArchived").and_then(|v| v.as_bool()).unwrap_or(false);

            let matching: Vec<&TicketIssue> = doc
                .issues
                .iter()
                .filter(|i| {
                    if !include_archived && i.archived_at.is_some() {
                        return false;
                    }
                    if let Some(state) = filter_state {
                        if !i.state.eq_ignore_ascii_case(state) {
                            return false;
                        }
                    }
                    if let Some(priority) = filter_priority {
                        let prio_str = i.priority.as_str().unwrap_or("");
                        if !prio_str.eq_ignore_ascii_case(priority) {
                            return false;
                        }
                    }
                    if let Some(label) = filter_label {
                        if !i.labels.iter().any(|l| l.eq_ignore_ascii_case(label)) {
                            return false;
                        }
                    }
                    true
                })
                .collect();

            if matching.is_empty() {
                return json!({
                    "content": [
                        {
                            "type": "text",
                            "text": "No tasks found matching the criteria."
                        }
                    ]
                });
            }

            let mut out = format!("### Kite Tasks ({} found)\n\n", matching.len());
            for issue in matching {
                let prio = match &issue.priority {
                    Value::String(s) => s.clone(),
                    Value::Number(n) => format!("P{}", n),
                    _ => "Normal".into(),
                };
                let assignee = issue.assignee.as_deref().unwrap_or("Unassigned");
                let labels = if issue.labels.is_empty() {
                    String::new()
                } else {
                    format!(" [{}]", issue.labels.join(", "))
                };

                let mut meta_parts: Vec<String> = Vec::new();
                if let Some(ref odd_path) = issue.odd_path {
                    meta_parts.push(format!("oddPath: {}", odd_path));
                }
                if let Some(ref source_agent) = issue.source_agent {
                    meta_parts.push(format!("sourceAgent: {}", source_agent));
                }
                if let Some(ref source_thread_id) = issue.source_thread_id {
                    meta_parts.push(format!("sourceThreadId: {}", source_thread_id));
                }
                let meta_line = if meta_parts.is_empty() {
                    String::new()
                } else {
                    format!("  {}\n", meta_parts.join(" | "))
                };

                out.push_str(&format!(
                    "- **{}** | **{}** | Priority: {} | Assignee: {}{}\n  {}\n{}",
                    issue.id, issue.state, prio, assignee, labels, issue.title, meta_line
                ));
            }

            json!({
                "content": [
                    {
                        "type": "text",
                        "text": out
                    }
                ]
            })
        }
        "get_task" => {
            let id = args.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let issue = doc.issues.iter().find(|i| i.id.eq_ignore_ascii_case(id) || i.uuid.eq_ignore_ascii_case(id));

            if let Some(issue) = issue {
                let comments: Vec<&TicketComment> = doc.comments.iter().filter(|c| c.issue_id == issue.id).collect();
                let mut out = format!("# Task {}: {}\n\n", issue.id, issue.title);
                out.push_str(&format!("- **Status:** {}\n", issue.state));
                out.push_str(&format!("- **Priority:** {}\n", issue.priority));
                out.push_str(&format!("- **Assignee:** {}\n", issue.assignee.as_deref().unwrap_or("Unassigned")));
                if let Some(ref project_id) = issue.project_id {
                    out.push_str(&format!("- **Project:** {}\n", project_id));
                }
                if !issue.labels.is_empty() {
                    out.push_str(&format!("- **Labels:** {}\n", issue.labels.join(", ")));
                }
                if let Some(ref branch) = issue.branch {
                    out.push_str(&format!("- **Branch:** {}\n", branch));
                }
                if let Some(ref odd_path) = issue.odd_path {
                    out.push_str(&format!("- **oddPath:** {}\n", odd_path));
                }
                if let Some(ref source_agent) = issue.source_agent {
                    out.push_str(&format!("- **sourceAgent:** {}\n", source_agent));
                }
                if let Some(ref source_thread_id) = issue.source_thread_id {
                    out.push_str(&format!("- **sourceThreadId:** {}\n", source_thread_id));
                }
                out.push_str(&format!("- **Created:** {}\n", issue.created_at));
                out.push_str(&format!("- **Updated:** {}\n\n", issue.updated_at));

                out.push_str("## Description\n\n");
                out.push_str(if issue.description.is_empty() {
                    "_No description provided._\n"
                } else {
                    &issue.description
                });
                out.push_str("\n\n");

                if !comments.is_empty() {
                    out.push_str(&format!("## Comments ({})\n\n", comments.len()));
                    for c in comments {
                        out.push_str(&format!("> **{}** ({})\n> {}\n\n", c.author, c.created_at, c.body));
                    }
                }

                json!({
                    "content": [
                        {
                            "type": "text",
                            "text": out
                        }
                    ]
                })
            } else {
                json!({
                    "isError": true,
                    "content": [
                        {
                            "type": "text",
                            "text": format!("Task '{}' not found in Kite Tasks.", id)
                        }
                    ]
                })
            }
        }
        "create_task" => {
            let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
            if title.is_empty() {
                return json!({
                    "isError": true,
                    "content": [
                        {
                            "type": "text",
                            "text": "Task title cannot be empty."
                        }
                    ]
                });
            }

            let new_id = next_issue_id(&doc.issues);
            let desc = args.get("description").and_then(|v| v.as_str()).unwrap_or("").trim();
            let state = args.get("state").and_then(|v| v.as_str()).unwrap_or("To Do");
            let priority = args.get("priority").cloned().unwrap_or(json!("Medium"));
            let assignee = args.get("assignee").and_then(|v| v.as_str()).map(|s| s.to_string());
            let labels: Vec<String> = args
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|l| l.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            let odd_path = match optional_trimmed_arg(args, "oddPath") {
                Some(raw) => match normalize_odd_path(&raw) {
                    Ok(v) => v,
                    Err(err) => {
                        return json!({
                            "isError": true,
                            "content": [
                                {
                                    "type": "text",
                                    "text": err
                                }
                            ]
                        });
                    }
                },
                None => None,
            };
            let source_agent = optional_trimmed_arg(args, "sourceAgent");
            let source_thread_id = resolve_source_thread_id(optional_trimmed_arg(args, "sourceThreadId"));
            let branch = optional_trimmed_arg(args, "branch");
            let project_id = optional_trimmed_arg(args, "projectId").or_else(|| Some("proj-kite".into()));
            let actor = source_agent.clone().unwrap_or_else(|| "Agent".into());

            let new_issue = TicketIssue {
                id: new_id.clone(),
                uuid: Uuid::new_v4().to_string(),
                revision: 1,
                title: title.to_string(),
                description: desc.to_string(),
                state: state.to_string(),
                priority,
                assignee,
                delegate: None,
                project_id,
                parent_id: None,
                duplicate_of: None,
                labels,
                blocks: vec![],
                related_to: vec![],
                branch,
                due_date: None,
                odd_path,
                source_agent,
                source_thread_id,
                created_at: now.clone(),
                updated_at: now.clone(),
                archived_at: None,
            };

            doc.issues.push(new_issue);
            doc.revision += 1;

            doc.history.push(TicketHistoryEvent {
                id: Uuid::new_v4().to_string(),
                issue_id: Some(new_id.clone()),
                actor,
                action: "created".into(),
                created_at: now,
                changes: json!({ "state": state }),
            });

            let _ = save_ticket_document_locked_in(base_dir, &doc);

            json!({
                "content": [
                    {
                        "type": "text",
                        "text": format!("Task {} ('{}') successfully created in state '{}'.", new_id, title, state)
                    }
                ]
            })
        }
        "update_task" => {
            let id = args.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let existing_idx = doc.issues.iter().position(|i| i.id.eq_ignore_ascii_case(id) || i.uuid.eq_ignore_ascii_case(id));

            if let Some(idx) = existing_idx {
                let normalized_odd_update = if args.get("oddPath").is_some() {
                    match optional_trimmed_arg(args, "oddPath") {
                        Some(raw) => match normalize_odd_path(&raw) {
                            Ok(v) => Some(v),
                            Err(err) => {
                                return json!({
                                    "isError": true,
                                    "content": [
                                        {
                                            "type": "text",
                                            "text": err
                                        }
                                    ]
                                });
                            }
                        },
                        None => Some(None),
                    }
                } else {
                    None
                };

                let issue = &mut doc.issues[idx];
                let mut changes = serde_json::Map::new();

                if let Some(title) = args.get("title").and_then(|v| v.as_str()) {
                    changes.insert("title".into(), json!(title));
                    issue.title = title.to_string();
                }
                if let Some(desc) = args.get("description").and_then(|v| v.as_str()) {
                    changes.insert("description".into(), json!(desc));
                    issue.description = desc.to_string();
                }
                if let Some(state) = args.get("state").and_then(|v| v.as_str()) {
                    changes.insert("state".into(), json!(state));
                    issue.state = state.to_string();
                }
                if let Some(priority) = args.get("priority") {
                    changes.insert("priority".into(), priority.clone());
                    issue.priority = priority.clone();
                }
                if let Some(assignee) = args.get("assignee").and_then(|v| v.as_str()) {
                    issue.assignee = Some(assignee.to_string());
                    changes.insert("assignee".into(), json!(assignee));
                }
                if let Some(labels) = args.get("labels").and_then(|v| v.as_array()) {
                    issue.labels = labels.iter().filter_map(|l| l.as_str().map(|s| s.to_string())).collect();
                    changes.insert("labels".into(), json!(issue.labels));
                }
                if let Some(odd_path) = normalized_odd_update {
                    issue.odd_path = odd_path.clone();
                    changes.insert("oddPath".into(), json!(odd_path));
                }
                if args.get("sourceAgent").is_some() {
                    let source_agent = optional_trimmed_arg(args, "sourceAgent");
                    issue.source_agent = source_agent.clone();
                    changes.insert("sourceAgent".into(), json!(source_agent));
                }
                if args.get("sourceThreadId").is_some() {
                    let source_thread_id = optional_trimmed_arg(args, "sourceThreadId");
                    issue.source_thread_id = source_thread_id.clone();
                    changes.insert("sourceThreadId".into(), json!(source_thread_id));
                }
                if args.get("branch").is_some() {
                    let branch = optional_trimmed_arg(args, "branch");
                    issue.branch = branch.clone();
                    changes.insert("branch".into(), json!(branch));
                }
                if args.get("projectId").is_some() {
                    let project_id = optional_trimmed_arg(args, "projectId");
                    issue.project_id = project_id.clone();
                    changes.insert("projectId".into(), json!(project_id));
                }

                issue.updated_at = now.clone();
                issue.revision += 1;
                doc.revision += 1;

                let issue_id = issue.id.clone();
                let issue_state = issue.state.clone();

                doc.history.push(TicketHistoryEvent {
                    id: Uuid::new_v4().to_string(),
                    issue_id: Some(issue_id.clone()),
                    actor: "Agent".into(),
                    action: "updated".into(),
                    created_at: now,
                    changes: Value::Object(changes),
                });

                let _ = save_ticket_document_locked_in(base_dir, &doc);

                json!({
                    "content": [
                        {
                            "type": "text",
                            "text": format!("Task {} successfully updated (state: '{}').", issue_id, issue_state)
                        }
                    ]
                })
            } else {
                json!({
                    "isError": true,
                    "content": [
                        {
                            "type": "text",
                            "text": format!("Task '{}' not found.", id)
                        }
                    ]
                })
            }
        }
        "add_task_comment" => {
            let id = args.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let body = args.get("body").and_then(|v| v.as_str()).unwrap_or("").trim();
            let author = args.get("author").and_then(|v| v.as_str()).unwrap_or("Agent");

            if id.is_empty() || body.is_empty() {
                return json!({
                    "isError": true,
                    "content": [
                        {
                            "type": "text",
                            "text": "Task ID and comment body are required."
                        }
                    ]
                });
            }

            let issue = doc.issues.iter().find(|i| i.id.eq_ignore_ascii_case(id) || i.uuid.eq_ignore_ascii_case(id));
            if let Some(issue) = issue {
                let issue_id = issue.id.clone();
                doc.comments.push(TicketComment {
                    id: Uuid::new_v4().to_string(),
                    issue_id: issue_id.clone(),
                    parent_id: None,
                    body: body.to_string(),
                    author: author.to_string(),
                    created_at: now.clone(),
                    revision: 1,
                });
                doc.revision += 1;

                doc.history.push(TicketHistoryEvent {
                    id: Uuid::new_v4().to_string(),
                    issue_id: Some(issue_id.clone()),
                    actor: author.to_string(),
                    action: "commented".into(),
                    created_at: now,
                    changes: json!({ "body": body }),
                });

                let _ = save_ticket_document_locked_in(base_dir, &doc);

                json!({
                    "content": [
                        {
                            "type": "text",
                            "text": format!("Comment successfully added to task {}.", issue_id)
                        }
                    ]
                })
            } else {
                json!({
                    "isError": true,
                    "content": [
                        {
                            "type": "text",
                            "text": format!("Task '{}' not found.", id)
                        }
                    ]
                })
            }
        }
        _ => json!({
            "isError": true,
            "content": [
                {
                    "type": "text",
                    "text": format!("Unknown tool '{}'.", name)
                }
            ]
        }),
    }
}

pub fn handle_mcp_tool_call(name: &str, args: &Value, read_only: bool) -> Value {
    handle_mcp_tool_call_in(&default_roaming_app_dir(), name, args, read_only)
}

pub fn run_mcp_server_in(base_dir: &Path, args: &[String]) {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn AttachConsole(dw_process_id: u32) -> i32;
        }
        const ATTACH_PARENT_PROCESS: u32 = 0xFFFFFFFF;
        unsafe {
            let _ = AttachConsole(ATTACH_PARENT_PROCESS);
        }
    }

    let mut read_only = false;
    let mut connection_id: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--read-only" {
            read_only = true;
        } else if args[i] == "--connection-id" && i + 1 < args.len() {
            connection_id = Some(args[i + 1].clone());
            i += 1;
        }
        i += 1;
    }

    if let Some(ref cid) = connection_id {
        let doc = load_ticket_document_in(base_dir);
        if let Some(conn) = doc.connections.iter().find(|c| &c.id == cid) {
            if conn.revoked_at.is_some() {
                eprintln!("Connection {} has been revoked", cid);
                return;
            }
            if conn.read_only {
                read_only = true;
            }
        }
    }

    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    let reader = stdin.lock();

    for line in reader.lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let msg: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(_) => continue,
        };

        let id = msg.get("id").cloned();
        let method = msg.get("method").and_then(|v| v.as_str()).unwrap_or("");

        if id.is_none() {
            if method == "notifications/initialized" {
                // Initialized notification
            }
            continue;
        }

        let req_id = id.unwrap();

        match method {
            "initialize" => {
                let resp = json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": "2024-11-05",
                        "capabilities": {
                            "tools": {}
                        },
                        "serverInfo": {
                            "name": "kite-tasks",
                            "version": "1.0.0"
                        }
                    }
                });
                let _ = writeln!(stdout, "{}", resp);
                let _ = stdout.flush();
            }
            "ping" => {
                let resp = json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {}
                });
                let _ = writeln!(stdout, "{}", resp);
                let _ = stdout.flush();
            }
            "tools/list" => {
                let tools = get_mcp_tools();
                let resp = json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "tools": tools
                    }
                });
                let _ = writeln!(stdout, "{}", resp);
                let _ = stdout.flush();
            }
            "tools/call" => {
                let params = msg.get("params");
                let tool_name = params.and_then(|p| p.get("name")).and_then(|v| v.as_str()).unwrap_or("");
                let tool_args = params.and_then(|p| p.get("arguments")).cloned().unwrap_or(json!({}));

                let result = handle_mcp_tool_call_in(base_dir, tool_name, &tool_args, read_only);
                let resp = json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": result
                });
                let _ = writeln!(stdout, "{}", resp);
                let _ = stdout.flush();
            }
            _ => {
                let resp = json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {
                        "code": -32601,
                        "message": format!("Method not found: {}", method)
                    }
                });
                let _ = writeln!(stdout, "{}", resp);
                let _ = stdout.flush();
            }
        }
    }
}

pub fn run_mcp_server(args: &[String]) {
    run_mcp_server_in(&default_roaming_app_dir(), args);
}

#[cfg(test)]
mod odd_path_tests {
    use super::*;

    #[test]
    fn normalize_odd_path_cleans_slashes_and_rejects_traversal_or_outside_paths() {
        assert_eq!(normalize_odd_path("  ").unwrap(), None);
        assert_eq!(
            normalize_odd_path(r".\odd\tasks\project-memory.md").unwrap().as_deref(),
            Some("odd/tasks/project-memory.md")
        );
        assert_eq!(
            normalize_odd_path("./odd//tasks/./roadmap.md").unwrap().as_deref(),
            Some("odd/tasks/roadmap.md")
        );
        assert_eq!(
            normalize_odd_path(".kite/tasks/legacy.md").unwrap().as_deref(),
            Some(".kite/tasks/legacy.md")
        );

        for bad in [
            "../secret.md",
            "odd/../../etc/passwd",
            "/etc/passwd",
            "/odd/tasks/abs.md",
            r"C:\Users\secret\odd\tasks\x.md",
            "src/lib.rs",
        ] {
            assert!(
                normalize_odd_path(bad).is_err(),
                "expected oddPath '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn mcp_create_and_update_normalize_and_validate_odd_path() {
        let dir = std::env::temp_dir().join(format!(
            "kite-tickets-oddpath-{}",
            Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let created = handle_mcp_tool_call_in(
            &dir,
            "create_task",
            &json!({
                "title": "Normalized oddPath test",
                "oddPath": r".\odd\tasks\clean-spec.md"
            }),
            false,
        );
        assert!(created.get("isError").is_none());
        let doc = load_ticket_document_in(&dir);
        assert_eq!(doc.issues[0].odd_path.as_deref(), Some("odd/tasks/clean-spec.md"));
        let issue_id = doc.issues[0].id.clone();

        let bad_create = handle_mcp_tool_call_in(
            &dir,
            "create_task",
            &json!({
                "title": "Bad traversal",
                "oddPath": "odd/../../secret.md"
            }),
            false,
        );
        assert_eq!(bad_create["isError"], json!(true));

        let bad_update = handle_mcp_tool_call_in(
            &dir,
            "update_task",
            &json!({
                "id": issue_id,
                "oddPath": "/etc/passwd"
            }),
            false,
        );
        assert_eq!(bad_update["isError"], json!(true));
        let doc_after_bad = load_ticket_document_in(&dir);
        assert_eq!(
            doc_after_bad.issues[0].odd_path.as_deref(),
            Some("odd/tasks/clean-spec.md")
        );

        let good_update = handle_mcp_tool_call_in(
            &dir,
            "update_task",
            &json!({
                "id": issue_id,
                "oddPath": "./odd/ROADMAP.md"
            }),
            false,
        );
        assert!(good_update.get("isError").is_none());
        let doc_after_good = load_ticket_document_in(&dir);
        assert_eq!(
            doc_after_good.issues[0].odd_path.as_deref(),
            Some("odd/ROADMAP.md")
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
