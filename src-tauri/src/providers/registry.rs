use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderCategory {
    CliAgent,
    ApiInference,
    SpeechMedia,
    Infra,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderAuthMode {
    CliOauth,
    ApiKey,
    LocalRpc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapabilities {
    pub quota: bool,
    pub multi_account_vault: bool,
    pub argos_inference: bool,
    pub mcp_host: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDescriptor {
    pub id: String,
    pub aliases: Vec<String>,
    pub display_name: String,
    pub short_label: String,
    pub vendor: String,
    pub category: ProviderCategory,
    pub auth_modes: Vec<ProviderAuthMode>,
    pub credential_key: String,
    pub env_vars: Vec<String>,
    pub cli_binary: Option<String>,
    pub cli_login_cmd: Option<String>,
    pub cli_install_cmd: Option<String>,
    pub cli_doc_url: Option<String>,
    pub portal_url: Option<String>,
    pub portal_label: Option<String>,
    pub api_key_placeholder: Option<String>,
    pub default_source_hint: Option<String>,
    pub logo_asset: String,
    pub mcp_engine_key: Option<String>,
    pub is_auxiliary: bool,
    pub capabilities: ProviderCapabilities,
}

struct ProviderSpec {
    id: &'static str,
    aliases: &'static [&'static str],
    display_name: &'static str,
    short_label: &'static str,
    vendor: &'static str,
    category: ProviderCategory,
    auth_modes: &'static [ProviderAuthMode],
    credential_key: &'static str,
    env_vars: &'static [&'static str],
    cli_binary: Option<&'static str>,
    cli_login_cmd: Option<&'static str>,
    cli_install_cmd: Option<&'static str>,
    cli_doc_url: Option<&'static str>,
    portal_url: Option<&'static str>,
    portal_label: Option<&'static str>,
    api_key_placeholder: Option<&'static str>,
    default_source_hint: Option<&'static str>,
    logo_asset: &'static str,
    mcp_engine_key: Option<&'static str>,
    is_auxiliary: bool,
    capabilities: ProviderCapabilities,
}

impl ProviderSpec {
    fn to_descriptor(&self) -> ProviderDescriptor {
        ProviderDescriptor {
            id: self.id.to_string(),
            aliases: self.aliases.iter().map(|s| (*s).to_string()).collect(),
            display_name: self.display_name.to_string(),
            short_label: self.short_label.to_string(),
            vendor: self.vendor.to_string(),
            category: self.category,
            auth_modes: self.auth_modes.to_vec(),
            credential_key: self.credential_key.to_string(),
            env_vars: self.env_vars.iter().map(|s| (*s).to_string()).collect(),
            cli_binary: self.cli_binary.map(str::to_string),
            cli_login_cmd: self.cli_login_cmd.map(str::to_string),
            cli_install_cmd: self.cli_install_cmd.map(str::to_string),
            cli_doc_url: self.cli_doc_url.map(str::to_string),
            portal_url: self.portal_url.map(str::to_string),
            portal_label: self.portal_label.map(str::to_string),
            api_key_placeholder: self.api_key_placeholder.map(str::to_string),
            default_source_hint: self.default_source_hint.map(str::to_string),
            logo_asset: self.logo_asset.to_string(),
            mcp_engine_key: self.mcp_engine_key.map(str::to_string),
            is_auxiliary: self.is_auxiliary,
            capabilities: self.capabilities,
        }
    }
}

const PROVIDER_SPECS: &[ProviderSpec] = &[
    ProviderSpec {
        id: "antigravity",
        aliases: &["agy"],
        display_name: "Antigravity",
        short_label: "Antigravity",
        vendor: "Google",
        category: ProviderCategory::CliAgent,
        auth_modes: &[
            ProviderAuthMode::LocalRpc,
            ProviderAuthMode::CliOauth,
            ProviderAuthMode::ApiKey,
        ],
        credential_key: "gemini",
        env_vars: &[],
        cli_binary: Some("agy"),
        cli_login_cmd: Some("agy"),
        cli_install_cmd: Some("irm https://antigravity.google/cli/install.ps1 | iex"),
        cli_doc_url: Some("https://antigravity.google/docs/cli"),
        portal_url: Some("https://aistudio.google.com/app/apikey"),
        portal_label: Some("Google AI Studio"),
        api_key_placeholder: Some("AIzaSy..."),
        default_source_hint: Some("language_server.exe (Local Connect RPC)"),
        logo_asset: "/assets/logos/agent-antigravity.png",
        mcp_engine_key: Some("antigravity"),
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: true,
            argos_inference: true,
            mcp_host: true,
        },
    },
    ProviderSpec {
        id: "qoder",
        aliases: &["qodercli"],
        display_name: "Qoder",
        short_label: "Qoder",
        vendor: "Qoder",
        category: ProviderCategory::CliAgent,
        auth_modes: &[ProviderAuthMode::CliOauth],
        credential_key: "qoder",
        env_vars: &[],
        cli_binary: Some("qodercli"),
        cli_login_cmd: Some("qodercli"),
        cli_install_cmd: None,
        cli_doc_url: Some("https://qoder.ai/docs"),
        portal_url: Some("https://qoder.ai"),
        portal_label: Some("Qoder Platform"),
        api_key_placeholder: Some("qod_..."),
        default_source_hint: Some("~/.qoder/logs/runs/*/qodercli.log"),
        logo_asset: "/assets/logos/agent-qoder-onDark.png",
        mcp_engine_key: None,
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: false,
            argos_inference: false,
            mcp_host: false,
        },
    },
    ProviderSpec {
        id: "claude",
        aliases: &["claude-code"],
        display_name: "Claude Code",
        short_label: "Claude",
        vendor: "Anthropic",
        category: ProviderCategory::CliAgent,
        auth_modes: &[ProviderAuthMode::CliOauth, ProviderAuthMode::ApiKey],
        credential_key: "claude",
        env_vars: &[
            "CLAUDE_CODE_TOKEN",
            "ANTHROPIC_OAUTH_TOKEN",
            "ANTHROPIC_API_KEY",
        ],
        cli_binary: Some("claude"),
        cli_login_cmd: Some("claude login"),
        cli_install_cmd: Some("irm https://claude.ai/install.ps1 | iex"),
        cli_doc_url: Some("https://docs.anthropic.com/en/docs/agents-and-tools/claude-code/overview"),
        portal_url: Some("https://console.anthropic.com/settings/keys"),
        portal_label: Some("Anthropic Console"),
        api_key_placeholder: Some("sk-ant-api03-..."),
        default_source_hint: Some("~/.claude/.credentials.json"),
        logo_asset: "/assets/logos/agent-claude.png",
        mcp_engine_key: Some("claude-code"),
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: true,
            argos_inference: false,
            mcp_host: true,
        },
    },
    ProviderSpec {
        id: "codex",
        aliases: &["openai-codex"],
        display_name: "Codex",
        short_label: "Codex",
        vendor: "OpenAI",
        category: ProviderCategory::CliAgent,
        auth_modes: &[ProviderAuthMode::CliOauth, ProviderAuthMode::ApiKey],
        credential_key: "codex",
        env_vars: &["CODEX_ACCESS_TOKEN", "CODEX_TOKEN", "OPENAI_API_KEY"],
        cli_binary: Some("codex"),
        cli_login_cmd: Some("codex login"),
        cli_install_cmd: Some("irm https://chatgpt.com/codex/install.ps1 | iex"),
        cli_doc_url: Some("https://platform.openai.com/docs/guides/codex"),
        portal_url: Some("https://platform.openai.com/api-keys"),
        portal_label: Some("OpenAI Platform"),
        api_key_placeholder: Some("sk-proj-..."),
        default_source_hint: Some("~/.codex/auth.json"),
        logo_asset: "/assets/logos/agent-codex-onDark.png",
        mcp_engine_key: Some("codex"),
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: true,
            argos_inference: false,
            mcp_host: true,
        },
    },
    ProviderSpec {
        id: "opencode",
        aliases: &["open-code"],
        display_name: "OpenCode",
        short_label: "OpenCode",
        vendor: "OpenCode",
        category: ProviderCategory::CliAgent,
        auth_modes: &[ProviderAuthMode::CliOauth, ProviderAuthMode::ApiKey],
        credential_key: "opencode",
        env_vars: &["OPENCODE_API_KEY"],
        cli_binary: Some("opencode"),
        cli_login_cmd: Some("opencode auth login opencode-go"),
        cli_install_cmd: Some("npm install -g opencode-ai"),
        cli_doc_url: Some("https://opencode.ai/docs"),
        portal_url: Some("https://opencode.ai/auth"),
        portal_label: Some("OpenCode Platform"),
        api_key_placeholder: Some("opencode_go_..."),
        default_source_hint: Some("OpenCode CLI / OPENCODE_API_KEY"),
        logo_asset: "/assets/logos/agent-opencode-onDark.png",
        mcp_engine_key: Some("open-code"),
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: true,
            argos_inference: true,
            mcp_host: true,
        },
    },
    ProviderSpec {
        id: "grok",
        aliases: &["xai"],
        display_name: "Grok Build",
        short_label: "Grok",
        vendor: "xAI",
        category: ProviderCategory::CliAgent,
        auth_modes: &[ProviderAuthMode::CliOauth, ProviderAuthMode::ApiKey],
        credential_key: "grok",
        env_vars: &["GROK_API_KEY", "XAI_API_KEY"],
        cli_binary: Some("grok"),
        cli_login_cmd: Some("grok login"),
        cli_install_cmd: Some("irm https://x.ai/cli/install.ps1 | iex"),
        cli_doc_url: Some("https://x.ai/api"),
        portal_url: Some("https://console.x.ai/"),
        portal_label: Some("xAI Console"),
        api_key_placeholder: Some("xai-..."),
        default_source_hint: Some("~/.grok/auth.json"),
        logo_asset: "/assets/logos/agent-grok-onDark.png",
        mcp_engine_key: Some("grok"),
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: true,
            argos_inference: true,
            mcp_host: true,
        },
    },
    ProviderSpec {
        id: "gemini",
        aliases: &["gemini-cli"],
        display_name: "Gemini CLI",
        short_label: "Gemini",
        vendor: "Google",
        category: ProviderCategory::CliAgent,
        auth_modes: &[ProviderAuthMode::CliOauth, ProviderAuthMode::ApiKey],
        credential_key: "gemini",
        env_vars: &["GEMINI_API_KEY"],
        cli_binary: Some("gemini"),
        cli_login_cmd: Some("gemini"),
        cli_install_cmd: Some("npm install -g @google/gemini-cli"),
        cli_doc_url: Some("https://github.com/google-gemini/gemini-cli"),
        portal_url: Some("https://aistudio.google.com/app/apikey"),
        portal_label: Some("Google AI Studio"),
        api_key_placeholder: Some("AIzaSy..."),
        default_source_hint: Some("~/.gemini/oauth_creds.json"),
        logo_asset: "/assets/logos/agent-gemini-onDark.png",
        mcp_engine_key: Some("gemini"),
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: false,
            argos_inference: false,
            mcp_host: true,
        },
    },
    ProviderSpec {
        id: "cursor",
        aliases: &["cursor-agent"],
        display_name: "Cursor",
        short_label: "Cursor",
        vendor: "Cursor",
        category: ProviderCategory::CliAgent,
        auth_modes: &[ProviderAuthMode::CliOauth],
        credential_key: "cursor",
        env_vars: &[],
        cli_binary: Some("cursor-agent"),
        cli_login_cmd: Some("cursor-agent login"),
        cli_install_cmd: Some("irm https://cursor.com/install?win32=true | iex"),
        cli_doc_url: Some("https://cursor.com/docs"),
        portal_url: Some("https://cursor.com/settings"),
        portal_label: Some("Cursor Dashboard"),
        api_key_placeholder: Some("cur_..."),
        default_source_hint: Some("~/.cursor/auth.json"),
        logo_asset: "/assets/logos/agent-cursor-onDark.png",
        mcp_engine_key: Some("cursor"),
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: false,
            argos_inference: false,
            mcp_host: true,
        },
    },
    ProviderSpec {
        id: "droid",
        aliases: &["factory-droid", "factory"],
        display_name: "Droid",
        short_label: "Droid",
        vendor: "Factory",
        category: ProviderCategory::CliAgent,
        auth_modes: &[ProviderAuthMode::CliOauth],
        credential_key: "droid",
        env_vars: &[],
        cli_binary: Some("droid"),
        cli_login_cmd: Some("factory login"),
        cli_install_cmd: Some("irm https://app.factory.ai/cli/windows | iex"),
        cli_doc_url: Some("https://docs.factory.ai"),
        portal_url: Some("https://app.factory.ai"),
        portal_label: Some("Factory Droid"),
        api_key_placeholder: Some("fac_..."),
        default_source_hint: Some("~/.factory/"),
        logo_asset: "/assets/logos/agent-droid-onDark.png",
        mcp_engine_key: None,
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: false,
            argos_inference: false,
            mcp_host: false,
        },
    },
    ProviderSpec {
        id: "copilot",
        aliases: &["github-copilot"],
        display_name: "GitHub Copilot",
        short_label: "Copilot",
        vendor: "GitHub",
        category: ProviderCategory::CliAgent,
        auth_modes: &[ProviderAuthMode::CliOauth],
        credential_key: "copilot",
        env_vars: &["GITHUB_TOKEN", "GH_TOKEN"],
        cli_binary: Some("gh"),
        cli_login_cmd: Some("gh copilot auth"),
        cli_install_cmd: Some(
            "winget install --id GitHub.Copilot --exact --accept-source-agreements --accept-package-agreements",
        ),
        cli_doc_url: Some("https://docs.github.com/copilot"),
        portal_url: Some("https://github.com/settings/copilot"),
        portal_label: Some("GitHub Copilot"),
        api_key_placeholder: Some("ghp_..."),
        default_source_hint: Some("~/.copilot/config.json"),
        logo_asset: "/assets/logos/agent-copilot-onDark.png",
        mcp_engine_key: None,
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: false,
            argos_inference: false,
            mcp_host: false,
        },
    },
    ProviderSpec {
        id: "deepseek",
        aliases: &["deep-seek"],
        display_name: "DeepSeek",
        short_label: "DeepSeek",
        vendor: "DeepSeek",
        category: ProviderCategory::ApiInference,
        auth_modes: &[ProviderAuthMode::ApiKey],
        credential_key: "deepseek",
        env_vars: &["DEEPSEEK_API_KEY"],
        cli_binary: None,
        cli_login_cmd: None,
        cli_install_cmd: None,
        cli_doc_url: None,
        portal_url: Some("https://platform.deepseek.com/api_keys"),
        portal_label: Some("DeepSeek Platform"),
        api_key_placeholder: Some("sk-..."),
        default_source_hint: Some("DEEPSEEK_API_KEY"),
        logo_asset: "/assets/logos/agent-deepseek.png",
        mcp_engine_key: None,
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: false,
            argos_inference: false,
            mcp_host: false,
        },
    },
    ProviderSpec {
        id: "kimi",
        aliases: &["kimi-code", "moonshot"],
        display_name: "Kimi Code",
        short_label: "Kimi",
        vendor: "Moonshot AI",
        category: ProviderCategory::CliAgent,
        auth_modes: &[ProviderAuthMode::CliOauth, ProviderAuthMode::ApiKey],
        credential_key: "kimi",
        env_vars: &["KIMI_API_KEY", "MOONSHOT_API_KEY"],
        cli_binary: Some("kimi"),
        cli_login_cmd: Some("kimi login"),
        cli_install_cmd: Some("irm https://code.kimi.com/kimi-code/install.ps1 | iex"),
        cli_doc_url: Some("https://platform.moonshot.cn/docs"),
        portal_url: Some("https://platform.moonshot.cn/console/api-keys"),
        portal_label: Some("Moonshot Open Platform"),
        api_key_placeholder: Some("sk-..."),
        default_source_hint: Some("~/.kimi-code/credentials/kimi-code.json"),
        logo_asset: "/assets/logos/agent-kimi-onDark.png",
        mcp_engine_key: None,
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: true,
            multi_account_vault: false,
            argos_inference: false,
            mcp_host: false,
        },
    },
    ProviderSpec {
        id: "vercel",
        aliases: &["vercel-ai"],
        display_name: "Vercel AI",
        short_label: "Vercel",
        vendor: "Vercel",
        category: ProviderCategory::ApiInference,
        auth_modes: &[ProviderAuthMode::ApiKey],
        credential_key: "vercel",
        env_vars: &["VERCEL_API_KEY", "VERCEL_AI_GATEWAY_TOKEN"],
        cli_binary: None,
        cli_login_cmd: None,
        cli_install_cmd: None,
        cli_doc_url: None,
        portal_url: Some("https://vercel.com/ai-gateway"),
        portal_label: Some("Vercel AI Gateway"),
        api_key_placeholder: Some("vck_..."),
        default_source_hint: Some("VERCEL_API_KEY"),
        logo_asset: "/assets/logos/plugin-vercel-onDark.png",
        mcp_engine_key: None,
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: false,
            multi_account_vault: false,
            argos_inference: true,
            mcp_host: false,
        },
    },
    ProviderSpec {
        id: "cloudflare",
        aliases: &["cloudflare-ai"],
        display_name: "Cloudflare AI",
        short_label: "Cloudflare",
        vendor: "Cloudflare",
        category: ProviderCategory::Infra,
        auth_modes: &[ProviderAuthMode::ApiKey],
        credential_key: "cloudflare",
        env_vars: &["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_AUTH_TOKEN"],
        cli_binary: None,
        cli_login_cmd: None,
        cli_install_cmd: None,
        cli_doc_url: None,
        portal_url: Some("https://dash.cloudflare.com/profile/api-tokens"),
        portal_label: Some("Cloudflare Dashboard"),
        api_key_placeholder: Some("cf_..."),
        default_source_hint: Some("CLOUDFLARE_API_TOKEN"),
        logo_asset: "/assets/logos/plugin-cloudflare-onDark.png",
        mcp_engine_key: None,
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: false,
            multi_account_vault: false,
            argos_inference: true,
            mcp_host: false,
        },
    },
    ProviderSpec {
        id: "elevenlabs",
        aliases: &["xi"],
        display_name: "ElevenLabs",
        short_label: "ElevenLabs",
        vendor: "ElevenLabs",
        category: ProviderCategory::SpeechMedia,
        auth_modes: &[ProviderAuthMode::ApiKey],
        credential_key: "elevenlabs",
        env_vars: &["ELEVENLABS_API_KEY", "XI_API_KEY"],
        cli_binary: None,
        cli_login_cmd: None,
        cli_install_cmd: None,
        cli_doc_url: None,
        portal_url: Some("https://elevenlabs.io/app/settings/api-keys"),
        portal_label: Some("ElevenLabs"),
        api_key_placeholder: Some("sk_..."),
        default_source_hint: Some("ELEVENLABS_API_KEY"),
        logo_asset: "",
        mcp_engine_key: None,
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: false,
            multi_account_vault: false,
            argos_inference: false,
            mcp_host: false,
        },
    },
    ProviderSpec {
        id: "local",
        aliases: &["local-zero-ms"],
        display_name: "Local (0ms)",
        short_label: "Local",
        vendor: "Kite Code",
        category: ProviderCategory::ApiInference,
        auth_modes: &[ProviderAuthMode::LocalRpc],
        credential_key: "local",
        env_vars: &[],
        cli_binary: None,
        cli_login_cmd: None,
        cli_install_cmd: None,
        cli_doc_url: None,
        portal_url: None,
        portal_label: None,
        api_key_placeholder: None,
        default_source_hint: None,
        logo_asset: "",
        mcp_engine_key: None,
        is_auxiliary: false,
        capabilities: ProviderCapabilities {
            quota: false,
            multi_account_vault: false,
            argos_inference: true,
            mcp_host: false,
        },
    },
    ProviderSpec {
        id: "grok_transcription",
        aliases: &[],
        display_name: "Grok Transcription",
        short_label: "Grok STT",
        vendor: "xAI",
        category: ProviderCategory::SpeechMedia,
        auth_modes: &[ProviderAuthMode::ApiKey],
        credential_key: "grok_transcription",
        env_vars: &["GROK_TRANSCRIPTION_API_KEY", "GROK_API_KEY", "XAI_API_KEY"],
        cli_binary: None,
        cli_login_cmd: None,
        cli_install_cmd: None,
        cli_doc_url: None,
        portal_url: None,
        portal_label: None,
        api_key_placeholder: None,
        default_source_hint: None,
        logo_asset: "",
        mcp_engine_key: None,
        is_auxiliary: true,
        capabilities: ProviderCapabilities {
            quota: false,
            multi_account_vault: false,
            argos_inference: false,
            mcp_host: false,
        },
    },
    ProviderSpec {
        id: "cloudflare_account_id",
        aliases: &[],
        display_name: "Cloudflare Account ID",
        short_label: "Cloudflare Account",
        vendor: "Cloudflare",
        category: ProviderCategory::Infra,
        auth_modes: &[ProviderAuthMode::ApiKey],
        credential_key: "cloudflare_account_id",
        env_vars: &["CLOUDFLARE_ACCOUNT_ID"],
        cli_binary: None,
        cli_login_cmd: None,
        cli_install_cmd: None,
        cli_doc_url: None,
        portal_url: None,
        portal_label: None,
        api_key_placeholder: None,
        default_source_hint: None,
        logo_asset: "",
        mcp_engine_key: None,
        is_auxiliary: true,
        capabilities: ProviderCapabilities {
            quota: false,
            multi_account_vault: false,
            argos_inference: false,
            mcp_host: false,
        },
    },
];

