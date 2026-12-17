use crate::remote::push::{
    global_active_viewers, write_private_json_atomic, ZeroContentPushNotice,
};
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NtfyConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub topic_url: String,
    #[serde(default)]
    pub access_token: Option<String>,
    #[serde(default)]
    pub include_click_url: bool,
    #[serde(default)]
    pub click_base_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NtfyPublicStatus {
    pub enabled: bool,
    pub topic_url: String,
    pub has_token: bool,
    pub include_click_url: bool,
    pub click_base_url: Option<String>,
}

impl From<&NtfyConfig> for NtfyPublicStatus {
    fn from(cfg: &NtfyConfig) -> Self {
        let has_token = cfg
            .access_token
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        Self {
            enabled: cfg.enabled,
            topic_url: cfg.topic_url.clone(),
            has_token,
            include_click_url: cfg.include_click_url,
            click_base_url: cfg.click_base_url.clone(),
        }
    }
}

fn is_blocked_ntfy_host(authority: &str) -> bool {
    let host_part = if let Some(bracketed) = authority.strip_prefix('[') {
        bracketed.split(']').next().unwrap_or("")
    } else {
        authority.rsplit_once(':').map(|(h, _)| h).unwrap_or(authority)
    };
    let lower = host_part.to_ascii_lowercase();
    if lower.is_empty() || lower == "localhost" || lower.ends_with(".localhost") {
        return true;
    }
    if let Ok(ip) = host_part.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => v4.is_loopback() || v4.is_link_local() || v4.is_unspecified() || v4.is_broadcast() || v4.is_multicast(),
            IpAddr::V6(v6) => {
                let seg0 = v6.segments()[0];
                v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || (seg0 & 0xffc0) == 0xfe80
            }
        };
    }
    false
}

pub fn validate_ntfy_topic_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.chars().any(char::is_control) {
        return Err("ntfy topicUrl must not contain control characters.".to_string());
    }
    let rest = trimmed
        .strip_prefix("https://")
        .ok_or_else(|| "ntfy topicUrl must use https://.".to_string())?;
    if rest.contains('?') || rest.contains('#') {
        return Err("ntfy topicUrl must not contain query parameters or fragments.".to_string());
    }
    let Some((authority, raw_path)) = rest.split_once('/') else {
        return Err("ntfy topicUrl must include a non-empty topic path.".to_string());
    };
    if authority.is_empty() || authority.contains('@') {
        return Err("ntfy topicUrl must not contain embedded userinfo credentials.".to_string());
    }
    if is_blocked_ntfy_host(authority) {
        return Err("ntfy topicUrl host is not allowed (SSRF guard).".to_string());
    }
    let topic = raw_path.trim_matches('/');
    if topic.is_empty() {
        return Err("ntfy topicUrl must include a non-empty topic path.".to_string());
    }
    Ok(format!("https://{authority}/{topic}"))
}

fn normalize_click_base_url(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if val.chars().any(char::is_control) {
        return Err("clickBaseUrl must not contain control characters.".to_string());
    }
    if !val.starts_with("https://") && !val.starts_with("http://") {
        return Err("clickBaseUrl must start with https:// or http://.".to_string());
    }
    if val.contains('@') || val.contains('?') || val.contains('#') {
        return Err("clickBaseUrl must be a clean origin/base URL without credentials or query.".to_string());
    }
    Ok(Some(val.trim_end_matches('/').to_string()))
}

pub fn build_ntfy_headers(
    notice: &ZeroContentPushNotice,
    cfg: &NtfyConfig,
) -> Vec<(String, String)> {
    let priority = if notice.confirm
        || notice.state == "needs_you"
        || notice.state == "approval_required"
    {
        "high"
    } else {
        "default"
    };
    let tags = if notice.confirm || notice.state == "needs_you" {
        "rotating_light"
    } else if notice.state == "failed" || notice.state == "error" {
        "warning"
    } else if notice.state == "finished" || notice.state == "completed" {
        "white_check_mark"
    } else {
        "bell"
    };

    let mut headers = vec![
        ("Title".to_string(), notice.title.clone()),
        ("Priority".to_string(), priority.to_string()),
        ("Tags".to_string(), tags.to_string()),
    ];

    if let Some(token) = cfg
        .access_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        headers.push(("Authorization".to_string(), format!("Bearer {token}")));
    }

    if cfg.include_click_url && !notice.thread_id.trim().is_empty() {
        if let Some(base) = cfg
            .click_base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            headers.push((
                "Click".to_string(),
                format!("{}/thread/{}", base.trim_end_matches('/'), notice.thread_id.trim()),
            ));
        }
    }

    headers
}

