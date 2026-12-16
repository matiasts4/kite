use crate::dispatch::address::is_caller_endpoint;
use crate::dispatch::policy::{ChildrenMode, RunInput, SendInput, Service, WaitInput};
use crate::dispatch::port::Port;
use crate::dispatch::presence::PresenceState;
use crate::dispatch::types::{exit_code, Caller, DispatchError, Family, Receipt, ReceiptStatus};
use super::*;

pub(super) fn parse_address_command<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
    build: impl FnOnce(String) -> Command,
) -> Result<Command, DispatchError> {
    let address = items.next().ok_or(DispatchError::BadArgs)?.to_string();
    if address.starts_with('-') || items.next().is_some() {
        return Err(DispatchError::BadArgs);
    }
    Ok(build(address))
}

pub(super) fn parse_keys<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<Command, DispatchError> {
    let address = items.next().ok_or(DispatchError::BadArgs)?.to_string();
    if address.starts_with('-') {
        return Err(DispatchError::BadArgs);
    }
    let keys: Vec<String> = items.map(|part| part.to_string()).collect();
    if keys.is_empty() {
        return Err(DispatchError::BadArgs);
    }
    Ok(Command::Keys { address, keys })
}

pub(super) fn parse_send<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<Command, DispatchError> {
    let address = items.next().ok_or(DispatchError::BadArgs)?.to_string();
    if address.starts_with('-') {
        return Err(DispatchError::BadArgs);
    }
    let mut body = None;
    let mut file = None;
    let mut force = false;
    let mut only_ready = false;
    let mut allow_queue = true;
    let mut wait = false;
    let mut timeout_ms = None;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--file" => file = Some(need_flag(items, inline_val)?),
            "--force" if inline_val.is_none() => force = true,
            "--wait" if inline_val.is_none() => wait = true,
            "--timeout-ms" | "--timeout" => {
                timeout_ms = Some(
                    need_flag(items, inline_val)?
                        .parse()
                        .map_err(|_| DispatchError::BadArgs)?,
                );
            }
            "--if" => {
                if need_flag(items, inline_val)? != "ready" {
                    return Err(DispatchError::BadArgs);
                }
                only_ready = true;
                allow_queue = false;
            }
            "--queue" if inline_val.is_none() => allow_queue = true,
            "--no-queue" if inline_val.is_none() => allow_queue = false,
            "--" if inline_val.is_none() && body.is_none() => {
                body = items.next().map(|part| part.to_string());
                if items.next().is_some() {
                    return Err(DispatchError::BadArgs);
                }
            }
            _ if next.starts_with('-') => return Err(DispatchError::BadArgs),
            other if body.is_none() => body = Some(other.to_string()),
            _ => return Err(DispatchError::BadArgs),
        }
    }
    if body.is_none() && file.is_none() {
        return Err(DispatchError::BadArgs);
    }
    Ok(Command::Send {
        address,
        body,
        file,
        force,
        only_ready,
        allow_queue,
        wait,
        timeout_ms,
    })
}

pub(super) fn parse_wait<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<Command, DispatchError> {
    let mut address = None;
    let mut until = Vec::new();
    let mut children = None;
    let mut timeout_ms = 30_000;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--until" => {
                let raw = need_flag(items, inline_val)?;
                until = raw
                    .split(',')
                    .map(|part| PresenceState::parse(part.trim()).ok_or(DispatchError::BadArgs))
                    .collect::<Result<Vec<_>, _>>()?;
            }
            "--timeout-ms" | "--timeout" => {
                timeout_ms = need_flag(items, inline_val)?
                    .parse()
                    .map_err(|_| DispatchError::BadArgs)?;
            }
            "--children" => {
                let mode_val = need_flag(items, inline_val)?;
                children = Some(match mode_val.as_str() {
                    "all" => ChildrenMode::All,
                    "any" => ChildrenMode::Any,
                    _ => return Err(DispatchError::BadArgs),
                });
            }
            _ if next.starts_with('-') => return Err(DispatchError::BadArgs),
            other if address.is_none() => address = Some(other.to_string()),
            _ => return Err(DispatchError::BadArgs),
        }
    }
    Ok(Command::Wait {
        address,
        until,
        children,
        timeout_ms,
    })
}

pub(super) fn parse_read<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<Command, DispatchError> {
    let address = items.next().ok_or(DispatchError::BadArgs)?.to_string();
    if address.starts_with('-') {
        return Err(DispatchError::BadArgs);
    }
    let mut lines = 80;
    let mut last_assistant = false;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--lines" => {
                lines = need_flag(items, inline_val)?
                    .parse()
                    .map_err(|_| DispatchError::BadArgs)?;
            }
            "--last" if inline_val.is_none() => last_assistant = true,
            _ => return Err(DispatchError::BadArgs),
        }
    }
    Ok(Command::Read {
        address,
        lines,
        last_assistant,
    })
}

pub(super) fn parse_report<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<Command, DispatchError> {
    let mut to = None;
    let mut from = None;
    let mut body = None;
    let mut file = None;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--to" => to = Some(need_flag(items, inline_val)?),
            "--from" => from = Some(need_flag(items, inline_val)?),
            "--body" => body = Some(need_flag(items, inline_val)?),
            "--file" => file = Some(need_flag(items, inline_val)?),
            _ => return Err(DispatchError::BadArgs),
        }
    }
    if body.is_none() && file.is_none() {
        return Err(DispatchError::BadArgs);
    }
    Ok(Command::Report { to, from, body, file })
}

pub(super) fn parse_bool_flag(raw: &str) -> Result<bool, DispatchError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Ok(true),
        "false" | "0" | "no" => Ok(false),
        _ => Err(DispatchError::BadArgs),
    }
}

pub(super) fn parse_swarm_detailed<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<Command, (DispatchError, String)> {
    let sub = items
        .next()
        .ok_or_else(|| bad_args("Missing `swarm` subcommand (expected title, add, post, read, wait, status, model, kill, channel, view, merge, or analytics)."))?;
    let cmd = match sub {
        "title" => {
            let mut title = None;
            let mut positionals: Vec<String> = Vec::new();
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--title" => {
                        title = Some(parse_run::need_flag_detailed(items, "--title", inline_val)?)
                    }
                    _ if next.starts_with('-') => {
                        return Err(bad_args(format!("Unknown flag `{next}` for `swarm title`.")))
                    }
                    other => positionals.push(other.to_string()),
                }
            }
            let text = title
                .unwrap_or_else(|| positionals.join(" "))
                .trim()
                .to_string();
            if text.is_empty() {
                return Err(bad_args("Missing title text for `swarm title`."));
            }
            SwarmCommand::Title { title: text }
        }
        "add" => {
            let mut name = None;
            let mut provider = None;
            let mut model = None;
            let mut effort = None;
            let mut workspace = None;
            let mut channels: Vec<String> = Vec::new();
            let mut fork = None;
            let mut role = None;
            let mut override_stack = false;
            let mut brief = None;
            let mut count: Option<usize> = None;
            let mut tasks: Vec<String> = Vec::new();
            let mut system_role: Option<String> = None;
            let mut positionals: Vec<String> = Vec::new();
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--name" => {
                        name = Some(parse_run::need_flag_detailed(items, "--name", inline_val)?)
                    }
                    "--provider" => {
                        let raw = parse_run::need_flag_detailed(items, "--provider", inline_val)?;
                        provider = Some(
                            canonical_thread_provider(&raw)
                                .ok_or_else(|| bad_args(unknown_provider_message(&raw)))?
                                .to_string(),
                        );
                    }
                    "--model" => {
                        model = Some(parse_run::need_flag_detailed(items, "--model", inline_val)?)
                    }
                    "--effort" => {
                        let raw = parse_run::need_flag_detailed(items, "--effort", inline_val)?;
                        effort = Some(normalize_effort(&raw).ok_or_else(|| {
                            bad_args(format!(
                                "Invalid `--effort` value `{raw}`. Allowed: minimal, low, medium, high, xhigh, max, ultra."
                            ))
                        })?);
                    }
                    "--workspace" => {
                        let raw = parse_run::need_flag_detailed(items, "--workspace", inline_val)?;
                        workspace = Some(normalize_workspace_mode(&raw).ok_or_else(|| {
                            bad_args(format!(
                                "Invalid `--workspace` mode `{raw}`. Allowed: inherit, share, branch."
                            ))
                        })?);
                    }
                    "--channels" | "--channel" => {
                        let csv = parse_run::need_flag_detailed(items, flag, inline_val)?;
                        for part in csv.split(',') {
                            let ch = part.trim().trim_start_matches('#').to_ascii_lowercase();
                            if !ch.is_empty() && !channels.contains(&ch) {
                                channels.push(ch);
                            }
                        }
                    }
                    "--fork" => {
                        fork = Some(parse_run::need_flag_detailed(items, "--fork", inline_val)?)
                    }
                    "--role" => {
                        role = Some(parse_run::need_flag_detailed(items, "--role", inline_val)?)
                    }
                    "--system-role" => {
                        let raw = parse_run::need_flag_detailed(items, "--system-role", inline_val)?;
                        let norm = raw.trim().to_ascii_lowercase();
                        if !matches!(norm.as_str(), "worker" | "narrator" | "monitor") {
                            return Err(bad_args(format!(
                                "Invalid `--system-role` value `{raw}`. Allowed: worker, narrator, monitor."
                            )));
                        }
                        system_role = Some(norm);
                    }
                    "--count" | "--n" | "-n" => {
                        let raw = parse_run::need_flag_detailed(items, flag, inline_val)?;
                        let parsed: usize = raw.parse().map_err(|_| {
                            bad_args(format!(
                                "Invalid `{flag}` integer `{raw}` (expected 1..=16)."
                            ))
                        })?;
                        if !(1..=16).contains(&parsed) {
                            return Err(bad_args(format!(
                                "Invalid `{flag}` value `{parsed}` (expected 1..=16)."
                            )));
                        }
                        count = Some(parsed);
                    }
                    "--task" => {
                        let raw = parse_run::need_flag_detailed(items, "--task", inline_val)?;
                        if raw.trim().is_empty() {
                            return Err(bad_args("`--task` value cannot be empty."));
                        }
                        tasks.push(raw);
                    }
                    "--tasks" => {
                        let raw = parse_run::need_flag_detailed(items, "--tasks", inline_val)?;
                        let trimmed = raw.trim();
                        let parsed_items: Vec<String> = if trimmed.starts_with('[') {
                            serde_json::from_str::<Vec<String>>(trimmed).map_err(|_| {
                                bad_args("`--tasks` JSON array must be an array of strings.")
                            })?
                        } else if trimmed.contains('|') {
                            trimmed.split('|').map(|s| s.trim().to_string()).collect()
                        } else {
                            trimmed.split(',').map(|s| s.trim().to_string()).collect()
                        };
                        let non_empty: Vec<String> = parsed_items
                            .into_iter()
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .collect();
                        if non_empty.is_empty() {
                            return Err(bad_args("`--tasks` must contain at least one non-empty slice."));
                        }
                        tasks.extend(non_empty);
                    }
                    "--override-stack" if inline_val.is_none() => override_stack = true,
                    "--brief" => {
                        brief = Some(parse_run::need_flag_detailed(items, "--brief", inline_val)?)
                    }
                    "--" if inline_val.is_none() => {
                        positionals.extend(items.by_ref().map(|p| p.to_string()))
                    }
                    _ if next.starts_with('-') => {
                        return Err(bad_args(format!("Unknown flag `{next}` for `swarm add`.")))
                    }
                    other => positionals.push(other.to_string()),
                }
            }
            let name = name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| bad_args("`swarm add` requires `--name <worker>`."))?;
            let brief_text = brief
                .unwrap_or_else(|| positionals.join(" "))
                .trim()
                .to_string();
            if brief_text.is_empty() && tasks.is_empty() {
                return Err(bad_args("`swarm add` requires `--brief \"<assignment>\"`."));
            }
            SwarmCommand::Add {
                name,
                provider,
                model,
                effort,
                workspace,
                channels,
                fork,
                role,
                override_stack,
                brief: brief_text,
                count,
                tasks,
                system_role,
            }
        }
        "model" => {
            let mut name = None;
            let mut provider = None;
            let mut model = None;
            let mut effort = None;
            let mut override_stack = false;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--name" => {
                        name = Some(parse_run::need_flag_detailed(items, "--name", inline_val)?)
                    }
                    "--provider" => {
                        let raw = parse_run::need_flag_detailed(items, "--provider", inline_val)?;
                        provider = Some(
                            canonical_thread_provider(&raw)
                                .ok_or_else(|| bad_args(unknown_provider_message(&raw)))?
                                .to_string(),
                        );
                    }
                    "--model" => {
                        model = Some(parse_run::need_flag_detailed(items, "--model", inline_val)?)
                    }
                    "--effort" => {
                        let raw = parse_run::need_flag_detailed(items, "--effort", inline_val)?;
                        effort = Some(normalize_effort(&raw).ok_or_else(|| {
                            bad_args(format!(
                                "Invalid `--effort` value `{raw}`. Allowed: minimal, low, medium, high, xhigh, max, ultra."
                            ))
                        })?);
                    }
                    "--override-stack" if inline_val.is_none() => override_stack = true,
                    _ => {
                        return Err(bad_args(format!(
                            "Unknown flag `{next}` for `swarm model`."
                        )))
                    }
                }
            }
            SwarmCommand::Model {
                name: name
                    .map(|s| s.trim().trim_start_matches('@').to_string())
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| bad_args("`swarm model` requires `--name <worker>`."))?,
                provider,
                model: model
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| bad_args("`swarm model` requires `--model <model_id>`."))?,
                effort,
                override_stack,
            }
        }
        other => {
            return parse_swarm_rest(other, items)
                .map_err(|e| (e, format!("Invalid arguments for `swarm {other}`.")));
        }
    };
    Ok(Command::Swarm(cmd))
}

