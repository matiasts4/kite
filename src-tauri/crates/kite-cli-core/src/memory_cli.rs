//! CLI command dispatchers for `kite ctx memory-mcp` and `kite ctx memory ...`.

use std::io::Write;
use std::path::{Path, PathBuf};

use kite_ctx::{
    now_unix_secs, run_memory_mcp_stdio, CompareObservationsInput, ConsolidateObservationsInput,
    ContextEngine, JudgeRelationInput, SaveObservationExtInput, SaveObservationInput,
    SearchObservationsFilter, UpdateObservationInput,
};
use serde_json::json;

pub fn print_memory_mcp_usage() {
    println!(
        "\
Usage: kite ctx memory-mcp [--cwd <dir>]

Runs the standalone JSON-RPC 2.0 MCP server for Kite Unified Memory over stdio
(supports both newline-delimited JSON-RPC and Content-Length framing)."
    );
}

pub fn print_memory_usage() {
    println!(
        "\
Usage: kite ctx memory <subcommand> [options]

Subcommands:
  current-project [--cwd <dir>] [--json]
  context [--project <key>] [--cwd <dir>] [--include-personal] [--max-chars <n>] [--json]
  search [query] [--project <key>] [--cwd <dir>] [--all-projects] [--scope <project|personal|global>] [--type <t>] [--status <s>] [--match-mode <all|any>] [--include-superseded] [--limit <n>] [--json]
  get <id> [--project <key>] [--json]
  save --title <t> --content <c> [--type <t>] [--scope <project|personal|global>] [--topic-key <k>] [--project <key>] [--cwd <dir>] [--session <id>] [--pinned] [--capture-prompt <text>] [--recovery-token <tok>] [--project-choice-reason <r>] [--json]
  update <id> [--title <t>] [--content <c>] [--type <t>] [--topic-key <k>] [--scope <s] [--status <s>] [--pinned|--unpinned] [--project <key>] [--json]
  timeline <id> [--before <n>] [--after <n>] [--project <key>] [--json]
  judge [list | <judgment_id> <relation>] [--reason <r>] [--evidence <e>] [--confidence <f>] [--actor <a>] [--model <m>] [--project <key>] [--limit <n>] [--json]
  compare <id_a> <id_b> <relation> [--confidence <f>] [--reason <r>] [--model <m>] [--actor <a>] [--project <key>] [--json]
  review [list | mark-reviewed <id>] [--project <key>] [--cwd <dir>] [--limit <n>] [--json]
  consolidate --ids <id1,id2,...> --title <t> --content <c> [--type <t>] [--topic-key <k>] [--scope <s>] [--project <key>] [--cwd <dir>] [--confirm] [--fingerprint <sha256>] [--json]
  merge-projects --from <key> [--from <key>...] --to <target> [--json]
  prompts [list | search [query] | save <content>] [--role <r>] [--session <id>] [--project <key>] [--cwd <dir>] [--limit <n>] [--json]
  capture-passive [content] [--content <text>] [--file <path>] [--source <s>] [--session <id>] [--project <key>] [--cwd <dir>] [--json]
  sessions [list | start <id> | summary <id> | end <id> | finalize <id>] [--title <t>] [--content <text>] [--agent <a>] [--project <key>] [--cwd <dir>] [--limit <n>] [--json]
  sync <--export | --import> [--cwd <repo_dir>] [--project <key>] [--json]
  import [db_path] [--db <path>] [--from <path>] [--project <key> | --to <key>] [--source-project <filter>] [--cwd <dir>] [--json]
  doctor [--project <key>] [--cwd <dir>] [--json]"
    );
}

/// Entry point for `kite ctx memory-mcp [--cwd <dir>]`.
pub fn run_memory_mcp_cli(args: &[String]) -> i32 {
    let mut cwd_arg: Option<PathBuf> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" | "help" => {
                print_memory_mcp_usage();
                return 0;
            }
            "--cwd" | "--directory" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    cwd_arg = Some(PathBuf::from(val));
                } else {
                    eprintln!("--cwd requires a directory path");
                    return 2;
                }
            }
            other => {
                eprintln!("Unknown option for `kite ctx memory-mcp`: {other}");
                print_memory_mcp_usage();
                return 2;
            }
        }
        i += 1;
    }

    let cwd = cwd_arg.unwrap_or_else(|| {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
    });
    let engine = match ContextEngine::open_default() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("failed to open context store: {err}");
            return 1;
        }
    };

    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    match run_memory_mcp_stdio(&engine, &cwd, stdin.lock(), stdout.lock()) {
        Ok(()) => 0,
        Err(err) => {
            eprintln!("memory-mcp stdio error: {err}");
            1
        }
    }
}

/// Entry point for `kite ctx memory <subcommand> [options]`.
pub fn run_memory_cli(args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        print_memory_usage();
        return 2;
    };
    if matches!(sub, "-h" | "--help" | "help") {
        print_memory_usage();
        return 0;
    }

    let engine = match ContextEngine::open_default() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("failed to open context store: {err}");
            return 1;
        }
    };
    run_memory_cli_with_engine(&engine, args)
}

/// Testable entry point operating directly against a provided [`ContextEngine`].
pub fn run_memory_cli_with_engine(engine: &ContextEngine, args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        print_memory_usage();
        return 2;
    };
    if matches!(sub, "-h" | "--help" | "help") {
        print_memory_usage();
        return 0;
    }

    let rest = &args[1..];
    match sub {
        "current-project" => cmd_current_project(engine, rest),
        "context" => cmd_context(engine, rest),
        "search" => cmd_search(engine, rest),
        "get" => cmd_get(engine, rest),
        "save" => cmd_save(engine, rest),
        "update" => cmd_update(engine, rest),
        "timeline" => cmd_timeline(engine, rest),
        "judge" => cmd_judge(engine, rest),
        "compare" => cmd_compare(engine, rest),
        "review" => cmd_review(engine, rest),
        "consolidate" => cmd_consolidate(engine, rest),
        "merge-projects" => cmd_merge_projects(engine, rest),
        "prompts" => cmd_prompts(engine, rest),
        "capture-passive" => cmd_capture_passive(engine, rest),
        "sessions" => cmd_sessions(engine, rest),
        "sync" => cmd_sync(engine, rest),
        "import" => cmd_import(engine, rest),
        "doctor" => cmd_doctor(engine, rest),
        other => {
            eprintln!("Unknown `kite ctx memory` subcommand: {other}");
            print_memory_usage();
            2
        }
    }
}

fn emit_json(value: &impl serde::Serialize) -> i32 {
    match serde_json::to_string_pretty(value) {
        Ok(s) => {
            println!("{s}");
            let _ = std::io::stdout().flush();
            0
        }
        Err(err) => {
            eprintln!("failed to serialize JSON: {err}");
            1
        }
    }
}

