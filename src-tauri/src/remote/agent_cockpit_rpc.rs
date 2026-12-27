use crate::remote::auth::now_unix_ms;
use crate::remote::rpc::{
    blocking, opt_str, req_str, RpcContext, RpcDesktopPolicy, RpcError, RpcMethodSpec,
    RpcScopeRequirement,
};
use serde_json::{json, Value};

pub const AGENT_COCKPIT_RPC_REGISTRY: &[RpcMethodSpec] = &[
    RpcMethodSpec { method: "agent.cockpit.summary", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.items.update", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "agent.work_links.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.pr_watches.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.pr_watches.start", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "agent.pr_watches.pause", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "agent.journal.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.groups.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.groups.messages", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.groups.post", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "agent.groups.stop_cascade", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
];

pub fn find_agent_cockpit_rpc_spec(method: &str) -> Option<&'static RpcMethodSpec> {
    AGENT_COCKPIT_RPC_REGISTRY
        .iter()
        .find(|spec| spec.method == method)
}

pub fn is_agent_cockpit_rpc_method(method: &str) -> bool {
    find_agent_cockpit_rpc_spec(method).is_some()
}

pub async fn handle_agent_cockpit_rpc(
    _ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "agent.cockpit.summary" => {
            blocking(move || {
                crate::agent_items::agent_cockpit_summary_sync(Some(params))
                    .map_err(|e| RpcError::new("agent_error", e))
            })
            .await?
        }
        "agent.items.update" => {
            blocking(move || {
                crate::agent_items::update_agent_work_item(Some(params))
                    .map_err(|e| RpcError::new("agent_error", e))
            })
            .await?
        }
        "agent.work_links.list" => {
            blocking(move || {
                crate::agent_items::list_agent_work_links_sync(Some(params))
                    .map_err(|e| RpcError::new("agent_error", e))
            })
            .await?
        }
        "agent.pr_watches.list" => {
            blocking(move || {
                crate::routines::pr_watch::list_pr_watches_sync(Some(params))
                    .map_err(|e| RpcError::new("pr_watch_error", e))
            })
            .await?
        }
        "agent.pr_watches.start" => {
            let agent_id = req_str(&params, "agentId")?;
            let pr_subject = opt_str(&params, "prSubject");
            let pr_url = opt_str(&params, "prUrl");
            if pr_subject.is_none() && pr_url.is_none() {
                return Err(RpcError::invalid_params(
                    "Either 'prSubject' or 'prUrl' is required.",
                ));
            }
            let linked_item_id = opt_str(&params, "linkedItemId");
            let subject = pr_subject.or_else(|| pr_url.clone()).unwrap_or_default();
            let now_ms = now_unix_ms();
            blocking(move || {
                let rec = crate::routines::pr_watch::register_pr_watch_at(
                    &crate::agent_mind::agents_root(),
                    &agent_id,
                    &subject,
                    pr_url.as_deref(),
                    linked_item_id.as_deref(),
                    now_ms,
                )
                .map_err(|e| RpcError::new("pr_watch_error", e))?;
                Ok(json!({ "ok": true, "watch": rec }))
            })
            .await?
        }
        "agent.pr_watches.pause" => {
            blocking(move || {
                crate::routines::pr_watch::pause_pr_watch(Some(params))
                    .map_err(|e| RpcError::new("pr_watch_error", e))
            })
            .await?
        }
        "agent.journal.list" => {
            blocking(move || {
                crate::agent_mind::journal::list_agent_journal_entries(Some(params))
                    .map_err(|e| RpcError::new("agent_error", e))
            })
            .await?
        }
        "agent.groups.list" => {
            blocking(move || {
                let rooms = crate::agent_groups::list_agent_groups_sync(Some(params))
                    .map_err(|e| RpcError::new(e.code, e.message))?;
                Ok(json!({ "groups": rooms }))
            })
            .await?
        }
        "agent.groups.messages" => {
            blocking(move || {
                let msgs = crate::agent_groups::load_agent_group_messages_sync(params)
                    .map_err(|e| RpcError::new(e.code, e.message))?;
                Ok(json!({ "messages": msgs }))
            })
            .await?
        }
        "agent.groups.post" => {
            blocking(move || {
                let res = crate::agent_groups::post_agent_group_message(params)
                    .map_err(|e| RpcError::new(e.code, e.message))?;
                serde_json::to_value(res).map_err(|e| RpcError::internal(e.to_string()))
            })
            .await?
        }
        "agent.groups.stop_cascade" => {
            blocking(move || {
                crate::agent_groups::stop_agent_group_cascade(Some(params))
                    .map_err(|e| RpcError::new("agent_error", e))
            })
            .await?
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::rpc::is_desktop_allowed_rpc_method;

    #[test]
    fn registry_resolves_all_eleven_methods_with_expected_scopes() {
        let expected = [
            ("agent.cockpit.summary", RpcScopeRequirement::Observe),
            ("agent.items.update", RpcScopeRequirement::Steer),
            ("agent.work_links.list", RpcScopeRequirement::Observe),
            ("agent.pr_watches.list", RpcScopeRequirement::Observe),
            ("agent.pr_watches.start", RpcScopeRequirement::Steer),
            ("agent.pr_watches.pause", RpcScopeRequirement::Steer),
            ("agent.journal.list", RpcScopeRequirement::Observe),
            ("agent.groups.list", RpcScopeRequirement::Observe),
            ("agent.groups.messages", RpcScopeRequirement::Observe),
            ("agent.groups.post", RpcScopeRequirement::Steer),
            ("agent.groups.stop_cascade", RpcScopeRequirement::Steer),
        ];
        assert_eq!(AGENT_COCKPIT_RPC_REGISTRY.len(), expected.len());
        for (method, expected_scope) in expected {
            let spec = find_agent_cockpit_rpc_spec(method)
                .unwrap_or_else(|| panic!("missing spec for {method}"));
            assert_eq!(spec.required_scope, expected_scope, "scope mismatch for {method}");
            assert_eq!(
                spec.desktop_policy,
                RpcDesktopPolicy::DesktopAllowed,
                "policy mismatch for {method}"
            );
            assert!(
                is_desktop_allowed_rpc_method(method),
                "expected {method} to be desktop-allowed via find_rpc_method_spec"
            );
        }
    }

    #[test]
    fn does_not_shadow_existing_agent_methods() {
        assert!(find_agent_cockpit_rpc_spec("agent.list").is_none());
        assert!(find_agent_cockpit_rpc_spec("agent.items.list").is_none());
        assert!(find_agent_cockpit_rpc_spec("agent.items.answer").is_none());
        assert!(!is_agent_cockpit_rpc_method("agent.list"));
    }
}