pub(super) fn parse_swarm_rest<'a>(
    sub: &str,
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<Command, DispatchError> {
    let cmd = match sub {
        "post" => {
            let mut channel = None;
            let mut text = None;
            let mut positionals: Vec<String> = Vec::new();
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--channel" => {
                        channel = Some(
                            need_flag(items, inline_val)?
                                .trim()
                                .trim_start_matches('#')
                                .to_ascii_lowercase(),
                        )
                    }
                    "--message" | "--body" => text = Some(need_flag(items, inline_val)?),
                    "--" if inline_val.is_none() => {
                        positionals.extend(items.by_ref().map(|p| p.to_string()))
                    }
                    _ if next.starts_with('-') => return Err(DispatchError::BadArgs),
                    other => positionals.push(other.to_string()),
                }
            }
            let body = text
                .unwrap_or_else(|| positionals.join(" "))
                .trim()
                .to_string();
            if body.is_empty() {
                return Err(DispatchError::BadArgs);
            }
            SwarmCommand::Post {
                channel: channel.filter(|c| !c.is_empty()),
                text: body,
            }
        }
        "read" => {
            let mut since = 0u64;
            let mut channel = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--since" => {
                        since = need_flag(items, inline_val)?
                            .parse()
                            .map_err(|_| DispatchError::BadArgs)?;
                    }
                    "--channel" => {
                        channel = Some(
                            need_flag(items, inline_val)?
                                .trim()
                                .trim_start_matches('#')
                                .to_string(),
                        );
                    }
                    _ => return Err(DispatchError::BadArgs),
                }
            }
            SwarmCommand::Read { since, channel }
        }
        "wait" => {
            let mut since = 0u64;
            let mut mentions_only = false;
            let mut timeout_ms = 60_000u64;
            let mut wait_for: Vec<String> = Vec::new();
            let mut until: Option<String> = None;
            let mut channel: Option<String> = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--since" => {
                        since = need_flag(items, inline_val)?
                            .parse()
                            .map_err(|_| DispatchError::BadArgs)?;
                    }
                    "--mentions" | "--mentions-only" => {
                        if let Some(val) = inline_val {
                            mentions_only = parse_bool_flag(val)?;
                        } else if let Some(&peek) = items.peek() {
                            if !peek.starts_with('-') {
                                mentions_only = parse_bool_flag(items.next().unwrap())?;
                            } else {
                                mentions_only = true;
                            }
                        } else {
                            mentions_only = true;
                        }
                    }
                    "--wait-for" => {
                        let csv = need_flag(items, inline_val)?;
                        for part in csv.split(',') {
                            let member = part.trim().trim_start_matches('@').to_string();
                            if !member.is_empty() && !wait_for.contains(&member) {
                                wait_for.push(member);
                            }
                        }
                    }
                    "--until" => {
                        let raw = need_flag(items, inline_val)?.trim().to_ascii_lowercase();
                        if !matches!(raw.as_str(), "any" | "all_settled") {
                            return Err(DispatchError::BadArgs);
                        }
                        until = Some(raw);
                    }
                    "--channel" => {
                        let ch = need_flag(items, inline_val)?
                            .trim()
                            .trim_start_matches('#')
                            .to_ascii_lowercase();
                        if !ch.is_empty() {
                            channel = Some(ch);
                        }
                    }
                    "--timeout-ms" | "--timeout" => {
                        timeout_ms = need_flag(items, inline_val)?
                            .parse()
                            .map_err(|_| DispatchError::BadArgs)?;
                    }
                    _ => return Err(DispatchError::BadArgs),
                }
            }
            SwarmCommand::Wait {
                since,
                mentions_only,
                timeout_ms,
                wait_for,
                until,
                channel,
            }
        }
        "status" => {
            if items.next().is_some() {
                return Err(DispatchError::BadArgs);
            }
            SwarmCommand::Status
        }
        "kill" => {
            let mut name = None;
            let mut positionals: Vec<String> = Vec::new();
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--name" => name = Some(need_flag(items, inline_val)?),
                    _ if next.starts_with('-') => return Err(DispatchError::BadArgs),
                    other => positionals.push(other.to_string()),
                }
            }
            let target = name
                .or_else(|| positionals.into_iter().next())
                .map(|s| s.trim().trim_start_matches('@').to_string())
                .filter(|s| !s.is_empty())
                .ok_or(DispatchError::BadArgs)?;
            SwarmCommand::Kill { name: target }
        }
        "channel" => {
            let sub_action = match items.next() {
                Some("create") => SwarmChannelAction::Create,
                Some("subscribe") => SwarmChannelAction::Subscribe,
                Some("unsubscribe") => SwarmChannelAction::Unsubscribe,
                Some("archive") => SwarmChannelAction::Archive,
                Some("list") => SwarmChannelAction::List,
                _ => return Err(DispatchError::BadArgs),
            };
            let mut channel = None;
            let mut topic = None;
            let mut member = None;
            let mut positionals: Vec<String> = Vec::new();
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--channel" => {
                        channel = Some(
                            need_flag(items, inline_val)?
                                .trim()
                                .trim_start_matches('#')
                                .to_ascii_lowercase(),
                        );
                    }
                    "--topic" => topic = Some(need_flag(items, inline_val)?),
                    "--name" => {
                        member = Some(
                            need_flag(items, inline_val)?
                                .trim()
                                .trim_start_matches('@')
                                .to_string(),
                        )
                    }
                    _ if next.starts_with('-') => return Err(DispatchError::BadArgs),
                    other => positionals.push(other.to_string()),
                }
            }
            if channel.is_none() {
                channel = positionals
                    .into_iter()
                    .next()
                    .map(|s| s.trim().trim_start_matches('#').to_ascii_lowercase())
                    .filter(|s| !s.is_empty());
            }
            SwarmCommand::Channel {
                action: sub_action,
                channel,
                topic,
                member,
            }
        }
        "view" => {
            let mut view_json = None;
            let mut view_html = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--json" | "--view-json" => {
                        view_json = Some(need_flag(items, inline_val)?);
                    }
                    "--html" | "--view-html" => {
                        view_html = Some(need_flag(items, inline_val)?);
                    }
                    _ => return Err(DispatchError::BadArgs),
                }
            }
            if view_json.is_none() && view_html.is_none() {
                return Err(DispatchError::BadArgs);
            }
            SwarmCommand::View {
                view_json,
                view_html,
            }
        }
        "merge" => {
            let mut name = None;
            let mut cleanup = false;
            let mut positionals: Vec<String> = Vec::new();
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--name" => name = Some(need_flag(items, inline_val)?),
                    "--cleanup" => {
                        if let Some(val) = inline_val {
                            cleanup = parse_bool_flag(val)?;
                        } else {
                            cleanup = true;
                        }
                    }
                    "--no-cleanup" if inline_val.is_none() => cleanup = false,
                    _ if next.starts_with('-') => return Err(DispatchError::BadArgs),
                    other => positionals.push(other.to_string()),
                }
            }
            let target = name
                .or_else(|| positionals.into_iter().next())
                .map(|s| s.trim().trim_start_matches('@').to_string())
                .filter(|s| !s.is_empty())
                .ok_or(DispatchError::BadArgs)?;
            SwarmCommand::Merge {
                name: target,
                cleanup,
            }
        }
        "analytics" => {
            let mut min_count: Option<usize> = None;
            let mut json = false;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--min-count" => {
                        let parsed: usize = need_flag(items, inline_val)?
                            .parse()
                            .map_err(|_| DispatchError::BadArgs)?;
                        if parsed == 0 {
                            return Err(DispatchError::BadArgs);
                        }
                        min_count = Some(parsed);
                    }
                    "--json" => {
                        if let Some(val) = inline_val {
                            json = parse_bool_flag(val)?;
                        } else {
                            json = true;
                        }
                    }
                    _ => return Err(DispatchError::BadArgs),
                }
            }
            SwarmCommand::Analytics { min_count, json }
        }
        _ => return Err(DispatchError::BadArgs),
    };
    Ok(Command::Swarm(cmd))
}

pub(super) fn need<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<String, DispatchError> {
    match items.next() {
        Some(value) if !value.starts_with('-') => Ok(value.to_string()),
        _ => Err(DispatchError::BadArgs),
    }
}

pub(super) fn need_flag<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
    inline_val: Option<&str>,
) -> Result<String, DispatchError> {
    if let Some(val) = inline_val {
        return if val.is_empty() {
            Err(DispatchError::BadArgs)
        } else {
            Ok(val.to_string())
        };
    }
    need(items)
}

fn agent_bad_args(msg: impl Into<String>) -> (DispatchError, String) {
    (DispatchError::BadArgs, msg.into())
}

fn normalize_wake_policy(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
        "on_each" => Some("on_each".to_string()),
        "on_all" => Some("on_all".to_string()),
        "none" => Some("none".to_string()),
        _ => None,
    }
}

fn normalize_bg_task_scope(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "thread" => Some("thread".to_string()),
        "all" => Some("all".to_string()),
        _ => None,
    }
}

fn clean_opt_string(opt: Option<String>) -> Option<String> {
    opt.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn need_agent_flag<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
    flag_name: &str,
    inline_val: Option<&str>,
) -> Result<String, (DispatchError, String)> {
    if let Some(val) = inline_val {
        return if val.is_empty() {
            Err(agent_bad_args(format!("Missing value for `{flag_name}`.")))
        } else {
            Ok(val.to_string())
        };
    }
    match items.next() {
        Some(value) if !value.starts_with('-') => Ok(value.to_string()),
        _ => Err(agent_bad_args(format!("Missing value for `{flag_name}`."))),
    }
}

fn parse_show_token<'a>(
    tok: &str,
    action: &str,
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
    payload: &mut serde_json::Map<String, serde_json::Value>,
) -> Result<(), (DispatchError, String)> {
    let (flag, inline_val) = parse_run::split_flag(tok);
    match flag {
        "--payload" | "--json" => {
            let raw = need_agent_flag(items, flag, inline_val)?;
            let parsed: serde_json::Value = serde_json::from_str(&raw)
                .map_err(|e| agent_bad_args(format!("Invalid JSON for `{flag}`: {e}")))?;
            let obj = parsed
                .as_object()
                .ok_or_else(|| agent_bad_args("`--payload` must be a JSON object."))?;
            for (k, v) in obj {
                payload.insert(k.clone(), v.clone());
            }
        }
        "--pane" => {
            let v = need_agent_flag(items, flag, inline_val)?;
            payload.insert("pane".to_string(), serde_json::Value::String(v));
        }
        "--title" => {
            let v = need_agent_flag(items, flag, inline_val)?;
            payload.insert("title".to_string(), serde_json::Value::String(v));
        }
        "--placement" => {
            let v = need_agent_flag(items, flag, inline_val)?;
            payload.insert("placement".to_string(), serde_json::Value::String(v));
        }
        "--url" => {
            let v = need_agent_flag(items, flag, inline_val)?;
            payload.insert("url".to_string(), serde_json::Value::String(v));
        }
        "--cwd" => {
            let v = need_agent_flag(items, flag, inline_val)?;
            payload.insert("cwd".to_string(), serde_json::Value::String(v));
        }
        "--thread-id" | "--thread" => {
            let v = need_agent_flag(items, flag, inline_val)?;
            payload.insert("threadId".to_string(), serde_json::Value::String(v));
        }
        "--approved" => {}
        _ if tok.starts_with('-') => {
            return Err(agent_bad_args(format!(
                "Unknown flag `{tok}` for `agent show {action}`."
            )));
        }
        other => {
            if !payload.contains_key("pane") {
                payload.insert("pane".to_string(), serde_json::Value::String(other.to_string()));
            } else {
                return Err(agent_bad_args(format!(
                    "Unexpected argument `{other}` for `agent show {action}`."
                )));
            }
        }
    }
    Ok(())
}

/// Returns `true` when `args` (with optional `kite` / `dispatch` prefix) targets `agent`.
pub fn is_agent_argv(args: &[String]) -> bool {
    let mut slice = args;
    if slice.first().map(String::as_str) == Some("kite") {
        slice = &slice[1..];
    }
    if slice.first().map(String::as_str) == Some("dispatch") {
        slice = &slice[1..];
    }
    slice.first().map(String::as_str) == Some("agent")
}

/// Parse `kite agent <domain> <action> ...` or `kite dispatch agent <domain> <action> ...`.
#[derive(Debug, Clone, PartialEq)]
pub struct CampaignCliRequest {
    pub action: String,
    pub campaign_id: Option<String>,
    pub slice_id: Option<String>,
    pub focus_id: Option<String>,
    pub agent_id: Option<String>,
    pub workspace_id: Option<String>,
    pub node_id: Option<String>,
    pub name: Option<String>,
    pub goal: Option<String>,
    pub title: Option<String>,
    pub module_slug: Option<String>,
    pub execution_mode: Option<String>,
    pub debate_mode: Option<String>,
    pub require_visual_pair: bool,
    pub request_approval: bool,
    pub odd_filters: Vec<String>,
    pub scope_paths: Vec<String>,
    pub message: Option<String>,
    pub add_quota_budget_percent: Option<f64>,
    pub auto_start: bool,
    pub reason: Option<String>,
}

pub fn parse_campaign_cli_args(args: &[String]) -> Result<CampaignCliRequest, String> {
    let raw_action = args
        .first()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            "Usage: kite agent campaign <list|status|digest|create|draft-from-roadmap|upsert-focus|request-launch|start|pause|resume|approve-proposal|accept-slice|accept-all-ready|reject-slice> [flags]".to_string()
        })?;
    let action = raw_action.to_ascii_lowercase();
    if !matches!(
        action.as_str(),
        "list"
            | "status"
            | "digest"
            | "create"
            | "draft-from-roadmap"
            | "upsert-focus"
            | "request-launch"
            | "start"
            | "pause"
            | "resume"
            | "approve-proposal"
            | "accept-slice"
            | "accept-all-ready"
            | "reject-slice"
    ) {
        return Err(format!(
            "Unknown campaign action '{raw_action}'. Expected: list, status, digest, create, draft-from-roadmap, upsert-focus, request-launch, start, pause, resume, approve-proposal, accept-slice, accept-all-ready, reject-slice."
        ));
    }

    let mut req = CampaignCliRequest {
        action: action.clone(),
        campaign_id: None,
        slice_id: None,
        focus_id: None,
        agent_id: None,
        workspace_id: None,
        node_id: None,
        name: None,
        goal: None,
        title: None,
        module_slug: None,
        execution_mode: None,
        debate_mode: None,
        require_visual_pair: false,
        request_approval: false,
        odd_filters: Vec::new(),
        scope_paths: Vec::new(),
        message: None,
        add_quota_budget_percent: None,
        auto_start: false,
        reason: None,
    };

    let mut i = 1usize;
    while i < args.len() {
        let tok = args[i].as_str();
        match tok {
            "--campaign-id" | "--campaign" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| format!("{tok} requires a value"))?;
                req.campaign_id = Some(val.trim().to_string());
            }
            "--slice-id" | "--slice" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| format!("{tok} requires a value"))?;
                req.slice_id = Some(val.trim().to_string());
            }
            "--focus-id" | "--focus" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| format!("{tok} requires a value"))?;
                req.focus_id = Some(val.trim().to_string());
            }
            "--agent-id" | "--agent" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| format!("{tok} requires a value"))?;
                req.agent_id = Some(val.trim().to_string());
            }
            "--workspace-id" | "--workspace" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| format!("{tok} requires a value"))?;
                req.workspace_id = Some(val.trim().to_string());
            }
            "--node-id" | "--node" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| format!("{tok} requires a value"))?;
                req.node_id = Some(val.trim().to_string());
            }
            "--name" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| "--name requires a value".to_string())?;
                req.name = Some(val.trim().to_string());
            }
            "--goal" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| "--goal requires a value".to_string())?;
                req.goal = Some(val.trim().to_string());
            }
            "--title" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| "--title requires a value".to_string())?;
                req.title = Some(val.trim().to_string());
            }
            "--module-slug" | "--module" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| format!("{tok} requires a value"))?;
                req.module_slug = Some(val.trim().to_string());
            }
            "--execution-mode" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| "--execution-mode requires a value".to_string())?;
                req.execution_mode = Some(val.trim().to_string());
            }
            "--debate-mode" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| "--debate-mode requires a value".to_string())?;
                req.debate_mode = Some(val.trim().to_string());
            }
            "--require-visual-pair" => {
                req.require_visual_pair = true;
            }
            "--request-approval" => {
                req.request_approval = true;
            }
            "--odd-filters" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| "--odd-filters requires a value".to_string())?;
                req.odd_filters = val
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .collect();
            }
            "--scope-paths" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| "--scope-paths requires a value".to_string())?;
                req.scope_paths = val
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .collect();
            }
            "--message" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| "--message requires a value".to_string())?;
                req.message = Some(val.trim().to_string());
            }
            "--add-quota" | "--add-quota-budget-percent" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| format!("{tok} requires a number"))?;
                let pct = val
                    .trim()
                    .parse::<f64>()
                    .map_err(|_| format!("Invalid quota percent '{val}'"))?;
                req.add_quota_budget_percent = Some(pct);
            }
            "--auto-start" => {
                req.auto_start = true;
            }
            "--reason" => {
                i += 1;
                let val = args.get(i).ok_or_else(|| "--reason requires a value".to_string())?;
                req.reason = Some(val.trim().to_string());
            }
            other if !other.starts_with('-') => {
                if matches!(
                    action.as_str(),
                    "approve-proposal" | "accept-slice" | "reject-slice"
                ) {
                    if req.slice_id.is_none() {
                        req.slice_id = Some(other.trim().to_string());
                    } else {
                        return Err(format!("Unexpected positional argument '{other}'"));
                    }
                } else if req.campaign_id.is_none() {
                    req.campaign_id = Some(other.trim().to_string());
                } else {
                    return Err(format!("Unexpected positional argument '{other}'"));
                }
            }
            other => return Err(format!("Unknown flag '{other}' for kite agent campaign {action}")),
        }
        i += 1;
    }

    match action.as_str() {
        "status" | "start" | "pause" | "resume" | "upsert-focus" | "request-launch"
            if req.campaign_id.as_deref().is_none_or(str::is_empty) =>
        {
            return Err(format!("`kite agent campaign {action}` requires --campaign-id <id>"));
        }
        "create"
            if req.name.as_deref().is_none_or(str::is_empty)
                && req.goal.as_deref().is_none_or(str::is_empty) =>
        {
            return Err("`kite agent campaign create` requires --goal <text> or --name <text>".to_string());
        }
        "upsert-focus"
            if req.title.as_deref().is_none_or(str::is_empty)
                && req.goal.as_deref().is_none_or(str::is_empty) =>
        {
            return Err("`kite agent campaign upsert-focus` requires --title <text> or --goal <text>".to_string());
        }
        "approve-proposal" | "accept-slice" | "reject-slice"
            if req.slice_id.as_deref().is_none_or(str::is_empty) =>
        {
            return Err(format!("`kite agent campaign {action}` requires --slice-id <id>"));
        }
        _ => {}
    }

    Ok(req)
}

