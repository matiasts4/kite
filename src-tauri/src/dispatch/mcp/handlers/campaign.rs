use super::super::permissions::ToolPermissions;
use super::super::tool_result;
use serde_json::{json, Value};

pub(crate) fn is_workspace_authorized_for_agent(caller: &str, workspace_id: Option<&str>) -> bool {
    let Some(ws_id) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Some(ws_dir) = crate::agent_playbooks::resolve_workspace_dir(Some(ws_id)) else {
        return false;
    };
    let canon_ws = std::fs::canonicalize(&ws_dir).unwrap_or(ws_dir);
    let roots = crate::agents::resolve_agent_authorized_roots(Some(caller), None);
    roots.into_iter().any(|r| {
        let canon_r = std::fs::canonicalize(&r).unwrap_or(r);
        canon_ws == canon_r || canon_ws.starts_with(&canon_r)
    })
}

pub(crate) fn verify_campaign_owner(campaign_id: &str, caller_agent_id: Option<&str>) -> Result<(), String> {
    let Some(caller) = caller_agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let listed = crate::agent_campaigns::list_agent_campaigns_sync(None)?;
    let campaigns = listed
        .get("campaigns")
        .and_then(Value::as_array)
        .ok_or_else(|| "Failed to list campaigns for authorization.".to_string())?;
    let Some(campaign) = campaigns
        .iter()
        .find(|c| c.get("id").and_then(Value::as_str) == Some(campaign_id))
    else {
        return Err(format!("Campaign '{campaign_id}' not found."));
    };
    let owner = campaign
        .get("agentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if !owner.is_empty() && owner == caller {
        return Ok(());
    }
    let ws_id = campaign.get("workspaceId").and_then(Value::as_str);
    if is_workspace_authorized_for_agent(caller, ws_id) {
        return Ok(());
    }
    Err(format!(
        "Permission denied: campaign '{campaign_id}' belongs to agent '{owner}' outside workspaces authorized for '{caller}'."
    ))
}

pub(crate) fn verify_slice_owner(slice_id: &str, caller_agent_id: Option<&str>) -> Result<(), String> {
    let Some(caller) = caller_agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let listed = crate::agent_campaigns::list_campaign_slices_sync(None)?;
    let slices = listed
        .get("slices")
        .and_then(Value::as_array)
        .ok_or_else(|| "Failed to list campaign slices for authorization.".to_string())?;
    let Some(slice) = slices
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(slice_id))
    else {
        return Err(format!("Campaign slice '{slice_id}' not found."));
    };
    let campaign_id = slice
        .get("campaignId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Campaign slice '{slice_id}' is missing campaignId."))?;
    verify_campaign_owner(campaign_id, Some(caller))
}

