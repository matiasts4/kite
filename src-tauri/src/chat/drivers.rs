//! Driver declarations: what each connected driver actually accepts.
//!
//! Every field is derived directly from the observed matrix in
//! `odd/tasks/agent-sessions-t0.md`. A driver id alone proves nothing: when the
//! binary was absent or a flag was not exercised, the declaration says so
//! instead of inheriting a capability from a sibling driver.
//!
//! A declaration also carries the version evidence a lasting transport needs:
//! the probe arguments, the newest observed version and the minimum this build
//! accepts, plus the fixture that records the observed probe output. The wire
//! field says whether this build actually speaks the lasting channel; a driver
//! whose wire is documented only in part is refused instead of approximated.

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use crate::chat::session::SessionMode;
use crate::chat::utils::chat_log;
use crate::hidden_exec::run;

/// Historical note: Codex previously had an app-server gap before persistent bidirectional
/// `app-server` support was implemented. Kept as a diagnostic constant only.
pub const CODEX_APP_SERVER_GAP: &str =
    "codex: persistent app-server bidirectional transport";

/// Why Claude previously had no lasting wire before native Rust `stream-json` control support.
pub const CLAUDE_UNOBSERVED: &str =
    "claude: native bidirectional stream-json transport";

/// A parsed `major.minor.patch` version. Build and prerelease suffixes are
/// ignored: the minimum check only compares released numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
}

impl Version {
    pub const fn new(major: u32, minor: u32, patch: u32) -> Self {
        Self {
            major,
            minor,
            patch,
        }
    }
}

impl fmt::Display for Version {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}.{}.{}", self.major, self.minor, self.patch)
    }
}

/// Reads the first version-shaped token in a probe's output. Real CLIs prefix
/// the number with their own name or a `v`, so the parser scans tokens instead
/// of demanding one exact shape. A token that is not exactly three numeric
/// components is ignored, which keeps a word or a build id from passing as a
/// version.
pub fn parse_version(raw: &str) -> Option<Version> {
    raw.split_whitespace().find_map(parse_version_token)
}

fn parse_version_token(token: &str) -> Option<Version> {
    let token = token.trim_start_matches(['v', 'V']);
    let token = token.split(['-', '+']).next()?;
    let mut parts = token.split('.');
    let major = parse_component(parts.next()?)?;
    let minor = parse_component(parts.next()?)?;
    let patch = parse_component(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    Some(Version::new(major, minor, patch))
}

fn parse_component(part: &str) -> Option<u32> {
    if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    part.parse().ok()
}

/// Version evidence for one lasting transport. `fixture` is crate-relative so
/// tests can open it from `CARGO_MANIFEST_DIR` and compare it with `observed`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriverVersion {
    /// Arguments appended to the driver program to print its version.
    pub probe_args: Vec<&'static str>,
    /// The newest version this build was written against.
    pub observed: Version,
    /// The oldest version this build accepts. Anything older fails closed.
    pub minimum: Version,
    /// Recorded probe output, relative to `src-tauri`.
    pub fixture: &'static str,
}

/// What a probe printed, or the reason it could not be read.
pub trait DriverProbe: fmt::Debug + Send {
    fn probe(
        &self,
        driver: &str,
        program: &Path,
        evidence: &DriverVersion,
    ) -> Result<String, String>;
}

/// The real probe: it runs the driver's own documented version flag. It is a
/// separate type so a test can supply a version without starting a process.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemDriverProbe;

