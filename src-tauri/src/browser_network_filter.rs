//! Native CDP network, tracker, and media resource filtering for Kite Browser v2.
//!
//! Hidden / unwatched agent tabs block ad/analytics/tracker beacons plus heavy media/font
//! streams so background runs spend zero bandwidth or GPU decode RAM. Watched / human tabs
//! run full unblocked 60 FPS GPU video & DRM (with optional lightweight tracker-only filter).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use kite_browser_core::engine::TabDiscardPolicy;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::browser_cdp::{call_cdp, CdpTarget};

/// Active resource blocking profile applied to a browser surface over CDP.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkFilterProfile {
    /// Background / unwatched agent runs: block trackers, ads, analytics, video streams, & fonts.
    AgentHidden,
    /// Watched / human browsing with optional tracker-only blocking (full media/YouTube/DRM).
    HumanWatchedTrackersOnly,
    /// Watched / human browsing with zero URL blocking (full 60 FPS GPU video & DRM).
    HumanUnblocked,
}

pub const TRACKER_URL_PATTERNS: &[&str] = &[
    "*doubleclick.net*",
    "*googlesyndication.com*",
    "*google-analytics.com*",
    "*googletagmanager.com*",
    "*connect.facebook.net*",
    "*hotjar.com*",
    "*mixpanel.com*",
    "*segment.io*",
    "*api.segment.io*",
    "*fullstory.com*",
    "*clarity.ms*",
    "*taboola.com*",
    "*outbrain.com*",
    "*adservice.google.com*",
    "*pagead2.googlesyndication.com*",
];

pub const HEAVY_MEDIA_AND_FONT_PATTERNS: &[&str] = &[
    "*.mp4",
    "*.mp4?*",
    "*.webm",
    "*.webm?*",
    "*.m3u8",
    "*.m3u8?*",
    "*.mpd",
    "*.mpd?*",
    "*.ogv",
    "*.ogv?*",
    "*.avi",
    "*.mov",
    "*.woff2",
    "*.woff2?*",
    "*googlevideo.com/videoplayback*",
];

fn active_filter_profiles() -> &'static Mutex<HashMap<String, NetworkFilterProfile>> {
    static MAP: OnceLock<Mutex<HashMap<String, NetworkFilterProfile>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Resolves which network filter profile should be active for a surface.
pub fn resolve_surface_filter_profile(
    is_agent_hidden: bool,
    policy: &TabDiscardPolicy,
) -> NetworkFilterProfile {
    if is_agent_hidden && policy.block_media_in_agent_tabs {
        NetworkFilterProfile::AgentHidden
    } else if policy.block_trackers_in_human_tabs {
        NetworkFilterProfile::HumanWatchedTrackersOnly
    } else {
        NetworkFilterProfile::HumanUnblocked
    }
}

/// Returns the CDP `Network.setBlockedURLs` wildcard list for `profile`.
pub fn blocked_url_patterns_for(profile: NetworkFilterProfile) -> Vec<&'static str> {
    match profile {
        NetworkFilterProfile::HumanUnblocked => Vec::new(),
        NetworkFilterProfile::HumanWatchedTrackersOnly => TRACKER_URL_PATTERNS.to_vec(),
        NetworkFilterProfile::AgentHidden => {
            let mut urls =
                Vec::with_capacity(TRACKER_URL_PATTERNS.len() + HEAVY_MEDIA_AND_FONT_PATTERNS.len());
            urls.extend_from_slice(TRACKER_URL_PATTERNS);
            urls.extend_from_slice(HEAVY_MEDIA_AND_FONT_PATTERNS);
            urls
        }
    }
}

fn wildcard_match_ci(pattern: &str, text: &str) -> bool {
    let p = pattern.to_ascii_lowercase();
    let t = text.to_ascii_lowercase();
    let parts: Vec<&str> = p.split('*').collect();
    if parts.len() == 1 {
        return t == p;
    }
    let mut pos = 0usize;
    for (idx, part) in parts.iter().enumerate() {
        if part.is_empty() {
            continue;
        }
        if idx == 0 && !p.starts_with('*') {
            if !t.starts_with(part) {
                return false;
            }
            pos = part.len();
        } else if idx == parts.len() - 1 && !p.ends_with('*') {
            if t.len() < pos + part.len() || !t[pos..].ends_with(part) {
                return false;
            }
            pos = t.len();
        } else if let Some(found) = t[pos..].find(part) {
            pos += found + part.len();
        } else {
            return false;
        }
    }
    true
}

/// Pure matcher testing whether `url` would be blocked under `profile`.
pub fn url_matches_filter_profile(url: &str, profile: NetworkFilterProfile) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return false;
    }
    blocked_url_patterns_for(profile)
        .into_iter()
        .any(|pat| wildcard_match_ci(pat, trimmed))
}

