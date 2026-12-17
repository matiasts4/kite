use crate::quick_notes::commands::{
    create_quick_note_sync_at, delete_quick_note_sync_at, dispatch_quick_note_sync_at,
    list_quick_notes_sync_at, quick_notes_status_at, update_quick_note_sync_at,
};
use crate::remote::rpc::{
    blocking, RpcContext, RpcDesktopPolicy, RpcError, RpcMethodSpec, RpcScopeRequirement,
};
use serde_json::Value;

pub const QUICK_NOTES_RPC_REGISTRY: &[RpcMethodSpec] = &[
    RpcMethodSpec {
        method: "notes.status",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Observe,
    },
    RpcMethodSpec {
        method: "notes.list",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Observe,
    },
    RpcMethodSpec {
        method: "notes.create",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Steer,
    },
    RpcMethodSpec {
        method: "notes.update",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Steer,
    },
    RpcMethodSpec {
        method: "notes.delete",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Steer,
    },
    RpcMethodSpec {
        method: "notes.dispatch",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Steer,
    },
];

pub fn find_quick_notes_rpc_spec(method: &str) -> Option<&'static RpcMethodSpec> {
    QUICK_NOTES_RPC_REGISTRY
        .iter()
        .find(|spec| spec.method == method)
}

pub async fn handle_quick_notes_rpc(
    _ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "notes.status" => {
            blocking(move || quick_notes_status_at(&crate::persist::roaming_app_dir())).await
        }
        "notes.list" => {
            blocking(move || {
                list_quick_notes_sync_at(&crate::persist::roaming_app_dir(), Some(&params))
                    .map_err(|e| RpcError::new("notes_error", e))
            })
            .await?
        }
        "notes.create" => {
            blocking(move || {
                let mut payload = params;
                if let Some(obj) = payload.as_object_mut() {
                    if !obj.contains_key("source") {
                        obj.insert("source".to_string(), Value::String("mobile".to_string()));
                    }
                }
                create_quick_note_sync_at(&crate::persist::roaming_app_dir(), Some(&payload))
                    .map_err(|e| RpcError::new("notes_error", e))
            })
            .await?
        }
        "notes.update" => {
            blocking(move || {
                update_quick_note_sync_at(&crate::persist::roaming_app_dir(), Some(&params))
                    .map_err(|e| RpcError::new("notes_error", e))
            })
            .await?
        }
        "notes.delete" => {
            blocking(move || {
                delete_quick_note_sync_at(&crate::persist::roaming_app_dir(), Some(&params))
                    .map_err(|e| RpcError::new("notes_error", e))
            })
            .await?
        }
        "notes.dispatch" => {
            blocking(move || {
                dispatch_quick_note_sync_at(&crate::persist::roaming_app_dir(), Some(&params))
                    .map_err(|e| RpcError::new("notes_error", e))
            })
            .await?
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown quick notes RPC method '{method}'."),
        )),
    }
}