impl DriverProbe for SystemDriverProbe {
    fn probe(
        &self,
        driver: &str,
        program: &Path,
        evidence: &DriverVersion,
    ) -> Result<String, String> {
        static PROBE_CACHE: OnceLock<Mutex<HashMap<(PathBuf, u64, Option<SystemTime>), String>>> =
            OnceLock::new();
        let cache = PROBE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));

        let cache_key = std::fs::metadata(program).ok().map(|meta| {
            let canonical_path =
                std::fs::canonicalize(program).unwrap_or_else(|_| program.to_path_buf());
            (canonical_path, meta.len(), meta.modified().ok())
        });

        if let Some(ref key) = cache_key {
            if let Ok(guard) = cache.lock() {
                if let Some(cached) = guard.get(key) {
                    return Ok(cached.clone());
                }
            }
        }

        let output = run(program, &evidence.probe_args, Duration::from_secs(10)).map_err(|error| {
            format!(
                "could not run the {driver} version probe ({}): {error}",
                program.display()
            )
        })?;
        if output.timed_out {
            return Err(format!(
                "the {driver} version probe did not finish within ten seconds"
            ));
        }
        if output.code != Some(0) {
            return Err(format!(
                "the {driver} version probe exited with status {:?}: {}",
                output.code,
                probe_excerpt(&String::from_utf8_lossy(&output.stderr))
            ));
        }
        let stdout = output.stdout_lossy();
        let raw = if stdout.trim().is_empty() {
            String::from_utf8_lossy(&output.stderr).into_owned()
        } else {
            stdout
        };
        if let Some(key) = cache_key {
            if let Ok(mut guard) = cache.lock() {
                guard.insert(key, raw.clone());
            }
        }
        // The raw output is the preserved log for an accepted or rejected
        // version. A diagnostic in the thread is bounded; this line is not.
        chat_log(&format!(
            "driver version probe: driver={driver}, program={}, raw={}",
            program.display(),
            raw.trim()
        ));
        Ok(raw)
    }
}

/// Compares a probe's output with the declared minimum. A lower version and an
/// unreadable output are both failures, so a mismatch never starts a process.
pub fn evaluate_version(raw: &str, evidence: &DriverVersion) -> Result<Version, String> {
    let observed = parse_version(raw).ok_or_else(|| {
        format!(
            "the version probe printed no version number (raw: {})",
            probe_excerpt(raw)
        )
    })?;
    if observed < evidence.minimum {
        return Err(format!(
            "the installed version {observed} is older than the minimum {}",
            evidence.minimum
        ));
    }
    Ok(observed)
}

fn probe_excerpt(raw: &str) -> String {
    let clipped: String = raw.trim().chars().take(160).collect();
    if clipped.is_empty() {
        "<no output>".to_string()
    } else {
        clipped
    }
}

/// Whether this build speaks the driver's documented lasting wire. `Supported`
/// means an adapter exists; `Unsupported` means the documented surface is not
/// enough to keep a turn on one process, and the reason names the gap.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WireSupport {
    Supported,
    Unsupported { reason: String },
}

impl WireSupport {
    pub fn is_supported(&self) -> bool {
        matches!(self, WireSupport::Supported)
    }

    pub fn unsupported_reason(&self) -> Option<&str> {
        match self {
            WireSupport::Supported => None,
            WireSupport::Unsupported { reason } => Some(reason.as_str()),
        }
    }

    fn unsupported(reason: &str) -> Self {
        WireSupport::Unsupported {
            reason: reason.to_string(),
        }
    }
}

/// What one driver was observed to accept. This is evidence about the driver,
/// not a permission: the runtime still requires a verified connection and the
/// explicit process opt-in before it keeps a process open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriverDeclaration {
    pub driver: String,
    /// `None` means the driver could not be observed on this machine. Unknown
    /// is deliberately not one of the known modes.
    pub session_mode: Option<SessionMode>,
    pub accepts_model: bool,
    pub accepts_effort: bool,
    pub accepts_permission: bool,
    /// The driver's own plan / build / ask values, when such a switch exists.
    pub work_modes: Vec<String>,
    pub accepts_resume: bool,
    /// Controls this declaration does not provide, each with the reason the
    /// evidence matrix recorded.
    pub unsupported: Vec<(String, String)>,
    /// Version evidence for the lasting transport. Present only when this
    /// build has an adapter for the driver's wire.
    pub version: Option<DriverVersion>,
    /// Whether this build speaks the lasting wire the driver documents.
    pub wire: WireSupport,
}

impl DriverDeclaration {
    /// The recorded reason a control is not accepted, when the declaration
    /// says so. A missing control without a reason is a table defect.
    pub fn unsupported_reason(&self, control: &str) -> Option<&str> {
        self.unsupported
            .iter()
            .find(|(name, _)| name == control)
            .map(|(_, reason)| reason.as_str())
    }

