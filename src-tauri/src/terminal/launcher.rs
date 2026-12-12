use crate::logger::log_trace;
use crate::session_resolver::{canonical_agent_engine, claude_session_file_exists};
use crate::terminal::SpawnMode;
use portable_pty::CommandBuilder;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptArgStyle {
    Positional,
    PositionalWithDashGuard,
    FlagValue(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResumeArgStyle {
    None,
    FlagValue(&'static str),
    FlagValueOrContinue {
        flag: &'static str,
        continue_flag: &'static str,
    },
    SessionFile(&'static str),
    FlagOnResumeOrContinue(&'static str),
    ClaudeSession,
}

#[derive(Debug, Clone, Copy)]
pub struct TuiLauncherSpec {
    pub id: &'static str,
    pub aliases: &'static [&'static str],
    pub programs: &'static [&'static str],
    pub base_args: &'static [&'static str],
    pub auto_approve_args: &'static [&'static str],
    pub system_prompt_flag: Option<&'static str>,
    pub prompt_style: PromptArgStyle,
    pub resume_style: ResumeArgStyle,
    pub pass_prompt_on_resume: bool,
}

impl TuiLauncherSpec {
    pub const fn simple(
        id: &'static str,
        aliases: &'static [&'static str],
        programs: &'static [&'static str],
    ) -> Self {
        Self {
            id,
            aliases,
            programs,
            base_args: &[],
            auto_approve_args: &[],
            system_prompt_flag: None,
            prompt_style: PromptArgStyle::Positional,
            resume_style: ResumeArgStyle::None,
            pass_prompt_on_resume: false,
        }
    }
}

pub const TUI_LAUNCHERS: &[TuiLauncherSpec] = &[
    TuiLauncherSpec {
        id: "claude-code",
        aliases: &["claude"],
        programs: &["claude"],
        base_args: &[],
        auto_approve_args: &["--permission-mode", "bypassPermissions"],
        system_prompt_flag: Some("--system-prompt"),
        prompt_style: PromptArgStyle::Positional,
        resume_style: ResumeArgStyle::ClaudeSession,
        pass_prompt_on_resume: true,
    },
    TuiLauncherSpec {
        id: "codex",
        aliases: &[],
        programs: &["codex"],
        base_args: &[],
        auto_approve_args: &["--approve-for-me"],
        system_prompt_flag: None,
        prompt_style: PromptArgStyle::Positional,
        resume_style: ResumeArgStyle::FlagValue("resume"),
        pass_prompt_on_resume: true,
    },
    TuiLauncherSpec {
        id: "cursor",
        aliases: &["cursor-agent"],
        programs: &["cursor-agent", "agent"],
        base_args: &[],
        auto_approve_args: &[],
        system_prompt_flag: None,
        prompt_style: PromptArgStyle::Positional,
        resume_style: ResumeArgStyle::FlagValue("--resume"),
        pass_prompt_on_resume: false,
    },
    TuiLauncherSpec {
        id: "gemini",
        aliases: &[],
        programs: &["gemini"],
        base_args: &[],
        auto_approve_args: &[],
        system_prompt_flag: None,
        prompt_style: PromptArgStyle::Positional,
        resume_style: ResumeArgStyle::SessionFile("--session-file"),
        pass_prompt_on_resume: false,
    },
    TuiLauncherSpec::simple("github-copilot", &["copilot"], &["copilot"]),
    TuiLauncherSpec {
        id: "droid",
        aliases: &[],
        programs: &["droid"],
        base_args: &[],
        auto_approve_args: &[],
        system_prompt_flag: None,
        prompt_style: PromptArgStyle::Positional,
        resume_style: ResumeArgStyle::FlagValue("--resume"),
        pass_prompt_on_resume: false,
    },
    TuiLauncherSpec {
        id: "open-code",
        aliases: &["opencode"],
        programs: &["opencode"],
        base_args: &[],
        auto_approve_args: &["--auto"],
        system_prompt_flag: None,
        prompt_style: PromptArgStyle::FlagValue("--prompt"),
        resume_style: ResumeArgStyle::FlagValue("--session"),
        pass_prompt_on_resume: true,
    },
    TuiLauncherSpec::simple("deep-seek", &["deepseek"], &["deepseek"]),
    TuiLauncherSpec {
        id: "grok",
        aliases: &[],
        programs: &["grok"],
        base_args: &[],
        auto_approve_args: &["--always-approve"],
        system_prompt_flag: Some("--system-prompt-override"),
        prompt_style: PromptArgStyle::PositionalWithDashGuard,
        resume_style: ResumeArgStyle::FlagValue("-r"),
        pass_prompt_on_resume: true,
    },
    TuiLauncherSpec {
        id: "kimi",
        aliases: &[],
        programs: &["kimi"],
        base_args: &[],
        auto_approve_args: &[],
        system_prompt_flag: None,
        prompt_style: PromptArgStyle::Positional,
        resume_style: ResumeArgStyle::FlagValue("--session"),
        pass_prompt_on_resume: false,
    },
    TuiLauncherSpec::simple("amp", &[], &["amp"]),
    TuiLauncherSpec {
        id: "antigravity",
        aliases: &["agy"],
        programs: &["agy"],
        base_args: &[],
        auto_approve_args: &["--dangerously-skip-permissions"],
        system_prompt_flag: None,
        prompt_style: PromptArgStyle::FlagValue("-i"),
        resume_style: ResumeArgStyle::FlagValue("--conversation"),
        pass_prompt_on_resume: true,
    },
    TuiLauncherSpec {
        id: "gentle-shell",
        aliases: &["gentleshell", "gentle", "gentle-pi"],
        programs: &["gentle-shell", "pi"],
        base_args: &["--tui-mode", "regular"],
        auto_approve_args: &["--approve"],
        system_prompt_flag: None,
        prompt_style: PromptArgStyle::Positional,
        resume_style: ResumeArgStyle::FlagValueOrContinue {
            flag: "--session",
            continue_flag: "--continue",
        },
        pass_prompt_on_resume: true,
    },
    TuiLauncherSpec {
        id: "aider",
        aliases: &[],
        programs: &["aider"],
        base_args: &[],
        auto_approve_args: &[],
        system_prompt_flag: None,
        prompt_style: PromptArgStyle::Positional,
        resume_style: ResumeArgStyle::FlagOnResumeOrContinue("--restore-chat-history"),
        pass_prompt_on_resume: false,
    },
    TuiLauncherSpec::simple("muse", &[], &["muse"]),
    TuiLauncherSpec::simple("opencode2", &["open-code-2", "opencode-2"], &["opencode2"]),
    TuiLauncherSpec::simple("kiro", &["kiro-cli"], &["kiro-cli"]),
    TuiLauncherSpec::simple("cline", &[], &["cline"]),
    TuiLauncherSpec::simple("goose", &[], &["goose"]),
    TuiLauncherSpec::simple("qwen-code", &["qwen"], &["qwen"]),
    TuiLauncherSpec::simple("hermes", &[], &["hermes"]),
    TuiLauncherSpec::simple("aug", &["auggie", "augment"], &["auggie"]),
    TuiLauncherSpec::simple("devin", &[], &["devin"]),
    TuiLauncherSpec::simple("omp", &["oh-my-pi"], &["omp"]),
    TuiLauncherSpec::simple("kilo", &["kilocode", "kilo-code"], &["kilo"]),
    TuiLauncherSpec::simple("mimo-code", &["mimo", "mimocode"], &["mimo"]),
    TuiLauncherSpec::simple("codebuddy", &["code-buddy"], &["codebuddy"]),
    TuiLauncherSpec::simple("pi", &["pi-coding-agent"], &["pi"]),
    TuiLauncherSpec::simple("qoder", &["qodercli"], &["qodercli", "qoder"]),
];