pub fn parse_agent_args(args: &[String]) -> Result<AgentCommand, (DispatchError, String)> {
    let mut items = args.iter().map(String::as_str).peekable();
    if items.peek() == Some(&"kite") {
        items.next();
    }
    if items.peek() == Some(&"dispatch") {
        items.next();
    }
    if items.next() != Some("agent") {
        return Err(agent_bad_args("Expected `agent` subcommand."));
    }
    let domain = items
        .next()
        .ok_or_else(|| agent_bad_args("Missing `agent` domain. Expected: thread, memory, routine, teammate, tasks, ctx, diff, browser, android, show, bg-task."))?;
    let action = items
        .next()
        .ok_or_else(|| agent_bad_args(format!("Missing action for `agent {domain}`.")))?;

    match (domain, action) {
        ("thread", "list") => {
            let mut workspace_id = None;
            let mut agent_id = None;
            let mut cursor = 0usize;
            let mut limit = 20usize;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--workspace-id" | "--workspace" => {
                        workspace_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--cursor" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        cursor = raw.parse().map_err(|_| agent_bad_args("Invalid `--cursor` integer."))?;
                    }
                    "--limit" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        limit = raw.parse().map_err(|_| agent_bad_args("Invalid `--limit` integer."))?;
                    }
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent thread list`."))),
                }
            }
            Ok(AgentCommand::ThreadList {
                workspace_id,
                agent_id,
                cursor,
                limit,
            })
        }
        ("thread", "search") => {
            let mut query = None;
            let mut workspace_id = None;
            let mut agent_id = None;
            let mut cursor = 0usize;
            let mut limit = 20usize;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--query" | "-q" => {
                        query = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--workspace-id" | "--workspace" => {
                        workspace_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--cursor" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        cursor = raw.parse().map_err(|_| agent_bad_args("Invalid `--cursor` integer."))?;
                    }
                    "--limit" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        limit = raw.parse().map_err(|_| agent_bad_args("Invalid `--limit` integer."))?;
                    }
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!("Unknown flag `{next}` for `agent thread search`.")));
                    }
                    other if query.is_none() => query = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!("Unexpected argument `{other}` for `agent thread search`.")));
                    }
                }
            }
            let query = query
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent thread search` requires a non-empty query."))?;
            Ok(AgentCommand::ThreadSearch {
                query,
                workspace_id,
                agent_id,
                cursor,
                limit,
            })
        }
        ("thread", "read") => {
            let mut thread_id = None;
            let mut cursor = None;
            let mut limit = 40usize;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--thread-id" | "--thread" | "--id" => {
                        thread_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--cursor" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        cursor = Some(raw.parse().map_err(|_| agent_bad_args("Invalid `--cursor` integer."))?);
                    }
                    "--limit" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        limit = raw.parse().map_err(|_| agent_bad_args("Invalid `--limit` integer."))?;
                    }
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!("Unknown flag `{next}` for `agent thread read`.")));
                    }
                    other if thread_id.is_none() => thread_id = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!("Unexpected argument `{other}` for `agent thread read`.")));
                    }
                }
            }
            let thread_id = thread_id
                .map(|s| s.trim().strip_prefix("thread:").unwrap_or(s.trim()).to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent thread read` requires a thread id."))?;
            Ok(AgentCommand::ThreadRead {
                thread_id,
                cursor,
                limit,
            })
        }
        ("thread", "launch") => {
            let mut title = None;
            let mut prompt = None;
            let mut workspace_id = None;
            let mut host = None;
            let mut provider = None;
            let mut model = None;
            let mut mode = None;
            let mut effort = None;
            let mut worktree = false;
            let mut odd_path = None;
            let mut open = false;
            let mut orchestrate = false;
            let mut watch = None;
            let mut wake_policy = None;
            let mut batch_group = None;
            let mut positionals: Vec<String> = Vec::new();
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--title" => {
                        title = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--prompt" => {
                        prompt = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--workspace-id" | "--workspace" => {
                        workspace_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--host" => {
                        host = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--provider" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        provider = Some(
                            canonical_thread_provider(&raw)
                                .ok_or_else(|| agent_bad_args(parse_run::unknown_provider_message(&raw)))?
                                .to_string(),
                        );
                    }
                    "--model" => {
                        model = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--mode" => {
                        mode = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--effort" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        effort = Some(normalize_effort(&raw).ok_or_else(|| {
                            agent_bad_args(format!(
                                "Invalid `--effort` value `{raw}`. Allowed: minimal, low, medium, high, xhigh, max, ultra."
                            ))
                        })?);
                    }
                    "--worktree" => {
                        if let Some(val) = inline_val {
                            worktree = parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid `--worktree` boolean."))?;
                        } else {
                            worktree = true;
                        }
                    }
                    "--odd" | "--odd-path" => {
                        odd_path = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--open" => {
                        if let Some(val) = inline_val {
                            open = parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid `--open` boolean."))?;
                        } else {
                            open = true;
                        }
                    }
                    "--orchestrate" => {
                        if let Some(val) = inline_val {
                            orchestrate = parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid `--orchestrate` boolean."))?;
                        } else {
                            orchestrate = true;
                        }
                    }
                    "--watch" => {
                        if let Some(val) = inline_val {
                            watch = Some(
                                parse_bool_flag(val)
                                    .map_err(|_| agent_bad_args("Invalid `--watch` boolean."))?,
                            );
                        } else {
                            watch = Some(true);
                        }
                    }
                    "--no-watch" if inline_val.is_none() => {
                        watch = Some(false);
                    }
                    "--wake-policy" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        wake_policy = Some(normalize_wake_policy(&raw).ok_or_else(|| {
                            agent_bad_args(format!(
                                "Invalid `--wake-policy` value `{raw}`. Allowed: on_each, on_all, none."
                            ))
                        })?);
                    }
                    "--batch-group" => {
                        batch_group = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--approved" => {}
                    "--" if inline_val.is_none() => {
                        positionals.extend(items.by_ref().map(|p| p.to_string()));
                    }
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent thread launch`."
                        )));
                    }
                    other => positionals.push(other.to_string()),
                }
            }
            let prompt = prompt
                .or_else(|| {
                    if positionals.is_empty() {
                        None
                    } else {
                        Some(positionals.join(" "))
                    }
                })
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent thread launch` requires a non-empty prompt."))?;
            Ok(AgentCommand::ThreadLaunch {
                title: clean_opt_string(title),
                prompt,
                workspace_id: clean_opt_string(workspace_id),
                host: clean_opt_string(host),
                provider,
                model: clean_opt_string(model),
                mode: clean_opt_string(mode),
                effort,
                worktree,
                odd_path: clean_opt_string(odd_path),
                open,
                orchestrate,
                watch,
                wake_policy,
                batch_group: clean_opt_string(batch_group),
            })
        }
        ("thread", "transfer") => {
            let mut thread_id = None;
            let mut host = None;
            let mut target_workspace_id = None;
            let mut include_dirty = None;
            let mut worktree = None;
            let mut port_mode = None;
            let mut kickoff_prompt = None;
            let mut title = None;
            let mut watch = None;
            let mut wake_policy = None;
            let mut batch_group = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--thread-id" | "--thread" | "--id" => {
                        thread_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--host" | "--node" | "--node-id" => {
                        host = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--target-workspace-id" | "--workspace-id" | "--workspace" => {
                        target_workspace_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--include-dirty" => {
                        if let Some(val) = inline_val {
                            include_dirty = Some(
                                parse_bool_flag(val)
                                    .map_err(|_| agent_bad_args("Invalid `--include-dirty` boolean."))?,
                            );
                        } else {
                            include_dirty = Some(true);
                        }
                    }
                    "--no-dirty" if inline_val.is_none() => {
                        include_dirty = Some(false);
                    }
                    "--worktree" => {
                        if let Some(val) = inline_val {
                            worktree = Some(
                                parse_bool_flag(val)
                                    .map_err(|_| agent_bad_args("Invalid `--worktree` boolean."))?,
                            );
                        } else {
                            worktree = Some(true);
                        }
                    }
                    "--no-worktree" if inline_val.is_none() => {
                        worktree = Some(false);
                    }
                    "--port-mode" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let norm = match raw.trim().to_ascii_lowercase().as_str() {
                            "auto" => "auto".to_string(),
                            "raw" => "raw".to_string(),
                            _ => {
                                return Err(agent_bad_args(format!(
                                    "Invalid `--port-mode` value `{raw}`. Allowed: auto, raw."
                                )));
                            }
                        };
                        port_mode = Some(norm);
                    }
                    "--kickoff-prompt" | "--prompt" => {
                        kickoff_prompt = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--title" => {
                        title = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--watch" => {
                        if let Some(val) = inline_val {
                            watch = Some(
                                parse_bool_flag(val)
                                    .map_err(|_| agent_bad_args("Invalid `--watch` boolean."))?,
                            );
                        } else {
                            watch = Some(true);
                        }
                    }
                    "--no-watch" if inline_val.is_none() => {
                        watch = Some(false);
                    }
                    "--wake-policy" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        wake_policy = Some(normalize_wake_policy(&raw).ok_or_else(|| {
                            agent_bad_args(format!(
                                "Invalid `--wake-policy` value `{raw}`. Allowed: on_each, on_all, none."
                            ))
                        })?);
                    }
                    "--batch-group" => {
                        batch_group = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent thread transfer`."
                        )));
                    }
                    other if thread_id.is_none() => thread_id = Some(other.to_string()),
                    other if host.is_none() => host = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent thread transfer`."
                        )));
                    }
                }
            }
            let host = clean_opt_string(host)
                .ok_or_else(|| agent_bad_args("`agent thread transfer` requires `--host <node>`."))?;
            let thread_id = thread_id
                .map(|s| s.trim().strip_prefix("thread:").unwrap_or(s.trim()).trim().to_string())
                .filter(|s| !s.is_empty());
            Ok(AgentCommand::ThreadTransfer {
                thread_id,
                host,
                target_workspace_id: clean_opt_string(target_workspace_id),
                include_dirty,
                worktree,
                port_mode,
                kickoff_prompt: clean_opt_string(kickoff_prompt),
                title: clean_opt_string(title),
                watch,
                wake_policy,
                batch_group: clean_opt_string(batch_group),
            })
        }
        ("thread", "pull-back" | "pull_back") => {
            let mut target = None;
            let mut local_workspace_id = None;
            let mut include_dirty = None;
            let mut create_worktree = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--target" | "--address" | "--thread-id" | "--thread" | "--id" => {
                        target = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--workspace-id" | "--workspace" | "--local-workspace-id" => {
                        local_workspace_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--include-dirty" => {
                        if let Some(val) = inline_val {
                            include_dirty = Some(
                                parse_bool_flag(val)
                                    .map_err(|_| agent_bad_args("Invalid `--include-dirty` boolean."))?,
                            );
                        } else {
                            include_dirty = Some(true);
                        }
                    }
                    "--no-dirty" if inline_val.is_none() => {
                        include_dirty = Some(false);
                    }
                    "--worktree" | "--create-worktree" => {
                        if let Some(val) = inline_val {
                            create_worktree = Some(
                                parse_bool_flag(val)
                                    .map_err(|_| agent_bad_args("Invalid `--worktree` boolean."))?,
                            );
                        } else {
                            create_worktree = Some(true);
                        }
                    }
                    "--no-worktree" if inline_val.is_none() => {
                        create_worktree = Some(false);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent thread pull-back`."
                        )));
                    }
                    other if target.is_none() => target = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent thread pull-back`."
                        )));
                    }
                }
            }
            let target = clean_opt_string(target)
                .ok_or_else(|| agent_bad_args("`agent thread pull-back` requires `--target <remote:node:thread:id>`."))?;
            Ok(AgentCommand::ThreadPullBack {
                target,
                local_workspace_id: clean_opt_string(local_workspace_id),
                include_dirty,
                create_worktree,
            })
        }
        ("thread", "watch") => {
            let mut thread_id = None;
            let mut wake_policy = None;
            let mut batch_group = None;
            let mut label = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--thread-id" | "--thread" | "--id" | "--target" => {
                        thread_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--wake-policy" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        wake_policy = Some(normalize_wake_policy(&raw).ok_or_else(|| {
                            agent_bad_args(format!(
                                "Invalid `--wake-policy` value `{raw}`. Allowed: on_each, on_all, none."
                            ))
                        })?);
                    }
                    "--batch-group" => {
                        batch_group = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--label" | "--title" => {
                        label = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent thread watch`."
                        )));
                    }
                    other if thread_id.is_none() => thread_id = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent thread watch`."
                        )));
                    }
                }
            }
            let thread_id = thread_id
                .map(|s| s.trim().strip_prefix("thread:").unwrap_or(s.trim()).to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent thread watch` requires a thread id."))?;
            Ok(AgentCommand::ThreadWatch {
                thread_id,
                wake_policy,
                batch_group: clean_opt_string(batch_group),
                label: clean_opt_string(label),
            })
        }
        ("thread", "unwatch") => {
            let mut target = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--target" | "--thread-id" | "--thread" | "--id" => {
                        target = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent thread unwatch`."
                        )));
                    }
                    other if target.is_none() => target = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent thread unwatch`."
                        )));
                    }
                }
            }
            let target = target
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent thread unwatch` requires a target."))?;
            Ok(AgentCommand::ThreadUnwatch { target })
        }
        ("thread", "workspaces") => {
            while let Some(next) = items.next() {
                let (flag, _) = parse_run::split_flag(next);
                match flag {
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent thread workspaces`."
                        )));
                    }
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent thread workspaces`."
                        )));
                    }
                }
            }
            Ok(AgentCommand::ThreadWorkspaces)
        }
        ("thread", "set-workspace") | ("thread", "set_workspace") => {
            let mut thread_id = None;
            let mut workspace_id = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--thread-id" | "--thread" | "--id" => {
                        thread_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--workspace-id" | "--workspace" | "--path" => {
                        workspace_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent thread set-workspace`."
                        )));
                    }
                    other if workspace_id.is_none() => workspace_id = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent thread set-workspace`."
                        )));
                    }
                }
            }
            let workspace_id = workspace_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    agent_bad_args(
                        "`agent thread set-workspace` requires `--workspace-id <id|name|path|none>`.",
                    )
                })?;
            let thread_id = thread_id
                .map(|s| s.trim().strip_prefix("thread:").unwrap_or(s.trim()).to_string())
                .filter(|s| !s.is_empty());
            Ok(AgentCommand::ThreadSetWorkspace {
                thread_id,
                workspace_id,
            })
        }
        ("memory", "read") => {
            let mut target = "agent".to_string();
            let mut target_explicit = false;
            let mut agent_id = None;
            let mut project_key = None;
            let mut max_chars = 4_000usize;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--target" => {
                        target = need_agent_flag(&mut items, flag, inline_val)?;
                        target_explicit = true;
                    }
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--max-chars" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        max_chars = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--max-chars` integer."))?;
                    }
                    "--approved" => {}
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unknown argument `{other}` for `agent memory read`."
                        )))
                    }
                }
            }
            if project_key.is_some() && !target_explicit {
                target = "project".to_string();
            }
            if target.eq_ignore_ascii_case("project") {
                Ok(AgentCommand::Tool(AgentToolCommand::MemoryProjectContext {
                    max_chars,
                    project_key,
                }))
            } else if project_key.is_some() {
                Err(agent_bad_args(
                    "`--project-key` on `agent memory read` requires `--target project`.",
                ))
            } else {
                Ok(AgentCommand::MemoryRead { target, agent_id })
            }
        }
        ("memory", "add") => {
            let mut text = None;
            let mut title = None;
            let mut content = None;
            let mut obs_type = None;
            let mut topic_key = None;
            let mut source_ref = None;
            let mut pinned = false;
            let mut session_id = None;
            let mut target = "agent".to_string();
            let mut target_explicit = false;
            let mut agent_id = None;
            let mut project_key = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--text" => text = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--title" => title = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--content" => content = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--obs-type" => obs_type = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--topic-key" => topic_key = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--source-ref" => {
                        source_ref = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--pinned" => {
                        pinned = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--pinned`."))?
                        } else {
                            true
                        };
                    }
                    "--session-id" => {
                        session_id = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--target" => {
                        target = need_agent_flag(&mut items, flag, inline_val)?;
                        target_explicit = true;
                    }
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent memory add`."
                        )));
                    }
                    other if text.is_none() => text = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent memory add`."
                        )));
                    }
                }
            }
            if project_key.is_some() && !target_explicit {
                target = "project".to_string();
            }
            if target.eq_ignore_ascii_case("project") {
                let resolved_content = content
                    .or(text)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let resolved_title = title
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                if resolved_content.is_none() && resolved_title.is_none() {
                    return Err(agent_bad_args(
                        "`agent memory add --target project` requires non-empty `--text`, `--content`, or `--title`.",
                    ));
                }
                Ok(AgentCommand::Tool(AgentToolCommand::MemorySaveObservation {
                    title: resolved_title,
                    content: resolved_content,
                    obs_type,
                    topic_key,
                    source_ref,
                    pinned,
                    project_key,
                    session_id,
                    agent_id,
                }))
            } else if project_key.is_some() {
                Err(agent_bad_args(
                    "`--project-key` on `agent memory add` requires `--target project`.",
                ))
            } else {
                let text = text
                    .or(content)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| agent_bad_args("`agent memory add` requires non-empty text."))?;
                Ok(AgentCommand::MemoryAdd {
                    text,
                    target,
                    agent_id,
                })
            }
        }
        ("memory", "search") => {
            let mut query = None;
            let mut target = "agent".to_string();
            let mut target_explicit = false;
            let mut agent_id = None;
            let mut project_key = None;
            let mut obs_type = None;
            let mut status = None;
            let mut include_superseded = false;
            let mut limit = 20usize;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--query" | "-q" => {
                        query = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--target" => {
                        target = need_agent_flag(&mut items, flag, inline_val)?;
                        target_explicit = true;
                    }
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--obs-type" => obs_type = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--status" => status = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--include-superseded" => {
                        include_superseded = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--include-superseded`.")
                            })?
                        } else {
                            true
                        };
                    }
                    "--limit" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        limit = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--limit` integer."))?;
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent memory search`."
                        )));
                    }
                    other if query.is_none() => query = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent memory search`."
                        )));
                    }
                }
            }
            if project_key.is_some() && !target_explicit {
                target = "project".to_string();
            }
            let query = query
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent memory search` requires a non-empty query."))?;
            if target.eq_ignore_ascii_case("project") {
                Ok(AgentCommand::Tool(AgentToolCommand::MemorySearchProject {
                    query: Some(query),
                    obs_type,
                    status,
                    include_superseded,
                    limit,
                    project_key,
                }))
            } else if project_key.is_some() {
                Err(agent_bad_args(
                    "`--project-key` on `agent memory search` requires `--target project`.",
                ))
            } else {
                Ok(AgentCommand::MemorySearch {
                    query,
                    target,
                    agent_id,
                    limit,
                })
            }
        }
        ("memory", "save-observation" | "save_observation") => {
            let mut title = None;
            let mut content = None;
            let mut obs_type = None;
            let mut topic_key = None;
            let mut source_ref = None;
            let mut pinned = false;
            let mut project_key = None;
            let mut session_id = None;
            let mut agent_id = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--title" => title = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--content" | "--text" => {
                        content = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--obs-type" => obs_type = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--topic-key" => topic_key = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--source-ref" => {
                        source_ref = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--pinned" => {
                        pinned = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--pinned`."))?
                        } else {
                            true
                        };
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--session-id" => {
                        session_id = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--approved" => {}
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unknown argument `{other}` for `agent memory save-observation`."
                        )))
                    }
                }
            }
            let clean_title = title.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            let clean_content = content.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            if clean_title.is_none() && clean_content.is_none() {
                return Err(agent_bad_args(
                    "`agent memory save-observation` requires `--title` and/or `--content`.",
                ));
            }
            Ok(AgentCommand::Tool(AgentToolCommand::MemorySaveObservation {
                title: clean_title,
                content: clean_content,
                obs_type,
                topic_key,
                source_ref,
                pinned,
                project_key,
                session_id,
                agent_id,
            }))
        }
        ("memory", "search-project" | "search_project") => {
            let mut query = None;
            let mut obs_type = None;
            let mut status = None;
            let mut include_superseded = false;
            let mut limit = 20usize;
            let mut project_key = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--query" | "-q" => {
                        query = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--obs-type" => obs_type = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--status" => status = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--include-superseded" => {
                        include_superseded = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--include-superseded`.")
                            })?
                        } else {
                            true
                        };
                    }
                    "--limit" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        limit = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--limit` integer."))?;
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent memory search-project`."
                        )))
                    }
                    other if query.is_none() => query = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent memory search-project`."
                        )))
                    }
                }
            }
            Ok(AgentCommand::Tool(AgentToolCommand::MemorySearchProject {
                query: query.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                obs_type,
                status,
                include_superseded,
                limit,
                project_key,
            }))
        }
        ("memory", "get-observation" | "get_observation") => {
            let mut id: Option<i64> = None;
            let mut project_key = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--id" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        id = Some(
                            raw.parse::<i64>()
                                .map_err(|_| agent_bad_args("Invalid `--id` integer."))?,
                        );
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent memory get-observation`."
                        )))
                    }
                    other if id.is_none() => {
                        id = Some(
                            other
                                .parse::<i64>()
                                .map_err(|_| agent_bad_args("Invalid observation id integer."))?,
                        );
                    }
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent memory get-observation`."
                        )))
                    }
                }
            }
            let id = id
                .filter(|&v| v > 0)
                .ok_or_else(|| agent_bad_args("`agent memory get-observation` requires positive `--id`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::MemoryGetObservation {
                id,
                project_key,
            }))
        }
        ("memory", "project-context" | "project_context") => {
            let mut max_chars = 4_000usize;
            let mut project_key = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--max-chars" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        max_chars = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--max-chars` integer."))?;
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--approved" => {}
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unknown argument `{other}` for `agent memory project-context`."
                        )))
                    }
                }
            }
            Ok(AgentCommand::Tool(AgentToolCommand::MemoryProjectContext {
                max_chars,
                project_key,
            }))
        }
        ("memory", "relate") => {
            let mut source_id: Option<i64> = None;
            let mut target_id: Option<i64> = None;
            let mut relation = None;
            let mut reason = None;
            let mut evidence = None;
            let mut confidence_bits: Option<u64> = None;
            let mut project_key = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--source-id" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        source_id = Some(
                            raw.parse::<i64>()
                                .map_err(|_| agent_bad_args("Invalid `--source-id` integer."))?,
                        );
                    }
                    "--target-id" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        target_id = Some(
                            raw.parse::<i64>()
                                .map_err(|_| agent_bad_args("Invalid `--target-id` integer."))?,
                        );
                    }
                    "--relation" => {
                        relation = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--reason" => reason = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--evidence" => evidence = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--confidence" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed = raw
                            .parse::<f64>()
                            .ok()
                            .filter(|v| v.is_finite())
                            .ok_or_else(|| agent_bad_args("Invalid `--confidence` float."))?;
                        confidence_bits = Some(parsed.to_bits());
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--approved" => {}
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unknown argument `{other}` for `agent memory relate`."
                        )))
                    }
                }
            }
            let source_id = source_id
                .filter(|&v| v > 0)
                .ok_or_else(|| agent_bad_args("`agent memory relate` requires positive `--source-id`."))?;
            let target_id = target_id
                .filter(|&v| v > 0)
                .ok_or_else(|| agent_bad_args("`agent memory relate` requires positive `--target-id`."))?;
            let relation = relation
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent memory relate` requires `--relation`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::MemoryRelate {
                source_id,
                target_id,
                relation,
                reason,
                evidence,
                confidence_bits,
                project_key,
            }))
        }
        ("memory", "pin") => {
            let mut id: Option<i64> = None;
            let mut pinned = true;
            let mut project_key = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--id" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        id = Some(
                            raw.parse::<i64>()
                                .map_err(|_| agent_bad_args("Invalid `--id` integer."))?,
                        );
                    }
                    "--pinned" => {
                        pinned = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--pinned`."))?
                        } else {
                            true
                        };
                    }
                    "--unpin" if inline_val.is_none() => pinned = false,
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent memory pin`."
                        )))
                    }
                    other if id.is_none() => {
                        id = Some(
                            other
                                .parse::<i64>()
                                .map_err(|_| agent_bad_args("Invalid observation id integer."))?,
                        );
                    }
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent memory pin`."
                        )))
                    }
                }
            }
            let id = id
                .filter(|&v| v > 0)
                .ok_or_else(|| agent_bad_args("`agent memory pin` requires positive `--id`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::MemoryPin {
                id,
                pinned,
                project_key,
            }))
        }
        ("memory", "review-queue" | "review_queue") => {
            let mut limit = 50usize;
            let mut project_key = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--limit" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        limit = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--limit` integer."))?;
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--approved" => {}
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unknown argument `{other}` for `agent memory review-queue`."
                        )))
                    }
                }
            }
            Ok(AgentCommand::Tool(AgentToolCommand::MemoryReviewQueue {
                limit,
                project_key,
            }))
        }
        ("memory", "mark-reviewed" | "mark_reviewed") => {
            let mut id: Option<i64> = None;
            let mut project_key = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--id" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        id = Some(
                            raw.parse::<i64>()
                                .map_err(|_| agent_bad_args("Invalid `--id` integer."))?,
                        );
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent memory mark-reviewed`."
                        )))
                    }
                    other if id.is_none() => {
                        id = Some(
                            other
                                .parse::<i64>()
                                .map_err(|_| agent_bad_args("Invalid observation id integer."))?,
                        );
                    }
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent memory mark-reviewed`."
                        )))
                    }
                }
            }
            let id = id
                .filter(|&v| v > 0)
                .ok_or_else(|| agent_bad_args("`agent memory mark-reviewed` requires positive `--id`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::MemoryMarkReviewed {
                id,
                project_key,
            }))
        }
        ("memory", "session-summary" | "session_summary") => {
            let mut session_id = None;
            let mut title = None;
            let mut content = None;
            let mut project_key = None;
            let mut agent_id = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--session-id" => {
                        session_id = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--title" => title = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--content" | "--text" | "--summary" => {
                        content = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--project-key" | "--project" => {
                        project_key = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--approved" => {}
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unknown argument `{other}` for `agent memory session-summary`."
                        )))
                    }
                }
            }
            let content = content
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    agent_bad_args(
                        "`agent memory session-summary` requires non-empty `--content` (or `--text`).",
                    )
                })?;
            Ok(AgentCommand::Tool(AgentToolCommand::MemorySessionSummary {
                session_id,
                title: title.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                content,
                project_key,
                agent_id,
            }))
        }
        ("routine", "list") => {
            let mut agent_id = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent routine list`."))),
                }
            }
            Ok(AgentCommand::RoutineList { agent_id })
        }
        ("routine", "create") => {
            let mut agent_id = None;
            let mut name = None;
            let mut prompt = None;
            let mut cadence_seconds = 3600u64;
            let mut workspace_id = None;
            let mut node_id = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--name" => name = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--prompt" => prompt = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--every" | "--cadence-seconds" | "--seconds" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        cadence_seconds = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid cadence seconds."))?;
                    }
                    "--workspace-id" | "--workspace" => {
                        workspace_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--node-id" | "--node" => {
                        node_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent routine create`."))),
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
            })
        }
        ("routine", "toggle") => {
            let mut agent_id = None;
            let mut routine_id = None;
            let mut enabled = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--routine-id" | "--id" => {
                        routine_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--enabled" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        enabled = Some(match raw.trim().to_ascii_lowercase().as_str() {
                            "true" | "1" | "yes" => true,
                            "false" | "0" | "no" => false,
                            _ => return Err(agent_bad_args("Invalid `--enabled` boolean.")),
                        });
                    }
                    "--enable" if inline_val.is_none() => enabled = Some(true),
                    "--disable" if inline_val.is_none() => enabled = Some(false),
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!("Unknown flag `{next}` for `agent routine toggle`.")));
                    }
                    other if routine_id.is_none() => routine_id = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!("Unexpected argument `{other}` for `agent routine toggle`.")));
                    }
                }
            }
            let routine_id = routine_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent routine toggle` requires a routine id."))?;
            let enabled = enabled.ok_or_else(|| {
                agent_bad_args("`agent routine toggle` requires `--enabled <true|false>`, `--enable`, or `--disable`.")
            })?;
            Ok(AgentCommand::RoutineToggle {
                agent_id,
                routine_id,
                enabled,
            })
        }
        ("routine", "run") => {
            let mut agent_id = None;
            let mut routine_id = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--agent-id" | "--agent" => {
                        agent_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--routine-id" | "--id" => {
                        routine_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!("Unknown flag `{next}` for `agent routine run`.")));
                    }
                    other if routine_id.is_none() => routine_id = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!("Unexpected argument `{other}` for `agent routine run`.")));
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
        ("teammate", "list") => {
            if let Some(extra) = items.next() {
                return Err(agent_bad_args(format!("Unexpected argument `{extra}` for `agent teammate list`.")));
            }
            Ok(AgentCommand::TeammateList)
        }
        ("teammate", "send") => {
            let mut target = None;
            let mut message = None;
            let mut watch = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--target" | "--to" => target = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--message" | "--body" => message = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--watch" => {
                        if let Some(val) = inline_val {
                            watch = Some(
                                parse_bool_flag(val)
                                    .map_err(|_| agent_bad_args("Invalid `--watch` boolean."))?,
                            );
                        } else {
                            watch = Some(true);
                        }
                    }
                    "--no-watch" if inline_val.is_none() => {
                        watch = Some(false);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!("Unknown flag `{next}` for `agent teammate send`.")));
                    }
                    other if target.is_none() => target = Some(other.to_string()),
                    other if message.is_none() => message = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!("Unexpected argument `{other}` for `agent teammate send`.")));
                    }
                }
            }
            let target = target
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent teammate send` requires a target."))?;
            let message = message
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent teammate send` requires a message."))?;
            Ok(AgentCommand::TeammateSend { target, message, watch })
        }
        ("teammate", "delegate") => {
            let mut target = None;
            let mut task = None;
            let mut wait = false;
            let mut timeout_ms = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--target" | "--to" => target = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--task" | "--message" => task = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--wait" if inline_val.is_none() => wait = true,
                    "--timeout-ms" | "--timeout" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        timeout_ms = Some(raw.parse().map_err(|_| agent_bad_args("Invalid `--timeout-ms`."))?);
                    }
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!("Unknown flag `{next}` for `agent teammate delegate`.")));
                    }
                    other if target.is_none() => target = Some(other.to_string()),
                    other if task.is_none() => task = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!("Unexpected argument `{other}` for `agent teammate delegate`.")));
                    }
                }
            }
            let target = target
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent teammate delegate` requires a target."))?;
            let task = task
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent teammate delegate` requires a task."))?;
            Ok(AgentCommand::TeammateDelegate {
                target,
                task,
                wait,
                timeout_ms,
            })
        }
        ("tasks", "list") => {
            let mut state = None;
            let mut label = None;
            let mut project = None;
            let mut odd_path = None;
            let mut limit = 50usize;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--state" => state = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--label" => label = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--project" | "--project-id" => {
                        project = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--odd-path" | "--odd" => {
                        odd_path = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--limit" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        limit = raw.parse().map_err(|_| agent_bad_args("Invalid `--limit` integer."))?;
                    }
                    "--approved" => {}
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent tasks list`."))),
                }
            }
            Ok(AgentCommand::Tool(AgentToolCommand::TasksList {
                state,
                label,
                project,
                odd_path,
                limit,
            }))
        }
        ("tasks", "get") => {
            let mut id = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--id" => id = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--approved" => {}
                    _ if next.starts_with('-') => return Err(agent_bad_args(format!("Unknown flag `{next}` for `agent tasks get`."))),
                    other if id.is_none() => id = Some(other.to_string()),
                    other => return Err(agent_bad_args(format!("Unexpected argument `{other}` for `agent tasks get`."))),
                }
            }
            let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent tasks get` requires `--id`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::TasksGet { id }))
        }
        ("tasks", "create") => {
            let mut title = None;
            let mut description = String::new();
            let mut state = None;
            let mut priority = None;
            let mut labels = Vec::new();
            let mut project = None;
            let mut odd_path = None;
            let mut source_agent = None;
            let mut source_thread_id = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--title" => title = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--description" => description = need_agent_flag(&mut items, flag, inline_val)?,
                    "--state" => state = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--priority" => priority = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--labels" => {
                        let csv = need_agent_flag(&mut items, flag, inline_val)?;
                        labels = csv.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
                    }
                    "--project" | "--project-id" => {
                        project = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--odd-path" | "--odd" => {
                        odd_path = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--source-agent" => source_agent = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--source-thread-id" => source_thread_id = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--approved" => {}
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent tasks create`."))),
                }
            }
            let title = title.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent tasks create` requires `--title`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::TasksCreate {
                title,
                description,
                state,
                priority,
                labels,
                project,
                odd_path,
                source_agent,
                source_thread_id,
            }))
        }
        ("tasks", "update") => {
            let mut id = None;
            let mut title = None;
            let mut description = None;
            let mut state = None;
            let mut priority = None;
            let mut labels = None;
            let mut project = None;
            let mut odd_path = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--id" => id = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--title" => title = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--description" => description = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--state" => state = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--priority" => priority = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--labels" => {
                        let csv = need_agent_flag(&mut items, flag, inline_val)?;
                        labels = Some(csv.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect());
                    }
                    "--project" | "--project-id" => {
                        project = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--odd-path" | "--odd" => {
                        odd_path = Some(need_agent_flag(&mut items, flag, inline_val)?)
                    }
                    "--approved" => {}
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent tasks update`."))),
                }
            }
            let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent tasks update` requires `--id`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::TasksUpdate {
                id,
                title,
                description,
                state,
                priority,
                labels,
                project,
                odd_path,
            }))
        }
        ("tasks", "move_state" | "move-state") => {
            let mut id = None;
            let mut state = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--id" => id = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--state" => state = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--approved" => {}
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent tasks move_state`."))),
                }
            }
            let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent tasks move_state` requires `--id`."))?;
            let state = state.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent tasks move_state` requires `--state`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::TasksMoveState { id, state }))
        }
        ("ctx", "read_compact" | "read-compact") => {
            let mut path = None;
            let mut mode = "signatures".to_string();
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--path" => path = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--mode" => mode = need_agent_flag(&mut items, flag, inline_val)?,
                    "--approved" => {}
                    _ if next.starts_with('-') => return Err(agent_bad_args(format!("Unknown flag `{next}` for `agent ctx read_compact`."))),
                    other if path.is_none() => path = Some(other.to_string()),
                    other => return Err(agent_bad_args(format!("Unexpected argument `{other}` for `agent ctx read_compact`."))),
                }
            }
            let path = path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent ctx read_compact` requires `--path`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::CtxReadCompact { path, mode }))
        }
        ("ctx", "search") => {
            let mut query = None;
            let mut path = None;
            let mut limit = 20usize;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--query" | "-q" => query = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--path" => path = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--limit" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        limit = raw.parse().map_err(|_| agent_bad_args("Invalid `--limit` integer."))?;
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => return Err(agent_bad_args(format!("Unknown flag `{next}` for `agent ctx search`."))),
                    other if query.is_none() => query = Some(other.to_string()),
                    other => return Err(agent_bad_args(format!("Unexpected argument `{other}` for `agent ctx search`."))),
                }
            }
            let query = query.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent ctx search` requires `--query`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::CtxSearch { query, path, limit }))
        }
        ("ctx", "share_put" | "share-put") => {
            let mut key = None;
            let mut content = None;
            let mut scope = None;
            let mut scope_id = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--key" => key = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--content" => content = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--scope" => scope = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--scope-id" => scope_id = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--approved" => {}
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent ctx share_put`."))),
                }
            }
            let key = key.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent ctx share_put` requires `--key`."))?;
            let content = content.ok_or_else(|| agent_bad_args("`agent ctx share_put` requires `--content`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::CtxSharePut { key, content, scope, scope_id }))
        }
        ("ctx", "share_get" | "share-get") => {
            let mut key = None;
            let mut scope = None;
            let mut scope_id = None;
            let mut full = false;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--key" => key = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--scope" => scope = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--scope-id" => scope_id = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--full" => full = true,
                    "--approved" => {}
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent ctx share_get`."))),
                }
            }
            let key = key.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent ctx share_get` requires `--key`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::CtxShareGet { key, scope, scope_id, full }))
        }
        ("ctx", "ccr_retrieve" | "ccr-retrieve") => {
            let mut hash = None;
            let mut lines = None;
            let mut search = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--hash" => hash = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--lines" => lines = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--search" => search = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--approved" => {}
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent ctx ccr_retrieve`."))),
                }
            }
            let hash = hash.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent ctx ccr_retrieve` requires `--hash`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::CtxCcrRetrieve { hash, lines, search }))
        }
        ("diff", "status") => {
            let mut workspace_id = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--workspace-id" | "--workspace" => workspace_id = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--approved" => {}
                    other => return Err(agent_bad_args(format!("Unknown argument `{other}` for `agent diff status`."))),
                }
            }
            Ok(AgentCommand::Tool(AgentToolCommand::DiffStatus { workspace_id }))
        }
        ("diff", "file_diff" | "file-diff") => {
            let mut path = None;
            let mut workspace_id = None;
            let mut staged = false;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--path" => path = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--workspace-id" | "--workspace" => workspace_id = Some(need_agent_flag(&mut items, flag, inline_val)?),
                    "--staged" => staged = true,
                    "--approved" => {}
                    _ if next.starts_with('-') => return Err(agent_bad_args(format!("Unknown flag `{next}` for `agent diff file_diff`."))),
                    other if path.is_none() => path = Some(other.to_string()),
                    other => return Err(agent_bad_args(format!("Unexpected argument `{other}` for `agent diff file_diff`."))),
                }
            }
            let path = path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent diff file_diff` requires `--path`."))?;
            Ok(AgentCommand::Tool(AgentToolCommand::DiffFile { path, workspace_id, staged }))
        }
        ("browser", action) => {
            let mut payload = serde_json::Map::new();
            payload.insert(
                "action".to_string(),
                serde_json::Value::String(action.to_ascii_lowercase()),
            );
            let mut step_obj = serde_json::Map::new();
            let mut positionals: Vec<String> = Vec::new();

            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--payload" | "--json" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
                            agent_bad_args(format!("Invalid JSON for `{flag}`: {e}"))
                        })?;
                        let obj = parsed.as_object().ok_or_else(|| {
                            agent_bad_args("`--payload` must be a JSON object.")
                        })?;
                        for (k, v) in obj {
                            payload.insert(k.clone(), v.clone());
                        }
                        if !payload.contains_key("action")
                            || payload
                                .get("action")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("")
                                .trim()
                                .is_empty()
                        {
                            payload.insert(
                                "action".to_string(),
                                serde_json::Value::String(action.to_ascii_lowercase()),
                            );
                        }
                    }
                    "--url" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("url".to_string(), serde_json::Value::String(v));
                    }
                    "--surface-id" | "--tab-id" | "--tab" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("surfaceId".to_string(), serde_json::Value::String(v));
                    }
                    "--mode" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("mode".to_string(), serde_json::Value::String(v));
                    }
                    "--fresh" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--fresh`."))?
                        } else {
                            true
                        };
                        payload.insert("fresh".to_string(), serde_json::Value::Bool(b));
                    }
                    "--background" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--background`."))?
                        } else if let Some(&peek) = items.peek() {
                            if !peek.starts_with('-') {
                                parse_bool_flag(items.next().unwrap()).map_err(|_| {
                                    agent_bad_args("Invalid boolean for `--background`.")
                                })?
                            } else {
                                true
                            }
                        } else {
                            true
                        };
                        payload.insert("background".to_string(), serde_json::Value::Bool(b));
                    }
                    "--foreground" => {
                        payload.insert("background".to_string(), serde_json::Value::Bool(false));
                    }
                    "--isolated" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--isolated`."))?
                        } else {
                            true
                        };
                        payload.insert("isolated".to_string(), serde_json::Value::Bool(b));
                    }
                    "--wait-until" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("waitUntil".to_string(), serde_json::Value::String(v));
                    }
                    "--annotate" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--annotate`."))?
                        } else {
                            true
                        };
                        payload.insert("annotate".to_string(), serde_json::Value::Bool(b));
                    }
                    "--max-edge" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: u64 = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--max-edge` integer."))?;
                        payload.insert("maxEdge".to_string(), serde_json::json!(n));
                    }
                    "--wait-for-approval" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--wait-for-approval`.")
                            })?
                        } else {
                            true
                        };
                        payload.insert("waitForApproval".to_string(), serde_json::Value::Bool(b));
                    }
                    "--auto-save-intent" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("autoSaveIntent".to_string(), serde_json::Value::String(v));
                    }
                    "--quiet-overlay" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--quiet-overlay`.")
                            })?
                        } else {
                            true
                        };
                        payload.insert("quietOverlay".to_string(), serde_json::Value::Bool(b));
                    }
                    "--width" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: u64 = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--width` integer."))?;
                        payload.insert("width".to_string(), serde_json::json!(n));
                    }
                    "--height" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: u64 = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--height` integer."))?;
                        payload.insert("height".to_string(), serde_json::json!(n));
                    }
                    "--workspace-id" | "--workspace" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("workspaceId".to_string(), serde_json::Value::String(v));
                    }
                    "--intent" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("intent".to_string(), serde_json::Value::String(v));
                    }
                    "--format" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("format".to_string(), serde_json::Value::String(v));
                    }
                    "--script" | "--js" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("script".to_string(), serde_json::Value::String(v));
                    }
                    "--params" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
                            agent_bad_args(format!("Invalid JSON for `--params`: {e}"))
                        })?;
                        payload.insert("params".to_string(), val);
                    }
                    "--step" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
                            agent_bad_args(format!("Invalid JSON for `--step`: {e}"))
                        })?;
                        payload.insert("step".to_string(), val);
                    }
                    "--steps" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
                            agent_bad_args(format!("Invalid JSON for `--steps`: {e}"))
                        })?;
                        payload.insert("steps".to_string(), val);
                    }
                    "--include-snapshot" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--include-snapshot`.")
                            })?
                        } else {
                            true
                        };
                        payload.insert("includeSnapshot".to_string(), serde_json::Value::Bool(b));
                    }
                    "--op" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        if action.eq_ignore_ascii_case("storage") {
                            payload.insert("op".to_string(), serde_json::Value::String(v));
                        } else {
                            step_obj.insert("op".to_string(), serde_json::Value::String(v));
                        }
                    }
                    "--kind" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("kind".to_string(), serde_json::Value::String(v));
                    }
                    "--color-scheme" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("colorScheme".to_string(), serde_json::Value::String(v));
                    }
                    "--reduced-motion" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("reducedMotion".to_string(), serde_json::Value::String(v));
                    }
                    "--offline" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--offline`."))?
                        } else {
                            true
                        };
                        payload.insert("offline".to_string(), serde_json::Value::Bool(b));
                    }
                    "--reset" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--reset`."))?
                        } else {
                            true
                        };
                        payload.insert("reset".to_string(), serde_json::Value::Bool(b));
                    }
                    "--latency-ms" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: f64 = v
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--latency-ms` number."))?;
                        payload.insert("latencyMs".to_string(), serde_json::json!(n));
                    }
                    "--download-kbps" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: f64 = v
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--download-kbps` number."))?;
                        payload.insert("downloadKbps".to_string(), serde_json::json!(n));
                    }
                    "--upload-kbps" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: f64 = v
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--upload-kbps` number."))?;
                        payload.insert("uploadKbps".to_string(), serde_json::json!(n));
                    }
                    "--ref" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("ref".to_string(), serde_json::Value::String(v));
                    }
                    "--selector" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("selector".to_string(), serde_json::Value::String(v));
                    }
                    "--value" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("value".to_string(), serde_json::Value::String(v));
                    }
                    "--text" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("text".to_string(), serde_json::Value::String(v));
                    }
                    "--key" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("key".to_string(), serde_json::Value::String(v));
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent browser {action}`."
                        )));
                    }
                    other => positionals.push(other.to_string()),
                }
            }

            if !step_obj.is_empty() && !payload.contains_key("step") {
                payload.insert("step".to_string(), serde_json::Value::Object(step_obj));
            }
            if let Some(first) = positionals.into_iter().next() {
                match action {
                    "open" if !payload.contains_key("url") => {
                        payload.insert("url".to_string(), serde_json::Value::String(first));
                    }
                    "eval" if !payload.contains_key("script") => {
                        payload.insert("script".to_string(), serde_json::Value::String(first));
                    }
                    "replay" | "save_recipe" if !payload.contains_key("intent") => {
                        payload.insert("intent".to_string(), serde_json::Value::String(first));
                    }
                    _ if !payload.contains_key("surfaceId") => {
                        payload.insert("surfaceId".to_string(), serde_json::Value::String(first));
                    }
                    _ => {}
                }
            }

            let payload_json = serde_json::Value::Object(payload).to_string();
            Ok(AgentCommand::Tool(AgentToolCommand::Browser { payload_json }))
        }
        ("android", action) => {
            let mut payload = serde_json::Map::new();
            payload.insert(
                "action".to_string(),
                serde_json::Value::String(action.to_ascii_lowercase()),
            );
            let mut step_obj = serde_json::Map::new();
            let mut positionals: Vec<String> = Vec::new();

            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--payload" | "--json" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
                            agent_bad_args(format!("Invalid JSON for `{flag}`: {e}"))
                        })?;
                        let obj = parsed.as_object().ok_or_else(|| {
                            agent_bad_args("`--payload` must be a JSON object.")
                        })?;
                        for (k, v) in obj {
                            payload.insert(k.clone(), v.clone());
                        }
                        if !payload.contains_key("action")
                            || payload
                                .get("action")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("")
                                .trim()
                                .is_empty()
                        {
                            payload.insert(
                                "action".to_string(),
                                serde_json::Value::String(action.to_ascii_lowercase()),
                            );
                        }
                    }
                    "--device" | "--serial" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("device".to_string(), serde_json::Value::String(v));
                    }
                    "--avd" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("avd".to_string(), serde_json::Value::String(v));
                    }
                    "--package" | "--pkg" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("package".to_string(), serde_json::Value::String(v.clone()));
                        step_obj.insert("package".to_string(), serde_json::Value::String(v));
                    }
                    "--activity" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("activity".to_string(), serde_json::Value::String(v.clone()));
                        step_obj.insert("activity".to_string(), serde_json::Value::String(v));
                    }
                    "--apk" | "--apk-path" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("apkPath".to_string(), serde_json::Value::String(v));
                    }
                    "--uri" | "--deep-link" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("uri".to_string(), serde_json::Value::String(v.clone()));
                        step_obj.insert("uri".to_string(), serde_json::Value::String(v));
                    }
                    "--mode" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("mode".to_string(), serde_json::Value::String(v));
                    }
                    "--scope" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("scope".to_string(), serde_json::Value::String(v));
                    }
                    "--query" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("query".to_string(), serde_json::Value::String(v));
                    }
                    "--max-nodes" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: u64 = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--max-nodes` integer."))?;
                        payload.insert("maxNodes".to_string(), serde_json::json!(n));
                    }
                    "--on-screen-only" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--on-screen-only`.")
                            })?
                        } else {
                            true
                        };
                        payload.insert("onScreenOnly".to_string(), serde_json::Value::Bool(b));
                    }
                    "--fresh" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--fresh`."))?
                        } else {
                            true
                        };
                        payload.insert("fresh".to_string(), serde_json::Value::Bool(b));
                    }
                    "--background" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--background`.")
                            })?
                        } else if let Some(&peek) = items.peek() {
                            if !peek.starts_with('-') {
                                parse_bool_flag(items.next().unwrap()).map_err(|_| {
                                    agent_bad_args("Invalid boolean for `--background`.")
                                })?
                            } else {
                                true
                            }
                        } else {
                            true
                        };
                        payload.insert("background".to_string(), serde_json::Value::Bool(b));
                    }
                    "--foreground" => {
                        payload.insert("background".to_string(), serde_json::Value::Bool(false));
                    }
                    "--annotate" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--annotate`.")
                            })?
                        } else {
                            true
                        };
                        payload.insert("annotate".to_string(), serde_json::Value::Bool(b));
                    }
                    "--only-errors" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--only-errors`.")
                            })?
                        } else {
                            true
                        };
                        payload.insert("onlyErrors".to_string(), serde_json::Value::Bool(b));
                    }
                    "--lines" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: u64 = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--lines` integer."))?;
                        payload.insert("lines".to_string(), serde_json::json!(n));
                    }
                    "--allow-multiple" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--allow-multiple`.")
                            })?
                        } else {
                            true
                        };
                        payload.insert("allowMultiple".to_string(), serde_json::Value::Bool(b));
                    }
                    "--headless" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--headless`."))?
                        } else {
                            true
                        };
                        payload.insert("headless".to_string(), serde_json::Value::Bool(b));
                    }
                    "--windowed" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--windowed`."))?
                        } else {
                            true
                        };
                        payload.insert("windowed".to_string(), serde_json::Value::Bool(b));
                    }
                    "--cold" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--cold`."))?
                        } else {
                            true
                        };
                        payload.insert("cold".to_string(), serde_json::Value::Bool(b));
                    }
                    "--force" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--force`."))?
                        } else {
                            true
                        };
                        payload.insert("force".to_string(), serde_json::Value::Bool(b));
                    }
                    "--profile" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("profile".to_string(), serde_json::Value::String(v));
                    }
                    "--project-dir" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("projectDir".to_string(), serde_json::Value::String(v));
                    }
                    "--reference" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("reference".to_string(), serde_json::Value::String(v));
                    }
                    "--fqn" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        let entry = payload
                            .entry("fqns".to_string())
                            .or_insert_with(|| serde_json::Value::Array(Vec::new()));
                        if let Some(arr) = entry.as_array_mut() {
                            arr.push(serde_json::Value::String(v));
                        }
                    }
                    "--wait" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--wait`."))?
                        } else {
                            true
                        };
                        payload.insert("wait".to_string(), serde_json::Value::Bool(b));
                    }
                    "--all" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--all`."))?
                        } else {
                            true
                        };
                        payload.insert("all".to_string(), serde_json::Value::Bool(b));
                    }
                    "--auto-save-intent" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("autoSaveIntent".to_string(), serde_json::Value::String(v));
                    }
                    "--intent" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("intent".to_string(), serde_json::Value::String(v));
                    }
                    "--params" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
                            agent_bad_args(format!("Invalid JSON for `--params`: {e}"))
                        })?;
                        payload.insert("params".to_string(), val);
                    }
                    "--step" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
                            agent_bad_args(format!("Invalid JSON for `--step`: {e}"))
                        })?;
                        payload.insert("step".to_string(), val);
                    }
                    "--steps" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
                            agent_bad_args(format!("Invalid JSON for `--steps`: {e}"))
                        })?;
                        payload.insert("steps".to_string(), val);
                    }
                    "--include-snapshot" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--include-snapshot`.")
                            })?
                        } else {
                            true
                        };
                        payload.insert("includeSnapshot".to_string(), serde_json::Value::Bool(b));
                    }
                    "--raw-json" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val).map_err(|_| {
                                agent_bad_args("Invalid boolean for `--raw-json`.")
                            })?
                        } else {
                            true
                        };
                        payload.insert("raw_json".to_string(), serde_json::Value::Bool(b));
                    }
                    "--op" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        payload.insert("op".to_string(), serde_json::Value::String(v.clone()));
                        step_obj.insert("op".to_string(), serde_json::Value::String(v));
                    }
                    "--ref" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("ref".to_string(), serde_json::Value::String(v));
                    }
                    "--selector" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("selector".to_string(), serde_json::Value::String(v));
                    }
                    "--resource-id" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("resourceId".to_string(), serde_json::Value::String(v));
                    }
                    "--content-desc" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("contentDesc".to_string(), serde_json::Value::String(v));
                    }
                    "--box" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("box".to_string(), serde_json::Value::String(v));
                    }
                    "--value" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("value".to_string(), serde_json::Value::String(v));
                    }
                    "--text" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("text".to_string(), serde_json::Value::String(v));
                    }
                    "--expected" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("expected".to_string(), serde_json::Value::String(v));
                    }
                    "--key" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("key".to_string(), serde_json::Value::String(v));
                    }
                    "--direction" => {
                        let v = need_agent_flag(&mut items, flag, inline_val)?;
                        step_obj.insert("direction".to_string(), serde_json::Value::String(v));
                    }
                    "--x" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: i64 = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--x` integer."))?;
                        step_obj.insert("x".to_string(), serde_json::json!(n));
                    }
                    "--y" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: i64 = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--y` integer."))?;
                        step_obj.insert("y".to_string(), serde_json::json!(n));
                    }
                    "--submit" => {
                        let b = if let Some(val) = inline_val {
                            parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid boolean for `--submit`."))?
                        } else {
                            true
                        };
                        step_obj.insert("submit".to_string(), serde_json::Value::Bool(b));
                    }
                    "--timeout-ms" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let n: u64 = raw
                            .parse()
                            .map_err(|_| agent_bad_args("Invalid `--timeout-ms` integer."))?;
                        step_obj.insert("timeoutMs".to_string(), serde_json::json!(n));
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent android {action}`."
                        )));
                    }
                    other => positionals.push(other.to_string()),
                }
            }

            if !step_obj.is_empty() && !payload.contains_key("step") {
                payload.insert("step".to_string(), serde_json::Value::Object(step_obj));
            }
            let mut pos_iter = positionals.into_iter();
            if let Some(first) = pos_iter.next() {
                match action {
                    "open" | "launch" => {
                        if first.contains("://") && !payload.contains_key("uri") {
                            payload.insert("uri".to_string(), serde_json::Value::String(first));
                        } else if first.to_ascii_lowercase().ends_with(".apk")
                            && !payload.contains_key("apkPath")
                        {
                            payload.insert("apkPath".to_string(), serde_json::Value::String(first));
                        } else if !payload.contains_key("package") {
                            payload.insert("package".to_string(), serde_json::Value::String(first));
                        }
                    }
                    "emulator" => {
                        let lower = first.to_ascii_lowercase();
                        if matches!(
                            lower.as_str(),
                            "list" | "start" | "stop" | "profiles" | "create" | "remove"
                        ) && !payload.contains_key("op")
                        {
                            payload.insert("op".to_string(), serde_json::Value::String(lower.clone()));
                            if let Some(second) = pos_iter.next() {
                                if lower == "create" && !payload.contains_key("profile") {
                                    payload.insert(
                                        "profile".to_string(),
                                        serde_json::Value::String(second),
                                    );
                                } else if !payload.contains_key("avd") {
                                    payload.insert(
                                        "avd".to_string(),
                                        serde_json::Value::String(second),
                                    );
                                }
                            }
                        } else if !payload.contains_key("avd") {
                            payload.insert("avd".to_string(), serde_json::Value::String(first));
                        }
                    }
                    "preview" => {
                        let lower = first.to_ascii_lowercase();
                        if matches!(
                            lower.as_str(),
                            "list" | "session" | "render" | "state" | "settings"
                        ) && !payload.contains_key("op")
                        {
                            payload.insert("op".to_string(), serde_json::Value::String(lower));
                        } else if !payload.contains_key("reference") {
                            payload.insert("reference".to_string(), serde_json::Value::String(first));
                        }
                    }
                    "replay" | "save_recipe" if !payload.contains_key("intent") => {
                        payload.insert("intent".to_string(), serde_json::Value::String(first));
                    }
                    _ if !payload.contains_key("device") => {
                        payload.insert("device".to_string(), serde_json::Value::String(first));
                    }
                    _ => {}
                }
            }

            let payload_json = serde_json::Value::Object(payload).to_string();
            Ok(AgentCommand::Tool(AgentToolCommand::Android { payload_json }))
        }
        ("show", raw_action) => {
            let (action, first_flag): (String, Option<&str>) = if raw_action.starts_with('-') {
                ("upsert".to_string(), Some(raw_action))
            } else {
                (raw_action.to_ascii_lowercase(), None)
            };
            let mut payload = serde_json::Map::new();
            if let Some(first) = first_flag {
                parse_show_token(first, &action, &mut items, &mut payload)?;
            }
            while let Some(next) = items.next() {
                parse_show_token(next, &action, &mut items, &mut payload)?;
            }

            let payload_json = serde_json::Value::Object(payload).to_string();
            Ok(AgentCommand::Tool(AgentToolCommand::Show {
                action,
                payload_json,
            }))
        }
        ("bg-task" | "bg_task", "run") => {
            let mut command = None;
            let mut cwd = None;
            let mut label = None;
            let mut wake_policy = None;
            let mut batch_group = None;
            let mut wait_for = None;
            let mut wait_ms = None;
            let mut timeout_ms = None;
            let mut max_chars = None;
            let mut positionals: Vec<String> = Vec::new();
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--command" | "--cmd" => {
                        command = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--cwd" => {
                        cwd = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--label" | "--title" => {
                        label = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--wake-policy" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        wake_policy = Some(normalize_wake_policy(&raw).ok_or_else(|| {
                            agent_bad_args(format!(
                                "Invalid `--wake-policy` value `{raw}`. Allowed: on_each, on_all, none."
                            ))
                        })?);
                    }
                    "--batch-group" => {
                        batch_group = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--wait-for" => {
                        wait_for = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--wait-ms" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed = raw
                            .parse::<u64>()
                            .ok()
                            .filter(|&n| n > 0)
                            .ok_or_else(|| agent_bad_args("Invalid `--wait-ms` positive integer."))?;
                        wait_ms = Some(parsed);
                    }
                    "--timeout-ms" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed = raw
                            .parse::<u64>()
                            .ok()
                            .filter(|&n| n > 0)
                            .ok_or_else(|| {
                                agent_bad_args("Invalid `--timeout-ms` positive integer.")
                            })?;
                        timeout_ms = Some(parsed);
                    }
                    "--max-chars" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed = raw
                            .parse::<usize>()
                            .ok()
                            .filter(|&n| n > 0)
                            .ok_or_else(|| {
                                agent_bad_args("Invalid `--max-chars` positive integer.")
                            })?;
                        max_chars = Some(parsed);
                    }
                    "--approved" => {}
                    "--" if inline_val.is_none() => {
                        positionals.extend(items.by_ref().map(|p| p.to_string()));
                    }
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent bg-task run`."
                        )));
                    }
                    other => positionals.push(other.to_string()),
                }
            }
            let command = command
                .or_else(|| {
                    if positionals.is_empty() {
                        None
                    } else {
                        Some(positionals.join(" "))
                    }
                })
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent bg-task run` requires a non-empty command."))?;
            Ok(AgentCommand::BgTaskRun {
                command,
                cwd: clean_opt_string(cwd),
                label: clean_opt_string(label),
                wake_policy,
                batch_group: clean_opt_string(batch_group),
                wait_for: clean_opt_string(wait_for),
                wait_ms,
                timeout_ms,
                max_chars,
            })
        }
        ("bg-task" | "bg_task", "list") => {
            let mut scope = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--scope" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        scope = Some(normalize_bg_task_scope(&raw).ok_or_else(|| {
                            agent_bad_args(format!(
                                "Invalid `--scope` value `{raw}`. Allowed: thread, all."
                            ))
                        })?);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent bg-task list`."
                        )));
                    }
                    other if scope.is_none() => {
                        scope = Some(normalize_bg_task_scope(other).ok_or_else(|| {
                            agent_bad_args(format!(
                                "Invalid `--scope` value `{other}`. Allowed: thread, all."
                            ))
                        })?);
                    }
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent bg-task list`."
                        )));
                    }
                }
            }
            Ok(AgentCommand::BgTaskList { scope })
        }
        ("bg-task" | "bg_task", "read") => {
            let mut task_id = None;
            let mut max_chars = None;
            let mut wait_for = None;
            let mut wait_ms = None;
            let mut timeout_ms = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--task-id" | "--id" => {
                        task_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--max-chars" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed = raw
                            .parse::<usize>()
                            .ok()
                            .filter(|&n| n > 0)
                            .ok_or_else(|| agent_bad_args("Invalid `--max-chars` positive integer."))?;
                        max_chars = Some(parsed);
                    }
                    "--wait-for" => {
                        wait_for = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--wait-ms" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed = raw
                            .parse::<u64>()
                            .ok()
                            .filter(|&n| n > 0)
                            .ok_or_else(|| agent_bad_args("Invalid `--wait-ms` positive integer."))?;
                        wait_ms = Some(parsed);
                    }
                    "--timeout-ms" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed = raw
                            .parse::<u64>()
                            .ok()
                            .filter(|&n| n > 0)
                            .ok_or_else(|| {
                                agent_bad_args("Invalid `--timeout-ms` positive integer.")
                            })?;
                        timeout_ms = Some(parsed);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent bg-task read`."
                        )));
                    }
                    other if task_id.is_none() => task_id = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent bg-task read`."
                        )));
                    }
                }
            }
            let task_id = task_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent bg-task read` requires `--task-id`."))?;
            Ok(AgentCommand::BgTaskRead {
                task_id,
                max_chars,
                wait_for: clean_opt_string(wait_for),
                wait_ms,
                timeout_ms,
            })
        }
        ("bg-task" | "bg_task", "write") => {
            let mut task_id = None;
            let mut input = None;
            let mut wait_for = None;
            let mut wait_ms = None;
            let mut timeout_ms = None;
            let mut max_chars = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--task-id" | "--id" => {
                        task_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--input" | "--text" => {
                        let val = match inline_val {
                            Some(v) => v.to_string(),
                            None => items
                                .next()
                                .ok_or_else(|| agent_bad_args(format!("Missing value for `{flag}`.")))?
                                .to_string(),
                        };
                        input = Some(val);
                    }
                    "--wait-for" => {
                        wait_for = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--wait-ms" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed = raw
                            .parse::<u64>()
                            .ok()
                            .filter(|&n| n > 0)
                            .ok_or_else(|| agent_bad_args("Invalid `--wait-ms` positive integer."))?;
                        wait_ms = Some(parsed);
                    }
                    "--timeout-ms" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed = raw
                            .parse::<u64>()
                            .ok()
                            .filter(|&n| n > 0)
                            .ok_or_else(|| {
                                agent_bad_args("Invalid `--timeout-ms` positive integer.")
                            })?;
                        timeout_ms = Some(parsed);
                    }
                    "--max-chars" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        let parsed = raw
                            .parse::<usize>()
                            .ok()
                            .filter(|&n| n > 0)
                            .ok_or_else(|| {
                                agent_bad_args("Invalid `--max-chars` positive integer.")
                            })?;
                        max_chars = Some(parsed);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent bg-task write`."
                        )));
                    }
                    other if task_id.is_none() => task_id = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent bg-task write`."
                        )));
                    }
                }
            }
            let task_id = task_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent bg-task write` requires `--task-id`."))?;
            let input = input
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent bg-task write` requires non-empty `--input`."))?;
            Ok(AgentCommand::BgTaskWrite {
                task_id,
                input,
                wait_for: clean_opt_string(wait_for),
                wait_ms,
                timeout_ms,
                max_chars,
            })
        }
        ("bg-task" | "bg_task", "stop") => {
            let mut task_id = None;
            let mut force = false;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--task-id" | "--id" | "--target" => {
                        task_id = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--force" => {
                        if let Some(val) = inline_val {
                            force = parse_bool_flag(val)
                                .map_err(|_| agent_bad_args("Invalid `--force` boolean."))?;
                        } else {
                            force = true;
                        }
                    }
                    "--no-force" if inline_val.is_none() => force = false,
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent bg-task stop`."
                        )));
                    }
                    other if task_id.is_none() => task_id = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent bg-task stop`."
                        )));
                    }
                }
            }
            let task_id = task_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent bg-task stop` requires `--task-id`."))?;
            Ok(AgentCommand::BgTaskStop { task_id, force })
        }
        ("bg-task" | "bg_task", "watch") => {
            let mut target = None;
            let mut label = None;
            let mut wake_policy = None;
            let mut batch_group = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--target" | "--task-id" | "--thread-id" | "--id" => {
                        target = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--label" | "--title" => {
                        label = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--wake-policy" => {
                        let raw = need_agent_flag(&mut items, flag, inline_val)?;
                        wake_policy = Some(normalize_wake_policy(&raw).ok_or_else(|| {
                            agent_bad_args(format!(
                                "Invalid `--wake-policy` value `{raw}`. Allowed: on_each, on_all, none."
                            ))
                        })?);
                    }
                    "--batch-group" => {
                        batch_group = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent bg-task watch`."
                        )));
                    }
                    other if target.is_none() => target = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent bg-task watch`."
                        )));
                    }
                }
            }
            let target = target
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent bg-task watch` requires `--target`."))?;
            Ok(AgentCommand::BgTaskWatch {
                target,
                label: clean_opt_string(label),
                wake_policy,
                batch_group: clean_opt_string(batch_group),
            })
        }
        ("bg-task" | "bg_task", "unwatch") => {
            let mut target = None;
            while let Some(next) = items.next() {
                let (flag, inline_val) = parse_run::split_flag(next);
                match flag {
                    "--target" | "--task-id" | "--thread-id" | "--id" => {
                        target = Some(need_agent_flag(&mut items, flag, inline_val)?);
                    }
                    "--approved" => {}
                    _ if next.starts_with('-') => {
                        return Err(agent_bad_args(format!(
                            "Unknown flag `{next}` for `agent bg-task unwatch`."
                        )));
                    }
                    other if target.is_none() => target = Some(other.to_string()),
                    other => {
                        return Err(agent_bad_args(format!(
                            "Unexpected argument `{other}` for `agent bg-task unwatch`."
                        )));
                    }
                }
            }
            let target = target
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| agent_bad_args("`agent bg-task unwatch` requires `--target`."))?;
            Ok(AgentCommand::BgTaskUnwatch { target })
        }
        _ => Err(agent_bad_args(format!(
            "Unknown agent command `agent {domain} {action}`."
        ))),
    }
}