const QUOTA_PROVIDER_IDS: &[&str] = &[
    "antigravity",
    "qoder",
    "claude",
    "codex",
    "opencode",
    "grok",
    "gemini",
    "cursor",
    "droid",
    "copilot",
    "deepseek",
    "kimi",
];

const CREDENTIAL_PROVIDER_IDS: &[&str] = &[
    "grok",
    "grok_transcription",
    "opencode",
    "deepseek",
    "vercel",
    "cloudflare",
    "cloudflare_account_id",
    "elevenlabs",
    "gemini",
    "kimi",
    "claude",
    "codex",
];

const CLI_DETECTABLE_PROVIDER_IDS: &[&str] = &[
    "antigravity",
    "codex",
    "grok",
    "opencode",
    "cursor",
    "claude",
    "gemini",
];

fn find_spec(id_or_alias: &str) -> Option<&'static ProviderSpec> {
    let needle = id_or_alias.trim().to_ascii_lowercase();
    if needle.is_empty() {
        return None;
    }
    PROVIDER_SPECS.iter().find(|spec| {
        spec.id.eq_ignore_ascii_case(&needle)
            || spec
                .aliases
                .iter()
                .any(|alias| alias.eq_ignore_ascii_case(&needle))
    })
}

pub fn all_descriptors() -> Vec<ProviderDescriptor> {
    PROVIDER_SPECS
        .iter()
        .map(ProviderSpec::to_descriptor)
        .collect()
}