pub fn lookup_tui_launcher(engine: &str) -> Option<&'static TuiLauncherSpec> {
    let key = engine.trim();
    if key.is_empty() {
        return None;
    }
    TUI_LAUNCHERS.iter().find(|spec| {
        spec.id.eq_ignore_ascii_case(key)
            || spec
                .aliases
                .iter()
                .any(|alias| alias.eq_ignore_ascii_case(key))
    })
}

pub fn canonical_tui_launcher_id(engine: &str) -> Option<&'static str> {
    lookup_tui_launcher(engine)
        .or_else(|| lookup_tui_launcher(&canonical_agent_engine(engine)))
        .map(|spec| spec.id)
}

pub fn is_agent_cli_engine(engine: &str) -> bool {
    canonical_tui_launcher_id(engine).is_some()
}

pub fn program_names(engine: &str) -> &'static [&'static str] {
    lookup_tui_launcher(engine)
        .map(|spec| spec.programs)
        .unwrap_or(&[])
}

pub fn resolve_raw_program(word: &str) -> Option<String> {
    let path = std::path::Path::new(word);
    if path.is_file() {
        return Some(word.to_string());
    }
    where_program(word)
}

/// `Ok(None)` means this start is not a raw argv. `Err` means the executable is missing.
pub fn raw_argv_from_request(req: &serde_json::Value) -> Result<Option<Vec<String>>, ()> {
    let Some(items) = req.get("argv").and_then(|value| value.as_array()) else {
        return Ok(None);
    };
    let argv: Vec<String> = items
        .iter()
        .filter_map(|value| value.as_str().map(str::to_string))
        .collect();
    let Some(program) = argv.first().map(|word| word.trim()).filter(|word| !word.is_empty()) else {
        return Err(());
    };
    if resolve_raw_program(program).is_none() {
        return Err(());
    }
    Ok(Some(argv))
}

pub fn search_path_var(name: &str, path_var: Option<std::ffi::OsString>) -> Option<String> {
    let path_var = path_var?;
    let path_exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC".to_string())
            .split(';')
            .filter(|ext| !ext.is_empty())
            .map(|ext| ext.to_lowercase())
            .collect()
    } else {
        Vec::new()
    };

    for dir in std::env::split_paths(&path_var) {
        let direct = dir.join(name);
        if direct.is_file() {
            return Some(direct.to_string_lossy().to_string());
        }
        if cfg!(windows) {
            for ext in &path_exts {
                let with_ext = dir.join(format!("{}{}", name, ext));
                if with_ext.is_file() {
                    return Some(with_ext.to_string_lossy().to_string());
                }
            }
        }
    }
    None
}

#[cfg(test)]
pub fn parse_reg_path_output(stdout: &str) -> Option<String> {
    for line in stdout.lines() {
        let marker = if line.contains("REG_EXPAND_SZ") {
            "REG_EXPAND_SZ"
        } else if line.contains("REG_SZ") {
            "REG_SZ"
        } else {
            continue;
        };
        if let Some(idx) = line.find(marker) {
            let val = line[idx + marker.len()..].trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

#[cfg(windows)]
pub fn expand_environment_strings(raw: &str) -> Option<String> {
    use windows::core::HSTRING;
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
    unsafe {
        let src = HSTRING::from(raw);
        let needed = ExpandEnvironmentStringsW(&src, None);
        if needed == 0 {
            return None;
        }
        let mut buf = vec![0u16; needed as usize];
        let written = ExpandEnvironmentStringsW(&src, Some(&mut buf));
        if written == 0 {
            return None;
        }
        let end = buf
            .iter()
            .position(|&c| c == 0)
            .unwrap_or((written as usize).saturating_sub(1));
        let expanded = String::from_utf16_lossy(&buf[..end]);
        if expanded.is_empty() {
            None
        } else {
            Some(expanded)
        }
    }
}

/// Reads a registry string without spawning `reg.exe` (console-subsystem
/// children flash Windows Terminal even with CREATE_NO_WINDOW).
#[cfg(windows)]
pub fn query_registry_path(key: &str, val_name: &str) -> Option<String> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        KEY_READ, REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE,
    };

    let (root, subkey) = if let Some(rest) = key.strip_prefix("HKCU\\") {
        (HKEY_CURRENT_USER, rest)
    } else if let Some(rest) = key.strip_prefix("HKLM\\") {
        (HKEY_LOCAL_MACHINE, rest)
    } else {
        return None;
    };

    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(root, &HSTRING::from(subkey), None, KEY_READ, &mut hkey) != ERROR_SUCCESS {
            return None;
        }
        let name = HSTRING::from(val_name);
        let mut ty = REG_VALUE_TYPE(0);
        let mut size = 0u32;
        if RegQueryValueExW(hkey, &name, None, Some(&mut ty), None, Some(&mut size))
            != ERROR_SUCCESS
            || size == 0
            || (ty != REG_SZ && ty != REG_EXPAND_SZ)
        {
            let _ = RegCloseKey(hkey);
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        let status = RegQueryValueExW(
            hkey,
            &name,
            None,
            Some(&mut ty),
            Some(buf.as_mut_ptr()),
            Some(&mut size),
        );
        let _ = RegCloseKey(hkey);
        if status != ERROR_SUCCESS {
            return None;
        }
        let word_count = (size as usize) / 2;
        let words = std::slice::from_raw_parts(buf.as_ptr() as *const u16, word_count);
        let trimmed = words.split(|&c| c == 0).next().unwrap_or(&[]);
        if trimmed.is_empty() {
            return None;
        }
        let raw = String::from_utf16_lossy(trimmed);
        if ty == REG_EXPAND_SZ {
            expand_environment_strings(&raw).or(Some(raw))
        } else if raw.is_empty() {
            None
        } else {
            Some(raw)
        }
    }
}

#[cfg(windows)]
static REGISTRY_PATH_CACHE: std::sync::OnceLock<
    std::sync::RwLock<Option<Option<std::ffi::OsString>>>,
> = std::sync::OnceLock::new();

#[cfg(windows)]
static PATH_ENV_SYNC_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(windows)]
fn registry_path_cache() -> &'static std::sync::RwLock<Option<Option<std::ffi::OsString>>> {
    REGISTRY_PATH_CACHE.get_or_init(|| std::sync::RwLock::new(None))
}