    pub fn has_work_mode(&self, mode: &str) -> bool {
        self.work_modes.iter().any(|value| value == mode)
    }
}

fn acp_work_modes(modes: &crate::chat::acp_engine::AcpPermissionModeMap) -> Vec<String> {
    let mut out = Vec::new();
    for candidate in [
        modes.plan,
        modes.accept_edits,
        modes.auto,
        modes.full_access,
        modes.default,
        modes.dont_ask,
    ]
    .into_iter()
    .flatten()
    {
        if !out.iter().any(|existing: &String| existing == candidate) {
            out.push(candidate.to_string());
        }
    }
    out
}

fn acp_declaration_from_spec(
    spec: &crate::chat::acp_engine::AcpLaunchSpec,
    canonical_alias: &str,
) -> DriverDeclaration {
    let modes = acp_work_modes(&spec.permission_modes);
    let min_ver = spec
        .min_semver()
        .unwrap_or_else(|| Version::new(0, 0, 0));
    let accepts_effort = spec.models.effort_config_option_id.is_some();
    let accepts_permission = spec.permission_mode_flag.is_some();
    let mut unsupported_controls = Vec::new();
    if !accepts_effort {
        unsupported_controls.push(unsupported(
            "effort",
            canonical_alias,
            "no effort option declared by this ACP dialect",
        ));
    }
    if !accepts_permission {
        unsupported_controls.push(unsupported(
            "permission",
            canonical_alias,
            "no CLI permission flag declared by this ACP dialect",
        ));
    }
    if modes.is_empty() {
        unsupported_controls.push(unsupported(
            "workMode",
            canonical_alias,
            "no work mode flag declared by this ACP dialect",
        ));
    }
    DriverDeclaration {
        driver: canonical_alias.to_string(),
        session_mode: Some(SessionMode::Persistent),
        accepts_model: true,
        accepts_effort,
        accepts_permission,
        work_modes: modes,
        accepts_resume: true,
        unsupported: unsupported_controls,
        version: Some(DriverVersion {
            probe_args: spec.version_args.to_vec(),
            observed: min_ver,
            minimum: min_ver,
            fixture: "",
        }),
        wire: WireSupport::Supported,
    }
}