pub fn visible_descriptors() -> Vec<ProviderDescriptor> {
    PROVIDER_SPECS
        .iter()
        .filter(|spec| !spec.is_auxiliary)
        .map(ProviderSpec::to_descriptor)
        .collect()
}

pub fn find_descriptor(id_or_alias: &str) -> Option<ProviderDescriptor> {
    find_spec(id_or_alias).map(ProviderSpec::to_descriptor)
}

pub fn canonical_provider_id(id_or_alias: &str) -> Option<&'static str> {
    find_spec(id_or_alias).map(|spec| spec.id)
}

pub fn provider_display_name(id_or_alias: &str) -> &'static str {
    find_spec(id_or_alias)
        .map(|spec| spec.display_name)
        .unwrap_or("Unknown Provider")
}

pub fn provider_env_vars(provider: &str) -> &'static [&'static str] {
    find_spec(provider).map(|spec| spec.env_vars).unwrap_or(&[])
}

pub fn quota_provider_ids() -> &'static [&'static str] {
    QUOTA_PROVIDER_IDS
}

pub fn credential_provider_ids() -> &'static [&'static str] {
    CREDENTIAL_PROVIDER_IDS
}

pub fn cli_detectable_provider_ids() -> &'static [&'static str] {
    CLI_DETECTABLE_PROVIDER_IDS
}