#[cfg(windows)]
fn merge_into_process_path(fresh_path: &std::ffi::OsStr) {
    let _guard = PATH_ENV_SYNC_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let curr = std::env::var("PATH").unwrap_or_default();
    let updated = merge_process_and_registry_path(&curr, &fresh_path.to_string_lossy());
    if updated != curr {
        std::env::set_var("PATH", updated);
    }
}

pub fn invalidate_registry_path_cache() {
    #[cfg(windows)]
    if let Ok(mut guard) = registry_path_cache().write() {
        *guard = None;
    }
}

pub fn refresh_process_path_from_registry() {
    #[cfg(windows)]
    {
        invalidate_registry_path_cache();
        if let Some(fresh_path) = fresh_registry_path() {
            merge_into_process_path(&fresh_path);
        }
    }
}

#[cfg(windows)]
pub fn fresh_registry_path() -> Option<std::ffi::OsString> {
    if let Ok(guard) = registry_path_cache().read() {
        if let Some(cached) = guard.as_ref() {
            return cached.clone();
        }
    }

    let query_keys = [
        ("HKCU\\Environment", "Path"),
        (
            "HKLM\\System\\CurrentControlSet\\Control\\Session Manager\\Environment",
            "Path",
        ),
    ];
    let mut parts = Vec::new();
    for (key, val_name) in query_keys {
        if let Some(val) = query_registry_path(key, val_name) {
            parts.push(val);
        }
    }
    let computed = if parts.is_empty() {
        None
    } else {
        Some(std::ffi::OsString::from(parts.join(";")))
    };

    if let Ok(mut guard) = registry_path_cache().write() {
        *guard = Some(computed.clone());
    }
    computed
}

fn normalize_path_segment_key(seg: &str) -> String {
    let trimmed = seg.trim().trim_matches('"');
    if cfg!(windows) {
        let lower = trimmed.to_ascii_lowercase();
        if lower.len() == 3
            && lower.as_bytes()[1] == b':'
            && (lower.ends_with('\\') || lower.ends_with('/'))
        {
            format!("{}:\\", lower.as_bytes()[0] as char)
        } else {
            lower.trim_end_matches(['\\', '/']).to_string()
        }
    } else {
        let trimmed_slash = trimmed.trim_end_matches('/');
        if trimmed_slash.is_empty() && !trimmed.is_empty() {
            "/".to_string()
        } else {
            trimmed_slash.to_string()
        }
    }
}

fn merge_process_and_registry_path(curr: &str, fresh: &str) -> String {
    let sep = if cfg!(windows) { ';' } else { ':' };
    let mut seen = std::collections::HashSet::new();
    let mut merged = Vec::new();
    for raw in [curr, fresh] {
        for part in raw.split(sep) {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let key = normalize_path_segment_key(trimmed);
            if !key.is_empty() && seen.insert(key) {
                merged.push(trimmed.to_string());
            }
        }
    }
    merged.join(if cfg!(windows) { ";" } else { ":" })
}

pub fn where_program(name: &str) -> Option<String> {
    if let Some(found) = search_path_var(name, std::env::var_os("PATH")) {
        return Some(found);
    }
    #[cfg(windows)]
    {
        if let Some(fresh_path) = fresh_registry_path() {
            if let Some(found) = search_path_var(name, Some(fresh_path.clone())) {
                merge_into_process_path(&fresh_path);
                return Some(found);
            }
        }
    }
    None
}

pub(crate) fn known_program_candidates(
    name: &str,
    local: &str,
    appdata: &str,
    home: &str,
) -> Vec<std::path::PathBuf> {
    let mut candidates = Vec::new();
    if name == "agy" && !local.is_empty() {
        candidates.push(
            std::path::PathBuf::from(local)
                .join("agy")
                .join("bin")
                .join("agy.exe"),
        );
    }
    if name == "codex" && !local.is_empty() {
        candidates.push(
            std::path::PathBuf::from(local)
                .join("Programs")
                .join("OpenAI")
                .join("Codex")
                .join("bin")
                .join("codex.exe"),
        );
        candidates.push(
            std::path::PathBuf::from(local)
                .join("Programs")
                .join("OpenAI")
                .join("codex.exe"),
        );
    }
    if name == "kimi" && !home.is_empty() {
        candidates.push(
            std::path::PathBuf::from(home)
                .join(".kimi-code")
                .join("bin")
                .join("kimi.exe"),
        );
        candidates.push(
            std::path::PathBuf::from(home)
                .join(".kimi-code")
                .join("bin")
                .join("kimi"),
        );
    }
    if name == "cursor-agent" && !local.is_empty() {
        let dir = std::path::PathBuf::from(local).join("cursor-agent");
        candidates.push(dir.join("cursor-agent.exe"));
        candidates.push(dir.join("cursor-agent.cmd"));
        candidates.push(dir.join("cursor-agent.ps1"));
    }
    if name == "grok" && !home.is_empty() {
        candidates.push(
            std::path::PathBuf::from(home)
                .join(".grok")
                .join("bin")
                .join("grok.exe"),
        );
        candidates.push(
            std::path::PathBuf::from(home)
                .join(".grok")
                .join("bin")
                .join("grok"),
        );
    }
    if name == "npm" && !local.is_empty() {
        candidates.push(
            std::path::PathBuf::from(local)
                .join("Programs")
                .join("nodejs")
                .join("npm.cmd"),
        );
    }
    if !home.is_empty() {
        candidates.push(
            std::path::PathBuf::from(home)
                .join(format!(".{name}"))
                .join("bin")
                .join(format!("{name}.exe")),
        );
        candidates.push(
            std::path::PathBuf::from(home)
                .join(format!(".{name}"))
                .join("bin")
                .join(name),
        );
        candidates.push(
            std::path::PathBuf::from(home)
                .join("bin")
                .join(format!("{name}.exe")),
        );
        candidates.push(std::path::PathBuf::from(home).join("bin").join(name));
    }
    if !appdata.is_empty() {
        candidates.push(
            std::path::PathBuf::from(appdata)
                .join("npm")
                .join(format!("{name}.cmd")),
        );
        candidates.push(
            std::path::PathBuf::from(appdata)
                .join("npm")
                .join(format!("{name}.exe")),
        );
    }
    if !home.is_empty() {
        candidates.push(
            std::path::PathBuf::from(home)
                .join(".local")
                .join("bin")
                .join(format!("{name}.exe")),
        );
        candidates.push(
            std::path::PathBuf::from(home)
                .join(".local")
                .join("bin")
                .join(name),
        );
        candidates.push(
            std::path::PathBuf::from(home)
                .join(".cargo")
                .join("bin")
                .join(format!("{name}.exe")),
        );
        candidates.push(
            std::path::PathBuf::from(home)
                .join(".cargo")
                .join("bin")
                .join(name),
        );
    }
    if !local.is_empty() {
        let winget_links = std::path::PathBuf::from(local)
            .join("Microsoft")
            .join("WinGet")
            .join("Links");
        candidates.push(winget_links.join(format!("{name}.exe")));
        candidates.push(winget_links.join(format!("{name}.cmd")));
    }
    candidates
}

