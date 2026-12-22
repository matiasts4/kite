mod audit_eval;
mod autonomy;
mod availability;
mod crud;
mod drafts;
mod ipc;
mod paths;
mod profile;
mod types;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_rail;
#[cfg(test)]
mod tests_extended;

#[cfg(test)]
use availability::now_ms;
#[cfg(test)]
use drafts::run_provider_draft_prompt;
#[cfg(test)]
#[allow(unused_imports)]
use crate::persist::{agents, db_connection, persist, threads, AgentProfile};
#[cfg(test)]
#[allow(unused_imports)]
use std::path::{Path, PathBuf};
#[cfg(test)]
#[allow(unused_imports)]
use serde_json::Value;
#[cfg(test)]
#[allow(unused_imports)]
use uuid::Uuid;

// Wildcard re-exports preserve all `pub` items AND Tauri 2 hidden `__cmd__*` macro items.
pub use audit_eval::*;
pub use autonomy::*;
pub use availability::*;
pub use crud::*;
pub use drafts::*;
pub use ipc::*;
pub use paths::*;
pub use profile::*;
pub use types::*;

pub(crate) use paths::{
    plain_display_path,
    normalize_comparable_path,
    path_within_or_equal,
    paths_equal_fs,
    find_matching_workspace_id_for_place,
    resolve_place_entry_path,
    is_path_allowed_for_explicit_places,
    is_workspace_allowed_for_agent_places,
    resolve_agent_place_roots_only,
};
pub(crate) use autonomy::{
    load_agent_autonomy_config_from_conn,
    save_agent_autonomy_config_to_conn,
    sanitize_autonomy_config_patch,
    sync_autonomy_knowledge_packs_to_mind,
};
pub(crate) use availability::{
    availability_snapshot,
};
pub(crate) use crud::{
    resolve_agent_default_workspace_id,
    sync_agent_workspace_dependents,
};
pub(crate) use drafts::{
    draft_agent_with_runner,
};
