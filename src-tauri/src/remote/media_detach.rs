use crate::remote::auth::sha256_hex;
use crate::remote::rpc::{
    req_str, RpcContext, RpcDesktopPolicy, RpcError, RpcMethodSpec, RpcScopeRequirement,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};

pub const INLINE_MEDIA_LIMIT_BYTES: usize = 16 * 1024;
pub const INLINE_TOOL_OUTPUT_LIMIT_BYTES: usize = 32 * 1024;
pub const TOOL_OUTPUT_PREVIEW_CHARS: usize = 2048;
pub const MAX_DETACHED_CACHE_BYTES: usize = 64 * 1024 * 1024;
const TRUNCATION_SUFFIX: &str = "\n… [truncated, tap to load full output]";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetachedMediaBlob {
    pub media_ref: String,
    pub mime_type: String,
    pub data_url: Option<String>,
    pub text: Option<String>,
    pub byte_length: usize,
}

#[derive(Default)]
struct DetachedCacheInner {
    entries: HashMap<String, DetachedMediaBlob>,
    order: VecDeque<String>,
    total_bytes: usize,
}

pub struct DetachedMediaCache {
    max_bytes: usize,
    inner: Mutex<DetachedCacheInner>,
}

impl Default for DetachedMediaCache {
    fn default() -> Self {
        Self::new(MAX_DETACHED_CACHE_BYTES)
    }
}

impl DetachedMediaCache {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            max_bytes,
            inner: Mutex::new(DetachedCacheInner::default()),
        }
    }

    pub fn insert_data_url(
        &self,
        mime_type: String,
        data_url: String,
        byte_length: usize,
    ) -> String {
        let hash = sha256_hex(data_url.as_bytes());
        let media_ref = format!("media_{}", &hash[..24]);
        let blob = DetachedMediaBlob {
            media_ref: media_ref.clone(),
            mime_type,
            data_url: Some(data_url),
            text: None,
            byte_length,
        };
        self.insert_blob(blob);
        media_ref
    }

    pub fn insert_text(&self, text: String) -> String {
        let byte_length = text.len();
        let hash = sha256_hex(text.as_bytes());
        let media_ref = format!("media_{}", &hash[..24]);
        let blob = DetachedMediaBlob {
            media_ref: media_ref.clone(),
            mime_type: "text/plain".to_string(),
            data_url: None,
            text: Some(text),
            byte_length,
        };
        self.insert_blob(blob);
        media_ref
    }

    fn insert_blob(&self, blob: DetachedMediaBlob) {
        let blob_bytes = blob.byte_length;
        if blob_bytes > self.max_bytes {
            return;
        }
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.entries.contains_key(&blob.media_ref) {
            Self::touch_lru(&mut guard.order, &blob.media_ref);
            return;
        }
        while guard.total_bytes + blob_bytes > self.max_bytes {
            let Some(oldest) = guard.order.pop_front() else {
                break;
            };
            if let Some(removed) = guard.entries.remove(&oldest) {
                guard.total_bytes = guard.total_bytes.saturating_sub(removed.byte_length);
            }
        }
        guard.total_bytes += blob_bytes;
        guard.order.push_back(blob.media_ref.clone());
        guard.entries.insert(blob.media_ref.clone(), blob);
    }

    pub fn get(&self, media_ref: &str) -> Option<DetachedMediaBlob> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let blob = guard.entries.get(media_ref).cloned()?;
        Self::touch_lru(&mut guard.order, media_ref);
        Some(blob)
    }

    pub fn total_bytes(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .total_bytes
    }

    pub fn len(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entries
            .len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    fn touch_lru(order: &mut VecDeque<String>, key: &str) {
        if let Some(pos) = order.iter().position(|item| item == key) {
            if let Some(existing) = order.remove(pos) {
                order.push_back(existing);
            }
        }
    }
}

static GLOBAL_DETACHED_MEDIA_CACHE: OnceLock<DetachedMediaCache> = OnceLock::new();

pub fn global_detached_media_cache() -> &'static DetachedMediaCache {
    GLOBAL_DETACHED_MEDIA_CACHE.get_or_init(DetachedMediaCache::default)
}

fn parse_data_url_image_mime(value: &str) -> Option<String> {
    if !value.starts_with("data:image/") {
        return None;
    }
    let after_prefix = &value["data:".len()..];
    let end = after_prefix.find([';', ',']).unwrap_or(after_prefix.len());
    let mime = after_prefix[..end].trim();
    if mime.starts_with("image/") {
        Some(mime.to_string())
    } else {
        Some("image/png".to_string())
    }
}

