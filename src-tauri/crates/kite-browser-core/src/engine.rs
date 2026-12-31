//! Bounded live-renderer and network filter policies for Kite Browser.

use serde::{Deserialize, Serialize};

fn default_max_live_user_tabs() -> usize {
    1
}
fn default_max_live_agent_tabs() -> usize {
    2
}
fn default_agent_discard_idle_secs() -> u64 {
    15
}
fn default_user_discard_idle_secs() -> u64 {
    25
}
fn default_true() -> bool {
    true
}

/// Bounded live-renderer and network filter preferences for Kite Browser.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabDiscardPolicy {
    #[serde(default = "default_max_live_user_tabs")]
    pub max_live_user_tabs: usize,
    #[serde(default = "default_max_live_agent_tabs")]
    pub max_live_agent_tabs: usize,
    #[serde(default = "default_agent_discard_idle_secs")]
    pub agent_discard_idle_secs: u64,
    #[serde(default = "default_user_discard_idle_secs")]
    pub user_discard_idle_secs: u64,
    #[serde(default = "default_true")]
    pub block_media_in_agent_tabs: bool,
    #[serde(default = "default_true")]
    pub block_trackers_in_human_tabs: bool,
}

impl Default for TabDiscardPolicy {
    fn default() -> Self {
        Self {
            max_live_user_tabs: default_max_live_user_tabs(),
            max_live_agent_tabs: default_max_live_agent_tabs(),
            agent_discard_idle_secs: default_agent_discard_idle_secs(),
            user_discard_idle_secs: default_user_discard_idle_secs(),
            block_media_in_agent_tabs: true,
            block_trackers_in_human_tabs: true,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::policy::BrowserActuationPolicy;

    #[test]
    fn legacy_policy_json_with_retired_engine_fields_deserializes_cleanly() {
        for raw in [
            r#"{
                "rules": [],
                "autoAllowDiscoveredLoopback": true,
                "jsEvalPolicy": "ask",
                "jsEvalAllowedDomains": [],
                "allowCrossOriginIframes": false
            }"#,
            r#"{ "engineMode": "blood", "agentEngine": "blood", "bloodRuntime": { "transport": "docker" } }"#,
            r#"{ "engineMode": "disabled", "agentEngine": "local_chrome", "localChrome": { "cdpPort": 9222 } }"#,
            r#"{ "engineMode": "hybrid", "agentEngine": "auto" }"#,
        ] {
            let parsed: BrowserActuationPolicy =
                serde_json::from_str(raw).expect("legacy policy deserializes cleanly");
            assert_eq!(parsed.discard_policy.max_live_user_tabs, 1);
            assert_eq!(parsed.discard_policy.max_live_agent_tabs, 2);
            assert_eq!(parsed.discard_policy.agent_discard_idle_secs, 15);
            assert_eq!(parsed.discard_policy.user_discard_idle_secs, 25);
            assert!(parsed.discard_policy.block_media_in_agent_tabs);
            assert!(parsed.discard_policy.block_trackers_in_human_tabs);
        }
    }

    #[test]
    fn policy_roundtrips_discard_policy() {
        let mut policy = BrowserActuationPolicy::default();
        policy.discard_policy.max_live_user_tabs = 3;
        policy.discard_policy.max_live_agent_tabs = 2;
        policy.discard_policy.user_discard_idle_secs = 60;
        policy.discard_policy.block_trackers_in_human_tabs = false;

        let json = serde_json::to_string(&policy).expect("serialize");
        let back: BrowserActuationPolicy = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back.discard_policy.max_live_user_tabs, 3);
        assert_eq!(back.discard_policy.user_discard_idle_secs, 60);
        assert!(!back.discard_policy.block_trackers_in_human_tabs);
        assert!(back.discard_policy.block_media_in_agent_tabs);
    }
}