pub fn known_program_path(name: &str) -> Option<String> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let appdata = std::env::var("APPDATA").unwrap_or_default();
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    let mut candidates = known_program_candidates(name, &local, &appdata, &home);
    if name == "npm" {
        if let Ok(pf) = std::env::var("ProgramFiles") {
            if !pf.is_empty() {
                candidates.push(std::path::PathBuf::from(pf).join("nodejs").join("npm.cmd"));
            }
        }
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
}

pub fn engine_installed(engine: &str) -> bool {
    resolve_engine_program(engine).is_some()
}

pub fn resolve_engine_program(engine: &str) -> Option<String> {
    for name in program_names(engine) {
        if let Some(path) = known_program_path(name).or_else(|| where_program(name)) {
            return Some(path);
        }
    }
    None
}

pub const AGENT_TERMINAL_TERM: &str = "xterm-256color";
pub const AGENT_TERMINAL_UTF8_PREAMBLE: &str =
    "$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); chcp 65001 > $null; $env:TERM = 'xterm-256color';";

pub fn build_agent_launch_command(program: &str, agent_args: &[String]) -> String {
    let quoted_program = program.replace('\'', "''");
    let quoted_args: Vec<String> = agent_args
        .iter()
        .map(|arg| format!("'{}'", arg.replace('\'', "''")))
        .collect();
    let launch = if quoted_args.is_empty() {
        format!("& '{quoted_program}'")
    } else {
        format!("& '{quoted_program}' {}", quoted_args.join(" "))
    };
    format!("{AGENT_TERMINAL_UTF8_PREAMBLE} {launch}")
}

#[cfg(any(not(windows), test))]
fn posix_shell_quote(raw: &str) -> String {
    format!("'{}'", raw.replace('\'', "'\\''"))
}

#[cfg(any(not(windows), test))]
pub(crate) fn build_posix_agent_launch_command(program: &str, agent_args: &[String]) -> String {
    let mut parts = vec![posix_shell_quote(program)];
    for arg in agent_args {
        parts.push(posix_shell_quote(arg));
    }
    format!("export TERM='{}'; exec {}", AGENT_TERMINAL_TERM, parts.join(" "))
}

pub(crate) fn resolve_interactive_shell_with(
    is_windows: bool,
    shell_env: Option<&str>,
    has_bash: bool,
) -> String {
    if is_windows {
        return "powershell.exe".to_string();
    }
    if let Some(shell) = shell_env.map(str::trim).filter(|s| !s.is_empty()) {
        return shell.to_string();
    }
    if has_bash {
        "/bin/bash".to_string()
    } else {
        "/bin/sh".to_string()
    }
}

/// Resolves the platform interactive shell (`powershell.exe` on Windows;
/// `$SHELL`, `/bin/bash`, or `/bin/sh` on Unix).
pub(crate) fn default_interactive_shell() -> String {
    resolve_interactive_shell_with(
        cfg!(windows),
        std::env::var("SHELL").ok().as_deref(),
        std::path::Path::new("/bin/bash").exists(),
    )
}

/// Returns the native executable that should be the ConPTY/PTY child for an agent.
/// On Unix, any existing executable file can be spawned directly. On Windows,
/// `.exe`/`.com` is used as-is and an npm `.cmd` shim is followed to the `.exe`
/// it launches (`"%dp0%\...\tool.exe" %*`); script wrappers yield `None` so they
/// fall back to the interactive shell wrapper.
pub fn resolve_direct_agent_executable(program: &str) -> Option<std::path::PathBuf> {
    let path = std::path::Path::new(program);
    #[cfg(not(windows))]
    {
        if path.is_file() {
            return Some(path.to_path_buf());
        }
    }
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "exe" | "com" => path.is_file().then(|| path.to_path_buf()),
        "cmd" | "bat" => {
            let shim_dir = path.parent()?;
            let text = std::fs::read_to_string(path).ok()?;
            text.lines().find_map(|line| {
                let lower = line.to_lowercase();
                let start = lower.find("%dp0%")?;
                let rest = &line[start + "%dp0%".len()..];
                let end = rest.to_lowercase().find(".exe")? + ".exe".len();
                let relative = rest[..end].trim_start_matches(['\\', '/']);
                let candidate = shim_dir.join(relative.replace('/', "\\"));
                candidate.is_file().then_some(candidate)
            })
        }
        _ => None,
    }
}

/// Builds the PTY child command for an agent CLI. Preferred: the agent
/// executable itself, with no intermediate shell console host. Fallback:
/// `default_interactive_shell()` wrapper, logged so a fallback is never mistaken
/// for a direct launch.
pub fn build_agent_command(
    program: &str,
    agent_args: &[String],
    cwd: &std::path::Path,
) -> (CommandBuilder, &'static str) {
    if let Some(exe) = resolve_direct_agent_executable(program) {
        log_trace(&format!(
            "agent_launch: direct ConPTY child exe={} args={}",
            exe.display(),
            agent_args.len()
        ));
        let mut c = CommandBuilder::new(exe.as_os_str());
        c.cwd(cwd);
        c.args(agent_args);
        return (c, "direct");
    }
    #[cfg(windows)]
    {
        let shell = default_interactive_shell();
        log_trace(&format!(
            "WARN agent_launch: no native executable behind {program}; using PowerShell wrapper"
        ));
        let mut c = CommandBuilder::new(&shell);
        c.cwd(cwd);
        let launch = build_agent_launch_command(program, agent_args);
        c.args(["-NoLogo", "-NoExit", "-Command", &launch]);
        (c, "powershell")
    }
    #[cfg(not(windows))]
    {
        let shell = default_interactive_shell();
        log_trace(&format!(
            "WARN agent_launch: no direct executable behind {program}; using shell wrapper ({shell})"
        ));
        let mut c = CommandBuilder::new(&shell);
        c.cwd(cwd);
        let launch = build_posix_agent_launch_command(program, agent_args);
        c.args(["-lc", &launch]);
        (c, "shell")
    }
}