fn default_cwd(explicit: Option<&str>) -> PathBuf {
    if let Some(raw) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        PathBuf::from(raw)
    } else {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
    }
}

fn resolve_read_project(
    engine: &ContextEngine,
    explicit_project: Option<&str>,
    cwd: Option<&str>,
) -> Result<String, String> {
    if let Some(p) = explicit_project.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok(p.to_string());
    }
    let dir = default_cwd(cwd);
    let res = engine
        .project_memory()
        .resolve_project(&dir)
        .map_err(|e| e.to_string())?;
    if res.project_source == "ambiguous" {
        return Err(format!(
            "ambiguous_project under '{}': [{}] (recovery_token={})",
            res.cwd,
            res.available_projects.join(", "),
            res.recovery_token.as_deref().unwrap_or("")
        ));
    }
    res.project.ok_or_else(|| {
        format!(
            "could not resolve project from '{}'; specify --project <key>",
            dir.display()
        )
    })
}

fn require_flag_val<'a>(args: &'a [String], i: &mut usize, flag: &str) -> Result<&'a str, i32> {
    *i += 1;
    match args.get(*i) {
        Some(v) => Ok(v.as_str()),
        None => {
            eprintln!("{flag} requires a value");
            Err(2)
        }
    }
}

fn cmd_current_project(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut cwd: Option<String> = None;
    let mut as_json = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--cwd" | "--directory" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
        }
        i += 1;
    }

    let dir = default_cwd(cwd.as_deref());
    match engine.project_memory().resolve_project(&dir) {
        Ok(res) => {
            if as_json {
                emit_json(&res)
            } else {
                println!(
                    "project={} source={} known_in_db={} cwd={}",
                    res.project.as_deref().unwrap_or("<none>"),
                    res.project_source,
                    res.known_in_db,
                    res.cwd
                );
                if !res.available_projects.is_empty() {
                    println!("available_projects={}", res.available_projects.join(", "));
                }
                if let Some(tok) = res.recovery_token {
                    println!("recovery_token={tok}");
                }
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_context(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut include_personal = false;
    let mut max_chars: usize = 4000;
    let mut sessions_limit: usize = 5;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--include-personal" => include_personal = true,
            "--max-chars" => match require_flag_val(args, &mut i, "--max-chars") {
                Ok(v) => match v.parse::<usize>() {
                    Ok(n) => max_chars = n,
                    Err(_) => {
                        eprintln!("--max-chars requires a non-negative integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--sessions" | "--limit" => match require_flag_val(args, &mut i, "--limit") {
                Ok(v) => match v.parse::<usize>() {
                    Ok(n) => sessions_limit = n,
                    Err(_) => {
                        eprintln!("--limit requires a non-negative integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
        }
        i += 1;
    }

    let project_key = match resolve_read_project(engine, project.as_deref(), cwd.as_deref()) {
        Ok(pk) => pk,
        Err(err) => {
            if include_personal {
                String::new()
            } else {
                eprintln!("{err}");
                return 1;
            }
        }
    };

    let pm = engine.project_memory();
    let digest = match pm.get_unified_context_digest(&project_key, include_personal, max_chars) {
        Ok(d) => d,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };
    let sessions = if project_key.is_empty() {
        Vec::new()
    } else {
        pm.recent_sessions(&project_key, sessions_limit)
            .unwrap_or_default()
    };

    if as_json {
        emit_json(&json!({
            "digest": digest,
            "recentSessions": sessions
        }))
    } else {
        if digest.markdown.is_empty() {
            println!("No active memory entries for project '{}'.", digest.project_key);
        } else {
            println!("{}", digest.markdown);
        }
        if !sessions.is_empty() {
            println!("\nRecent sessions ({}):", sessions.len());
            for s in sessions {
                println!("  - [{}] {} ({})", s.session_id, s.title, s.summary);
            }
        }
        0
    }
}

fn cmd_search(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut query: Option<String> = None;
    let mut project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut all_projects = false;
    let mut scope: Option<String> = None;
    let mut obs_type: Option<String> = None;
    let mut status: Option<String> = None;
    let mut match_mode = "all".to_string();
    let mut include_superseded = false;
    let mut limit: usize = 20;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--query" | "-q" => match require_flag_val(args, &mut i, "--query") {
                Ok(v) => query = Some(v.to_string()),
                Err(code) => return code,
            },
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--all-projects" => all_projects = true,
            "--scope" => match require_flag_val(args, &mut i, "--scope") {
                Ok(v) => scope = Some(v.to_string()),
                Err(code) => return code,
            },
            "--type" => match require_flag_val(args, &mut i, "--type") {
                Ok(v) => obs_type = Some(v.to_string()),
                Err(code) => return code,
            },
            "--status" => match require_flag_val(args, &mut i, "--status") {
                Ok(v) => status = Some(v.to_string()),
                Err(code) => return code,
            },
            "--match-mode" => match require_flag_val(args, &mut i, "--match-mode") {
                Ok(v) => match_mode = v.to_string(),
                Err(code) => return code,
            },
            "--include-superseded" => include_superseded = true,
            "--limit" => match require_flag_val(args, &mut i, "--limit") {
                Ok(v) => match v.parse::<usize>() {
                    Ok(n) => limit = n,
                    Err(_) => {
                        eprintln!("--limit requires a non-negative integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => {
                if query.is_none() {
                    query = Some(pos.to_string());
                } else if let Some(ref mut existing) = query {
                    existing.push(' ');
                    existing.push_str(pos);
                }
            }
        }
        i += 1;
    }

    let project_key = if all_projects {
        project
    } else if scope.as_deref() == Some("personal") && project.is_none() && cwd.is_none() {
        None
    } else {
        match resolve_read_project(engine, project.as_deref(), cwd.as_deref()) {
            Ok(pk) => Some(pk),
            Err(err) => {
                eprintln!("{err}");
                return 1;
            }
        }
    };

    let filter = SearchObservationsFilter {
        project_key,
        all_projects,
        query,
        scope,
        obs_type,
        status,
        match_mode,
        include_superseded,
        limit,
    };
    match engine.project_memory().search_observations_filtered(filter) {
        Ok(rows) => {
            if as_json {
                emit_json(&rows)
            } else {
                if rows.is_empty() {
                    println!("No matching observations.");
                } else {
                    for o in rows {
                        let pin = if o.pinned { " [pinned]" } else { "" };
                        let rev = if o.needs_review { " [needs_review]" } else { "" };
                        println!(
                            "#{id} [{proj}] [{ty}]{pin}{rev} {title} — {summary}",
                            id = o.id,
                            proj = o.project_key,
                            ty = o.obs_type,
                            title = o.title,
                            summary = o.summary
                        );
                    }
                }
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_get(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut id: Option<i64> = None;
    let mut project: Option<String> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => match pos.parse::<i64>() {
                Ok(n) => id = Some(n),
                Err(_) => {
                    eprintln!("Invalid observation ID: {pos}");
                    return 2;
                }
            },
        }
        i += 1;
    }

    let Some(obs_id) = id else {
        eprintln!("Usage: kite ctx memory get <id> [--project <key>] [--json]");
        return 2;
    };

    match engine
        .project_memory()
        .get_observation_for_project(obs_id, project.as_deref())
    {
        Ok(Some(detail)) => {
            if as_json {
                emit_json(&detail)
            } else {
                let o = &detail.observation;
                println!(
                    "#{} [{}] [{}] ({}) rev={}\nTitle: {}\n\n{}",
                    o.id, o.project_key, o.obs_type, o.status, o.revision_count, o.title, o.content
                );
                if !detail.relations.is_empty() {
                    println!("\nRelations ({}):", detail.relations.len());
                    for r in &detail.relations {
                        println!(
                            "  - #{} -> #{} [{} / {}]: {}",
                            r.source_id, r.target_id, r.relation, r.judgment_status, r.reason
                        );
                    }
                }
                0
            }
        }
        Ok(None) => {
            eprintln!("Observation #{obs_id} not found");
            1
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_save(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut title = String::new();
    let mut content = String::new();
    let mut obs_type = "discovery".to_string();
    let mut scope = "project".to_string();
    let mut topic_key: Option<String> = None;
    let mut project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut session_id: Option<String> = None;
    let mut pinned = false;
    let mut status: Option<String> = None;
    let mut capture_prompt: Option<String> = None;
    let mut recovery_token: Option<String> = None;
    let mut project_choice_reason: Option<String> = None;
    let mut as_json = false;
    let mut positionals: Vec<String> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--title" => match require_flag_val(args, &mut i, "--title") {
                Ok(v) => title = v.to_string(),
                Err(code) => return code,
            },
            "--content" => match require_flag_val(args, &mut i, "--content") {
                Ok(v) => content = v.to_string(),
                Err(code) => return code,
            },
            "--type" => match require_flag_val(args, &mut i, "--type") {
                Ok(v) => obs_type = v.to_string(),
                Err(code) => return code,
            },
            "--scope" => match require_flag_val(args, &mut i, "--scope") {
                Ok(v) => scope = v.to_string(),
                Err(code) => return code,
            },
            "--topic-key" => match require_flag_val(args, &mut i, "--topic-key") {
                Ok(v) => topic_key = Some(v.to_string()),
                Err(code) => return code,
            },
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--session" => match require_flag_val(args, &mut i, "--session") {
                Ok(v) => session_id = Some(v.to_string()),
                Err(code) => return code,
            },
            "--status" => match require_flag_val(args, &mut i, "--status") {
                Ok(v) => status = Some(v.to_string()),
                Err(code) => return code,
            },
            "--capture-prompt" => match require_flag_val(args, &mut i, "--capture-prompt") {
                Ok(v) => capture_prompt = Some(v.to_string()),
                Err(code) => return code,
            },
            "--recovery-token" => match require_flag_val(args, &mut i, "--recovery-token") {
                Ok(v) => recovery_token = Some(v.to_string()),
                Err(code) => return code,
            },
            "--project-choice-reason" => {
                match require_flag_val(args, &mut i, "--project-choice-reason") {
                    Ok(v) => project_choice_reason = Some(v.to_string()),
                    Err(code) => return code,
                }
            }
            "--pinned" => pinned = true,
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => positionals.push(pos.to_string()),
        }
        i += 1;
    }

    if title.is_empty() && !positionals.is_empty() {
        title = positionals.remove(0);
    }
    if content.is_empty() && !positionals.is_empty() {
        content = positionals.join(" ");
    }
    if title.trim().is_empty() && content.trim().is_empty() {
        eprintln!("Usage: kite ctx memory save --title <t> --content <c> [options]");
        return 2;
    }

    let eff_cwd = default_cwd(cwd.as_deref());
    let input = SaveObservationExtInput {
        base: SaveObservationInput {
            project_key: project.unwrap_or_default(),
            scope,
            obs_type,
            topic_key,
            title,
            content,
            source_kind: "cli".to_string(),
            source_ref: "kite_ctx_memory_cli".to_string(),
            source_agent: None,
            session_id,
            pinned,
            status,
        },
        cwd: Some(eff_cwd.to_string_lossy().into_owned()),
        project_choice_reason,
        recovery_token,
        capture_prompt,
    };

    match engine.project_memory().save_observation_ext(input) {
        Ok(outcome) => {
            if as_json {
                emit_json(&outcome)
            } else {
                let verb = if outcome.created { "Created" } else { "Updated" };
                println!(
                    "{verb} observation #{} [{}] '{}' (judgment_required={}, pending={})",
                    outcome.observation.id,
                    outcome.observation.project_key,
                    outcome.observation.title,
                    outcome.judgment_required,
                    outcome.pending_judgments.len()
                );
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_update(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut id: Option<i64> = None;
    let mut project: Option<String> = None;
    let mut title: Option<String> = None;
    let mut content: Option<String> = None;
    let mut obs_type: Option<String> = None;
    let mut topic_key: Option<String> = None;
    let mut scope: Option<String> = None;
    let mut status: Option<String> = None;
    let mut pinned: Option<bool> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--title" => match require_flag_val(args, &mut i, "--title") {
                Ok(v) => title = Some(v.to_string()),
                Err(code) => return code,
            },
            "--content" => match require_flag_val(args, &mut i, "--content") {
                Ok(v) => content = Some(v.to_string()),
                Err(code) => return code,
            },
            "--type" => match require_flag_val(args, &mut i, "--type") {
                Ok(v) => obs_type = Some(v.to_string()),
                Err(code) => return code,
            },
            "--topic-key" => match require_flag_val(args, &mut i, "--topic-key") {
                Ok(v) => topic_key = Some(v.to_string()),
                Err(code) => return code,
            },
            "--scope" => match require_flag_val(args, &mut i, "--scope") {
                Ok(v) => scope = Some(v.to_string()),
                Err(code) => return code,
            },
            "--status" => match require_flag_val(args, &mut i, "--status") {
                Ok(v) => status = Some(v.to_string()),
                Err(code) => return code,
            },
            "--pinned" => pinned = Some(true),
            "--unpinned" | "--unpin" => pinned = Some(false),
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => match pos.parse::<i64>() {
                Ok(n) => id = Some(n),
                Err(_) => {
                    eprintln!("Invalid observation ID: {pos}");
                    return 2;
                }
            },
        }
        i += 1;
    }

    let Some(obs_id) = id else {
        eprintln!("Usage: kite ctx memory update <id> [--title ...] [--content ...] [options]");
        return 2;
    };

    match engine
        .project_memory()
        .update_observation(UpdateObservationInput {
            id: obs_id,
            expected_project_key: project,
            title,
            content,
            obs_type,
            topic_key,
            scope,
            status,
            pinned,
        }) {
        Ok(Some(obs)) => {
            if as_json {
                emit_json(&obs)
            } else {
                println!(
                    "Updated observation #{} rev={} '{}'",
                    obs.id, obs.revision_count, obs.title
                );
                0
            }
        }
        Ok(None) => {
            eprintln!("Observation #{obs_id} not found");
            1
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_timeline(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut id: Option<i64> = None;
    let mut project: Option<String> = None;
    let mut before: usize = 5;
    let mut after: usize = 5;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--before" => match require_flag_val(args, &mut i, "--before") {
                Ok(v) => match v.parse::<usize>() {
                    Ok(n) => before = n,
                    Err(_) => {
                        eprintln!("--before requires a non-negative integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--after" => match require_flag_val(args, &mut i, "--after") {
                Ok(v) => match v.parse::<usize>() {
                    Ok(n) => after = n,
                    Err(_) => {
                        eprintln!("--after requires a non-negative integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => match pos.parse::<i64>() {
                Ok(n) => id = Some(n),
                Err(_) => {
                    eprintln!("Invalid observation ID: {pos}");
                    return 2;
                }
            },
        }
        i += 1;
    }

    let Some(obs_id) = id else {
        eprintln!("Usage: kite ctx memory timeline <id> [--before <n>] [--after <n>] [--project <key>] [--json]");
        return 2;
    };

    match engine
        .project_memory()
        .get_timeline(obs_id, project.as_deref(), before, after)
    {
        Ok(Some(tl)) => {
            if as_json {
                emit_json(&tl)
            } else {
                println!(
                    "Timeline for #{} in '{}' ({} total):",
                    tl.focus.id, tl.project_key, tl.total_in_project
                );
                for o in &tl.before {
                    println!("  [before] #{} [{}] {}", o.id, o.obs_type, o.title);
                }
                println!(
                    "  [focus ] #{} [{}] {}",
                    tl.focus.id, tl.focus.obs_type, tl.focus.title
                );
                for o in &tl.after {
                    println!("  [after ] #{} [{}] {}", o.id, o.obs_type, o.title);
                }
                0
            }
        }
        Ok(None) => {
            eprintln!("Observation #{obs_id} not found");
            1
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_judge(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut judgment_id: Option<String> = None;
    let mut relation: Option<String> = None;
    let mut reason = String::new();
    let mut evidence = String::new();
    let mut confidence: Option<f64> = None;
    let mut actor: Option<String> = None;
    let mut model: Option<String> = None;
    let mut project: Option<String> = None;
    let mut limit: usize = 20;
    let mut list_only = false;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "list" if judgment_id.is_none() => list_only = true,
            "--id" | "--judgment-id" => match require_flag_val(args, &mut i, "--judgment-id") {
                Ok(v) => judgment_id = Some(v.to_string()),
                Err(code) => return code,
            },
            "--relation" => match require_flag_val(args, &mut i, "--relation") {
                Ok(v) => relation = Some(v.to_string()),
                Err(code) => return code,
            },
            "--reason" => match require_flag_val(args, &mut i, "--reason") {
                Ok(v) => reason = v.to_string(),
                Err(code) => return code,
            },
            "--evidence" => match require_flag_val(args, &mut i, "--evidence") {
                Ok(v) => evidence = v.to_string(),
                Err(code) => return code,
            },
            "--confidence" => match require_flag_val(args, &mut i, "--confidence") {
                Ok(v) => match v.parse::<f64>() {
                    Ok(c) => confidence = Some(c),
                    Err(_) => {
                        eprintln!("--confidence requires a float");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--actor" => match require_flag_val(args, &mut i, "--actor") {
                Ok(v) => actor = Some(v.to_string()),
                Err(code) => return code,
            },
            "--model" => match require_flag_val(args, &mut i, "--model") {
                Ok(v) => model = Some(v.to_string()),
                Err(code) => return code,
            },
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--limit" => match require_flag_val(args, &mut i, "--limit") {
                Ok(v) => match v.parse::<usize>() {
                    Ok(n) => limit = n,
                    Err(_) => {
                        eprintln!("--limit requires an integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => {
                if judgment_id.is_none() {
                    judgment_id = Some(pos.to_string());
                } else if relation.is_none() {
                    relation = Some(pos.to_string());
                } else {
                    eprintln!("Unexpected positional argument: {pos}");
                    return 2;
                }
            }
        }
        i += 1;
    }

    if list_only || (judgment_id.is_none() && relation.is_none()) {
        match engine
            .project_memory()
            .list_pending_judgments(project.as_deref(), limit)
        {
            Ok(list) => {
                if as_json {
                    emit_json(&list)
                } else {
                    if list.is_empty() {
                        println!("No pending relation judgments.");
                    } else {
                        for p in list {
                            println!(
                                "{} (#{} -> #{}) [{}]: {}",
                                p.sync_id, p.source_id, p.target_id, p.relation, p.reason
                            );
                        }
                    }
                    0
                }
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        }
    } else {
        let (Some(jid), Some(rel)) = (judgment_id, relation) else {
            eprintln!("Usage: kite ctx memory judge <judgment_id> <relation> [--reason ...] [--evidence ...] [--json]");
            return 2;
        };
        match engine
            .project_memory()
            .judge_pending_relation(JudgeRelationInput {
                judgment_id: jid,
                relation: rel,
                reason,
                evidence,
                confidence,
                actor,
                model_provenance: model,
                expected_project_key: project,
            }) {
            Ok(res) => {
                if as_json {
                    emit_json(&res)
                } else {
                    println!("{} (applied={})", res.message, res.applied);
                    if res.applied { 0 } else { 1 }
                }
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        }
    }
}

fn cmd_compare(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut id_a: Option<i64> = None;
    let mut id_b: Option<i64> = None;
    let mut relation: Option<String> = None;
    let mut confidence: f64 = 0.9;
    let mut reasoning = String::new();
    let mut model: Option<String> = None;
    let mut actor: Option<String> = None;
    let mut project: Option<String> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--a" | "--id-a" => match require_flag_val(args, &mut i, "--a") {
                Ok(v) => match v.parse::<i64>() {
                    Ok(n) => id_a = Some(n),
                    Err(_) => {
                        eprintln!("--a requires an integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--b" | "--id-b" => match require_flag_val(args, &mut i, "--b") {
                Ok(v) => match v.parse::<i64>() {
                    Ok(n) => id_b = Some(n),
                    Err(_) => {
                        eprintln!("--b requires an integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--relation" => match require_flag_val(args, &mut i, "--relation") {
                Ok(v) => relation = Some(v.to_string()),
                Err(code) => return code,
            },
            "--confidence" => match require_flag_val(args, &mut i, "--confidence") {
                Ok(v) => match v.parse::<f64>() {
                    Ok(c) => confidence = c,
                    Err(_) => {
                        eprintln!("--confidence requires a float");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--reason" | "--reasoning" => match require_flag_val(args, &mut i, "--reason") {
                Ok(v) => reasoning = v.to_string(),
                Err(code) => return code,
            },
            "--model" => match require_flag_val(args, &mut i, "--model") {
                Ok(v) => model = Some(v.to_string()),
                Err(code) => return code,
            },
            "--actor" => match require_flag_val(args, &mut i, "--actor") {
                Ok(v) => actor = Some(v.to_string()),
                Err(code) => return code,
            },
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => {
                if id_a.is_none() {
                    match pos.parse::<i64>() {
                        Ok(n) => id_a = Some(n),
                        Err(_) => {
                            eprintln!("Invalid id_a: {pos}");
                            return 2;
                        }
                    }
                } else if id_b.is_none() {
                    match pos.parse::<i64>() {
                        Ok(n) => id_b = Some(n),
                        Err(_) => {
                            eprintln!("Invalid id_b: {pos}");
                            return 2;
                        }
                    }
                } else if relation.is_none() {
                    relation = Some(pos.to_string());
                } else {
                    eprintln!("Unexpected positional argument: {pos}");
                    return 2;
                }
            }
        }
        i += 1;
    }

    let (Some(a), Some(b), Some(rel)) = (id_a, id_b, relation) else {
        eprintln!("Usage: kite ctx memory compare <id_a> <id_b> <relation> [--confidence <f>] [--reason <r>] [--json]");
        return 2;
    };

    match engine
        .project_memory()
        .compare_observations(CompareObservationsInput {
            id_a: a,
            id_b: b,
            relation: rel,
            confidence,
            reasoning,
            model,
            actor,
            expected_project_key: project,
        }) {
        Ok(res) => {
            if as_json {
                emit_json(&res)
            } else {
                println!(
                    "Compared #{} -> #{} as '{}' ({}, superseded={})",
                    a, b, res.relation.relation, res.sync_id, res.target_superseded
                );
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_review(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut action = "list".to_string();
    let mut obs_id: Option<i64> = None;
    let mut project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut limit: usize = 20;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "list" => action = "list".to_string(),
            "mark-reviewed" | "mark_reviewed" => action = "mark_reviewed".to_string(),
            "--mark-reviewed" => {
                action = "mark_reviewed".to_string();
                match require_flag_val(args, &mut i, "--mark-reviewed") {
                    Ok(v) => match v.parse::<i64>() {
                        Ok(n) => obs_id = Some(n),
                        Err(_) => {
                            eprintln!("--mark-reviewed requires an observation ID");
                            return 2;
                        }
                    },
                    Err(code) => return code,
                }
            }
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--limit" => match require_flag_val(args, &mut i, "--limit") {
                Ok(v) => match v.parse::<usize>() {
                    Ok(n) => limit = n,
                    Err(_) => {
                        eprintln!("--limit requires an integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => match pos.parse::<i64>() {
                Ok(n) => obs_id = Some(n),
                Err(_) => {
                    eprintln!("Unexpected argument: {pos}");
                    return 2;
                }
            },
        }
        i += 1;
    }

    if action == "mark_reviewed" {
        let Some(id) = obs_id else {
            eprintln!("Usage: kite ctx memory review mark-reviewed <id> [--project <key>] [--json]");
            return 2;
        };
        match engine
            .project_memory()
            .mark_reviewed_for_project(id, project.as_deref())
        {
            Ok(true) => {
                if as_json {
                    emit_json(&json!({ "id": id, "reviewed": true }))
                } else {
                    println!("Marked observation #{id} as reviewed.");
                    0
                }
            }
            Ok(false) => {
                eprintln!("Observation #{id} not found");
                1
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        }
    } else {
        let pk = match resolve_read_project(engine, project.as_deref(), cwd.as_deref()) {
            Ok(p) => p,
            Err(err) => {
                eprintln!("{err}");
                return 1;
            }
        };
        match engine
            .project_memory()
            .list_review_queue(&pk, now_unix_secs(), limit)
        {
            Ok(items) => {
                if as_json {
                    emit_json(&items)
                } else {
                    if items.is_empty() {
                        println!("No observations due for review in '{pk}'.");
                    } else {
                        for item in items {
                            println!("#{} [{}] {}", item.id, item.obs_type, item.title);
                        }
                    }
                    0
                }
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        }
    }
}

fn cmd_consolidate(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut source_ids: Vec<i64> = Vec::new();
    let mut title = String::new();
    let mut content = String::new();
    let mut obs_type: Option<String> = None;
    let mut topic_key: Option<String> = None;
    let mut scope: Option<String> = None;
    let mut pinned = false;
    let mut project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut confirm = false;
    let mut fingerprint: Option<String> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--ids" => match require_flag_val(args, &mut i, "--ids") {
                Ok(v) => {
                    for part in v.split(',') {
                        let trimmed = part.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        match trimmed.parse::<i64>() {
                            Ok(n) => source_ids.push(n),
                            Err(_) => {
                                eprintln!("Invalid observation ID in --ids: {trimmed}");
                                return 2;
                            }
                        }
                    }
                }
                Err(code) => return code,
            },
            "--title" => match require_flag_val(args, &mut i, "--title") {
                Ok(v) => title = v.to_string(),
                Err(code) => return code,
            },
            "--content" => match require_flag_val(args, &mut i, "--content") {
                Ok(v) => content = v.to_string(),
                Err(code) => return code,
            },
            "--type" => match require_flag_val(args, &mut i, "--type") {
                Ok(v) => obs_type = Some(v.to_string()),
                Err(code) => return code,
            },
            "--topic-key" => match require_flag_val(args, &mut i, "--topic-key") {
                Ok(v) => topic_key = Some(v.to_string()),
                Err(code) => return code,
            },
            "--scope" => match require_flag_val(args, &mut i, "--scope") {
                Ok(v) => scope = Some(v.to_string()),
                Err(code) => return code,
            },
            "--pinned" => pinned = true,
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--confirm" => confirm = true,
            "--fingerprint" => match require_flag_val(args, &mut i, "--fingerprint") {
                Ok(v) => fingerprint = Some(v.to_string()),
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => match pos.parse::<i64>() {
                Ok(n) => source_ids.push(n),
                Err(_) => {
                    eprintln!("Invalid observation ID: {pos}");
                    return 2;
                }
            },
        }
        i += 1;
    }

    if source_ids.len() < 2 || title.trim().is_empty() || content.trim().is_empty() {
        eprintln!(
            "Usage: kite ctx memory consolidate --ids <id1,id2,...> --title <t> --content <c> [--confirm --fingerprint <sha256>] [--json]"
        );
        return 2;
    }

    let project_key = match resolve_read_project(engine, project.as_deref(), cwd.as_deref()) {
        Ok(pk) => pk,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    match engine
        .project_memory()
        .consolidate_observations(ConsolidateObservationsInput {
            project_key,
            source_ids,
            title,
            content,
            obs_type,
            topic_key,
            scope,
            pinned,
            confirm,
            fingerprint,
            source_agent: None,
            session_id: None,
        }) {
        Ok(outcome) => {
            if as_json {
                emit_json(&outcome)
            } else {
                println!(
                    "{}\nfingerprint={}\napplied={} drift={}",
                    outcome.message, outcome.fingerprint, outcome.applied, outcome.drift_detected
                );
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_merge_projects(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut from_keys: Vec<String> = Vec::new();
    let mut to_key: Option<String> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--from" => match require_flag_val(args, &mut i, "--from") {
                Ok(v) => {
                    for part in v.split(',') {
                        let t = part.trim();
                        if !t.is_empty() {
                            from_keys.push(t.to_string());
                        }
                    }
                }
                Err(code) => return code,
            },
            "--to" | "--project" => match require_flag_val(args, &mut i, "--to") {
                Ok(v) => to_key = Some(v.to_string()),
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
        }
        i += 1;
    }

    let Some(target) = to_key else {
        eprintln!("Usage: kite ctx memory merge-projects --from <key> [--from <key>...] --to <target> [--json]");
        return 2;
    };
    if from_keys.is_empty() {
        eprintln!("--from requires at least one source project key");
        return 2;
    }

    match engine.project_memory().merge_projects(&from_keys, &target) {
        Ok(rep) => {
            if as_json {
                emit_json(&rep)
            } else {
                println!(
                    "Merged [{}] -> '{}': observations={}, sessions={}, prompts={}",
                    rep.merged_from.join(", "),
                    rep.target_project,
                    rep.moved_observations,
                    rep.moved_sessions,
                    rep.moved_prompts
                );
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_prompts(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut mode = "search".to_string();
    let mut text_arg: Option<String> = None;
    let mut role = "user".to_string();
    let mut session: Option<String> = None;
    let mut project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut limit: usize = 20;
    let mut as_json = false;

    let mut i = 0;
    if let Some(first) = args.first().map(String::as_str) {
        if matches!(first, "list" | "search" | "save") {
            mode = first.to_string();
            i = 1;
        }
    }

    while i < args.len() {
        match args[i].as_str() {
            "--query" | "--content" => match require_flag_val(args, &mut i, "--content") {
                Ok(v) => text_arg = Some(v.to_string()),
                Err(code) => return code,
            },
            "--role" => match require_flag_val(args, &mut i, "--role") {
                Ok(v) => role = v.to_string(),
                Err(code) => return code,
            },
            "--session" => match require_flag_val(args, &mut i, "--session") {
                Ok(v) => session = Some(v.to_string()),
                Err(code) => return code,
            },
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--limit" => match require_flag_val(args, &mut i, "--limit") {
                Ok(v) => match v.parse::<usize>() {
                    Ok(n) => limit = n,
                    Err(_) => {
                        eprintln!("--limit requires an integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => {
                if text_arg.is_none() {
                    text_arg = Some(pos.to_string());
                } else if let Some(ref mut existing) = text_arg {
                    existing.push(' ');
                    existing.push_str(pos);
                }
            }
        }
        i += 1;
    }

    if mode == "save" {
        let Some(content) = text_arg.filter(|s| !s.trim().is_empty()) else {
            eprintln!("Usage: kite ctx memory prompts save <content> [--role user] [--session <id>] [--project <key>] [--json]");
            return 2;
        };
        let eff_cwd = default_cwd(cwd.as_deref());
        let pk = match engine.project_memory().resolve_write_project(
            Some(&eff_cwd),
            project.as_deref(),
            None,
            None,
        ) {
            Ok(p) => p,
            Err(err) => {
                eprintln!("{err}");
                return 1;
            }
        };
        match engine
            .project_memory()
            .save_prompt(&pk, session.as_deref(), &role, &content)
        {
            Ok(prm) => {
                if as_json {
                    emit_json(&prm)
                } else {
                    println!("Saved prompt #{} [{}]", prm.id, prm.project_key);
                    0
                }
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        }
    } else {
        let pk = if project.is_some() || cwd.is_some() {
            match resolve_read_project(engine, project.as_deref(), cwd.as_deref()) {
                Ok(p) => Some(p),
                Err(err) => {
                    eprintln!("{err}");
                    return 1;
                }
            }
        } else {
            None
        };
        let q = if mode == "list" {
            None
        } else {
            text_arg.as_deref()
        };
        match engine
            .project_memory()
            .search_prompts(pk.as_deref(), q, session.as_deref(), limit)
        {
            Ok(rows) => {
                if as_json {
                    emit_json(&rows)
                } else {
                    if rows.is_empty() {
                        println!("No matching prompts.");
                    } else {
                        for p in rows {
                            println!("#{} [{}] ({}) {}", p.id, p.project_key, p.role, p.content);
                        }
                    }
                    0
                }
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        }
    }
}

fn cmd_capture_passive(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut content: Option<String> = None;
    let mut file_path: Option<String> = None;
    let mut source = "cli_passive_capture".to_string();
    let mut session: Option<String> = None;
    let mut project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--content" => match require_flag_val(args, &mut i, "--content") {
                Ok(v) => content = Some(v.to_string()),
                Err(code) => return code,
            },
            "--file" => match require_flag_val(args, &mut i, "--file") {
                Ok(v) => file_path = Some(v.to_string()),
                Err(code) => return code,
            },
            "--source" => match require_flag_val(args, &mut i, "--source") {
                Ok(v) => source = v.to_string(),
                Err(code) => return code,
            },
            "--session" => match require_flag_val(args, &mut i, "--session") {
                Ok(v) => session = Some(v.to_string()),
                Err(code) => return code,
            },
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => {
                if content.is_none() {
                    content = Some(pos.to_string());
                } else if let Some(ref mut existing) = content {
                    existing.push(' ');
                    existing.push_str(pos);
                }
            }
        }
        i += 1;
    }

    let body = if let Some(fp) = file_path {
        match std::fs::read_to_string(&fp) {
            Ok(s) => s,
            Err(err) => {
                eprintln!("failed to read '{fp}': {err}");
                return 1;
            }
        }
    } else if let Some(c) = content {
        c
    } else {
        eprintln!("Usage: kite ctx memory capture-passive --content <text> | --file <path> [--project <key>] [--json]");
        return 2;
    };

    let eff_cwd = default_cwd(cwd.as_deref());
    let pk = match engine.project_memory().resolve_write_project(
        Some(&eff_cwd),
        project.as_deref(),
        None,
        None,
    ) {
        Ok(p) => p,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    match engine
        .project_memory()
        .capture_passive(&pk, &body, &source, session.as_deref())
    {
        Ok(rep) => {
            if as_json {
                emit_json(&rep)
            } else {
                println!(
                    "Passive capture [{}]: extracted={} saved={} deduplicated={} blocked={}",
                    pk, rep.extracted, rep.saved, rep.deduplicated, rep.skipped_blocked
                );
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_sessions(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut action = "list".to_string();
    let mut session_id: Option<String> = None;
    let mut title: Option<String> = None;
    let mut content: Option<String> = None;
    let mut agent_id: Option<String> = None;
    let mut project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut limit: usize = 10;
    let mut as_json = false;

    let mut i = 0;
    if let Some(first) = args.first().map(String::as_str) {
        if matches!(first, "list" | "start" | "summary" | "end" | "finalize") {
            action = first.to_string();
            i = 1;
        }
    }

    while i < args.len() {
        match args[i].as_str() {
            "--session" | "--id" => match require_flag_val(args, &mut i, "--session") {
                Ok(v) => session_id = Some(v.to_string()),
                Err(code) => return code,
            },
            "--title" => match require_flag_val(args, &mut i, "--title") {
                Ok(v) => title = Some(v.to_string()),
                Err(code) => return code,
            },
            "--content" | "--summary" => match require_flag_val(args, &mut i, "--content") {
                Ok(v) => content = Some(v.to_string()),
                Err(code) => return code,
            },
            "--agent" => match require_flag_val(args, &mut i, "--agent") {
                Ok(v) => agent_id = Some(v.to_string()),
                Err(code) => return code,
            },
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--limit" => match require_flag_val(args, &mut i, "--limit") {
                Ok(v) => match v.parse::<usize>() {
                    Ok(n) => limit = n,
                    Err(_) => {
                        eprintln!("--limit requires an integer");
                        return 2;
                    }
                },
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => {
                if session_id.is_none() {
                    session_id = Some(pos.to_string());
                } else {
                    eprintln!("Unexpected positional argument: {pos}");
                    return 2;
                }
            }
        }
        i += 1;
    }

    let pm = engine.project_memory();
    match action.as_str() {
        "list" => {
            let pk = match resolve_read_project(engine, project.as_deref(), cwd.as_deref()) {
                Ok(p) => p,
                Err(err) => {
                    eprintln!("{err}");
                    return 1;
                }
            };
            match pm.recent_sessions(&pk, limit) {
                Ok(rows) => {
                    if as_json {
                        emit_json(&rows)
                    } else {
                        if rows.is_empty() {
                            println!("No sessions recorded for '{pk}'.");
                        } else {
                            for s in rows {
                                println!("[{}] {} — {}", s.session_id, s.title, s.summary);
                            }
                        }
                        0
                    }
                }
                Err(err) => {
                    eprintln!("{err}");
                    1
                }
            }
        }
        "start" => {
            let Some(sid) = session_id else {
                eprintln!("Usage: kite ctx memory sessions start <session_id> [--cwd <dir>] [--title <t>] [--json]");
                return 2;
            };
            let pk = match resolve_read_project(engine, project.as_deref(), cwd.as_deref()) {
                Ok(p) => p,
                Err(err) => {
                    eprintln!("{err}");
                    return 1;
                }
            };
            match pm.session_start(&sid, &pk, agent_id.as_deref(), title.as_deref()) {
                Ok(rec) => {
                    if as_json {
                        emit_json(&rec)
                    } else {
                        println!("Started session '{}' [{}]", rec.session_id, rec.project_key);
                        0
                    }
                }
                Err(err) => {
                    eprintln!("{err}");
                    1
                }
            }
        }
        "summary" => {
            let Some(sid) = session_id else {
                eprintln!("Usage: kite ctx memory sessions summary <session_id> --content <text> [--title <t>] [--json]");
                return 2;
            };
            let summary_text = content.unwrap_or_default();
            let eff_cwd = default_cwd(cwd.as_deref());
            let pk = match pm.resolve_write_project(
                Some(&eff_cwd),
                project.as_deref(),
                None,
                None,
            ) {
                Ok(p) => p,
                Err(err) => {
                    eprintln!("{err}");
                    return 1;
                }
            };
            match pm.save_session_summary(
                &sid,
                &pk,
                agent_id.as_deref(),
                title.as_deref().unwrap_or("Session Summary"),
                &summary_text,
            ) {
                Ok(rec) => {
                    if as_json {
                        emit_json(&rec)
                    } else {
                        println!("Saved summary for session '{}'", rec.session_id);
                        0
                    }
                }
                Err(err) => {
                    eprintln!("{err}");
                    1
                }
            }
        }
        "end" => {
            let Some(sid) = session_id else {
                eprintln!("Usage: kite ctx memory sessions end <session_id> [--content <summary>] [--json]");
                return 2;
            };
            match pm.session_end(&sid, content.as_deref()) {
                Ok(Some(rec)) => {
                    if as_json {
                        emit_json(&rec)
                    } else {
                        println!("Ended session '{}'", rec.session_id);
                        0
                    }
                }
                Ok(None) => {
                    eprintln!("Session '{sid}' not found");
                    1
                }
                Err(err) => {
                    eprintln!("{err}");
                    1
                }
            }
        }
        "finalize" => {
            let Some(sid) = session_id else {
                eprintln!("Usage: kite ctx memory sessions finalize <session_id> [--title <t>] [--content <summary>] [--json]");
                return 2;
            };
            match pm.session_finalize(&sid, title.as_deref(), content.as_deref().unwrap_or("")) {
                Ok(Some(rec)) => {
                    if as_json {
                        emit_json(&rec)
                    } else {
                        println!("Finalized session '{}'", rec.session_id);
                        0
                    }
                }
                Ok(None) => {
                    eprintln!("Session '{sid}' not found");
                    1
                }
                Err(err) => {
                    eprintln!("{err}");
                    1
                }
            }
        }
        other => {
            eprintln!("Unknown sessions action: {other}");
            2
        }
    }
}

fn cmd_sync(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut do_export = false;
    let mut do_import = false;
    let mut project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--export" | "export" => do_export = true,
            "--import" | "import" => do_import = true,
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
        }
        i += 1;
    }

    if do_export == do_import {
        eprintln!("Usage: kite ctx memory sync <--export | --import> [--cwd <repo_dir>] [--project <key>] [--json]");
        return 2;
    }

    let repo_dir = default_cwd(cwd.as_deref());
    let pk = match resolve_read_project(engine, project.as_deref(), cwd.as_deref()) {
        Ok(p) => p,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    if do_export {
        match engine
            .project_memory()
            .export_project_git_chunks(&pk, &repo_dir)
        {
            Ok(rep) => {
                if as_json {
                    emit_json(&rep)
                } else {
                    println!(
                        "Exported {} observation(s) and {} relation(s) to {} (skipped_non_project={})",
                        rep.exported_observations,
                        rep.exported_relations,
                        rep.memory_dir,
                        rep.skipped_non_project_scope
                    );
                    0
                }
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        }
    } else {
        match engine
            .project_memory()
            .import_project_git_chunks(&pk, &repo_dir)
        {
            Ok(rep) => {
                if as_json {
                    emit_json(&rep)
                } else {
                    println!(
                        "Imported {} new, {} updated, {} skipped observation(s), {} relation(s) for '{}'",
                        rep.imported_observations,
                        rep.updated_observations,
                        rep.skipped_observations,
                        rep.imported_relations,
                        rep.project_key
                    );
                    0
                }
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        }
    }
}

fn cmd_import(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut db_path: Option<String> = None;
    let mut project: Option<String> = None;
    let mut source_project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--db" | "--from" => match require_flag_val(args, &mut i, "--db") {
                Ok(v) => db_path = Some(v.to_string()),
                Err(code) => return code,
            },
            "--project" | "--to" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--source-project" => match require_flag_val(args, &mut i, "--source-project") {
                Ok(v) => source_project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => {
                if db_path.is_none() {
                    db_path = Some(pos.to_string());
                } else {
                    eprintln!("Unexpected positional argument: {pos}");
                    return 2;
                }
            }
        }
        i += 1;
    }

    let Some(db) = db_path else {
        eprintln!(
            "Usage: kite ctx memory import <db_path> [--project <target>] [--source-project <filter>] [--json]"
        );
        return 2;
    };
    let pk = match resolve_read_project(engine, project.as_deref(), cwd.as_deref()) {
        Ok(p) => p,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    match engine.project_memory().import_external_memory_db_detailed(
        Path::new(&db),
        &pk,
        source_project.as_deref(),
    ) {
        Ok(rep) => {
            if as_json {
                emit_json(&rep)
            } else {
                println!(
                    "Imported into '{}': observations={} (skipped={}), versions={}, sessions={}, relations={}, prompts={}, redacted={}",
                    pk,
                    rep.base.imported_observations,
                    rep.base.skipped_observations,
                    rep.imported_versions,
                    rep.base.imported_sessions,
                    rep.base.imported_relations,
                    rep.imported_prompts,
                    rep.base.redacted_count
                );
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_doctor(engine: &ContextEngine, args: &[String]) -> i32 {
    let mut project: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--project" => match require_flag_val(args, &mut i, "--project") {
                Ok(v) => project = Some(v.to_string()),
                Err(code) => return code,
            },
            "--cwd" => match require_flag_val(args, &mut i, "--cwd") {
                Ok(v) => cwd = Some(v.to_string()),
                Err(code) => return code,
            },
            "--json" => as_json = true,
            flag => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
        }
        i += 1;
    }

    let resolved_proj = if project.is_some() {
        project
    } else if let Some(ref dir) = cwd {
        engine
            .project_memory()
            .resolve_project(Path::new(dir))
            .ok()
            .and_then(|r| r.project)
    } else {
        None
    };

    match engine
        .project_memory()
        .diagnose_memory(resolved_proj.as_deref())
    {
        Ok(rep) => {
            if as_json {
                let code = emit_json(&rep);
                if code != 0 {
                    return code;
                }
            } else {
                println!(
                    "kite ctx memory doctor [{}] schema=v{} node={} seq={} obs={} prompts={}",
                    if rep.healthy { "OK" } else { "ERROR" },
                    rep.schema_version,
                    rep.node_id,
                    rep.change_seq,
                    rep.observation_count,
                    rep.prompt_count
                );
                for c in &rep.checks {
                    println!(
                        "  [{}] {}: {}",
                        c.status.to_ascii_uppercase(),
                        c.name,
                        c.detail
                    );
                }
            }
            if rep.healthy { 0 } else { 1 }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestDir(PathBuf);
    impl TestDir {
        fn new(prefix: &str) -> Self {
            let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let p = std::env::temp_dir().join(format!(
                "kite-mem-cli-{prefix}-{}-{seq}",
                std::process::id()
            ));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn s(items: &[&str]) -> Vec<String> {
        items.iter().map(|v| (*v).to_string()).collect()
    }

    #[test]
    fn memory_cli_end_to_end_subcommands() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let dir = TestDir::new("e2e");
        let repo = dir.path().join("demo-repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        let repo_str = repo.to_string_lossy().into_owned();

        assert_eq!(
            run_memory_cli_with_engine(&engine, &s(&["current-project", "--cwd", &repo_str, "--json"])),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&[
                    "save",
                    "--cwd",
                    &repo_str,
                    "--title",
                    "Cache architecture",
                    "--content",
                    "Use SQLite WAL with 5s busy timeout.",
                    "--type",
                    "architecture",
                    "--pinned",
                    "--json"
                ])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&[
                    "save",
                    "--cwd",
                    &repo_str,
                    "--title",
                    "Cache busy timeout tuning",
                    "--content",
                    "Keep busy_timeout at 5000ms for WAL writers.",
                    "--type",
                    "decision",
                    "--json"
                ])
            ),
            0
        );

        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["search", "SQLite", "--cwd", &repo_str, "--match-mode", "all", "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["context", "--cwd", &repo_str, "--include-personal", "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(&engine, &s(&["get", "1", "--project", "demo-repo", "--json"])),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["update", "1", "--title", "Cache architecture v2", "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["timeline", "2", "--before", "3", "--after", "3", "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(&engine, &s(&["judge", "list", "--project", "demo-repo", "--json"])),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["compare", "1", "2", "compatible", "--reason", "Aligned WAL policy", "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["prompts", "save", "Remember WAL timeout", "--cwd", &repo_str, "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["prompts", "search", "WAL", "--cwd", &repo_str, "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&[
                    "capture-passive",
                    "--cwd",
                    &repo_str,
                    "--content",
                    "## Key Learnings:\n- Always run git sync export on project scope only.\n",
                    "--json"
                ])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["sessions", "start", "cli-s1", "--cwd", &repo_str, "--title", "CLI Test", "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["sessions", "summary", "cli-s1", "--cwd", &repo_str, "--content", "All passed", "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["sessions", "finalize", "cli-s1", "--content", "Final", "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["sync", "--export", "--cwd", &repo_str, "--json"])
            ),
            0
        );
        assert!(repo.join(".kite").join("memory").join("manifest.json").is_file());
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["sync", "--import", "--cwd", &repo_str, "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["consolidate", "--ids", "1,2", "--title", "Unified WAL", "--content", "Single WAL policy", "--cwd", &repo_str, "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(
                &engine,
                &s(&["merge-projects", "--from", "demo-repo", "--to", "demo-merged", "--json"])
            ),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(&engine, &s(&["review", "list", "--project", "demo-merged", "--json"])),
            0
        );
        assert_eq!(
            run_memory_cli_with_engine(&engine, &s(&["doctor", "--project", "demo-merged", "--json"])),
            0
        );
    }
}
