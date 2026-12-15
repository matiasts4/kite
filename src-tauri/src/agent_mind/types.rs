use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MEMORY_BYTE_LIMIT: usize = 200_000;
pub const SKILL_BYTE_LIMIT: usize = 64_000;
pub const MEMORY_CHAR_BUDGET: usize = 4_000;
pub const USER_CHAR_BUDGET: usize = 2_000;
pub const PROMPT_MEMORY_DISPLAY_BUDGET: usize = 2_200;
pub const PROMPT_USER_DISPLAY_BUDGET: usize = 1_375;
pub const SKILL_NAME_LIMIT: usize = 64;
pub const SKILL_DESCRIPTION_LIMIT: usize = 256;
pub const SKILL_INDEX_DESC_MAX_CHARS: usize = 80;
pub const MAX_INLINE_SKILL_CHARS: usize = 1_500;
pub const MAX_SKILLS: usize = 200;
pub const MANDATES_PROMPT_MAX_CHARS: usize = 1_200;
pub const REMINDERS_PROMPT_MAX_CHARS: usize = 900;
pub const INTENT_BACKLOG_PROMPT_MAX_CHARS: usize = 900;
pub const PROMPT_CACHE_BOUNDARY: &str = "<!-- KITE_PROMPT_CACHE_BOUNDARY -->";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptSectionFootprint {
    pub id: String,
    pub label: String,
    pub chars: usize,
    pub layer: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PromptFootprint {
    pub total_chars: usize,
    pub stable_prefix_chars: usize,
    pub volatile_suffix_chars: usize,
    pub memory_chars: usize,
    pub user_chars: usize,
    pub skills_index_chars: usize,
    pub guardrails_chars: usize,
    pub project_memory_chars: usize,
    pub indexed_project_records: usize,
    #[serde(default)]
    pub mandates_chars: usize,
    #[serde(default)]
    pub reminders_chars: usize,
    #[serde(default)]
    pub calibration_chars: usize,
    pub skill_count: usize,
    pub inlined_skill_count: usize,
    pub volatile_findings: usize,
    pub sections: Vec<PromptSectionFootprint>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompiledAgentEnvelope {
    pub stable_prefix: String,
    pub volatile_suffix: String,
    pub footprint: PromptFootprint,
}

impl CompiledAgentEnvelope {
    pub fn into_joined_document(&self) -> String {
        let stable = self.stable_prefix.trim_end();
        let volatile = self.volatile_suffix.trim();
        if volatile.is_empty() {
            if stable.is_empty() {
                String::new()
            } else {
                format!("{stable}\n")
            }
        } else if stable.is_empty() {
            format!("{PROMPT_CACHE_BOUNDARY}\n\n{volatile}\n")
        } else {
            format!("{stable}\n\n{PROMPT_CACHE_BOUNDARY}\n\n{volatile}\n")
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentMindError {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFrontmatter {
    pub name: Option<String>,
    pub description: Option<String>,
    pub manual_only: bool,
    pub context_mode: String,
    #[serde(default)]
    pub always_inline: bool,
    pub requires_bins: Vec<String>,
    pub requires_env: Vec<String>,
}

impl Default for SkillFrontmatter {
    fn default() -> Self {
        Self {
            name: None,
            description: None,
            manual_only: false,
            context_mode: "inline".to_string(),
            always_inline: false,
            requires_bins: Vec::new(),
            requires_env: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedSkillContent {
    pub ref_key: String,
    pub id: String,
    pub scope: String,
    pub path: String,
    pub frontmatter: SkillFrontmatter,
    pub body: String,
    pub source: String,
}

impl AgentMindError {
    pub(crate) fn new(code: &str, message: &str) -> Self {
        Self { code: code.chars().take(64).collect(), message: message.chars().take(500).collect() }
    }
}

pub(crate) struct Starter {
    pub(crate) id: &'static str,
    pub(crate) version: u32,
    pub(crate) title: &'static str,
    pub(crate) summary: &'static str,
    pub(crate) name: &'static str,
    pub(crate) description: &'static str,
    pub(crate) body: &'static str,
}

pub(crate) struct TextRecord {
    pub(crate) text: String,
    pub(crate) revision: Option<String>,
    pub(crate) updated_at: Option<i64>,
    pub(crate) issue: Option<Value>,
}

pub(crate) const STARTERS: &[Starter] = &[
    Starter {
        id: "keep-a-memory",
        version: 2,
        title: "Keep a memory",
        summary: "Save a fact that should still be true after this chat.",
        name: "Keep a memory",
        description: "Save durable builder preferences or facts via kite_memory.",
        body: "Write one durable line into agent memory via kite_memory (save_observation or memory.txt), and use search_project for workspace specs. Leave secrets out.",
    },
    Starter {
        id: "write-a-skill",
        version: 2,
        title: "Write a skill",
        summary: "Turn a repeated procedure into a skill the agent can read back.",
        name: "Write a skill",
        description: "Capture repeated procedures via kite_skill or /learn.",
        body: "Create or refine the skill via kite_skill(action=\"create\"|\"patch\") or /learn with a short name, a <=80-char description, and steps. Leave secrets out.",
    },
    Starter {
        id: "research-a-question",
        version: 2,
        title: "Research a question",
        summary: "Answer a question from the project files before guessing.",
        name: "Research a question",
        description: "Use when the builder asks what the code or documents actually say.",
        body: "Read the relevant files first, then answer with the paths you checked and what is still unknown.",
    },
    Starter {
        id: "draft-for-a-reader",
        version: 2,
        title: "Draft for a reader",
        summary: "Draft text for a specific reader, then revise it once.",
        name: "Draft for a reader",
        description: "Use when the builder wants a draft written for someone else to read.",
        body: "Name the reader, write the draft, and revise it once for clarity.",
    },
    Starter {
        id: "root-cause",
        version: 2,
        title: "Root cause",
        summary: "Trace a failure to the change that produced it.",
        name: "Root cause",
        description: "Use when something fails and the builder wants the cause, not a workaround.",
        body: "Reproduce the failure, find the producing change, and say what would prevent it.",
    },
];