#[cfg(test)]
mod swarm_parse_tests {
    use super::parse_campaign_cli_args;
    use super::parse_run::parse_args;
    use crate::dispatch::cli::types::{Command, SwarmCommand};

    fn owned(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_swarm_add_sharding_count_system_role_and_view() {
        let cmd_n = parse_args(&owned(&[
            "kite",
            "dispatch",
            "swarm",
            "add",
            "--name",
            "worker",
            "--n",
            "3",
            "--system-role",
            "worker",
            "--brief",
            "Audit crates",
        ]))
        .expect("swarm add --n 3");
        assert!(matches!(
            cmd_n,
            Command::Swarm(SwarmCommand::Add {
                count: Some(3),
                system_role: Some(ref sr),
                ..
            }) if sr == "worker"
        ));

        let cmd_tasks = parse_args(&owned(&[
            "kite",
            "dispatch",
            "swarm",
            "add",
            "--name",
            "slice",
            "--tasks",
            "a,b",
            "--system-role",
            "narrator",
        ]))
        .expect("swarm add --tasks a,b");
        assert!(matches!(
            cmd_tasks,
            Command::Swarm(SwarmCommand::Add {
                ref tasks,
                system_role: Some(ref sr),
                ..
            }) if tasks == &vec!["a".to_string(), "b".to_string()] && sr == "narrator"
        ));

        let cmd_view = parse_args(&owned(&[
            "kite",
            "dispatch",
            "swarm",
            "view",
            "--json",
            r#"{"headline":"Ready"}"#,
            "--html",
            "<div>ok</div>",
        ]))
        .expect("swarm view");
        assert_eq!(
            cmd_view,
            Command::Swarm(SwarmCommand::View {
                view_json: Some(r#"{"headline":"Ready"}"#.to_string()),
                view_html: Some("<div>ok</div>".to_string()),
            })
        );

        assert!(parse_args(&owned(&[
            "kite",
            "dispatch",
            "swarm",
            "add",
            "--name",
            "bad",
            "--n",
            "17",
            "--brief",
            "too many",
        ]))
        .is_err());
        assert!(parse_args(&owned(&[
            "kite",
            "dispatch",
            "swarm",
            "add",
            "--name",
            "bad",
            "--system-role",
            "admin",
            "--brief",
            "invalid role",
        ]))
        .is_err());

        let cmd_wait = parse_args(&owned(&[
            "kite",
            "dispatch",
            "swarm",
            "wait",
            "--since",
            "4",
            "--wait-for",
            "@parser,tester",
            "--wait-for",
            "sentinel",
            "--until",
            "all_settled",
            "--channel",
            "#backend",
            "--timeout-ms",
            "15000",
        ]))
        .expect("swarm wait barrier flags");
        assert_eq!(
            cmd_wait,
            Command::Swarm(SwarmCommand::Wait {
                since: 4,
                mentions_only: false,
                timeout_ms: 15000,
                wait_for: vec![
                    "parser".to_string(),
                    "tester".to_string(),
                    "sentinel".to_string(),
                ],
                until: Some("all_settled".to_string()),
                channel: Some("backend".to_string()),
            })
        );
        assert!(parse_args(&owned(&[
            "kite",
            "dispatch",
            "swarm",
            "wait",
            "--until",
            "bogus",
        ]))
        .is_err());

        let cmd_merge_default = parse_args(&owned(&["kite", "dispatch", "swarm", "merge", "hunter-1"]))
            .expect("swarm merge positional");
        assert_eq!(
            cmd_merge_default,
            Command::Swarm(SwarmCommand::Merge {
                name: "hunter-1".to_string(),
                cleanup: false,
            })
        );
        let cmd_merge_cleanup = parse_args(&owned(&[
            "kite",
            "dispatch",
            "swarm",
            "merge",
            "--name",
            "@hunter-2",
            "--cleanup",
        ]))
        .expect("swarm merge --cleanup");
        assert_eq!(
            cmd_merge_cleanup,
            Command::Swarm(SwarmCommand::Merge {
                name: "hunter-2".to_string(),
                cleanup: true,
            })
        );

        let cmd_analytics_default =
            parse_args(&owned(&["kite", "dispatch", "swarm", "analytics"]))
                .expect("swarm analytics default");
        assert_eq!(
            cmd_analytics_default,
            Command::Swarm(SwarmCommand::Analytics {
                min_count: None,
                json: false,
            })
        );
        let cmd_analytics_opts = parse_args(&owned(&[
            "kite",
            "dispatch",
            "swarm",
            "analytics",
            "--min-count",
            "3",
            "--json",
        ]))
        .expect("swarm analytics options");
        assert_eq!(
            cmd_analytics_opts,
            Command::Swarm(SwarmCommand::Analytics {
                min_count: Some(3),
                json: true,
            })
        );
    }

    #[test]
    fn parses_agent_tasks_project_and_odd_path_flags() {
        use crate::dispatch::cli::parse_agent_args;
        use crate::dispatch::cli::types::{AgentCommand, AgentToolCommand};

        let list_cmd = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "tasks",
            "list",
            "--state",
            "To Do",
            "--project",
            "proj-kite",
            "--odd-path",
            "odd/tasks/roadmap.md",
            "--limit",
            "15",
        ]))
        .expect("tasks list --project --odd-path");
        assert_eq!(
            list_cmd,
            AgentCommand::Tool(AgentToolCommand::TasksList {
                state: Some("To Do".to_string()),
                label: None,
                project: Some("proj-kite".to_string()),
                odd_path: Some("odd/tasks/roadmap.md".to_string()),
                limit: 15,
            })
        );

