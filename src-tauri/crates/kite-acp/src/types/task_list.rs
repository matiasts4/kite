use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::strip_mcp_prefix;

/// Cross-turn plan ID for standard ACP `plan` updates (distinct from named `acp-plan:<id>`).
pub const ACP_STANDARD_PLAN_ID: &str = "acp-plan-default";

/// Prefixes a non-empty named ACP plan identifier so it never collides with standard plans.
pub fn acp_named_plan_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(format!("acp-plan:{trimmed}"))
    }
}

/// One normalized checklist entry produced by an agent task-list update.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskListEntry {
    pub content: String,
    /// Canonical status: `"pending" | "in_progress" | "completed" | "skipped" | "failed"`.
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_form: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
}

/// Incremental task operation (`TaskCreate` / `TaskUpdate`) preserved for thread-level folding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskListOp {
    /// `"create"` or `"update"`.
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    /// Canonical status (`pending | in_progress | completed | skipped | failed | deleted`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_form: Option<String>,
}

/// Canonical structured task-list metadata attached to `ChatItem`, `ToolCallSnapshot`, and `AcpToolCall`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskListMeta {
    #[serde(default)]
    pub tasks: Vec<TaskListEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explanation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub removed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub op: Option<TaskListOp>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TaskToolFormat {
    UpdateSteps,
    TodoWrite,
    UpdatePlan,
    TaskCreate,
    TaskUpdate,
}

fn canonical_tool_slug(raw_name: &str) -> String {
    let (_, clean) = strip_mcp_prefix(raw_name, &Value::Null);
    let trimmed = clean.trim();
    let stripped = trimmed
        .strip_prefix("Run ")
        .or_else(|| trimmed.strip_prefix("run "))
        .or_else(|| trimmed.strip_prefix("Call "))
        .or_else(|| trimmed.strip_prefix("call "))
        .unwrap_or(trimmed);
    stripped
        .trim()
        .to_ascii_lowercase()
        .replace(['-', ' '], "_")
}

fn match_task_tool_format(raw_name: &str) -> Option<TaskToolFormat> {
    match canonical_tool_slug(raw_name).as_str() {
        "update_steps" | "updatesteps" => Some(TaskToolFormat::UpdateSteps),
        "todowrite" | "todo_write" => Some(TaskToolFormat::TodoWrite),
        "update_plan" | "updateplan" => Some(TaskToolFormat::UpdatePlan),
        "taskcreate" | "task_create" => Some(TaskToolFormat::TaskCreate),
        "taskupdate" | "task_update" => Some(TaskToolFormat::TaskUpdate),
        _ => None,
    }
}

/// Returns `true` when `raw_name` is a recognized provider task/checklist tool.
pub fn is_task_list_tool_name(raw_name: &str) -> bool {
    match_task_tool_format(raw_name).is_some()
}