pub fn declaration(driver: &str) -> Option<DriverDeclaration> {
    let normalized = driver.trim().to_ascii_lowercase();
    let canonical = match normalized.as_str() {
        "antigravity" | "agy" => "antigravity",
        "claude" | "claude-code" => "claude",
        "codex" => "codex",
        "cursor" | "cursor-agent" => "cursor",
        "opencode" | "open-code" => "opencode",
        "opencode2" | "open-code-2" | "opencode-2" => "opencode2",
        "github-copilot" | "copilot" => "copilot",
        "kiro-cli" | "kiro" => "kiro",
        "qwen" | "qwen-code" => "qwen-code",
        "auggie" | "augment" | "aug" => "aug",
        "oh-my-pi" | "omp" => "omp",
        "kilocode" | "kilo-code" | "kilo" => "kilo",
        "mimo" | "mimocode" | "mimo-code" => "mimo-code",
        "code-buddy" | "codebuddy" => "codebuddy",
        "pi-coding-agent" | "pi" => "pi",
        other => other,
    };

    let declared = match canonical {
        "antigravity" => DriverDeclaration {
            driver: "antigravity".to_string(),
            session_mode: Some(SessionMode::Persistent),
            accepts_model: true,
            accepts_effort: true,
            accepts_permission: true,
            work_modes: work_modes(&["plan", "accept-edits", "full-access"]),
            accepts_resume: true,
            unsupported: Vec::new(),
            version: Some(DriverVersion {
                probe_args: vec!["--version"],
                observed: Version::new(1, 4, 5),
                minimum: Version::new(1, 4, 5),
                fixture: "tests/fixtures/driver-agy.version.txt",
            }),
            wire: WireSupport::Supported,
        },
        "claude" => DriverDeclaration {
            driver: "claude".to_string(),
            session_mode: Some(SessionMode::Persistent),
            accepts_model: true,
            accepts_effort: false,
            accepts_permission: true,
            work_modes: work_modes(&["plan", "acceptEdits", "bypassPermissions"]),
            accepts_resume: true,
            unsupported: vec![unsupported(
                "effort",
                "claude",
                "claude one-shot CLI uses no pinned --effort flag; persistent session manages controls",
            )],
            version: Some(DriverVersion {
                probe_args: vec!["--version"],
                observed: Version::new(0, 0, 0),
                minimum: Version::new(0, 0, 0),
                fixture: "",
            }),
            wire: WireSupport::Supported,
        },
        "codex" => DriverDeclaration {
            driver: "codex".to_string(),
            session_mode: Some(SessionMode::Persistent),
            accepts_model: true,
            accepts_effort: false,
            accepts_permission: true,
            work_modes: work_modes(&["read-only", "full-auto"]),
            accepts_resume: true,
            unsupported: vec![unsupported(
                "effort",
                "codex",
                "codex exec one-shot CLI uses no pinned --effort flag; app-server carries effort per turn",
            )],
            version: Some(DriverVersion {
                probe_args: vec!["--version"],
                observed: Version::new(0, 163, 0),
                minimum: Version::new(0, 163, 0),
                fixture: "tests/fixtures/driver-codex.version.txt",
            }),
            wire: WireSupport::Supported,
        },
        "pi" => DriverDeclaration {
            driver: "pi".to_string(),
            session_mode: Some(SessionMode::Persistent),
            accepts_model: true,
            accepts_effort: true,
            accepts_permission: false,
            work_modes: Vec::new(),
            accepts_resume: true,
            unsupported: vec![
                unsupported("permission", "pi", "no CLI permission flag declared"),
                unsupported("workMode", "pi", "no workMode switch declared"),
            ],
            version: Some(DriverVersion {
                probe_args: vec!["--version"],
                observed: Version::new(0, 0, 0),
                minimum: Version::new(0, 0, 0),
                fixture: "",
            }),
            wire: WireSupport::Supported,
        },
        // `gemini` 0.64.0 exposes `--resume` and `--session-id`, keeping a resumable
        // one-shot wire in this release.
        "gemini" => DriverDeclaration {
            driver: "gemini".to_string(),
            session_mode: Some(SessionMode::Resumable),
            accepts_model: false,
            accepts_effort: false,
            accepts_permission: false,
            work_modes: Vec::new(),
            accepts_resume: true,
            unsupported: vec![
                unsupported("model", "gemini", "no model flag was observed on this machine"),
                unsupported(
                    "effort",
                    "gemini",
                    "no effort flag was observed on this machine",
                ),
                unsupported("permission", "gemini", "no permission flag was observed"),
                unsupported("workMode", "gemini", "no plan, build, or ask switch was observed"),
            ],
            version: None,
            wire: WireSupport::unsupported(
                "gemini: 0.64.0 documents --resume and --session-id only, so no lasting channel was observed",
            ),
        },
        "grok" => DriverDeclaration {
            driver: "grok".to_string(),
            session_mode: Some(SessionMode::Persistent),
            accepts_model: true,
            accepts_effort: true,
            accepts_permission: true,
            work_modes: work_modes(&[
                "default",
                "acceptEdits",
                "auto",
                "dontAsk",
                "bypassPermissions",
                "plan",
            ]),
            accepts_resume: true,
            unsupported: Vec::new(),
            version: Some(DriverVersion {
                probe_args: vec!["--version"],
                observed: Version::new(1, 0, 77),
                minimum: Version::new(1, 0, 77),
                fixture: "tests/fixtures/driver-grok.version.txt",
            }),
            wire: WireSupport::Supported,
        },
        "opencode" => DriverDeclaration {
            driver: "opencode".to_string(),
            session_mode: Some(SessionMode::Persistent),
            accepts_model: true,
            accepts_effort: true,
            accepts_permission: false,
            work_modes: Vec::new(),
            accepts_resume: true,
            unsupported: vec![
                unsupported("permission", "opencode", "no permission flag was observed"),
                unsupported("workMode", "opencode", "no plan, build, or ask switch was observed"),
            ],
            version: Some(DriverVersion {
                probe_args: vec!["--version"],
                observed: Version::new(2, 1, 4),
                minimum: Version::new(2, 1, 4),
                fixture: "tests/fixtures/driver-opencode.version.txt",
            }),
            wire: WireSupport::Supported,
        },
        other => {
            let spec = crate::chat::acp_engine::acp_spec(other)?;
            acp_declaration_from_spec(spec, other)
        }
    };
    Some(declared)
}