pub struct NtfyConfigStore {
    path: PathBuf,
    config: Mutex<NtfyConfig>,
}

impl NtfyConfigStore {
    pub fn default_path() -> PathBuf {
        crate::persist::roaming_app_dir().join("notify-ntfy.json")
    }

    pub fn load_or_create(path: PathBuf) -> Self {
        let loaded = if path.is_file() {
            std::fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str::<NtfyConfig>(&s).ok())
                .unwrap_or_default()
        } else {
            NtfyConfig::default()
        };
        Self {
            path,
            config: Mutex::new(loaded),
        }
    }

    pub fn get_config(&self) -> NtfyConfig {
        self.config.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn get_public_status(&self) -> NtfyPublicStatus {
        let guard = self.config.lock().unwrap_or_else(|e| e.into_inner());
        NtfyPublicStatus::from(&*guard)
    }

    pub fn update_config(
        &self,
        enabled: Option<bool>,
        topic_url: Option<String>,
        access_token: Option<String>,
        clear_token: bool,
        include_click_url: Option<bool>,
        click_base_url: Option<Option<String>>,
    ) -> Result<NtfyPublicStatus, String> {
        let mut guard = self.config.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = guard.clone();

        if let Some(en) = enabled {
            next.enabled = en;
        }
        if let Some(url) = topic_url {
            let trimmed = url.trim();
            if trimmed.is_empty() {
                next.topic_url.clear();
            } else {
                next.topic_url = validate_ntfy_topic_url(trimmed)?;
            }
        }
        if next.enabled {
            if next.topic_url.trim().is_empty() {
                return Err("ntfy topicUrl is required when ntfy is enabled.".to_string());
            }
            next.topic_url = validate_ntfy_topic_url(&next.topic_url)?;
        }

        if clear_token {
            next.access_token = None;
        } else if let Some(tok) = access_token {
            let trimmed = tok.trim();
            if trimmed.chars().any(char::is_control) {
                return Err("ntfy accessToken must not contain control characters.".to_string());
            }
            next.access_token = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }

        if let Some(inc) = include_click_url {
            next.include_click_url = inc;
        }
        if let Some(base_opt) = click_base_url {
            next.click_base_url = normalize_click_base_url(base_opt.as_deref())?;
        }

        write_private_json_atomic(&self.path, &next)?;
        *guard = next;
        Ok(NtfyPublicStatus::from(&*guard))
    }
}

pub fn global_ntfy_store() -> &'static NtfyConfigStore {
    static STORE: OnceLock<NtfyConfigStore> = OnceLock::new();
    STORE.get_or_init(|| NtfyConfigStore::load_or_create(NtfyConfigStore::default_path()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NtfySendResult {
    pub sent: bool,
    pub suppressed: bool,
    pub disabled: bool,
}

pub async fn send_ntfy_notice(
    notice: &ZeroContentPushNotice,
    force_bypass_suppression: bool,
) -> Result<NtfySendResult, String> {
    let now_ms = crate::remote::auth::now_unix_ms();
    if !force_bypass_suppression
        && global_active_viewers().is_thread_actively_viewed(&notice.thread_id, now_ms)
    {
        return Ok(NtfySendResult {
            sent: false,
            suppressed: true,
            disabled: false,
        });
    }

    let cfg = global_ntfy_store().get_config();
    if !cfg.enabled || cfg.topic_url.trim().is_empty() {
        return Ok(NtfySendResult {
            sent: false,
            suppressed: false,
            disabled: true,
        });
    }

    let topic_url = validate_ntfy_topic_url(&cfg.topic_url)?;
    let headers = build_ntfy_headers(notice, &cfg);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed building ntfy HTTP client: {e}"))?;

    let mut req = client.post(&topic_url);
    for (k, v) in headers {
        req = req.header(&k, &v);
    }

    let resp = req
        .body(notice.body.clone())
        .send()
        .await
        .map_err(|e| format!("Failed sending ntfy notification: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("ntfy server returned HTTP {}.", resp.status().as_u16()));
    }

    Ok(NtfySendResult {
        sent: true,
        suppressed: false,
        disabled: false,
    })
}