#[tauri::command]
pub async fn list_provider_descriptors() -> Vec<ProviderDescriptor> {
    visible_descriptors()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn ids_and_aliases_are_unique() {
        let mut seen = HashSet::new();
        for spec in PROVIDER_SPECS {
            assert!(
                seen.insert(spec.id.to_ascii_lowercase()),
                "duplicate provider id: {}",
                spec.id
            );
            for alias in spec.aliases {
                assert!(
                    seen.insert(alias.to_ascii_lowercase()),
                    "duplicate provider alias {} on {}",
                    alias,
                    spec.id
                );
            }
        }
    }

    #[test]
    fn visible_descriptors_exclude_auxiliary_entries() {
        let visible = visible_descriptors();
        let all = all_descriptors();
        assert_eq!(all.len(), 18);
        assert_eq!(visible.len(), 16);
        assert!(visible.iter().all(|d| !d.is_auxiliary));
        assert!(all
            .iter()
            .any(|d| d.id == "grok_transcription" && d.is_auxiliary));
        assert!(all
            .iter()
            .any(|d| d.id == "cloudflare_account_id" && d.is_auxiliary));
    }

    #[test]
    fn descriptor_serialization_uses_camel_case() {
        let agy = find_descriptor("agy").expect("agy alias resolves to antigravity");
        assert_eq!(agy.id, "antigravity");
        let val = serde_json::to_value(&agy).expect("serialize descriptor");
        let obj = val.as_object().expect("descriptor JSON object");
        assert!(obj.contains_key("displayName"));
        assert!(obj.contains_key("shortLabel"));
        assert!(obj.contains_key("authModes"));
        assert!(obj.contains_key("credentialKey"));
        assert!(obj.contains_key("envVars"));
        assert!(obj.contains_key("cliBinary"));
        assert!(obj.contains_key("logoAsset"));
        assert!(obj.contains_key("mcpEngineKey"));
        assert!(obj.contains_key("isAuxiliary"));

        let caps = obj
            .get("capabilities")
            .and_then(|v| v.as_object())
            .expect("capabilities object");
        assert!(caps.contains_key("multiAccountVault"));
        assert!(caps.contains_key("argosInference"));
        assert!(caps.contains_key("mcpHost"));

        let roundtrip: ProviderDescriptor =
            serde_json::from_value(val).expect("deserialize descriptor");
        assert_eq!(roundtrip, agy);
    }

    #[test]
    fn quota_credential_and_cli_lists_match_expected_coverage() {
        let quota_ids = quota_provider_ids();
        assert_eq!(quota_ids.len(), 12);
        for &id in quota_ids {
            let desc = find_descriptor(id).expect("quota provider exists in registry");
            assert!(desc.capabilities.quota, "{id} must have quota capability");
        }

        let cred_ids = credential_provider_ids();
        assert_eq!(cred_ids.len(), 12);
        for &id in cred_ids {
            assert!(
                find_descriptor(id).is_some(),
                "credential provider {id} must exist in registry"
            );
        }

        let cli_ids = cli_detectable_provider_ids();
        assert_eq!(
            cli_ids,
            &[
                "antigravity",
                "codex",
                "grok",
                "opencode",
                "cursor",
                "claude",
                "gemini"
            ]
        );
        for &id in cli_ids {
            let desc = find_descriptor(id).expect("cli detectable provider exists in registry");
            assert!(
                desc.cli_binary.is_some(),
                "{id} must define cli_binary for CLI detection"
            );
        }
    }

    #[test]
    fn antigravity_and_gemini_env_vars_remain_strictly_isolated() {
        assert_eq!(provider_env_vars("antigravity"), &[] as &[&str]);
        assert_eq!(provider_env_vars("agy"), &[] as &[&str]);
        assert_eq!(provider_env_vars("gemini"), &["GEMINI_API_KEY"]);
        assert_eq!(canonical_provider_id("claude-code"), Some("claude"));
        assert_eq!(provider_display_name("open-code"), "OpenCode");
    }
}