/// Builds the CLI arguments for launching or resuming an AI agent engine.
/// Note: We intentionally avoid `--continue` / `resume --last` when `provider_session_id` is `None`,
/// because in multi-pane workspaces `--continue` causes panes without a bound ID to hijack
/// whichever other conversation happens to be unlocked or second-most-recent in the workspace.
pub fn build_agent_cli_args(
    engine: &str,
    session_id: &str,
    cwd: &str,
    mode: &SpawnMode,
) -> (Vec<String>, Option<String>) {
    build_agent_cli_args_ext(engine, session_id, cwd, mode, None, false, None)
}

pub fn sanitize_cli_system_prompt(sys: &str) -> String {
    let body = crate::dispatch::cli::strip_skill_frontmatter(sys);
    if body.starts_with('-') {
        format!(" {body}")
    } else {
        body.to_string()
    }
}

fn non_empty_session_id(id: &Option<String>) -> Option<&str> {
    id.as_deref().filter(|s| !s.is_empty())
}

fn push_claude_fresh_session_args(session_id: &str, args: &mut Vec<String>) -> Option<String> {
    let target_uuid = if Uuid::parse_str(session_id).is_ok() {
        session_id.to_string()
    } else {
        Uuid::new_v4().to_string()
    };
    args.push("--session-id".to_string());
    args.push(target_uuid.clone());
    Some(target_uuid)
}

fn push_claude_resume_session_args(
    session_id: &str,
    cwd: &str,
    provider_session_id: &Option<String>,
    args: &mut Vec<String>,
) -> Option<String> {
    let candidate_id = non_empty_session_id(provider_session_id).or_else(|| {
        if Uuid::parse_str(session_id).is_ok() {
            Some(session_id)
        } else {
            None
        }
    });
    if let Some(id) = candidate_id {
        if claude_session_file_exists(cwd, id) {
            args.push("--resume".to_string());
            args.push(id.to_string());
            return Some(id.to_string());
        }
    }
    let fresh_uuid = candidate_id
        .filter(|id| Uuid::parse_str(id).is_ok())
        .map(str::to_string)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    args.push("--session-id".to_string());
    args.push(fresh_uuid.clone());
    Some(fresh_uuid)
}

fn push_prompt_args(style: PromptArgStyle, prompt: &str, args: &mut Vec<String>) {
    match style {
        PromptArgStyle::Positional => {
            args.push(prompt.to_string());
        }
        PromptArgStyle::PositionalWithDashGuard => {
            if prompt.trim_start().starts_with('-') {
                args.push("--".to_string());
            }
            args.push(prompt.to_string());
        }
        PromptArgStyle::FlagValue(flag) => {
            args.push(flag.to_string());
            args.push(prompt.to_string());
        }
    }
}

pub fn build_agent_cli_args_ext(
    engine: &str,
    session_id: &str,
    cwd: &str,
    mode: &SpawnMode,
    initial_prompt: Option<&str>,
    auto_approve: bool,
    system_prompt: Option<&str>,
) -> (Vec<String>, Option<String>) {
    let mut args: Vec<String> = Vec::new();
    let mut bound_id: Option<String> = None;
    let is_fresh_or_agent = matches!(mode, SpawnMode::Fresh | SpawnMode::Agent { .. });

    let Some(spec) =
        lookup_tui_launcher(engine).or_else(|| lookup_tui_launcher(&canonical_agent_engine(engine)))
    else {
        if is_fresh_or_agent {
            if let Some(prompt) = initial_prompt {
                args.push(prompt.to_string());
            }
        }
        return (args, bound_id);
    };

    for &base_arg in spec.base_args {
        args.push(base_arg.to_string());
    }

    match mode {
        SpawnMode::Fresh | SpawnMode::Agent { .. } => {
            if spec.resume_style == ResumeArgStyle::ClaudeSession {
                bound_id = push_claude_fresh_session_args(session_id, &mut args);
            }
        }
        SpawnMode::Resume {
            provider_session_id,
            allow_continue_fallback,
            ..
        } => match spec.resume_style {
            ResumeArgStyle::None => {}
            ResumeArgStyle::FlagValue(flag) => {
                if let Some(id) = non_empty_session_id(provider_session_id) {
                    args.push(flag.to_string());
                    args.push(id.to_string());
                    bound_id = Some(id.to_string());
                }
            }
            ResumeArgStyle::FlagValueOrContinue {
                flag,
                continue_flag,
            } => {
                if let Some(id) = non_empty_session_id(provider_session_id) {
                    args.push(flag.to_string());
                    args.push(id.to_string());
                    bound_id = Some(id.to_string());
                } else if *allow_continue_fallback {
                    args.push(continue_flag.to_string());
                }
            }
            ResumeArgStyle::SessionFile(flag) => {
                if let Some(id_or_path) = non_empty_session_id(provider_session_id) {
                    if std::path::Path::new(id_or_path).is_file() {
                        args.push(flag.to_string());
                        args.push(id_or_path.to_string());
                        bound_id = Some(id_or_path.to_string());
                    }
                }
            }
            ResumeArgStyle::FlagOnResumeOrContinue(flag) => {
                if *allow_continue_fallback || provider_session_id.is_some() {
                    args.push(flag.to_string());
                }
            }
            ResumeArgStyle::ClaudeSession => {
                bound_id = push_claude_resume_session_args(
                    session_id,
                    cwd,
                    provider_session_id,
                    &mut args,
                );
            }
        },
    }

    if auto_approve {
        for &arg in spec.auto_approve_args {
            args.push(arg.to_string());
        }
    }

    if let (Some(flag), Some(sys)) = (spec.system_prompt_flag, system_prompt) {
        args.push(flag.to_string());
        args.push(sanitize_cli_system_prompt(sys));
    }

    if is_fresh_or_agent || spec.pass_prompt_on_resume {
        if let Some(prompt) = initial_prompt {
            push_prompt_args(spec.prompt_style, prompt, &mut args);
        }
    }

    (args, bound_id)
}

