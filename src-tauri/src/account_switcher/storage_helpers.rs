use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;

use crate::account_switcher::registry::{canon_provider, user_home_dir};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveIdentityProbe {
    pub provider: String,
    pub email: String,
    pub name: Option<String>,
    pub source: String,
}

pub fn decode_jwt_payload(jwt: &str) -> Option<Value> {
    let parts: Vec<&str> = jwt.split('.').collect();
    if parts.len() < 2 {
        return None;
    }
    let mut payload_b64 = parts[1].replace('-', "+").replace('_', "/");
    while payload_b64.len() % 4 != 0 {
        payload_b64.push('=');
    }
    let bytes = crate::chat_attachments::decode_base64(&payload_b64)?;
    serde_json::from_slice(&bytes).ok()
}

pub fn probe_live_provider_identity(provider: &str) -> Option<LiveIdentityProbe> {
    let canon = canon_provider(provider);
    match canon.as_str() {
        "agy" => {
            if let Some((email, name, source)) = crate::quota::read_antigravity_credential_with_source() {
                return Some(LiveIdentityProbe {
                    provider: "agy".into(),
                    email,
                    name,
                    source: source.into(),
                });
            }
            if let Some((email, name)) = crate::quota::read_antigravity_ide_identity() {
                return Some(LiveIdentityProbe {
                    provider: "agy".into(),
                    email,
                    name,
                    source: "state.vscdb".into(),
                });
            }
            None
        }
        "gemini" => {
            let home = user_home_dir();
            let creds_file = home.join(".gemini").join("oauth_creds.json");
            if creds_file.exists() {
                if let Ok(bytes) = fs::read(&creds_file) {
                    if let Ok(val) = serde_json::from_slice::<Value>(&bytes) {
                        if let Some(id_tok) = val.get("id_token").and_then(|v| v.as_str()) {
                            if let Some(payload) = decode_jwt_payload(id_tok) {
                                let email = payload.get("email").and_then(|v| v.as_str()).map(String::from);
                                let name = payload.get("name").and_then(|v| v.as_str()).map(String::from);
                                if let Some(e) = email {
                                    return Some(LiveIdentityProbe {
                                        provider: "gemini".into(),
                                        email: e,
                                        name,
                                        source: "oauth_creds.json".into(),
                                    });
                                }
                            }
                        }
                    }
                }
            }
            let accounts_file = home.join(".gemini").join("google_accounts.json");
            if accounts_file.exists() {
                if let Ok(bytes) = fs::read(&accounts_file) {
                    if let Ok(val) = serde_json::from_slice::<Value>(&bytes) {
                        if let Some(active) = val.get("active").and_then(|v| v.as_str()) {
                            if !active.trim().is_empty() {
                                return Some(LiveIdentityProbe {
                                    provider: "gemini".into(),
                                    email: active.trim().to_string(),
                                    name: None,
                                    source: "google_accounts.json".into(),
                                });
                            }
                        }
                    }
                }
            }
            None
        }
        "codex" => {
            let home = user_home_dir();
            let auth_file = home.join(".codex").join("auth.json");
            if auth_file.exists() {
                if let Ok(bytes) = fs::read(&auth_file) {
                    if let Ok(val) = serde_json::from_slice::<Value>(&bytes) {
                        if let Some(id_tok) = val.get("id_token").and_then(|v| v.as_str()) {
                            if let Some(payload) = decode_jwt_payload(id_tok) {
                                if let Some(e) = payload.get("email").and_then(|v| v.as_str()).map(String::from) {
                                    let name = payload.get("name").and_then(|v| v.as_str()).map(String::from);
                                    return Some(LiveIdentityProbe {
                                        provider: "codex".into(),
                                        email: e,
                                        name,
                                        source: "auth.json".into(),
                                    });
                                }
                            }
                        }
                        if let Some(tokens) = val.get("tokens").and_then(|v| v.as_object()) {
                            if let Some(id_tok) = tokens.get("id_token").and_then(|v| v.as_str()) {
                                if let Some(payload) = decode_jwt_payload(id_tok) {
                                    if let Some(e) = payload.get("email").and_then(|v| v.as_str()).map(String::from) {
                                        let name = payload.get("name").and_then(|v| v.as_str()).map(String::from);
                                        return Some(LiveIdentityProbe {
                                            provider: "codex".into(),
                                            email: e,
                                            name,
                                            source: "tokens.id_token".into(),
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
            None
        }
        "claude" => {
            let home = user_home_dir();
            let claude_json = home.join(".claude.json");
            if claude_json.exists() {
                if let Ok(bytes) = fs::read(&claude_json) {
                    if let Ok(val) = serde_json::from_slice::<Value>(&bytes) {
                        if let Some(email) = val.pointer("/oauthAccount/emailAddress").and_then(|v| v.as_str()) {
                            if !email.trim().is_empty() {
                                return Some(LiveIdentityProbe {
                                    provider: "claude".into(),
                                    email: email.trim().to_string(),
                                    name: None,
                                    source: "claude.json".into(),
                                });
                            }
                        }
                    }
                }
            }
            None
        }
        "grok" => {
            let home = user_home_dir();
            let auth_file = home.join(".grok").join("auth.json");
            if auth_file.exists() {
                if let Ok(bytes) = fs::read(&auth_file) {
                    if let Ok(val) = serde_json::from_slice::<Value>(&bytes) {
                        if let Some(email) = val.get("email").and_then(|v| v.as_str()) {
                            if !email.trim().is_empty() {
                                return Some(LiveIdentityProbe {
                                    provider: "grok".into(),
                                    email: email.trim().to_string(),
                                    name: None,
                                    source: "auth.json".into(),
                                });
                            }
                        }
                    }
                }
            }
            None
        }
        _ => None,
    }
}
