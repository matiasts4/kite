use crate::agent_mind::memory::load_agent_mind_at;
use crate::agent_mind::skills::install_managed_skill_at;
use crate::agent_mind::types::{AgentMindError, Starter, STARTERS};
use serde_json::{json, Value};
use std::path::Path;

pub(crate) fn starter_by_id(starter_id: &str) -> Result<&'static Starter, AgentMindError> {
    STARTERS
        .iter()
        .find(|starter| starter.id == starter_id)
        .ok_or_else(|| AgentMindError::new("agent_data_failed", "That starter is not in the catalog."))
}

pub(crate) fn starter_source(starter: &Starter) -> String {
    format!(
        "---\nname: {name}\ndescription: {description}\n---\n{body}\n",
        name = starter.name,
        description = starter.description,
        body = starter.body,
    )
}

pub(crate) fn starter_summaries() -> Vec<Value> {
    STARTERS
        .iter()
        .map(|starter| {
            json!({
                "id": starter.id,
                "title": starter.title,
                "summary": starter.summary,
            })
        })
        .collect()
}

pub(crate) fn install_agent_starter_at(
    root: &Path,
    agent_id: &str,
    starter_id: &str,
) -> Result<Value, AgentMindError> {
    let starter = starter_by_id(starter_id)?;
    install_managed_skill_at(
        root,
        agent_id,
        starter.id,
        &starter_source(starter),
        "starter",
        Some(starter.version),
        "starter_install",
    )?;
    let mind = load_agent_mind_at(root, agent_id)?;
    Ok(json!({
        "installed": true,
        "mind": mind,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_starters_are_v2_have_concise_descriptions_and_pass_skill_guard() {
        assert_eq!(STARTERS.len(), 5);
        for starter in STARTERS {
            assert_eq!(starter.version, 2, "starter {} version", starter.id);
            assert!(
                starter.description.chars().count() <= 80,
                "starter {} description > 80 chars: {}",
                starter.id,
                starter.description.chars().count()
            );
            let report = kite_ctx::scan_skill_source(starter.id, &starter_source(starter));
            assert!(!report.blocked, "starter {} blocked: {:?}", starter.id, report.findings);
            assert!(
                report.warnings.is_empty(),
                "starter {} warnings: {:?}",
                starter.id,
                report.warnings
            );
        }
    }
}