fn extract_heavy_image_payload(att: &Map<String, Value>) -> Option<(&'static str, String, String)> {
    for key in ["dataUrl", "url", "data", "base64"] {
        if let Some(raw) = att.get(key).and_then(Value::as_str) {
            if let Some(mime) = parse_data_url_image_mime(raw) {
                if raw.len() > INLINE_MEDIA_LIMIT_BYTES {
                    return Some((key, mime, raw.to_string()));
                }
                return None;
            }
        }
    }

    let mime = att
        .get("mimeType")
        .or_else(|| att.get("mime_type"))
        .and_then(Value::as_str)
        .filter(|m| m.starts_with("image/"))?;

    for key in ["data", "base64"] {
        if let Some(raw) = att.get(key).and_then(Value::as_str) {
            if raw.len() > INLINE_MEDIA_LIMIT_BYTES {
                let data_url = format!("data:{mime};base64,{raw}");
                return Some((key, mime.to_string(), data_url));
            }
            return None;
        }
    }
    None
}

fn detach_attachment_object(att: &mut Map<String, Value>, cache: &DetachedMediaCache) {
    let Some((matched_key, mime, data_url)) = extract_heavy_image_payload(att) else {
        return;
    };
    let raw_len = att
        .get(matched_key)
        .and_then(Value::as_str)
        .map_or(data_url.len(), str::len);
    let ref_id = cache.insert_data_url(mime.clone(), data_url, raw_len);

    att.remove("dataUrl");
    att.remove("data");
    att.remove("base64");
    if matched_key == "url" {
        att.insert("url".to_string(), Value::String(String::new()));
    }
    att.insert("detached".to_string(), Value::Bool(true));
    att.insert("mediaRef".to_string(), Value::String(ref_id));
    att.insert("mimeType".to_string(), Value::String(mime));
    att.insert("byteLength".to_string(), json!(raw_len));
}

fn truncate_utf8_chars(input: &str, max_chars: usize) -> String {
    let prefix = match input.char_indices().nth(max_chars) {
        Some((idx, _)) => &input[..idx],
        None => input,
    };
    format!("{prefix}{TRUNCATION_SUFFIX}")
}

fn detach_heavy_item_output(item: &mut Map<String, Value>, cache: &DetachedMediaCache) {
    for key in ["output", "toolOutput", "result"] {
        let Some(raw) = item.get(key).and_then(Value::as_str) else {
            continue;
        };
        if raw.len() <= INLINE_TOOL_OUTPUT_LIMIT_BYTES {
            continue;
        }
        let byte_len = raw.len();
        let ref_id = cache.insert_text(raw.to_string());
        let preview = truncate_utf8_chars(raw, TOOL_OUTPUT_PREVIEW_CHARS);
        item.insert(key.to_string(), Value::String(preview));
        item.insert("outputRef".to_string(), Value::String(ref_id));
        item.insert("outputTruncated".to_string(), Value::Bool(true));
        item.insert("outputByteLength".to_string(), json!(byte_len));
        break;
    }
}

pub fn detach_heavy_thread_media(thread: &mut Value) {
    detach_heavy_thread_media_with_cache(thread, global_detached_media_cache());
}

pub fn detach_heavy_thread_media_with_cache(thread: &mut Value, cache: &DetachedMediaCache) {
    let Some(items) = thread.get_mut("items").and_then(Value::as_array_mut) else {
        return;
    };
    for item in items {
        let Some(item_obj) = item.as_object_mut() else {
            continue;
        };
        for array_key in ["attachments", "images"] {
            if let Some(arr) = item_obj.get_mut(array_key).and_then(Value::as_array_mut) {
                for entry in arr {
                    if let Some(att_obj) = entry.as_object_mut() {
                        detach_attachment_object(att_obj, cache);
                    }
                }
            }
        }
        detach_heavy_item_output(item_obj, cache);
    }
}

pub const MEDIA_DETACH_RPC_REGISTRY: &[RpcMethodSpec] = &[RpcMethodSpec {
    method: "thread.media.get",
    desktop_policy: RpcDesktopPolicy::DesktopAllowed,
    required_scope: RpcScopeRequirement::Observe,
}];

pub fn find_media_detach_rpc_spec(method: &str) -> Option<&'static RpcMethodSpec> {
    MEDIA_DETACH_RPC_REGISTRY
        .iter()
        .find(|spec| spec.method == method)
}

pub async fn handle_media_detach_rpc(
    _ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "thread.media.get" => {
            let media_ref = req_str(&params, "mediaRef")?;
            let blob = global_detached_media_cache()
                .get(&media_ref)
                .ok_or_else(|| {
                    RpcError::new(
                        "not_found",
                        format!("Detached media '{media_ref}' was not found or has been evicted."),
                    )
                })?;
            Ok(json!({
                "mediaRef": blob.media_ref,
                "mimeType": blob.mime_type,
                "dataUrl": blob.data_url,
                "text": blob.text,
                "byteLength": blob.byte_length,
            }))
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown media detach RPC method: {method}"),
        )),
    }
}