        let create_cmd = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "tasks",
            "create",
            "--title",
            "Add roadmap parser",
            "--project",
            "proj-kite",
            "--odd-path",
            "odd/tasks/roadmap.md",
        ]))
        .expect("tasks create --project --odd-path");
        assert_eq!(
            create_cmd,
            AgentCommand::Tool(AgentToolCommand::TasksCreate {
                title: "Add roadmap parser".to_string(),
                description: String::new(),
                state: None,
                priority: None,
                labels: Vec::new(),
                project: Some("proj-kite".to_string()),
                odd_path: Some("odd/tasks/roadmap.md".to_string()),
                source_agent: None,
                source_thread_id: None,
            })
        );

        let update_cmd = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "tasks",
            "update",
            "--id",
            "KITE-42",
            "--project",
            "proj-kite",
            "--odd-path",
            "odd/tasks/new.md",
        ]))
        .expect("tasks update --project --odd-path");
        assert_eq!(
            update_cmd,
            AgentCommand::Tool(AgentToolCommand::TasksUpdate {
                id: "KITE-42".to_string(),
                title: None,
                description: None,
                state: None,
                priority: None,
                labels: None,
                project: Some("proj-kite".to_string()),
                odd_path: Some("odd/tasks/new.md".to_string()),
            })
        );
    }

    #[test]
    fn parses_agent_memory_project_subcommands_and_aliases() {
        use crate::dispatch::cli::parse_agent_args;
        use crate::dispatch::cli::types::{AgentCommand, AgentToolCommand};

        assert_eq!(
            parse_agent_args(&owned(&[
                "kite",
                "agent",
                "memory",
                "read",
                "--target",
                "project",
                "--project-key",
                "kite-app",
            ]))
            .unwrap(),
            AgentCommand::Tool(AgentToolCommand::MemoryProjectContext {
                max_chars: 4_000,
                project_key: Some("kite-app".to_string()),
            })
        );

        assert_eq!(
            parse_agent_args(&owned(&[
                "kite",
                "agent",
                "memory",
                "add",
                "--target",
                "project",
                "--project-key",
                "kite-app",
                "--text",
                "FTS5 enabled",
            ]))
            .unwrap(),
            AgentCommand::Tool(AgentToolCommand::MemorySaveObservation {
                title: None,
                content: Some("FTS5 enabled".to_string()),
                obs_type: None,
                topic_key: None,
                source_ref: None,
                pinned: false,
                project_key: Some("kite-app".to_string()),
                session_id: None,
                agent_id: None,
            })
        );

        assert_eq!(
            parse_agent_args(&owned(&[
                "kite",
                "agent",
                "memory",
                "search",
                "--target",
                "project",
                "--project-key",
                "kite-app",
                "--query",
                "FTS5",
                "--limit",
                "5",
            ]))
            .unwrap(),
            AgentCommand::Tool(AgentToolCommand::MemorySearchProject {
                query: Some("FTS5".to_string()),
                obs_type: None,
                status: None,
                include_superseded: false,
                limit: 5,
                project_key: Some("kite-app".to_string()),
            })
        );

        for sub in ["save-observation", "save_observation"] {
            let cmd = parse_agent_args(&owned(&[
                "kite",
                "agent",
                "memory",
                sub,
                "--title",
                "Arch Note",
                "--content",
                "Use SQLite",
                "--obs-type",
                "decision",
                "--topic-key",
                "db/sqlite",
                "--source-ref",
                "odd/ROADMAP.md",
                "--pinned",
                "--project-key",
                "kite-app",
                "--session-id",
                "sess-9",
            ]))
            .unwrap();
            assert!(matches!(
                cmd,
                AgentCommand::Tool(AgentToolCommand::MemorySaveObservation { pinned: true, .. })
            ));
        }

        for sub in ["search-project", "search_project"] {
            let cmd = parse_agent_args(&owned(&[
                "kite",
                "agent",
                "memory",
                sub,
                "--query",
                "SQLite",
                "--obs-type",
                "decision",
                "--status",
                "active",
                "--include-superseded",
                "--limit",
                "12",
                "--project-key",
                "kite-app",
            ]))
            .unwrap();
            assert!(matches!(
                cmd,
                AgentCommand::Tool(AgentToolCommand::MemorySearchProject {
                    include_superseded: true,
                    limit: 12,
                    ..
                })
            ));
        }

        for sub in ["get-observation", "get_observation"] {
            assert!(matches!(
                parse_agent_args(&owned(&["kite", "agent", "memory", sub, "--id", "42", "--project-key", "kite-app"])).unwrap(),
                AgentCommand::Tool(AgentToolCommand::MemoryGetObservation { id: 42, .. })
            ));
        }

        for sub in ["project-context", "project_context"] {
            assert!(matches!(
                parse_agent_args(&owned(&["kite", "agent", "memory", sub, "--max-chars", "1200", "--project-key", "kite-app"])).unwrap(),
                AgentCommand::Tool(AgentToolCommand::MemoryProjectContext { max_chars: 1200, .. })
            ));
        }

        let rel = parse_agent_args(&owned(&[
            "kite",
            "agent",
            "memory",
            "relate",
            "--source-id",
            "2",
            "--target-id",
            "1",
            "--relation",
            "supersedes",
            "--reason",
            "Newer",
            "--evidence",
            "Commit 1",
            "--confidence",
            "0.9",
            "--project-key",
            "kite-app",
        ]))
        .unwrap();
        assert!(matches!(
            rel,
            AgentCommand::Tool(AgentToolCommand::MemoryRelate {
                source_id: 2,
                target_id: 1,
                confidence_bits: Some(_),
                ..
            })
        ));

        let pin = parse_agent_args(&owned(&[
            "kite",
            "agent",
            "memory",
            "pin",
            "--id",
            "7",
            "--pinned=false",
            "--project-key",
            "kite-app",
        ]))
        .unwrap();
        assert_eq!(
            pin,
            AgentCommand::Tool(AgentToolCommand::MemoryPin {
                id: 7,
                pinned: false,
                project_key: Some("kite-app".to_string()),
            })
        );

        for sub in ["review-queue", "review_queue"] {
            assert!(matches!(
                parse_agent_args(&owned(&["kite", "agent", "memory", sub, "--limit", "15", "--project-key", "kite-app"])).unwrap(),
                AgentCommand::Tool(AgentToolCommand::MemoryReviewQueue { limit: 15, .. })
            ));
        }

        for sub in ["mark-reviewed", "mark_reviewed"] {
            assert!(matches!(
                parse_agent_args(&owned(&["kite", "agent", "memory", sub, "--id", "7", "--project-key", "kite-app"])).unwrap(),
                AgentCommand::Tool(AgentToolCommand::MemoryMarkReviewed { id: 7, .. })
            ));
        }

        for sub in ["session-summary", "session_summary"] {
            assert!(matches!(
                parse_agent_args(&owned(&[
                    "kite",
                    "agent",
                    "memory",
                    sub,
                    "--session-id",
                    "s1",
                    "--title",
                    "Checkpoint",
                    "--content",
                    "Done",
                    "--project-key",
                    "kite-app",
                ]))
                .unwrap(),
                AgentCommand::Tool(AgentToolCommand::MemorySessionSummary { .. })
            ));
        }
    }

    #[test]
    fn parses_thread_watch_unwatch_teammate_watch_and_bg_task_commands() {
        use crate::dispatch::cli::parse_agent_args;
        use crate::dispatch::cli::types::AgentCommand;

        let launch_cmd = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "thread",
            "launch",
            "--prompt",
            "Run wave 2",
            "--watch",
            "--wake-policy",
            "on_all",
            "--batch-group",
            "wave2",
        ]))
        .expect("thread launch with watch flags");
        assert_eq!(
            launch_cmd,
            AgentCommand::ThreadLaunch {
                title: None,
                prompt: "Run wave 2".to_string(),
                workspace_id: None,
                host: None,
                provider: None,
                model: None,
                mode: None,
                effort: None,
                worktree: false,
                odd_path: None,
                open: false,
                orchestrate: false,
                watch: Some(true),
                wake_policy: Some("on_all".to_string()),
                batch_group: Some("wave2".to_string()),
            }
        );

        let watch_cmd = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "thread",
            "watch",
            "--thread-id",
            "thread:th-99",
            "--wake-policy",
            "on_each",
            "--batch-group",
            "grp-a",
            "--label",
            "Watcher 99",
        ]))
        .expect("thread watch");
        assert_eq!(
            watch_cmd,
            AgentCommand::ThreadWatch {
                thread_id: "th-99".to_string(),
                wake_policy: Some("on_each".to_string()),
                batch_group: Some("grp-a".to_string()),
                label: Some("Watcher 99".to_string()),
            }
        );

        let unwatch_cmd = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "thread",
            "unwatch",
            "--target",
            "thread:th-99",
        ]))
        .expect("thread unwatch");
        assert_eq!(
            unwatch_cmd,
            AgentCommand::ThreadUnwatch {
                target: "thread:th-99".to_string(),
            }
        );

        let tm_send = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "teammate",
            "send",
            "--target",
            "agent:po-1",
            "--message",
            "Sync status",
            "--no-watch",
        ]))
        .expect("teammate send --no-watch");
        assert_eq!(
            tm_send,
            AgentCommand::TeammateSend {
                target: "agent:po-1".to_string(),
                message: "Sync status".to_string(),
                watch: Some(false),
            }
        );

        let bg_run = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "bg-task",
            "run",
            "--command",
            "cargo test",
            "--cwd",
            "C:/repo",
            "--label",
            "Cargo tests",
            "--wake-policy",
            "on_all",
            "--batch-group",
            "ci",
        ]))
        .expect("bg-task run");
        assert_eq!(
            bg_run,
            AgentCommand::BgTaskRun {
                command: "cargo test".to_string(),
                cwd: Some("C:/repo".to_string()),
                label: Some("Cargo tests".to_string()),
                wake_policy: Some("on_all".to_string()),
                batch_group: Some("ci".to_string()),
                wait_for: None,
                wait_ms: None,
                timeout_ms: None,
                max_chars: None,
            }
        );

        let bg_run_wait = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "bg-task",
            "run",
            "--command",
            "npm run dev",
            "--wait-for",
            "port:5173",
            "--wait-ms",
            "250",
            "--timeout-ms",
            "5000",
            "--max-chars",
            "4096",
        ]))
        .expect("bg-task run --wait-for");
        assert_eq!(
            bg_run_wait,
            AgentCommand::BgTaskRun {
                command: "npm run dev".to_string(),
                cwd: None,
                label: None,
                wake_policy: None,
                batch_group: None,
                wait_for: Some("port:5173".to_string()),
                wait_ms: Some(250),
                timeout_ms: Some(5000),
                max_chars: Some(4096),
            }
        );

        let bg_list = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "bg-task",
            "list",
            "--scope",
            "all",
        ]))
        .expect("bg-task list");
        assert_eq!(
            bg_list,
            AgentCommand::BgTaskList {
                scope: Some("all".to_string()),
            }
        );

        let bg_read = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "bg-task",
            "read",
            "--task-id",
            "bg-1",
            "--max-chars",
            "4096",
            "--wait-for",
            "READY",
            "--wait-ms",
            "100",
            "--timeout-ms",
            "2000",
        ]))
        .expect("bg-task read");
        assert_eq!(
            bg_read,
            AgentCommand::BgTaskRead {
                task_id: "bg-1".to_string(),
                max_chars: Some(4096),
                wait_for: Some("READY".to_string()),
                wait_ms: Some(100),
                timeout_ms: Some(2000),
            }
        );

        let bg_write = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "bg-task",
            "write",
            "--task-id",
            "bg-1",
            "--input",
            "yes\n",
            "--wait-for",
            "Done",
            "--wait-ms",
            "150",
            "--timeout-ms",
            "3000",
            "--max-chars",
            "2048",
        ]))
        .expect("bg-task write");
        assert_eq!(
            bg_write,
            AgentCommand::BgTaskWrite {
                task_id: "bg-1".to_string(),
                input: "yes\n".to_string(),
                wait_for: Some("Done".to_string()),
                wait_ms: Some(150),
                timeout_ms: Some(3000),
                max_chars: Some(2048),
            }
        );

        let bg_stop = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "bg-task",
            "stop",
            "--task-id",
            "bg-1",
            "--force",
        ]))
        .expect("bg-task stop");
        assert_eq!(
            bg_stop,
            AgentCommand::BgTaskStop {
                task_id: "bg-1".to_string(),
                force: true,
            }
        );

        let bg_watch = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "bg-task",
            "watch",
            "--target",
            "session:term-5",
            "--label",
            "Dev server",
            "--wake-policy",
            "none",
            "--batch-group",
            "bg",
        ]))
        .expect("bg-task watch");
        assert_eq!(
            bg_watch,
            AgentCommand::BgTaskWatch {
                target: "session:term-5".to_string(),
                label: Some("Dev server".to_string()),
                wake_policy: Some("none".to_string()),
                batch_group: Some("bg".to_string()),
            }
        );

        let bg_unwatch = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "bg-task",
            "unwatch",
            "--target",
            "bg-1",
        ]))
        .expect("bg-task unwatch");
        assert_eq!(
            bg_unwatch,
            AgentCommand::BgTaskUnwatch {
                target: "bg-1".to_string(),
            }
        );

        assert!(parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "bg-task",
            "run",
            "--command",
            "echo hi",
            "--wake-policy",
            "bogus",
        ]))
        .is_err());
        assert!(parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "bg-task",
            "read",
            "--task-id",
            "bg-1",
            "--max-chars",
            "0",
        ]))
        .is_err());
    }

    #[test]
    fn parse_campaign_cli_args_supports_zero_config_actions() {
        let create = parse_campaign_cli_args(&owned(&[
            "create",
            "--goal",
            "Polish UX",
            "--workspace-id",
            "ws-1",
            "--node-id",
            "node-vps-1",
            "--debate-mode",
            "adaptive",
        ]))
        .unwrap();
        assert_eq!(create.action, "create");
        assert_eq!(create.goal.as_deref(), Some("Polish UX"));
        assert_eq!(create.workspace_id.as_deref(), Some("ws-1"));
        assert_eq!(create.node_id.as_deref(), Some("node-vps-1"));
        assert_eq!(create.debate_mode.as_deref(), Some("adaptive"));

        let draft = parse_campaign_cli_args(&owned(&[
            "draft-from-roadmap",
            "--module-slug",
            "core-ux",
            "--request-approval",
        ]))
        .unwrap();
        assert_eq!(draft.action, "draft-from-roadmap");
        assert_eq!(draft.module_slug.as_deref(), Some("core-ux"));
        assert!(draft.request_approval);

        let focus = parse_campaign_cli_args(&owned(&[
            "upsert-focus",
            "--campaign-id",
            "camp-1",
            "--title",
            "New Focus",
            "--odd-filters",
            "campaigns,roadmap",
        ]))
        .unwrap();
        assert_eq!(focus.action, "upsert-focus");
        assert_eq!(focus.campaign_id.as_deref(), Some("camp-1"));
        assert_eq!(focus.odd_filters, vec!["campaigns", "roadmap"]);

        let launch = parse_campaign_cli_args(&owned(&[
            "request-launch",
            "--campaign-id",
            "camp-1",
            "--message",
            "Ready",
        ]))
        .unwrap();
        assert_eq!(launch.action, "request-launch");
        assert_eq!(launch.message.as_deref(), Some("Ready"));

        let accept_all = parse_campaign_cli_args(&owned(&[
            "accept-all-ready",
            "--campaign-id",
            "camp-1",
        ]))
        .unwrap();
        assert_eq!(accept_all.action, "accept-all-ready");
        assert_eq!(accept_all.campaign_id.as_deref(), Some("camp-1"));
    }

    #[test]
    fn parse_agent_thread_transfer_pull_back_launch_host_and_routine_node_id() {
        use super::{parse_agent_args, AgentCommand};
        let launch_host = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "thread",
            "launch",
            "--prompt",
            "Verify on Ubuntu",
            "--host",
            "ubuntu-vps",
        ]))
        .expect("thread launch --host");
        assert_eq!(
            launch_host,
            AgentCommand::ThreadLaunch {
                title: None,
                prompt: "Verify on Ubuntu".to_string(),
                workspace_id: None,
                host: Some("ubuntu-vps".to_string()),
                provider: None,
                model: None,
                mode: None,
                effort: None,
                worktree: false,
                odd_path: None,
                open: false,
                orchestrate: false,
                watch: None,
                wake_policy: None,
                batch_group: None,
            }
        );

        let transfer = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "thread",
            "transfer",
            "--thread-id",
            "thread:th-10",
            "--host",
            "node-vps-1",
            "--target-workspace-id",
            "ws-r-1",
            "--no-dirty",
            "--worktree",
            "--port-mode",
            "raw",
            "--kickoff-prompt",
            "Run linux suite",
            "--title",
            "Ported Suite",
            "--no-watch",
            "--wake-policy",
            "on_all",
            "--batch-group",
            "w2",
        ]))
        .expect("thread transfer");
        assert_eq!(
            transfer,
            AgentCommand::ThreadTransfer {
                thread_id: Some("th-10".to_string()),
                host: "node-vps-1".to_string(),
                target_workspace_id: Some("ws-r-1".to_string()),
                include_dirty: Some(false),
                worktree: Some(true),
                port_mode: Some("raw".to_string()),
                kickoff_prompt: Some("Run linux suite".to_string()),
                title: Some("Ported Suite".to_string()),
                watch: Some(false),
                wake_policy: Some("on_all".to_string()),
                batch_group: Some("w2".to_string()),
            }
        );

        let transfer_default_tid = parse_agent_args(&owned(&[
            "kite",
            "agent",
            "thread",
            "transfer",
            "--host",
            "ubuntu-vps",
        ]))
        .expect("thread transfer without explicit thread_id");
        assert_eq!(
            transfer_default_tid,
            AgentCommand::ThreadTransfer {
                thread_id: None,
                host: "ubuntu-vps".to_string(),
                target_workspace_id: None,
                include_dirty: None,
                worktree: None,
                port_mode: None,
                kickoff_prompt: None,
                title: None,
                watch: None,
                wake_policy: None,
                batch_group: None,
            }
        );

        assert!(parse_agent_args(&owned(&[
            "kite", "agent", "thread", "transfer", "--thread-id", "th-10"
        ]))
        .is_err());

        let pull_back = parse_agent_args(&owned(&[
            "kite",
            "dispatch",
            "agent",
            "thread",
            "pull-back",
            "--target",
            "remote:node-vps-1:thread:th-r-5",
            "--workspace-id",
            "ws-local",
            "--include-dirty",
            "--no-worktree",
        ]))
        .expect("thread pull-back");
        assert_eq!(
            pull_back,
            AgentCommand::ThreadPullBack {
                target: "remote:node-vps-1:thread:th-r-5".to_string(),
                local_workspace_id: Some("ws-local".to_string()),
                include_dirty: Some(true),
                create_worktree: Some(false),
            }
        );

        let pull_back_underscore = parse_agent_args(&owned(&[
            "kite",
            "agent",
            "thread",
            "pull_back",
            "remote:ubuntu-vps:thread:th-r-6",
        ]))
        .expect("thread pull_back positional");
        assert_eq!(
            pull_back_underscore,
            AgentCommand::ThreadPullBack {
                target: "remote:ubuntu-vps:thread:th-r-6".to_string(),
                local_workspace_id: None,
                include_dirty: None,
                create_worktree: None,
            }
        );

        let routine = parse_agent_args(&owned(&[
            "kite",
            "agent",
            "routine",
            "create",
            "--name",
            "Nightly VPS",
            "--prompt",
            "Check tests",
            "--every",
            "7200",
            "--node-id",
            "node-vps-1",
        ]))
        .expect("routine create --node-id");
        assert_eq!(
            routine,
            AgentCommand::RoutineCreate {
                agent_id: None,
                name: "Nightly VPS".to_string(),
                prompt: "Check tests".to_string(),
                cadence_seconds: 7200,
                workspace_id: None,
                node_id: Some("node-vps-1".to_string()),
            }
        );
    }

    #[test]
    fn parses_thread_workspaces_and_set_workspace_subcommands() {
        use super::{is_agent_argv, parse_agent_args, AgentCommand};
        let owned = |xs: &[&str]| xs.iter().map(|s| s.to_string()).collect::<Vec<_>>();

        let ws_argv = owned(&["kite", "agent", "thread", "workspaces"]);
        assert!(is_agent_argv(&ws_argv));
        assert_eq!(parse_agent_args(&ws_argv).unwrap(), AgentCommand::ThreadWorkspaces);

        let set_argv = owned(&[
            "kite",
            "dispatch",
            "agent",
            "thread",
            "set-workspace",
            "--thread-id",
            "thread:th-42",
            "--workspace-id",
            "kite",
        ]);
        assert_eq!(
            parse_agent_args(&set_argv).unwrap(),
            AgentCommand::ThreadSetWorkspace {
                thread_id: Some("th-42".to_string()),
                workspace_id: "kite".to_string(),
            }
        );

        let set_self = owned(&["kite", "agent", "thread", "set_workspace", "C:/repos/kite-mobile"]);
        assert_eq!(
            parse_agent_args(&set_self).unwrap(),
            AgentCommand::ThreadSetWorkspace {
                thread_id: None,
                workspace_id: "C:/repos/kite-mobile".to_string(),
            }
        );

        assert!(parse_agent_args(&owned(&["kite", "agent", "thread", "set-workspace"])).is_err());
    }
}