pub(crate) fn call_kite_campaign(args: &Value, perms: &ToolPermissions) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let cid = args
        .get("campaign_id")
        .or_else(|| args.get("campaignId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let caller_agent_id = perms
        .agent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let requested_aid = args
        .get("agent_id")
        .or_else(|| args.get("agentId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let (Some(caller), Some(req_aid)) = (caller_agent_id, requested_aid) {
        if req_aid != caller {
            return tool_result(
                format!("Permission denied: caller agent '{caller}' cannot access campaigns for '{req_aid}'."),
                true,
            );
        }
    }

    let is_mutating = matches!(
        action,
        "create"
            | "update"
            | "upsert_focus"
            | "remove_focus"
            | "draft_from_roadmap"
            | "request_launch"
            | "start"
            | "pause"
            | "resume"
            | "approve_proposal"
            | "accept_slice"
            | "accept_all_ready"
            | "reject_slice"
    );
    if is_mutating {
        let campaign_policy = perms
            .tool_policies
            .get("campaign")
            .map(|s| s.trim().to_ascii_lowercase());
        if campaign_policy.as_deref() == Some("deny") {
            return tool_result(
                "Permission denied: 'campaign' tool policy is set to deny.",
                true,
            );
        }
        if caller_agent_id.is_some()
            && !perms.allow_scheduling
            && campaign_policy.as_deref() != Some("allow")
        {
            return tool_result(
                "Permission denied: mutating campaigns requires allow_agent_scheduling or 'campaign' allow policy.",
                true,
            );
        }
    }

    let aid = caller_agent_id.or(requested_aid);

    let res = match action {
        "list" => {
            if let Some(caller) = caller_agent_id {
                crate::agent_campaigns::list_agent_campaigns_sync(None).map(|v| {
                    let filtered: Vec<Value> = v
                        .get("campaigns")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter(|c| {
                                    let owner = c.get("agentId").and_then(Value::as_str).unwrap_or("");
                                    let ws_id = c.get("workspaceId").and_then(Value::as_str);
                                    owner == caller || is_workspace_authorized_for_agent(caller, ws_id)
                                })
                                .cloned()
                                .collect()
                        })
                        .unwrap_or_default();
                    json!({ "campaigns": filtered })
                })
            } else {
                crate::agent_campaigns::list_agent_campaigns_sync(Some(json!({
                    "request": { "agentId": aid }
                })))
            }
        }
        "create" | "update" => {
            let mut payload = args.get("campaign").cloned().unwrap_or_else(|| args.clone());
            if let Some(obj) = payload.as_object_mut() {
                if !obj.contains_key("nodeId") {
                    if let Some(raw_node) = obj.get("node_id").cloned() {
                        obj.insert("nodeId".to_string(), raw_node);
                    }
                }
            }
            if let Some(caller) = caller_agent_id {
                if let Some(nested_aid) = payload
                    .get("agentId")
                    .or_else(|| payload.get("agent_id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if nested_aid != caller {
                        return tool_result(
                            format!("Permission denied: caller agent '{caller}' cannot assign campaign to '{nested_aid}'."),
                            true,
                        );
                    }
                }
                if let Some(ws_id) = payload
                    .get("workspaceId")
                    .or_else(|| payload.get("workspace_id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if !is_workspace_authorized_for_agent(caller, Some(ws_id)) {
                        return tool_result(
                            format!("Permission denied: workspace '{ws_id}' is not authorized for agent '{caller}'."),
                            true,
                        );
                    }
                }
            }
            if action == "update" {
                let Some(id) = cid else {
                    return tool_result("kite_campaign action='update' requires 'campaign_id'.", true);
                };
                if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                    return tool_result(err, true);
                }
                if let Some(obj) = payload.as_object_mut() {
                    obj.insert("id".to_string(), json!(id));
                    if caller_agent_id.is_some() {
                        obj.remove("agentId");
                        obj.remove("agent_id");
                    }
                }
            } else if let Some(caller) = caller_agent_id {
                if let Some(obj) = payload.as_object_mut() {
                    if !obj.contains_key("agentId") && !obj.contains_key("agent_id") {
                        obj.insert("agentId".to_string(), json!(caller));
                    }
                }
            }
            crate::agent_campaigns::save_agent_campaign(Some(json!({ "request": payload })))
        }
        "upsert_focus" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='upsert_focus' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let Some(focus) = args.get("focus") else {
                return tool_result("kite_campaign action='upsert_focus' requires 'focus'.", true);
            };
            crate::agent_campaigns::upsert_campaign_focus(Some(json!({
                "request": { "campaignId": id, "focus": focus }
            })))
        }
        "remove_focus" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='remove_focus' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let fid = args
                .get("focus_id")
                .or_else(|| args.get("focusId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(focus_id) = fid else {
                return tool_result("kite_campaign action='remove_focus' requires 'focus_id'.", true);
            };
            crate::agent_campaigns::remove_campaign_focus(id, focus_id)
        }
        "draft_from_roadmap" => {
            let ws_id = args
                .get("workspace_id")
                .or_else(|| args.get("workspaceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let (Some(caller), Some(ws)) = (caller_agent_id, ws_id) {
                if !is_workspace_authorized_for_agent(caller, Some(ws)) {
                    return tool_result(
                        format!("Permission denied: workspace '{ws}' is not authorized for agent '{caller}'."),
                        true,
                    );
                }
            }
            let mut req_obj = args.clone();
            if let (Some(caller), Some(obj)) = (caller_agent_id, req_obj.as_object_mut()) {
                if !obj.contains_key("agentId") && !obj.contains_key("agent_id") {
                    obj.insert("agentId".to_string(), json!(caller));
                }
            }
            crate::agent_campaigns::draft_campaign_from_roadmap(Some(json!({ "request": req_obj })))
        }
        "request_launch" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='request_launch' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let message = args.get("message").and_then(Value::as_str);
            crate::agent_campaigns::request_campaign_launch(Some(json!({
                "request": {
                    "campaignId": id,
                    "agentId": aid,
                    "message": message,
                }
            })))
        }
        "accept_all_ready" => {
            if let Some(id) = cid {
                if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                    return tool_result(err, true);
                }
            } else if caller_agent_id.is_some() {
                return tool_result(
                    "kite_campaign action='accept_all_ready' requires 'campaign_id' when called by an agent.",
                    true,
                );
            }
            crate::agent_campaigns::accept_all_ready_campaign_slices(Some(json!({
                "request": { "campaignId": cid }
            })))
        }
        "status" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='status' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            crate::agent_campaigns::list_agent_campaigns_sync(None).map(|v| {
                let found = v
                    .get("campaigns")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.iter().find(|c| c.get("id").and_then(Value::as_str) == Some(id)))
                    .cloned()
                    .unwrap_or(Value::Null);
                json!({ "campaign": found })
            })
        }
        "start" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='start' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            crate::agent_campaigns::start_agent_campaign(Some(json!({ "request": { "campaignId": id } })))
        }
        "pause" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='pause' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            crate::agent_campaigns::pause_agent_campaign(Some(json!({ "request": { "campaignId": id } })))
        }
        "resume" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='resume' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let add_pct = args
                .get("add_quota_budget_percent")
                .or_else(|| args.get("addQuotaBudgetPercent"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            crate::agent_campaigns::resume_agent_campaign(Some(json!({
                "request": { "campaignId": id, "addQuotaBudgetPercent": add_pct }
            })))
        }
        "approve_proposal" => {
            let sid = args
                .get("slice_id")
                .or_else(|| args.get("sliceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(id) = sid else {
                return tool_result("kite_campaign action='approve_proposal' requires 'slice_id'.", true);
            };
            if let Err(err) = verify_slice_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let auto_start = args
                .get("auto_start")
                .or_else(|| args.get("autoStart"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            crate::agent_campaigns::approve_campaign_proposal(Some(json!({
                "request": { "sliceId": id, "autoStart": auto_start }
            })))
        }
        "accept_slice" => {
            let sid = args
                .get("slice_id")
                .or_else(|| args.get("sliceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(id) = sid else {
                return tool_result("kite_campaign action='accept_slice' requires 'slice_id'.", true);
            };
            if let Err(err) = verify_slice_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            crate::agent_campaigns::accept_campaign_slice(Some(json!({
                "request": { "sliceId": id }
            })))
        }
        "reject_slice" => {
            let sid = args
                .get("slice_id")
                .or_else(|| args.get("sliceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(id) = sid else {
                return tool_result("kite_campaign action='reject_slice' requires 'slice_id'.", true);
            };
            if let Err(err) = verify_slice_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let reason = args
                .get("reason")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            crate::agent_campaigns::reject_campaign_slice(Some(json!({
                "request": { "sliceId": id, "reason": reason }
            })))
        }
        "list_slices" => {
            if let Some(id) = cid {
                if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                    return tool_result(err, true);
                }
            } else if caller_agent_id.is_some() {
                return tool_result(
                    "kite_campaign action='list_slices' requires 'campaign_id' when called by an agent.",
                    true,
                );
            }
            crate::agent_campaigns::list_campaign_slices_sync(Some(json!({
                "request": { "campaignId": cid }
            })))
        }
        "digest" => {
            if let Some(id) = cid {
                if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                    return tool_result(err, true);
                }
            } else if caller_agent_id.is_some() {
                return tool_result(
                    "kite_campaign action='digest' requires 'campaign_id' when called by an agent.",
                    true,
                );
            }
            crate::agent_campaigns::get_campaign_review_digest(Some(json!({
                "request": { "campaignId": cid }
            })))
        }
        other => Err(format!(
            "Unknown kite_campaign action '{other}'. Expected: list, status, create, update, upsert_focus, remove_focus, draft_from_roadmap, request_launch, start, pause, resume, approve_proposal, accept_slice, accept_all_ready, reject_slice, list_slices, digest."
        )),
    };

    match res {
        Ok(val) => tool_result(serde_json::to_string(&val).unwrap_or_default(), false),
        Err(err) => tool_result(err, true),
    }
}

