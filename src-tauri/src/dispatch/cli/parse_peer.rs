use super::parse_cmd::need_flag;
use super::parse_run;
use super::types::SwarmCommand;
use crate::dispatch::types::DispatchError;

fn parse_bool(raw: &str) -> Result<bool, DispatchError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Ok(true),
        "false" | "0" | "no" => Ok(false),
        _ => Err(DispatchError::BadArgs),
    }
}

pub(super) fn parse_swarm_peer_command<'a>(
    sub: &str,
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Option<Result<SwarmCommand, DispatchError>> {
    let parsed = match sub {
        "radar" => parse_radar(items),
        "claim" => parse_claim(items),
        "inspect-peer" | "inspect_peer" => parse_inspect_peer(items),
        "check-overlap" | "check_overlap" => parse_check_overlap(items),
        _ => return None,
    };
    Some(parsed)
}

fn parse_radar<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<SwarmCommand, DispatchError> {
    let mut since_seq: Option<i64> = None;
    let mut max_tokens: Option<usize> = None;
    let mut json = false;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--since-seq" => {
                since_seq = Some(
                    need_flag(items, inline_val)?
                        .parse()
                        .map_err(|_| DispatchError::BadArgs)?,
                );
            }
            "--max-tokens" => {
                max_tokens = Some(
                    need_flag(items, inline_val)?
                        .parse()
                        .map_err(|_| DispatchError::BadArgs)?,
                );
            }
            "--json" => {
                json = if let Some(val) = inline_val {
                    parse_bool(val)?
                } else {
                    true
                };
            }
            _ => return Err(DispatchError::BadArgs),
        }
    }
    Ok(SwarmCommand::Radar {
        since_seq,
        max_tokens,
        json,
    })
}

fn parse_claim<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<SwarmCommand, DispatchError> {
    let mut kind = "path".to_string();
    let mut target: Option<String> = None;
    let mut mode = "write".to_string();
    let mut note: Option<String> = None;
    let mut tx_id: Option<String> = None;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--kind" => kind = need_flag(items, inline_val)?,
            "--target" | "--path" => target = Some(need_flag(items, inline_val)?),
            "--glob" => {
                kind = "glob".to_string();
                target = Some(need_flag(items, inline_val)?);
            }
            "--symbol" => {
                kind = "symbol".to_string();
                target = Some(need_flag(items, inline_val)?);
            }
            "--mode" => mode = need_flag(items, inline_val)?,
            "--note" => note = Some(need_flag(items, inline_val)?),
            "--tx" | "--tx-id" => tx_id = Some(need_flag(items, inline_val)?),
            _ => return Err(DispatchError::BadArgs),
        }
    }
    let target = target
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or(DispatchError::BadArgs)?;
    Ok(SwarmCommand::Claim {
        kind,
        target,
        mode,
        note,
        tx_id,
    })
}

fn parse_inspect_peer<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<SwarmCommand, DispatchError> {
    let mut tx_id: Option<String> = None;
    let mut mode = "summary".to_string();
    let mut file: Option<String> = None;
    let mut start_line: Option<usize> = None;
    let mut end_line: Option<usize> = None;
    let mut max_bytes: Option<usize> = None;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--tx" | "--tx-id" => tx_id = Some(need_flag(items, inline_val)?),
            "--mode" => mode = need_flag(items, inline_val)?,
            "--file" => {
                mode = "file".to_string();
                file = Some(need_flag(items, inline_val)?);
            }
            "--start-line" => {
                start_line = Some(
                    need_flag(items, inline_val)?
                        .parse()
                        .map_err(|_| DispatchError::BadArgs)?,
                );
            }
            "--end-line" => {
                end_line = Some(
                    need_flag(items, inline_val)?
                        .parse()
                        .map_err(|_| DispatchError::BadArgs)?,
                );
            }
            "--max-bytes" => {
                max_bytes = Some(
                    need_flag(items, inline_val)?
                        .parse()
                        .map_err(|_| DispatchError::BadArgs)?,
                );
            }
            _ => return Err(DispatchError::BadArgs),
        }
    }
    let tx_id = tx_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or(DispatchError::BadArgs)?;
    Ok(SwarmCommand::InspectPeer {
        tx_id,
        mode,
        file,
        start_line,
        end_line,
        max_bytes,
    })
}

fn parse_check_overlap<'a>(
    items: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<SwarmCommand, DispatchError> {
    let mut tx_id: Option<String> = None;
    let mut paths: Vec<String> = Vec::new();
    let mut pre_land = false;
    while let Some(next) = items.next() {
        let (flag, inline_val) = parse_run::split_flag(next);
        match flag {
            "--tx" | "--tx-id" => tx_id = Some(need_flag(items, inline_val)?),
            "--paths" | "--path" => {
                for part in need_flag(items, inline_val)?.split(',') {
                    let clean = part.trim();
                    if !clean.is_empty() {
                        paths.push(clean.to_string());
                    }
                }
            }
            "--pre-land" => {
                pre_land = if let Some(val) = inline_val {
                    parse_bool(val)?
                } else {
                    true
                };
            }
            _ => return Err(DispatchError::BadArgs),
        }
    }
    Ok(SwarmCommand::CheckOverlap {
        tx_id,
        paths,
        pre_land,
    })
}