/// Scans PTY output chunks for OSC 9;9;<path>\x07 or OSC 7;file://... sequences to track live CWD.
pub fn extract_osc_cwd(bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(bytes);
    // Look for OSC 9;9;<path> terminated by BEL (\x07) or ST (\x1b\\)
    if let Some(idx) = text.rfind("\x1b]9;9;") {
        let after = &text[idx + 6..];
        let end = after
            .find('\x07')
            .or_else(|| after.find("\x1b\\"))
            .unwrap_or(0);
        if end > 0 {
            let candidate = after[..end].trim().trim_matches('"');
            if !candidate.is_empty() && std::path::Path::new(candidate).is_dir() {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

#[cfg(test)]
mod path_precedence_tests {
    use super::merge_process_and_registry_path;

    #[test]
    fn merge_process_and_registry_path_preserves_existing_precedence() {
        #[cfg(windows)]
        let (proc_path, sandbox_entry, reg_entry) = (
            "C:\\sandbox\\bin;C:\\Windows",
            "C:\\sandbox\\bin",
            "C:\\Users\\me\\.grok\\bin",
        );
        #[cfg(not(windows))]
        let (proc_path, sandbox_entry, reg_entry) = (
            "/sandbox/bin:/usr/bin",
            "/sandbox/bin",
            "/home/me/.grok/bin",
        );
        let merged = merge_process_and_registry_path(proc_path, reg_entry);
        let sandbox_idx = merged.find(sandbox_entry).expect("sandbox path present");
        let grok_idx = merged.find(reg_entry).expect("registry path present");
        assert!(sandbox_idx < grok_idx, "merged={merged}");
        assert_eq!(merge_process_and_registry_path("", reg_entry), reg_entry);
        assert_eq!(
            merge_process_and_registry_path(sandbox_entry, ""),
            sandbox_entry
        );
    }
}

#[cfg(test)]
mod tui_launcher_tests {
    use super::{
        build_agent_cli_args_ext, build_agent_launch_command, canonical_tui_launcher_id,
        is_agent_cli_engine, lookup_tui_launcher, program_names, AGENT_TERMINAL_UTF8_PREAMBLE,
        TUI_LAUNCHERS,
    };
    use crate::terminal::SpawnMode;
    use std::collections::HashSet;

    const NEW_ENGINES: &[(&str, &str)] = &[
        ("opencode2", "opencode2"),
        ("kiro", "kiro-cli"),
        ("cline", "cline"),
        ("goose", "goose"),
        ("qwen-code", "qwen"),
        ("hermes", "hermes"),
        ("aug", "auggie"),
        ("devin", "devin"),
        ("omp", "omp"),
        ("kilo", "kilo"),
        ("mimo-code", "mimo"),
        ("codebuddy", "codebuddy"),
        ("pi", "pi"),
    ];

    #[test]
    fn all_13_new_tui_engines_resolve_lookup_program_names_and_cli_detection() {
        for &(engine, command) in NEW_ENGINES {
            let spec = lookup_tui_launcher(engine)
                .unwrap_or_else(|| panic!("missing launcher spec for {engine}"));
            assert_eq!(spec.id, engine);
            assert_eq!(spec.programs, &[command]);
            assert_eq!(canonical_tui_launcher_id(engine), Some(engine));
            assert_eq!(program_names(engine), &[command]);
            assert!(
                is_agent_cli_engine(engine),
                "{engine} should be recognized as an agent CLI engine"
            );
        }
    }

    #[test]
    fn new_tui_engines_alias_case_and_whitespace_resolution() {
        let alias_cases: &[(&str, &str, &str)] = &[
            ("open-code-2", "opencode2", "opencode2"),
            ("opencode-2", "opencode2", "opencode2"),
            ("kiro-cli", "kiro", "kiro-cli"),
            ("qwen", "qwen-code", "qwen"),
            ("  QWEN-CODE  ", "qwen-code", "qwen"),
            ("auggie", "aug", "auggie"),
            ("augment", "aug", "auggie"),
            ("oh-my-pi", "omp", "omp"),
            ("kilocode", "kilo", "kilo"),
            ("kilo-code", "kilo", "kilo"),
            ("mimo", "mimo-code", "mimo"),
            ("mimocode", "mimo-code", "mimo"),
            ("code-buddy", "codebuddy", "codebuddy"),
            ("pi-coding-agent", "pi", "pi"),
            ("  PI ", "pi", "pi"),
        ];

        for &(input, expected_id, expected_cmd) in alias_cases {
            let spec = lookup_tui_launcher(input)
                .unwrap_or_else(|| panic!("alias {input:?} should resolve"));
            assert_eq!(spec.id, expected_id);
            assert_eq!(canonical_tui_launcher_id(input), Some(expected_id));
            assert_eq!(program_names(input), &[expected_cmd]);
            assert!(is_agent_cli_engine(input));
        }

        // `pi` resolves to the standalone `pi` CLI without inheriting `gentle-shell`'s `--tui-mode`
        assert_eq!(program_names("pi"), &["pi"]);
        assert_eq!(program_names("gentle-pi"), &["gentle-shell", "pi"]);
        assert_eq!(canonical_tui_launcher_id("pi"), Some("pi"));
        assert_eq!(
            canonical_tui_launcher_id("gentle-pi"),
            Some("gentle-shell")
        );
        let (pi_args, _) = build_agent_cli_args_ext(
            "pi",
            "sess-pi",
            "C:/tmp",
            &SpawnMode::Fresh,
            Some("hello"),
            false,
            None,
        );
        assert_eq!(pi_args, vec!["hello"]);

        let (gentle_args, _) = build_agent_cli_args_ext(
            "gentle-pi",
            "sess-gentle",
            "C:/tmp",
            &SpawnMode::Fresh,
            Some("hello"),
            false,
            None,
        );
        assert_eq!(gentle_args, vec!["--tui-mode", "regular", "hello"]);
    }

    #[test]
    fn new_tui_engines_build_launch_args_and_command_cleanly() {
        let mut launch_targets: Vec<(&str, &str)> = NEW_ENGINES.to_vec();
        launch_targets.extend_from_slice(&[
            ("kiro-cli", "kiro-cli"),
            ("qwen", "qwen"),
            ("auggie", "auggie"),
            ("mimo", "mimo"),
        ]);

        for (engine, command) in launch_targets {
            let (fresh_no_prompt, bound_no_prompt) = build_agent_cli_args_ext(
                engine,
                "sess-1",
                "C:/tmp",
                &SpawnMode::Fresh,
                None,
                true,
                None,
            );
            assert!(
                fresh_no_prompt.is_empty(),
                "{engine} fresh without prompt should have no extra args, got {fresh_no_prompt:?}"
            );
            assert!(bound_no_prompt.is_none());

            let cmd_no_prompt = build_agent_launch_command(command, &fresh_no_prompt);
            assert!(cmd_no_prompt.contains(AGENT_TERMINAL_UTF8_PREAMBLE));
            assert!(cmd_no_prompt.ends_with(&format!("& '{command}'")));

            let (fresh_with_prompt, bound_with_prompt) = build_agent_cli_args_ext(
                engine,
                "sess-2",
                "C:/tmp",
                &SpawnMode::Fresh,
                Some("inspect repo"),
                false,
                None,
            );
            assert_eq!(fresh_with_prompt, vec!["inspect repo"]);
            assert!(bound_with_prompt.is_none());

            let cmd_with_prompt = build_agent_launch_command(command, &fresh_with_prompt);
            assert!(cmd_with_prompt.contains(AGENT_TERMINAL_UTF8_PREAMBLE));
            assert!(cmd_with_prompt.ends_with(&format!("& '{command}' 'inspect repo'")));

            let (agent_args, agent_bound) = build_agent_cli_args_ext(
                engine,
                "sess-3",
                "C:/tmp",
                &SpawnMode::Agent {
                    hybrid_shell_agent: None,
                },
                Some("check status"),
                false,
                None,
            );
            assert_eq!(agent_args, vec!["check status"]);
            assert!(!agent_args.contains(&"--continue".to_string()));
            assert!(agent_bound.is_none());

            let (resume_args, resume_bound) = build_agent_cli_args_ext(
                engine,
                "sess-4",
                "C:/tmp",
                &SpawnMode::Resume {
                    provider_session_id: Some("sess-1".to_string()),
                    allow_continue_fallback: true,
                    hybrid_shell_agent: None,
                },
                None,
                false,
                None,
            );
            assert!(
                resume_args.is_empty(),
                "{engine} resume should not fabricate flags, got {resume_args:?}"
            );
            assert!(resume_bound.is_none());
        }
    }

    #[test]
    fn existing_tui_engines_aliases_and_args_are_preserved() {
        let existing_program_cases: &[(&str, &[&str])] = &[
            ("claude-code", &["claude"]),
            ("claude", &["claude"]),
            ("codex", &["codex"]),
            ("cursor", &["cursor-agent", "agent"]),
            ("cursor-agent", &["cursor-agent", "agent"]),
            ("gemini", &["gemini"]),
            ("github-copilot", &["copilot"]),
            ("copilot", &["copilot"]),
            ("droid", &["droid"]),
            ("open-code", &["opencode"]),
            ("opencode", &["opencode"]),
            ("deep-seek", &["deepseek"]),
            ("deepseek", &["deepseek"]),
            ("grok", &["grok"]),
            ("kimi", &["kimi"]),
            ("amp", &["amp"]),
            ("antigravity", &["agy"]),
            ("agy", &["agy"]),
            ("gentle-shell", &["gentle-shell", "pi"]),
            ("gentleshell", &["gentle-shell", "pi"]),
            ("gentle", &["gentle-shell", "pi"]),
            ("gentle-pi", &["gentle-shell", "pi"]),
            ("aider", &["aider"]),
            ("muse", &["muse"]),
        ];

        for &(engine, expected_programs) in existing_program_cases {
            assert_eq!(
                program_names(engine),
                expected_programs,
                "program_names mismatch for {engine}"
            );
            assert!(
                is_agent_cli_engine(engine),
                "{engine} must stay an agent CLI engine"
            );
        }

        for non_agent in ["powershell", "cmd", "bash", "terminal", "", "unknown"] {
            assert!(
                !is_agent_cli_engine(non_agent),
                "{non_agent:?} must not be an agent CLI engine"
            );
            assert!(program_names(non_agent).is_empty());
        }

        let (agy_fresh, _) = build_agent_cli_args_ext(
            "antigravity",
            "s1",
            "C:/tmp",
            &SpawnMode::Fresh,
            Some("hi"),
            true,
            None,
        );
        assert_eq!(agy_fresh, vec!["--dangerously-skip-permissions", "-i", "hi"]);

        let (claude_fresh, claude_bound) = build_agent_cli_args_ext(
            "claude",
            "11111111-1111-4111-8111-111111111111",
            "C:/tmp",
            &SpawnMode::Fresh,
            Some("hi"),
            true,
            Some("SYS"),
        );
        assert_eq!(
            claude_bound.as_deref(),
            Some("11111111-1111-4111-8111-111111111111")
        );
        assert_eq!(
            claude_fresh,
            vec![
                "--session-id",
                "11111111-1111-4111-8111-111111111111",
                "--permission-mode",
                "bypassPermissions",
                "--system-prompt",
                "SYS",
                "hi",
            ]
        );

        let (codex_resume, codex_bound) = build_agent_cli_args_ext(
            "codex",
            "s2",
            "C:/tmp",
            &SpawnMode::Resume {
                provider_session_id: Some("thread-1".to_string()),
                allow_continue_fallback: false,
                hybrid_shell_agent: None,
            },
            Some("next"),
            true,
            None,
        );
        assert_eq!(codex_bound.as_deref(), Some("thread-1"));
        assert_eq!(
            codex_resume,
            vec!["resume", "thread-1", "--approve-for-me", "next"]
        );

        let (grok_fresh, _) = build_agent_cli_args_ext(
            "grok",
            "s3",
            "C:/tmp",
            &SpawnMode::Fresh,
            Some("-dash"),
            true,
            Some("SYS"),
        );
        assert_eq!(
            grok_fresh,
            vec![
                "--always-approve",
                "--system-prompt-override",
                "SYS",
                "--",
                "-dash",
            ]
        );

        let (oc_resume, oc_bound) = build_agent_cli_args_ext(
            "opencode",
            "s4",
            "C:/tmp",
            &SpawnMode::Resume {
                provider_session_id: Some("ses-9".to_string()),
                allow_continue_fallback: false,
                hybrid_shell_agent: None,
            },
            Some("go"),
            true,
            None,
        );
        assert_eq!(oc_bound.as_deref(), Some("ses-9"));
        assert_eq!(
            oc_resume,
            vec!["--session", "ses-9", "--auto", "--prompt", "go"]
        );

        let (cursor_resume, cursor_bound) = build_agent_cli_args_ext(
            "cursor",
            "s5",
            "C:/tmp",
            &SpawnMode::Resume {
                provider_session_id: Some("cur-1".to_string()),
                allow_continue_fallback: false,
                hybrid_shell_agent: None,
            },
            Some("ignored"),
            false,
            None,
        );
        assert_eq!(cursor_bound.as_deref(), Some("cur-1"));
        assert_eq!(cursor_resume, vec!["--resume", "cur-1"]);

        let (droid_resume, droid_bound) = build_agent_cli_args_ext(
            "droid",
            "s6",
            "C:/tmp",
            &SpawnMode::Resume {
                provider_session_id: Some("dr-1".to_string()),
                allow_continue_fallback: false,
                hybrid_shell_agent: None,
            },
            None,
            false,
            None,
        );
        assert_eq!(droid_bound.as_deref(), Some("dr-1"));
        assert_eq!(droid_resume, vec!["--resume", "dr-1"]);

        let (kimi_resume, kimi_bound) = build_agent_cli_args_ext(
            "kimi",
            "s7",
            "C:/tmp",
            &SpawnMode::Resume {
                provider_session_id: Some("km-1".to_string()),
                allow_continue_fallback: false,
                hybrid_shell_agent: None,
            },
            None,
            false,
            None,
        );
        assert_eq!(kimi_bound.as_deref(), Some("km-1"));
        assert_eq!(kimi_resume, vec!["--session", "km-1"]);

        let (aider_resume, aider_bound) = build_agent_cli_args_ext(
            "aider",
            "s8",
            "C:/tmp",
            &SpawnMode::Resume {
                provider_session_id: None,
                allow_continue_fallback: true,
                hybrid_shell_agent: None,
            },
            None,
            false,
            None,
        );
        assert!(aider_bound.is_none());
        assert_eq!(aider_resume, vec!["--restore-chat-history"]);

        let (gentle_resume, gentle_bound) = build_agent_cli_args_ext(
            "gentle-shell",
            "s9",
            "C:/tmp",
            &SpawnMode::Resume {
                provider_session_id: None,
                allow_continue_fallback: true,
                hybrid_shell_agent: None,
            },
            Some("continue task"),
            true,
            None,
        );
        assert!(gentle_bound.is_none());
        assert_eq!(
            gentle_resume,
            vec![
                "--tui-mode",
                "regular",
                "--continue",
                "--approve",
                "continue task",
            ]
        );
    }

    #[test]
    fn tui_launcher_registry_has_unique_ids_aliases_and_non_empty_programs() {
        let mut seen_keys = HashSet::new();
        assert_eq!(TUI_LAUNCHERS.len(), 29);
        for spec in TUI_LAUNCHERS {
            let id = spec.id.trim().to_ascii_lowercase();
            assert!(!id.is_empty());
            assert_eq!(spec.id, id, "spec.id must be trimmed lowercase");
            assert!(
                seen_keys.insert(id.clone()),
                "duplicate launcher key: {id}"
            );
            assert!(
                !spec.programs.is_empty(),
                "spec {id} must define at least one program name"
            );
            for &alias in spec.aliases {
                let norm = alias.trim().to_ascii_lowercase();
                assert!(!norm.is_empty());
                assert_eq!(alias, norm, "alias for {id} must be trimmed lowercase");
                assert!(
                    seen_keys.insert(norm.clone()),
                    "duplicate alias/id key {norm} on {id}"
                );
            }
        }
    }

    #[test]
    fn qoder_launcher_resolves_qodercli() {
        let spec = lookup_tui_launcher("qoder").expect("qoder launcher must be registered");
        assert_eq!(spec.id, "qoder");
        assert_eq!(program_names("qoder"), &["qodercli", "qoder"]);
        assert_eq!(program_names("qodercli"), &["qodercli", "qoder"]);
        assert!(is_agent_cli_engine("qoder"));
    }

    #[test]
    fn known_program_candidates_cover_official_codex_kimi_cursor_droid_and_winget_paths() {
        use std::path::PathBuf;

        let local = r"C:\Users\Test\AppData\Local";
        let appdata = r"C:\Users\Test\AppData\Roaming";
        let home = r"C:\Users\Test";

        let codex = super::known_program_candidates("codex", local, appdata, home);
        assert_eq!(
            codex.first().cloned(),
            Some(PathBuf::from(local).join("Programs").join("OpenAI").join("Codex").join("bin").join("codex.exe"))
        );
        assert!(codex.contains(&PathBuf::from(appdata).join("npm").join("codex.cmd")));

        let kimi = super::known_program_candidates("kimi", local, appdata, home);
        assert!(kimi.contains(&PathBuf::from(home).join(".kimi-code").join("bin").join("kimi.exe")));

        let cursor = super::known_program_candidates("cursor-agent", local, appdata, home);
        assert!(cursor.contains(&PathBuf::from(local).join("cursor-agent").join("cursor-agent.exe")));
        assert!(cursor.contains(&PathBuf::from(local).join("cursor-agent").join("cursor-agent.cmd")));
        assert!(cursor.contains(&PathBuf::from(local).join("cursor-agent").join("cursor-agent.ps1")));

        let droid = super::known_program_candidates("droid", local, appdata, home);
        assert!(droid.contains(&PathBuf::from(home).join("bin").join("droid.exe")));

        let copilot = super::known_program_candidates("copilot", local, appdata, home);
        assert!(copilot.contains(
            &PathBuf::from(local)
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("copilot.exe")
        ));
    }

    #[test]
    fn merge_process_and_registry_path_deduplicates_without_unbounded_growth() {
        let sep = if cfg!(windows) { ";" } else { ":" };
        let curr = if cfg!(windows) {
            r"C:\Windows\System32;C:\Users\Test\AppData\Local\Programs\OpenAI\Codex\bin\"
        } else {
            "/usr/bin:/home/test/.local/bin/"
        };
        let fresh = if cfg!(windows) {
            r"c:\windows\system32;C:\Users\Test\AppData\Local\Programs\OpenAI\Codex\bin;C:\Tools\bin"
        } else {
            "/usr/bin:/home/test/.local/bin:/opt/bin"
        };
        let merged = super::merge_process_and_registry_path(curr, fresh);
        let parts: Vec<&str> = merged.split(sep).collect();
        assert_eq!(parts.len(), 3, "expected deduplicated 3 entries, got {parts:?}");
        if cfg!(windows) {
            assert_eq!(parts[2], r"C:\Tools\bin");
        } else {
            assert_eq!(parts[2], "/opt/bin");
        }
        // Second merge is idempotent
        assert_eq!(super::merge_process_and_registry_path(&merged, fresh), merged);
    }

    #[test]
    fn resolve_interactive_shell_prefers_powershell_on_windows_and_shell_or_bash_on_unix() {
        assert_eq!(
            super::resolve_interactive_shell_with(true, Some("/bin/zsh"), true),
            "powershell.exe"
        );
        assert_eq!(
            super::resolve_interactive_shell_with(false, Some(" /usr/bin/zsh "), true),
            "/usr/bin/zsh"
        );
        assert_eq!(
            super::resolve_interactive_shell_with(false, Some("  "), true),
            "/bin/bash"
        );
        assert_eq!(
            super::resolve_interactive_shell_with(false, None, false),
            "/bin/sh"
        );
        let default_shell = super::default_interactive_shell();
        if cfg!(windows) {
            assert_eq!(default_shell, "powershell.exe");
        } else {
            assert!(!default_shell.is_empty());
        }
    }

    #[test]
    fn posix_agent_launch_command_quotes_args_safely() {
        let cmd = super::build_posix_agent_launch_command(
            "/usr/local/bin/claude",
            &["--prompt".to_string(), "it's ok".to_string()],
        );
        assert_eq!(
            cmd,
            "export TERM='xterm-256color'; exec '/usr/local/bin/claude' '--prompt' 'it'\\''s ok'"
        );
    }
}
