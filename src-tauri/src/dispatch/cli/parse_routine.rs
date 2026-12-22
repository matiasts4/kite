use super::parse_cmd::{agent_bad_args, clean_opt_string, need_agent_flag};
use super::{parse_run, AgentCommand};
use crate::dispatch::types::DispatchError;

pub(super) fn parse_routine_action<'a>(
    action: &str,
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<AgentCommand, (DispatchError, String)> {
    match action {
        "list" => parse_routine_list(items),
        "create" => parse_routine_create(items),
        "toggle" => parse_routine_toggle(items),
        "run" => parse_routine_run(items),
        other => Err(agent_bad_args(format!(
            "Unknown action `{other}` for `agent routine`. Expected: list, create, toggle, run."
        ))),
    }
}

fn parse_routine_list<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<AgentCommand, (DispatchError, String)> {
    let mut agent_id = None;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--agent-id" | "--agent" => {
                agent_id = Some(need_agent_flag(items, flag, inline_val)?);
            }
            other => {
                return Err(agent_bad_args(format!(
                    "Unknown argument `{other}` for `agent routine list`."
                )));
            }
        }
    }
    Ok(AgentCommand::RoutineList { agent_id })
}

fn parse_routine_create<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<AgentCommand, (DispatchError, String)> {
    let mut agent_id = None;
    let mut name = None;
    let mut prompt = None;
    let mut cadence_seconds = 3600u64;
    let mut workspace_id = None;
    let mut node_id = None;
    let mut once = false;
    let mut deadline_unix_ms = None;
    let mut linked_item_id = None;
    let mut cron_expr = None;
    let mut event_kind = None;
    let mut precheck_command = None;
    let mut precheck_expect = None;
    let mut routine_mode = None;

    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--agent-id" | "--agent" => {
                agent_id = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--name" => name = Some(need_agent_flag(items, flag, inline_val)?),
            "--prompt" => prompt = Some(need_agent_flag(items, flag, inline_val)?),
            "--every" | "--cadence-seconds" | "--seconds" => {
                let raw = need_agent_flag(items, flag, inline_val)?;
                cadence_seconds = raw
                    .parse()
                    .map_err(|_| agent_bad_args("Invalid cadence seconds."))?;
            }
            "--workspace-id" | "--workspace" => {
                workspace_id = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--node-id" | "--node" => {
                node_id = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--once" if inline_val.is_none() => once = true,
            "--by" | "--deadline-unix-ms" => {
                let raw = need_agent_flag(items, flag, inline_val)?;
                deadline_unix_ms = Some(
                    raw.parse()
                        .map_err(|_| agent_bad_args("Invalid deadline unix ms."))?,
                );
            }
            "--linked-item-id" => {
                linked_item_id = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--cron" | "--cron-expr" => {
                cron_expr = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--event-kind" => {
                event_kind = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--precheck" | "--precheck-command" => {
                precheck_command = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--precheck-expect" => {
                precheck_expect = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--mode" | "--routine-mode" => {
                routine_mode = Some(need_agent_flag(items, flag, inline_val)?);
            }
            other => {
                return Err(agent_bad_args(format!(
                    "Unknown argument `{other}` for `agent routine create`."
                )));
            }
        }
    }

    let name = name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| agent_bad_args("`agent routine create` requires `--name`."))?;
    let prompt = prompt
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| agent_bad_args("`agent routine create` requires `--prompt`."))?;

    Ok(AgentCommand::RoutineCreate {
        agent_id,
        name,
        prompt,
        cadence_seconds,
        workspace_id,
        node_id: clean_opt_string(node_id),
        once,
        deadline_unix_ms,
        linked_item_id: clean_opt_string(linked_item_id),
        cron_expr: clean_opt_string(cron_expr),
        event_kind: clean_opt_string(event_kind),
        precheck_command: clean_opt_string(precheck_command),
        precheck_expect: clean_opt_string(precheck_expect),
        routine_mode: clean_opt_string(routine_mode),
    })
}

fn parse_routine_toggle<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<AgentCommand, (DispatchError, String)> {
    let mut agent_id = None;
    let mut routine_id = None;
    let mut enabled = None;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--agent-id" | "--agent" => {
                agent_id = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--routine-id" | "--id" => {
                routine_id = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--enabled" => {
                let raw = need_agent_flag(items, flag, inline_val)?;
                enabled = Some(match raw.trim().to_ascii_lowercase().as_str() {
                    "true" | "1" | "yes" => true,
                    "false" | "0" | "no" => false,
                    _ => return Err(agent_bad_args("Invalid `--enabled` boolean.")),
                });
            }
            "--enable" if inline_val.is_none() => enabled = Some(true),
            "--disable" if inline_val.is_none() => enabled = Some(false),
            _ if next.starts_with('-') => {
                return Err(agent_bad_args(format!(
                    "Unknown flag `{next}` for `agent routine toggle`."
                )));
            }
            other if routine_id.is_none() => routine_id = Some(other.to_string()),
            other => {
                return Err(agent_bad_args(format!(
                    "Unexpected argument `{other}` for `agent routine toggle`."
                )));
            }
        }
    }
    let routine_id = routine_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| agent_bad_args("`agent routine toggle` requires a routine id."))?;
    let enabled = enabled.ok_or_else(|| {
        agent_bad_args(
            "`agent routine toggle` requires `--enabled <true|false>`, `--enable`, or `--disable`.",
        )
    })?;
    Ok(AgentCommand::RoutineToggle {
        agent_id,
        routine_id,
        enabled,
    })
}

fn parse_routine_run<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<AgentCommand, (DispatchError, String)> {
    let mut agent_id = None;
    let mut routine_id = None;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--agent-id" | "--agent" => {
                agent_id = Some(need_agent_flag(items, flag, inline_val)?);
            }
            "--routine-id" | "--id" => {
                routine_id = Some(need_agent_flag(items, flag, inline_val)?);
            }
            _ if next.starts_with('-') => {
                return Err(agent_bad_args(format!(
                    "Unknown flag `{next}` for `agent routine run`."
                )));
            }
            other if routine_id.is_none() => routine_id = Some(other.to_string()),
            other => {
                return Err(agent_bad_args(format!(
                    "Unexpected argument `{other}` for `agent routine run`."
                )));
            }
        }
    }
    let routine_id = routine_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| agent_bad_args("`agent routine run` requires a routine id."))?;
    Ok(AgentCommand::RoutineRun {
        agent_id,
        routine_id,
    })
}