fn non_empty_str(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn scalar_id(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn normalize_status(raw: Option<&str>, allow_extended: bool, allow_deleted: bool) -> String {
    let normalized = raw
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase()
        .replace('-', "_");
    match normalized.as_str() {
        "in_progress" | "inprogress" | "running" | "active" => "in_progress".to_string(),
        "completed" | "complete" | "done" | "finished" => "completed".to_string(),
        "skipped" | "cancelled" | "canceled" if allow_extended => "skipped".to_string(),
        "failed" | "error" if allow_extended => "failed".to_string(),
        "deleted" | "removed" if allow_deleted => "deleted".to_string(),
        _ => "pending".to_string(),
    }
}

fn parse_maybe_json_value(raw: &Value) -> Value {
    if let Some(s) = raw.as_str() {
        serde_json::from_str::<Value>(s).unwrap_or_else(|_| raw.clone())
    } else {
        raw.clone()
    }
}

fn parse_entries_array(
    arr: &[Value],
    label_keys: &[&str],
    allow_active_form: bool,
    allow_extended_status: bool,
) -> Option<Vec<TaskListEntry>> {
    let mut tasks = Vec::with_capacity(arr.len());
    for entry in arr {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let content = label_keys
            .iter()
            .find_map(|k| non_empty_str(obj.get(*k)));
        let Some(content) = content else {
            continue;
        };
        let status = normalize_status(
            obj.get("status").and_then(Value::as_str),
            allow_extended_status,
            false,
        );
        let active_form = if allow_active_form {
            non_empty_str(obj.get("activeForm").or_else(|| obj.get("active_form")))
        } else {
            None
        };
        let task_id = scalar_id(obj.get("id").or_else(|| obj.get("taskId")));
        tasks.push(TaskListEntry {
            content,
            status,
            active_form,
            task_id,
        });
    }
    if !arr.is_empty() && tasks.is_empty() {
        return None;
    }
    Some(tasks)
}

fn extract_created_task_id_from_output(output: Option<&str>) -> Option<String> {
    let text = output?.trim();
    if text.is_empty() {
        return None;
    }
    if let Ok(parsed) = serde_json::from_str::<Value>(text) {
        if let Some(id) = scalar_id(
            parsed
                .get("id")
                .or_else(|| parsed.get("taskId"))
                .or_else(|| parsed.pointer("/task/id")),
        ) {
            return Some(id);
        }
    }
    // Match `Task #3` or `task 3` receipts.
    for marker in ["Task #", "task #", "Task ", "task "] {
        if let Some(pos) = text.find(marker) {
            let digits: String = text[pos + marker.len()..]
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            if !digits.is_empty() && digits.chars().any(|c| c.is_ascii_digit()) {
                return Some(digits);
            }
        }
    }
    None
}

/// Extracts structured [`TaskListMeta`] from a recognized task-list tool call.
pub fn extract_task_list_meta(
    raw_name: &str,
    params: &Value,
    output: Option<&str>,
) -> Option<TaskListMeta> {
    let format = match_task_tool_format(raw_name)?;
    let normalized_params = parse_maybe_json_value(params);
    let obj = normalized_params.as_object();

    match format {
        TaskToolFormat::UpdateSteps => {
            let raw_steps = obj?.get("steps")?;
            let steps_val = parse_maybe_json_value(raw_steps);
            let arr = steps_val.as_array()?;
            let tasks = parse_entries_array(arr, &["title", "content", "step"], false, true)?;
            let plan_id = non_empty_str(obj?.get("planId").or_else(|| obj?.get("plan_id")));
            let explanation = non_empty_str(obj?.get("explanation"));
            Some(TaskListMeta {
                tasks,
                explanation,
                plan_id,
                removed: false,
                source_tool: Some("update_steps".to_string()),
                op: None,
            })
        }
        TaskToolFormat::TodoWrite => {
            let raw_todos = obj?.get("todos")?;
            let todos_val = parse_maybe_json_value(raw_todos);
            let arr = todos_val.as_array()?;
            let tasks = parse_entries_array(arr, &["content", "title", "step"], true, true)?;
            Some(TaskListMeta {
                tasks,
                explanation: None,
                plan_id: None,
                removed: false,
                source_tool: Some("todowrite".to_string()),
                op: None,
            })
        }
        TaskToolFormat::UpdatePlan => {
            let raw_plan = obj?.get("plan")?;
            let plan_val = parse_maybe_json_value(raw_plan);
            let arr = plan_val.as_array()?;
            let tasks = parse_entries_array(arr, &["step", "title", "content"], false, true)?;
            let explanation = non_empty_str(obj?.get("explanation"));
            Some(TaskListMeta {
                tasks,
                explanation,
                plan_id: None,
                removed: false,
                source_tool: Some("update_plan".to_string()),
                op: None,
            })
        }
        TaskToolFormat::TaskCreate => {
            let content = obj.and_then(|o| {
                non_empty_str(
                    o.get("subject")
                        .or_else(|| o.get("title"))
                        .or_else(|| o.get("content")),
                )
            });
            let active_form =
                obj.and_then(|o| non_empty_str(o.get("activeForm").or_else(|| o.get("active_form"))));
            let task_id = obj
                .and_then(|o| scalar_id(o.get("taskId").or_else(|| o.get("id"))))
                .or_else(|| extract_created_task_id_from_output(output));
            if content.is_none() && task_id.is_none() {
                return None;
            }
            Some(TaskListMeta {
                tasks: Vec::new(),
                explanation: None,
                plan_id: None,
                removed: false,
                source_tool: Some("task_create".to_string()),
                op: Some(TaskListOp {
                    kind: "create".to_string(),
                    task_id,
                    content,
                    status: Some("pending".to_string()),
                    active_form,
                }),
            })
        }
        TaskToolFormat::TaskUpdate => {
            let o = obj?;
            let task_id = scalar_id(o.get("taskId").or_else(|| o.get("id")))?;
            let content = non_empty_str(
                o.get("subject")
                    .or_else(|| o.get("title"))
                    .or_else(|| o.get("content")),
            );
            let active_form =
                non_empty_str(o.get("activeForm").or_else(|| o.get("active_form")));
            let status = o
                .get("status")
                .and_then(Value::as_str)
                .map(|raw| normalize_status(Some(raw), true, true));
            Some(TaskListMeta {
                tasks: Vec::new(),
                explanation: None,
                plan_id: None,
                removed: false,
                source_tool: Some("task_update".to_string()),
                op: Some(TaskListOp {
                    kind: "update".to_string(),
                    task_id: Some(task_id),
                    content,
                    status,
                    active_form,
                }),
            })
        }
    }
}

/// Extracts structured [`TaskListMeta`] from an ACP `plan` / `plan_update` / `plan_removed`
/// or `turn/plan/updated` notification frame.
pub fn extract_task_list_from_plan_frame(kind: &str, update: &Value) -> Option<TaskListMeta> {
    match kind {
        "plan_removed" => {
            let plan_id = update
                .get("planId")
                .or_else(|| update.get("plan_id"))
                .and_then(Value::as_str)
                .and_then(acp_named_plan_id)?;
            Some(TaskListMeta {
                tasks: Vec::new(),
                explanation: None,
                plan_id: Some(plan_id),
                removed: true,
                source_tool: Some("acp_plan_removed".to_string()),
                op: None,
            })
        }
        "plan" => {
            let arr = update.get("entries").and_then(Value::as_array)?;
            let tasks = parse_entries_array(arr, &["content", "title", "step"], false, true)?;
            let removed = tasks.is_empty();
            Some(TaskListMeta {
                tasks,
                explanation: non_empty_str(update.get("explanation")),
                plan_id: Some(ACP_STANDARD_PLAN_ID.to_string()),
                removed,
                source_tool: Some("acp_plan".to_string()),
                op: None,
            })
        }
        "plan_update" => {
            if let Some(plan_obj) = update.get("plan").and_then(Value::as_object) {
                let plan_id = plan_obj
                    .get("planId")
                    .or_else(|| plan_obj.get("plan_id"))
                    .and_then(Value::as_str)
                    .and_then(acp_named_plan_id)?;
                let plan_type = plan_obj
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if matches!(plan_type, "markdown" | "file") {
                    return Some(TaskListMeta {
                        tasks: Vec::new(),
                        explanation: None,
                        plan_id: Some(plan_id),
                        removed: true,
                        source_tool: Some("acp_plan_update".to_string()),
                        op: None,
                    });
                }
                if plan_type == "items" || plan_obj.contains_key("entries") {
                    let arr = plan_obj.get("entries").and_then(Value::as_array)?;
                    let tasks =
                        parse_entries_array(arr, &["content", "title", "step"], false, true)?;
                    let removed = tasks.is_empty();
                    return Some(TaskListMeta {
                        tasks,
                        explanation: non_empty_str(
                            plan_obj
                                .get("explanation")
                                .or_else(|| update.get("explanation")),
                        ),
                        plan_id: Some(plan_id),
                        removed,
                        source_tool: Some("acp_plan_update".to_string()),
                        op: None,
                    });
                }
                return None;
            }
            if let Some(arr) = update.get("entries").and_then(Value::as_array) {
                let tasks = parse_entries_array(arr, &["content", "title", "step"], false, true)?;
                let plan_id = update
                    .get("planId")
                    .or_else(|| update.get("plan_id"))
                    .and_then(Value::as_str)
                    .and_then(acp_named_plan_id)
                    .or_else(|| Some(ACP_STANDARD_PLAN_ID.to_string()));
                let removed = tasks.is_empty();
                return Some(TaskListMeta {
                    tasks,
                    explanation: non_empty_str(update.get("explanation")),
                    plan_id,
                    removed,
                    source_tool: Some("acp_plan_update".to_string()),
                    op: None,
                });
            }
            None
        }
        "turn/plan/updated" => {
            let arr = update.get("plan").and_then(Value::as_array)?;
            let tasks = parse_entries_array(arr, &["step", "title", "content"], false, true)?;
            let explanation = non_empty_str(update.get("explanation"));
            Some(TaskListMeta {
                tasks,
                explanation,
                plan_id: None,
                removed: false,
                source_tool: Some("update_plan".to_string()),
                op: None,
            })
        }
        _ => None,
    }
}

/// Merges a follow-up tool update (for example a `tool_result` receipt) with earlier metadata
/// so the checklist payload captured on `tool_use` is never erased.
pub fn merge_task_list_meta(prev: Option<&TaskListMeta>, next: TaskListMeta) -> TaskListMeta {
    let Some(prev) = prev else {
        return next;
    };
    let tasks = if !next.tasks.is_empty() || next.removed {
        next.tasks
    } else {
        prev.tasks.clone()
    };
    let op = match (&prev.op, next.op) {
        (Some(p), Some(mut n)) => {
            if n.task_id.is_none() {
                n.task_id = p.task_id.clone();
            }
            if n.content.is_none() {
                n.content = p.content.clone();
            }
            if n.status.is_none() {
                n.status = p.status.clone();
            }
            if n.active_form.is_none() {
                n.active_form = p.active_form.clone();
            }
            Some(n)
        }
        (Some(p), None) => Some(p.clone()),
        (None, n) => n,
    };
    TaskListMeta {
        tasks,
        explanation: next.explanation.or_else(|| prev.explanation.clone()),
        plan_id: next.plan_id.or_else(|| prev.plan_id.clone()),
        removed: next.removed,
        source_tool: next.source_tool.or_else(|| prev.source_tool.clone()),
        op,
    }
}

/// Enriches a previously stored `TaskCreate` operation with a task ID returned in `tool_result`.
pub fn enrich_task_list_from_output(prev: &TaskListMeta, output: Option<&str>) -> TaskListMeta {
    let mut updated = prev.clone();
    if let Some(op) = updated.op.as_mut() {
        if op.kind == "create" && op.task_id.is_none() {
            op.task_id = extract_created_task_id_from_output(output);
        }
    }
    updated
}

/// Renders a readable markdown checklist summary for logs and backward-compatible callers.
pub fn format_task_list_markdown(meta: &TaskListMeta) -> String {
    meta.tasks
        .iter()
        .map(|entry| format!("- [{}] {}", entry.status, entry.content))
        .collect::<Vec<_>>()
        .join("\n")
}