/// Applies `Network.setBlockedURLs` onto a live CDP target when its profile changes.
/// Returns `Ok(true)` if the profile changed and was pushed, or `Ok(false)` on no-op.
pub async fn apply_network_filter_profile<'a>(
    surface_id: &str,
    target: impl Into<CdpTarget<'a>>,
    profile: NetworkFilterProfile,
) -> Result<bool, String> {
    let already_applied = active_filter_profiles()
        .lock()
        .ok()
        .and_then(|m| m.get(surface_id).copied())
        == Some(profile);
    if already_applied {
        return Ok(false);
    }

    let target = target.into();
    let urls = blocked_url_patterns_for(profile);
    let _ = call_cdp(target, "Network.enable", json!({}), 2000).await;
    call_cdp(
        target,
        "Network.setBlockedURLs",
        json!({ "urls": urls }),
        2500,
    )
    .await?;

    if let Ok(mut map) = active_filter_profiles().lock() {
        map.insert(surface_id.to_string(), profile);
    }
    Ok(true)
}

/// Helper to toggle a live WebView2 surface between hidden-agent blocking and human-watched mode.
pub fn sync_surface_filter_for_visibility(
    app: &tauri::AppHandle,
    surface_id: &str,
    is_agent_hidden: bool,
) {
    let Some(webview) = crate::browser::webview_for_surface(app, surface_id) else {
        return;
    };
    let policy = crate::browser_policy::load_policy_from_disk()
        .map(|p| p.discard_policy)
        .unwrap_or_default();
    let profile = resolve_surface_filter_profile(is_agent_hidden, &policy);
    let sid = surface_id.to_string();
    tauri::async_runtime::spawn(async move {
        let _ = apply_network_filter_profile(&sid, &webview, profile).await;
    });
}

/// Clears cached filter state when a surface closes or discards.
pub fn clear_surface_filter_state(surface_id: &str) {
    if let Ok(mut map) = active_filter_profiles().lock() {
        map.remove(surface_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_hidden_blocks_trackers_and_heavy_media_while_human_mode_allows_youtube_media() {
        let video_url = "https://cdn.example.com/assets/hero-demo.mp4?v=2";
        let hls_url = "https://stream.example.com/live/master.m3u8";
        let yt_playback = "https://rr3---sn-abc.googlevideo.com/videoplayback?itag=248&mime=video/webm";
        let font_url = "https://fonts.gstatic.com/s/inter/v13/inter.woff2";
        let tracker_url = "https://www.google-analytics.com/g/collect?v=2";
        let app_api_url = "http://localhost:3000/api/orders";

        // AgentHidden blocks trackers + heavy media/fonts, but NEVER blocks app APIs.
        assert!(url_matches_filter_profile(video_url, NetworkFilterProfile::AgentHidden));
        assert!(url_matches_filter_profile(hls_url, NetworkFilterProfile::AgentHidden));
        assert!(url_matches_filter_profile(yt_playback, NetworkFilterProfile::AgentHidden));
        assert!(url_matches_filter_profile(font_url, NetworkFilterProfile::AgentHidden));
        assert!(url_matches_filter_profile(tracker_url, NetworkFilterProfile::AgentHidden));
        assert!(!url_matches_filter_profile(app_api_url, NetworkFilterProfile::AgentHidden));

        // HumanUnblocked allows ALL video/YouTube/fonts/APIs at full 60 FPS GPU.
        assert!(!url_matches_filter_profile(video_url, NetworkFilterProfile::HumanUnblocked));
        assert!(!url_matches_filter_profile(hls_url, NetworkFilterProfile::HumanUnblocked));
        assert!(!url_matches_filter_profile(yt_playback, NetworkFilterProfile::HumanUnblocked));
        assert!(!url_matches_filter_profile(tracker_url, NetworkFilterProfile::HumanUnblocked));

        // HumanWatchedTrackersOnly blocks trackers while allowing YouTube/video/fonts.
        assert!(url_matches_filter_profile(
            tracker_url,
            NetworkFilterProfile::HumanWatchedTrackersOnly
        ));
        assert!(!url_matches_filter_profile(
            yt_playback,
            NetworkFilterProfile::HumanWatchedTrackersOnly
        ));
        assert!(!url_matches_filter_profile(
            video_url,
            NetworkFilterProfile::HumanWatchedTrackersOnly
        ));
    }

    #[test]
    fn resolves_profile_from_visibility_and_policy_flags() {
        let mut policy = TabDiscardPolicy::default();
        assert_eq!(
            resolve_surface_filter_profile(true, &policy),
            NetworkFilterProfile::AgentHidden
        );
        // Trackers/ads are blocked by default even in human watched tabs (video/DRM remain unblocked).
        assert_eq!(
            resolve_surface_filter_profile(false, &policy),
            NetworkFilterProfile::HumanWatchedTrackersOnly
        );

        policy.block_trackers_in_human_tabs = false;
        assert_eq!(
            resolve_surface_filter_profile(false, &policy),
            NetworkFilterProfile::HumanUnblocked
        );

        policy.block_trackers_in_human_tabs = true;
        policy.block_media_in_agent_tabs = false;
        assert_eq!(
            resolve_surface_filter_profile(true, &policy),
            NetworkFilterProfile::HumanWatchedTrackersOnly
        );
    }
}
