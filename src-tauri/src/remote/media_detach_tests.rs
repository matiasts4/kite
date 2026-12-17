use super::media_detach::{
    detach_heavy_thread_media_with_cache, find_media_detach_rpc_spec, DetachedMediaCache,
    INLINE_MEDIA_LIMIT_BYTES, INLINE_TOOL_OUTPUT_LIMIT_BYTES, MEDIA_DETACH_RPC_REGISTRY,
    TOOL_OUTPUT_PREVIEW_CHARS,
};
use crate::remote::rpc::{RpcDesktopPolicy, RpcScopeRequirement};
use serde_json::json;

#[test]
fn detaches_heavy_image_attachments_and_preserves_small_ones() {
    let cache = DetachedMediaCache::default();
    let small_data_url = format!("data:image/png;base64,{}", "A".repeat(128));
    let heavy_data_url = format!(
        "data:image/png;base64,{}",
        "B".repeat(INLINE_MEDIA_LIMIT_BYTES + 256)
    );
    let expected_len = heavy_data_url.len();

    let mut thread = json!({
        "id": "t-1",
        "items": [
            {
                "id": "m-1",
                "attachments": [
                    { "id": "small", "dataUrl": small_data_url },
                    { "id": "heavy", "dataUrl": heavy_data_url }
                ]
            }
        ]
    });

    detach_heavy_thread_media_with_cache(&mut thread, &cache);

    let atts = thread["items"][0]["attachments"].as_array().unwrap();
    assert_eq!(atts[0]["dataUrl"], small_data_url);
    assert!(atts[0].get("detached").is_none());

    assert!(atts[1].get("dataUrl").is_none());
    assert_eq!(atts[1]["detached"], true);
    assert_eq!(atts[1]["mimeType"], "image/png");
    assert_eq!(atts[1]["byteLength"], expected_len);

    let media_ref = atts[1]["mediaRef"].as_str().unwrap();
    assert!(media_ref.starts_with("media_"));
    let blob = cache.get(media_ref).expect("cached blob");
    assert_eq!(blob.mime_type, "image/png");
    assert_eq!(blob.data_url.as_deref(), Some(heavy_data_url.as_str()));
    assert_eq!(blob.byte_length, expected_len);
}

#[test]
fn detaches_raw_base64_image_with_mime_type_and_clears_url_variant() {
    let cache = DetachedMediaCache::default();
    let raw_b64 = "C".repeat(INLINE_MEDIA_LIMIT_BYTES + 64);
    let heavy_url = format!(
        "data:image/jpeg;base64,{}",
        "D".repeat(INLINE_MEDIA_LIMIT_BYTES + 64)
    );

    let mut thread = json!({
        "items": [
            {
                "images": [
                    { "mimeType": "image/webp", "base64": raw_b64 },
                    { "url": heavy_url }
                ]
            }
        ]
    });

    detach_heavy_thread_media_with_cache(&mut thread, &cache);

    let imgs = thread["items"][0]["images"].as_array().unwrap();
    assert!(imgs[0].get("base64").is_none());
    assert_eq!(imgs[0]["detached"], true);
    assert_eq!(imgs[0]["mimeType"], "image/webp");
    let ref0 = imgs[0]["mediaRef"].as_str().unwrap();
    let blob0 = cache.get(ref0).unwrap();
    assert!(blob0.data_url.unwrap().starts_with("data:image/webp;base64,"));

    assert_eq!(imgs[1]["url"], "");
    assert_eq!(imgs[1]["detached"], true);
    assert_eq!(imgs[1]["mimeType"], "image/jpeg");
}

#[test]
fn detaches_heavy_tool_output_with_utf8_safe_truncation_and_keeps_small_outputs() {
    let cache = DetachedMediaCache::default();
    let small_output = "ok".repeat(100);
    // Multi-byte UTF-8 chars exceeding 32 KiB
    let heavy_output = "é".repeat(INLINE_TOOL_OUTPUT_LIMIT_BYTES);
    assert!(heavy_output.len() > INLINE_TOOL_OUTPUT_LIMIT_BYTES);

    let mut thread = json!({
        "items": [
            { "id": "small-tool", "output": small_output },
            { "id": "heavy-tool", "toolOutput": heavy_output }
        ]
    });

    detach_heavy_thread_media_with_cache(&mut thread, &cache);

    assert_eq!(thread["items"][0]["output"], small_output);
    assert!(thread["items"][0].get("outputTruncated").is_none());

    let heavy_item = &thread["items"][1];
    assert_eq!(heavy_item["outputTruncated"], true);
    assert_eq!(heavy_item["outputByteLength"], heavy_output.len());
    let preview = heavy_item["toolOutput"].as_str().unwrap();
    assert!(preview.ends_with("\n… [truncated, tap to load full output]"));
    let prefix = preview.strip_suffix("\n… [truncated, tap to load full output]").unwrap();
    assert_eq!(prefix.chars().count(), TOOL_OUTPUT_PREVIEW_CHARS);

    let output_ref = heavy_item["outputRef"].as_str().unwrap();
    let blob = cache.get(output_ref).unwrap();
    assert_eq!(blob.mime_type, "text/plain");
    assert_eq!(blob.text.as_deref(), Some(heavy_output.as_str()));
}

#[test]
fn cache_evicts_least_recently_used_entries_when_over_budget() {
    let cache = DetachedMediaCache::new(300);
    let r1 = cache.insert_text("a".repeat(120));
    let r2 = cache.insert_text("b".repeat(120));
    // Touch r1 so r2 becomes LRU
    assert!(cache.get(&r1).is_some());

    let r3 = cache.insert_text("c".repeat(120));
    assert!(cache.get(&r1).is_some());
    assert!(cache.get(&r2).is_none());
    assert!(cache.get(&r3).is_some());
    assert_eq!(cache.total_bytes(), 240);
}

#[test]
fn media_detach_rpc_registry_exposes_thread_media_get() {
    assert_eq!(MEDIA_DETACH_RPC_REGISTRY.len(), 1);
    let spec = find_media_detach_rpc_spec("thread.media.get").expect("thread.media.get");
    assert_eq!(spec.desktop_policy, RpcDesktopPolicy::DesktopAllowed);
    assert_eq!(spec.required_scope, RpcScopeRequirement::Observe);
    assert!(find_media_detach_rpc_spec("thread.media.unknown").is_none());
}
