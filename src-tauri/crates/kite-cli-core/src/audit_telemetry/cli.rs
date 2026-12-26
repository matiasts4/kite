//! CLI entry point for `kite audit <on|off|status|clear|report>`.

use crate::audit_telemetry::config::{
    resolve_audit_config_path, resolve_audit_db_path, set_audit_enabled,
};
use crate::audit_telemetry::report_render::{render_report_json, render_report_markdown};
use crate::audit_telemetry::report_systems::build_forensic_report;
use crate::audit_telemetry::report_types::AuditReportOptions;
use crate::audit_telemetry::store::{clear_audit_db, inspect_audit_db_status};
use std::path::PathBuf;

fn print_usage() {
    eprintln!(
        "Usage: kite audit <command> [options]\n\
         \n\
         Commands:\n\
         \x20 on                       Enable forensic flight recorder (discrete event logging)\n\
         \x20 off                      Disable forensic flight recorder (zero overhead)\n\
         \x20 status [--json]          Show toggle state, isolated DB path, size, and event counts\n\
         \x20 clear                    Delete isolated ~/.kite/audit-telemetry.db safely\n\
         \x20 report [options]         Generate cross-DB forensic report (read-only)\n\
         \n\
         Report options:\n\
         \x20 --days <N>               Lookback window in days (default: 7)\n\
         \x20 --all                    Include all recorded history\n\
         \x20 --format <md|json>       Output format (default: md)\n\
         \x20 --provider <name>        Filter consumption & compaction views by provider\n\
         \x20 --kite-db <path>         Override kite.sqlite path\n\
         \x20 --ctx-db <path>          Override kite-ctx ctx.db path\n\
         \x20 --audit-db <path>        Override audit-telemetry.db path"
    );
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ReportFormat {
    Markdown,
    Json,
}

pub(crate) fn parse_report_args(args: &[String]) -> Result<(AuditReportOptions, ReportFormat), String> {
    let mut opts = AuditReportOptions::default();
    let mut format = ReportFormat::Markdown;
    let mut i = 0usize;
    while i < args.len() {
        let arg = args[i].as_str();
        match arg {
            "--all" => {
                opts.days = None;
                i += 1;
            }
            "--json" => {
                format = ReportFormat::Json;
                i += 1;
            }
            "--days" => {
                let raw = args
                    .get(i + 1)
                    .ok_or_else(|| "missing value for --days".to_string())?;
                let parsed: u32 = raw
                    .parse()
                    .map_err(|_| format!("invalid --days value: {raw}"))?;
                opts.days = if parsed == 0 { None } else { Some(parsed) };
                i += 2;
            }
            "--format" => {
                let raw = args
                    .get(i + 1)
                    .ok_or_else(|| "missing value for --format".to_string())?;
                format = match raw.trim().to_ascii_lowercase().as_str() {
                    "md" | "markdown" => ReportFormat::Markdown,
                    "json" => ReportFormat::Json,
                    other => return Err(format!("invalid --format value '{other}' (expected md|json)")),
                };
                i += 2;
            }
            "--provider" => {
                let raw = args
                    .get(i + 1)
                    .ok_or_else(|| "missing value for --provider".to_string())?;
                let trimmed = raw.trim();
                if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("all") {
                    opts.provider_filter = Some(trimmed.to_string());
                }
                i += 2;
            }
            "--kite-db" => {
                let raw = args
                    .get(i + 1)
                    .ok_or_else(|| "missing value for --kite-db".to_string())?;
                opts.kite_db_override = Some(PathBuf::from(raw));
                i += 2;
            }
            "--ctx-db" => {
                let raw = args
                    .get(i + 1)
                    .ok_or_else(|| "missing value for --ctx-db".to_string())?;
                opts.ctx_db_override = Some(PathBuf::from(raw));
                i += 2;
            }
            "--audit-db" => {
                let raw = args
                    .get(i + 1)
                    .ok_or_else(|| "missing value for --audit-db".to_string())?;
                opts.audit_db_override = Some(PathBuf::from(raw));
                i += 2;
            }
            other if other.starts_with("--days=") => {
                let raw = &other["--days=".len()..];
                let parsed: u32 = raw
                    .parse()
                    .map_err(|_| format!("invalid --days value: {raw}"))?;
                opts.days = if parsed == 0 { None } else { Some(parsed) };
                i += 1;
            }
            other if other.starts_with("--format=") => {
                let raw = &other["--format=".len()..];
                format = match raw.trim().to_ascii_lowercase().as_str() {
                    "md" | "markdown" => ReportFormat::Markdown,
                    "json" => ReportFormat::Json,
                    other => return Err(format!("invalid --format value '{other}' (expected md|json)")),
                };
                i += 1;
            }
            other if other.starts_with("--provider=") => {
                let raw = other["--provider=".len()..].trim();
                if !raw.is_empty() && !raw.eq_ignore_ascii_case("all") {
                    opts.provider_filter = Some(raw.to_string());
                }
                i += 1;
            }
            other => return Err(format!("unknown option for kite audit report: {other}")),
        }
    }
    Ok((opts, format))
}

pub fn run_audit_cli(args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        print_usage();
        return 2;
    };

    match sub {
        "on" | "enable" => match set_audit_enabled(true) {
            Ok(cfg) => {
                println!(
                    "kite audit: ENABLED (config: {}, db: {}, updatedAtMs: {})",
                    resolve_audit_config_path().display(),
                    resolve_audit_db_path().display(),
                    cfg.updated_at_ms
                );
                0
            }
            Err(err) => {
                eprintln!("kite audit on failed: {err}");
                1
            }
        },
        "off" | "disable" => match set_audit_enabled(false) {
            Ok(cfg) => {
                println!(
                    "kite audit: DISABLED — zero runtime overhead (config: {}, updatedAtMs: {})",
                    resolve_audit_config_path().display(),
                    cfg.updated_at_ms
                );
                0
            }
            Err(err) => {
                eprintln!("kite audit off failed: {err}");
                1
            }
        },
        "status" => {
            let as_json = args.iter().any(|a| a == "--json" || a == "--format=json");
            let snap = inspect_audit_db_status();
            if as_json {
                match serde_json::to_string_pretty(&snap) {
                    Ok(s) => println!("{s}"),
                    Err(err) => {
                        eprintln!("kite audit status serialize failed: {err}");
                        return 1;
                    }
                }
            } else {
                let state = if snap.enabled { "ON" } else { "OFF" };
                let env_note = match snap.env_override {
                    Some(v) => format!(" (env override KITE_AUDIT_TELEMETRY={v})"),
                    None => String::new(),
                };
                println!("kite audit status: {state}{env_note}");
                println!("  config:      {}", snap.config_path);
                println!(
                    "  audit db:    {} ({})",
                    snap.db_path,
                    if snap.db_exists {
                        format!("{} bytes", snap.db_bytes)
                    } else {
                        "not created".to_string()
                    }
                );
                println!("  compactions: {}", snap.compaction_events);
                println!("  spaces:      {}", snap.space_events);
            }
            0
        }
        "clear" | "reset" => match clear_audit_db() {
            Ok(true) => {
                println!(
                    "kite audit: cleared isolated DB {}",
                    resolve_audit_db_path().display()
                );
                0
            }
            Ok(false) => {
                println!(
                    "kite audit: nothing to clear ({} does not exist)",
                    resolve_audit_db_path().display()
                );
                0
            }
            Err(err) => {
                eprintln!("kite audit clear failed: {err}");
                1
            }
        },
        "report" => match parse_report_args(&args[1..]) {
            Ok((opts, format)) => {
                let report = build_forensic_report(&opts);
                match format {
                    ReportFormat::Markdown => {
                        print!("{}", render_report_markdown(&report));
                        0
                    }
                    ReportFormat::Json => match render_report_json(&report) {
                        Ok(json) => {
                            println!("{json}");
                            0
                        }
                        Err(err) => {
                            eprintln!("kite audit report failed: {err}");
                            1
                        }
                    },
                }
            }
            Err(err) => {
                eprintln!("kite audit report: {err}");
                print_usage();
                2
            }
        },
        "help" | "--help" | "-h" => {
            print_usage();
            0
        }
        other => {
            eprintln!("Unknown kite audit command: {other}");
            print_usage();
            2
        }
    }
}