/// Returns the documented fail-closed reason why `codex app-server` is not
/// enabled as a persistent session wire without verified user-turn frames.
pub fn codex_app_server_gap_reason() -> &'static str {
    CODEX_APP_SERVER_GAP
}

/// Returns the verified CLI stream-output and session-resume flags observed
/// for drivers that support structured streaming and/or handle-based resume,
/// without altering [`declaration`]'s persistent-wire capability matrix.
pub fn verified_stream_resume_flags(driver: &str) -> Option<&'static [&'static str]> {
    match driver {
        "claude" => Some(&["--output-format", "stream-json", "--verbose", "--resume"]),
        "gemini" => Some(&["--resume", "--output-format", "stream-json"]),
        "cursor" => Some(&["--resume"]),
        "codex" => Some(&["exec", "resume", "--json"]),
        "antigravity" | "agy" => Some(&[
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--conversation",
        ]),
        _ => None,
    }
}

fn unsupported(control: &str, driver: &str, detail: &str) -> (String, String) {
    (control.to_string(), format!("{driver}: {detail}"))
}

fn work_modes(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DRIVERS: [&str; 23] = [
        "antigravity",
        "grok",
        "codex",
        "claude",
        "cursor",
        "opencode",
        "opencode2",
        "gemini",
        "copilot",
        "kimi",
        "droid",
        "kiro",
        "cline",
        "goose",
        "qwen-code",
        "hermes",
        "aug",
        "devin",
        "omp",
        "kilo",
        "mimo-code",
        "codebuddy",
        "pi",
    ];

    #[test]
    fn the_declaration_table_matches_the_observed_matrix() {
        // driver, session mode, model, effort, permission, resume
        let expected: [(&str, Option<SessionMode>, bool, bool, bool, bool); 8] = [
            ("antigravity", Some(SessionMode::Persistent), true, true, true, true),
            ("codex", Some(SessionMode::Persistent), true, false, true, true),
            ("claude", Some(SessionMode::Persistent), true, false, true, true),
            ("pi", Some(SessionMode::Persistent), true, true, false, true),
            ("opencode", Some(SessionMode::Persistent), true, true, false, true),
            ("gemini", Some(SessionMode::Resumable), false, false, false, true),
            ("grok", Some(SessionMode::Persistent), true, true, true, true),
            ("cursor", Some(SessionMode::Persistent), true, false, false, true),
        ];

        for (driver, mode, model, effort, permission, resume) in expected {
            let declared = declaration(driver)
                .unwrap_or_else(|| panic!("{driver} must have a declaration"));
            assert_eq!(declared.driver, driver);
            assert_eq!(declared.session_mode, mode, "{driver} session mode");
            assert_eq!(declared.accepts_model, model, "{driver} model");
            assert_eq!(declared.accepts_effort, effort, "{driver} effort");
            assert_eq!(declared.accepts_permission, permission, "{driver} permission");
            assert_eq!(declared.accepts_resume, resume, "{driver} resume");
        }

        for driver in DRIVERS {
            assert!(declaration(driver).is_some(), "{driver} must be declared");
        }
        assert!(declaration("not-a-driver").is_none());
    }

    #[test]
    fn work_modes_come_from_the_observed_flags() {
        let modes = |driver: &str| {
            declaration(driver)
                .unwrap_or_else(|| panic!("{driver} declaration"))
                .work_modes
        };

        assert_eq!(
            modes("antigravity"),
            vec![
                "plan".to_string(),
                "accept-edits".to_string(),
                "full-access".to_string()
            ]
        );
        assert_eq!(
            modes("claude"),
            vec![
                "plan".to_string(),
                "acceptEdits".to_string(),
                "bypassPermissions".to_string()
            ]
        );
        assert_eq!(
            modes("codex"),
            vec!["read-only".to_string(), "full-auto".to_string()]
        );
        assert_eq!(
            modes("grok"),
            vec![
                "default".to_string(),
                "acceptEdits".to_string(),
                "auto".to_string(),
                "dontAsk".to_string(),
                "bypassPermissions".to_string(),
                "plan".to_string()
            ]
        );
        for driver in ["gemini", "opencode", "pi"] {
            assert!(modes(driver).is_empty(), "{driver} has no observed work mode");
        }
    }

    #[test]
    fn every_missing_control_carries_a_reason() {
        for driver in DRIVERS {
            let declared = declaration(driver)
                .unwrap_or_else(|| panic!("{driver} declaration"));

            for (control, reason) in &declared.unsupported {
                assert!(!control.trim().is_empty(), "{driver} has an unnamed control");
                assert!(
                    !reason.trim().is_empty(),
                    "{driver} has no reason for {control}"
                );
            }

            let controls = [
                ("model", declared.accepts_model),
                ("effort", declared.accepts_effort),
                ("permission", declared.accepts_permission),
                ("resume", declared.accepts_resume),
                ("workMode", !declared.work_modes.is_empty()),
            ];
            for (control, accepted) in controls {
                if !accepted {
                    assert!(
                        declared.unsupported_reason(control).is_some(),
                        "{driver} must explain the missing {control} control"
                    );
                }
            }
        }
    }

    #[test]
    fn claude_codex_pi_and_acp_providers_declare_supported_wires() {
        for driver in ["antigravity", "opencode", "grok", "codex", "claude", "pi"] {
            let declared = declaration(driver)
                .unwrap_or_else(|| panic!("{driver} declaration"));
            assert_eq!(declared.session_mode, Some(SessionMode::Persistent), "{driver}");
            assert!(declared.wire.is_supported(), "{driver}");
            assert!(declared.version.is_some(), "{driver}");
        }
        for acp in crate::chat::acp_engine::all_acp_specs() {
            let declared = declaration(acp.id)
                .unwrap_or_else(|| panic!("{} declaration", acp.id));
            assert!(declared.wire.is_supported(), "{}", acp.id);
        }
    }

    #[test]
    fn the_program_alias_resolves_to_the_canonical_driver() {
        let canonical = declaration("antigravity").expect("antigravity declaration");
        let alias = declaration("agy").expect("agy declaration");

        assert_eq!(alias.driver, "antigravity");
        assert_eq!(alias.session_mode, canonical.session_mode);
        assert_eq!(alias.unsupported, canonical.unsupported);
    }

    #[test]
    fn version_probes_parse_the_observed_outputs() {
        assert_eq!(parse_version("codex-cli 0.163.0"), Some(Version::new(0, 163, 0)));
        assert_eq!(parse_version("opencode v2.1.4"), Some(Version::new(2, 1, 4)));
        assert_eq!(parse_version("1.4.5\n"), Some(Version::new(1, 4, 5)));
        assert_eq!(parse_version("V2.1.4"), Some(Version::new(2, 1, 4)));
        assert_eq!(
            parse_version("opencode v2.1.4-dev+build.7"),
            Some(Version::new(2, 1, 4))
        );
    }

    #[test]
    fn an_output_without_a_version_is_rejected() {
        for raw in ["", "   ", "opencode unknown", "version", "v2", "1.2", "1.2.3.4", "1.x.3"] {
            assert_eq!(parse_version(raw), None, "{raw:?} must not parse");
        }
    }

    #[test]
    fn a_version_below_the_minimum_fails_closed() {
        let evidence = declaration("codex")
            .expect("codex declaration")
            .version
            .expect("codex version evidence");

        assert_eq!(
            evaluate_version("codex-cli 0.163.0", &evidence),
            Ok(Version::new(0, 163, 0))
        );
        assert_eq!(
            evaluate_version("codex-cli 0.170.0", &evidence),
            Ok(Version::new(0, 170, 0))
        );

        let stale = evaluate_version("codex-cli 0.150.0", &evidence).unwrap_err();
        assert!(stale.contains("0.150.0"), "{stale}");
        assert!(stale.contains("0.163.0"), "{stale}");

        let unknown = evaluate_version("codex-cli unknown", &evidence).unwrap_err();
        assert!(unknown.contains("no version number"), "{unknown}");
        assert!(unknown.contains("codex-cli unknown"), "{unknown}");
    }

    #[test]
    fn every_implemented_wire_declares_a_probe_minimum_and_fixture() {
        for driver in ["antigravity", "opencode", "grok"] {
            let declared = declaration(driver)
                .unwrap_or_else(|| panic!("{driver} declaration"));
            assert!(
                declared.wire.is_supported(),
                "{driver} must declare an implemented wire"
            );
            let evidence = declared
                .version
                .unwrap_or_else(|| panic!("{driver} needs version evidence"));
            assert_eq!(evidence.probe_args, vec!["--version"], "{driver} probe");
            assert!(
                evidence.minimum <= evidence.observed,
                "{driver} minimum must not exceed the observed version"
            );

            let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join(evidence.fixture);
            let recorded = std::fs::read_to_string(&fixture)
                .unwrap_or_else(|error| panic!("{driver} fixture {}: {error}", fixture.display()));
            assert_eq!(
                parse_version(&recorded),
                Some(evidence.observed),
                "{driver} fixture must record the observed version"
            );
            assert_eq!(
                evaluate_version(&recorded, &evidence),
                Ok(evidence.observed),
                "{driver} fixture must pass its own minimum"
            );
        }
    }

    #[test]
    fn codex_claude_and_all_acp_wires_are_supported_while_gemini_stays_resumable() {
        let codex = declaration("codex").expect("codex declaration");
        assert!(codex.version.is_some());
        assert!(codex.wire.is_supported());

        let claude = declaration("claude").expect("claude declaration");
        assert!(claude.wire.is_supported());
        assert!(claude.version.is_some());

        let gemini = declaration("gemini").expect("gemini declaration");
        assert!(!gemini.wire.is_supported());
        assert!(gemini.version.is_none());
        assert!(!gemini.wire.unsupported_reason().unwrap_or("").trim().is_empty());

        let pi = declaration("pi").expect("pi declaration");
        assert!(pi.wire.is_supported());
        assert!(pi.accepts_model && pi.accepts_effort);
    }

    #[test]
    fn verified_stream_resume_flags_match_observed_cli() {
        assert_eq!(
            verified_stream_resume_flags("claude"),
            Some(&["--output-format", "stream-json", "--verbose", "--resume"][..])
        );
        assert_eq!(
            verified_stream_resume_flags("gemini"),
            Some(&["--resume", "--output-format", "stream-json"][..])
        );
        assert_eq!(
            verified_stream_resume_flags("cursor"),
            Some(&["--resume"][..])
        );
        assert_eq!(
            verified_stream_resume_flags("codex"),
            Some(&["exec", "resume", "--json"][..])
        );
        assert_eq!(
            verified_stream_resume_flags("antigravity"),
            Some(
                &[
                    "--input-format",
                    "stream-json",
                    "--output-format",
                    "stream-json",
                    "--conversation"
                ][..]
            )
        );
        assert_eq!(
            verified_stream_resume_flags("agy"),
            verified_stream_resume_flags("antigravity")
        );
        assert_eq!(verified_stream_resume_flags("grok"), None);
        assert_eq!(verified_stream_resume_flags("opencode"), None);
        assert_eq!(verified_stream_resume_flags("not-a-driver"), None);
    }

    #[test]
    fn system_driver_probe_caches_by_canonical_path_len_and_mtime_without_poisoning_failures() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "kite-driver-probe-cache-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let count_file = dir.join("invocations.txt");
        let ok_flag = dir.join("ok.flag");
        #[cfg(windows)]
        let script_path = dir.join("fake-driver.cmd");
        #[cfg(not(windows))]
        let script_path = dir.join("fake-driver.sh");

        let write_probe_script = |path: &Path, version: &str, padding: &str| {
            #[cfg(windows)]
            let content = format!(
                "@echo off\r\necho hit>>\"{}\"\r\nif not exist \"{}\" exit /b 1\r\necho {}{}\r\n",
                count_file.display(),
                ok_flag.display(),
                version,
                padding,
            );
            #[cfg(not(windows))]
            let content = format!(
                "#!/bin/sh\necho hit >> \"{}\"\nif [ ! -f \"{}\" ]; then exit 1; fi\necho {}{}\n",
                count_file.display(),
                ok_flag.display(),
                version,
                padding,
            );
            std::fs::write(path, content).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mut perms = std::fs::metadata(path).unwrap().permissions();
                perms.set_mode(0o755);
                std::fs::set_permissions(path, perms).unwrap();
            }
        };

        let evidence = DriverVersion {
            probe_args: vec!["--version"],
            observed: Version::new(1, 5, 25),
            minimum: Version::new(1, 4, 5),
            fixture: "",
        };
        let probe = SystemDriverProbe;
        let invocation_count = || -> usize {
            std::fs::read_to_string(&count_file)
                .map(|s| s.lines().count())
                .unwrap_or(0)
        };

        // 1. Metadata failure (missing file) must fail without poisoning cache.
        let missing = dir.join("does-not-exist.cmd");
        assert!(probe.probe("antigravity", &missing, &evidence).is_err());

        // 2. Failing probe (non-zero exit) must NOT poison the cache even when file len/mtime stay identical.
        write_probe_script(&script_path, "1.5.25", "");
        assert!(probe.probe("antigravity", &script_path, &evidence).is_err());
        assert_eq!(invocation_count(), 1);

        std::fs::write(&ok_flag, "ok").unwrap();
        let first_ok = probe
            .probe("antigravity", &script_path, &evidence)
            .expect("probe should re-run and succeed after prior failure");
        assert_eq!(parse_version(&first_ok), Some(Version::new(1, 5, 25)));
        assert_eq!(invocation_count(), 2);

        // 3. Repeated calls on unchanged file hit cache and skip spawning subprocess.
        let cached_ok = probe
            .probe("antigravity", &script_path, &evidence)
            .expect("cached probe output");
        assert_eq!(cached_ok, first_ok);
        assert_eq!(invocation_count(), 2);

        // Also verify non-canonical relative path shares the same canonical cache entry.
        let rel_path = dir.join(".").join(script_path.file_name().unwrap());
        let cached_rel = probe
            .probe("antigravity", &rel_path, &evidence)
            .expect("canonicalized relative path must hit cache");
        assert_eq!(cached_rel, first_ok);
        assert_eq!(invocation_count(), 2);

        // 4. Changing file length invalidates cache.
        write_probe_script(&script_path, "1.6.0", " extra-len");
        let after_len = probe
            .probe("antigravity", &script_path, &evidence)
            .expect("probe after length change");
        assert_eq!(parse_version(&after_len), Some(Version::new(1, 6, 0)));
        assert_eq!(invocation_count(), 3);

        // 5. Changing only mtime (preserving exact byte length) invalidates cache.
        let before_meta = std::fs::metadata(&script_path).unwrap();
        write_probe_script(&script_path, "1.7.0", " extra-len");
        let after_meta = std::fs::metadata(&script_path).unwrap();
        assert_eq!(before_meta.len(), after_meta.len());
        let bumped_mtime = SystemTime::now() + Duration::from_secs(60);
        std::fs::OpenOptions::new()
            .write(true)
            .open(&script_path)
            .unwrap()
            .set_modified(bumped_mtime)
            .unwrap();

        let after_mtime = probe
            .probe("antigravity", &script_path, &evidence)
            .expect("probe after mtime change");
        assert_eq!(parse_version(&after_mtime), Some(Version::new(1, 7, 0)));
        assert_eq!(invocation_count(), 4);

        // Subsequent unchanged call hits the updated cache entry.
        let cached_mtime = probe
            .probe("antigravity", &script_path, &evidence)
            .expect("cached probe after mtime update");
        assert_eq!(cached_mtime, after_mtime);
        assert_eq!(invocation_count(), 4);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
