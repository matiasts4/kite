use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_128_GCM};
use ring::agreement;
use ring::hkdf::{self, HKDF_SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const MAX_PUSH_SUBSCRIPTIONS: usize = 16;
pub const VAPID_TOKEN_TTL_SECS: u64 = 12 * 3600;
pub const WEB_PUSH_TTL_SECS: u32 = 6 * 3600;
pub const AES128GCM_RECORD_SIZE: u32 = 4096;
pub const ACTIVE_VIEWER_WINDOW_MS: i64 = 90_000;
pub const DEFAULT_VAPID_SUBJECT: &str = "mailto:notifications@kite.local";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZeroContentPushNotice {
    pub title: String,
    pub body: String,
    pub state: String,
    pub machine: String,
    pub thread_id: String,
    pub approval_id: Option<String>,
    pub confirm: bool,
}

fn sanitize_single_line(raw: &str, max_chars: usize, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(max_chars));
    let mut prev_space = true;
    for ch in raw.chars() {
        let c = if ch.is_control() || ch.is_whitespace() { ' ' } else { ch };
        if c == ' ' && prev_space { continue; }
        if out.chars().count() >= max_chars { break; }
        out.push(c);
        prev_space = c == ' ';
    }
    let trimmed = out.trim();
    if trimmed.is_empty() { fallback.to_string() } else { trimmed.to_string() }
}

pub fn build_zero_content_notice(
    state: &str,
    machine: &str,
    title: &str,
    thread_id: &str,
    approval_id: Option<&str>,
) -> ZeroContentPushNotice {
    let norm_state = state.trim().to_ascii_lowercase();
    let state_label = match norm_state.as_str() {
        "needs_you" | "approval_required" | "waiting" => "Needs you",
        "estop" => "ESTOP Active",
        "failed" | "error" => "Failed",
        "finished" | "completed" | "idle" => "Finished",
        "test" => "Test",
        _ => "Updated",
    };
    let clean_machine = sanitize_single_line(machine, 48, "Kite Host");
    let clean_title = sanitize_single_line(title, 120, "Kite Thread");
    let clean_approval = approval_id.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let confirm = clean_approval.is_some();

    ZeroContentPushNotice {
        title: clean_title,
        body: format!("{state_label} · {clean_machine}"),
        state: if norm_state.is_empty() { "updated".to_string() } else { norm_state },
        machine: clean_machine,
        thread_id: thread_id.trim().to_string(),
        approval_id: clean_approval,
        confirm,
    }
}

pub struct ActiveViewerRegistry {
    entries: Mutex<HashMap<String, (String, i64)>>,
}

impl ActiveViewerRegistry {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }

    pub fn set_focused_thread(&self, device_id: &str, thread_id: Option<&str>, now_ms: i64) {
        let dev = device_id.trim();
        if dev.is_empty() {
            return;
        }
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, (_, ts)| now_ms.saturating_sub(*ts) <= ACTIVE_VIEWER_WINDOW_MS);
        match thread_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(tid) => { guard.insert(dev.to_string(), (tid.to_string(), now_ms)); }
            None => { guard.remove(dev); }
        }
    }

    pub fn is_thread_actively_viewed(&self, thread_id: &str, now_ms: i64) -> bool {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return false;
        }
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, (_, ts)| now_ms.saturating_sub(*ts) <= ACTIVE_VIEWER_WINDOW_MS);
        guard.values().any(|(focused_tid, _)| focused_tid == tid)
    }
}

impl Default for ActiveViewerRegistry {
    fn default() -> Self {
        Self::new()
    }
}

pub fn global_active_viewers() -> &'static ActiveViewerRegistry {
    static REGISTRY: OnceLock<ActiveViewerRegistry> = OnceLock::new();
    REGISTRY.get_or_init(ActiveViewerRegistry::new)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VapidKeyPair {
    pub pkcs8_b64url: String,
    pub public_key_b64url: String,
}

impl VapidKeyPair {
    pub fn default_path() -> PathBuf {
        crate::persist::roaming_app_dir().join("web-push-key.json")
    }

    pub fn generate() -> Result<Self, String> {
        let rng = SystemRandom::new();
        let doc = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng)
            .map_err(|_| "Failed generating VAPID P-256 keypair.".to_string())?;
        let kp = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, doc.as_ref(), &rng)
            .map_err(|e| format!("Generated VAPID PKCS#8 rejected: {e}"))?;
        let pub_bytes = kp.public_key().as_ref();
        if pub_bytes.len() != 65 || pub_bytes[0] != 0x04 {
            return Err("Unexpected VAPID P-256 public key format.".to_string());
        }
        Ok(Self {
            pkcs8_b64url: URL_SAFE_NO_PAD.encode(doc.as_ref()),
            public_key_b64url: URL_SAFE_NO_PAD.encode(pub_bytes),
        })
    }

    pub fn load_or_create(path: &Path) -> Result<Self, String> {
        if path.is_file() {
            if let Ok(raw) = std::fs::read_to_string(path) {
                if let Ok(parsed) = serde_json::from_str::<Self>(&raw) {
                    if parsed.validate_keypair().is_ok() {
                        return Ok(parsed);
                    }
                }
            }
        }
        let generated = Self::generate()?;
        write_private_json_atomic(path, &generated)?;
        Ok(generated)
    }

    pub fn validate_keypair(&self) -> Result<(), String> {
        let pkcs8 = decode_b64url_flexible(&self.pkcs8_b64url)?;
        let rng = SystemRandom::new();
        let kp = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &pkcs8, &rng)
            .map_err(|e| format!("Invalid VAPID PKCS#8 key: {e}"))?;
        let expected_pub = URL_SAFE_NO_PAD.encode(kp.public_key().as_ref());
        if expected_pub != self.public_key_b64url {
            return Err("VAPID public key does not match PKCS#8 private key.".to_string());
        }
        Ok(())
    }
}

pub fn sign_vapid_jwt(
    key: &VapidKeyPair,
    audience_origin: &str,
    subject: &str,
    now_secs: u64,
) -> Result<String, String> {
    let origin = extract_push_origin(audience_origin)?;
    let pkcs8 = decode_b64url_flexible(&key.pkcs8_b64url)?;
    let rng = SystemRandom::new();
    let kp = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &pkcs8, &rng)
        .map_err(|e| format!("Failed loading VAPID signing key: {e}"))?;

    let header_json = serde_json::to_vec(&json!({ "typ": "JWT", "alg": "ES256" }))
        .map_err(|e| format!("Failed serializing JWT header: {e}"))?;
    let claims_json = serde_json::to_vec(&json!({
        "aud": origin,
        "exp": now_secs.saturating_add(VAPID_TOKEN_TTL_SECS),
        "sub": if subject.trim().is_empty() { DEFAULT_VAPID_SUBJECT } else { subject.trim() },
    }))
    .map_err(|e| format!("Failed serializing JWT claims: {e}"))?;

    let signing_input = format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(&header_json),
        URL_SAFE_NO_PAD.encode(&claims_json)
    );
    let sig = kp
        .sign(&rng, signing_input.as_bytes())
        .map_err(|_| "Failed signing VAPID JWT.".to_string())?;
    Ok(format!("{signing_input}.{}", URL_SAFE_NO_PAD.encode(sig.as_ref())))
}

pub fn extract_push_origin(endpoint: &str) -> Result<String, String> {
    let trimmed = endpoint.trim();
    let rest = trimmed
        .strip_prefix("https://")
        .ok_or_else(|| "Push endpoint must use https://.".to_string())?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("Push endpoint has invalid authority.".to_string());
    }
    let (host, port_opt) = parse_authority(authority)?;
    if is_disallowed_push_host(host) {
        return Err("Push endpoint host is not allowed (SSRF guard).".to_string());
    }
    if let Some(port) = port_opt {
        Ok(format!("https://{host}:{port}"))
    } else {
        Ok(format!("https://{host}"))
    }
}

fn parse_authority(authority: &str) -> Result<(&str, Option<u16>), String> {
    if let Some(bracketed) = authority.strip_prefix('[') {
        let end = bracketed
            .find(']')
            .ok_or_else(|| "Invalid IPv6 host in push endpoint.".to_string())?;
        let host = &authority[..=end + 1];
        let after = &bracketed[end + 1..];
        let port = if let Some(p_str) = after.strip_prefix(':') {
            Some(parse_valid_port(p_str)?)
        } else if after.is_empty() {
            None
        } else {
            return Err("Invalid port syntax in push endpoint.".to_string());
        };
        return Ok((host, port));
    }

    if let Some((host, p_str)) = authority.rsplit_once(':') {
        if host.is_empty() || host.contains(':') {
            return Err("Invalid host in push endpoint.".to_string());
        }
        Ok((host, Some(parse_valid_port(p_str)?)))
    } else {
        Ok((authority, None))
    }
}

fn parse_valid_port(raw: &str) -> Result<u16, String> {
    let port = raw
        .parse::<u16>()
        .map_err(|_| "Invalid port in push endpoint.".to_string())?;
    if port == 0 {
        return Err("Port 0 is not allowed in push endpoint.".to_string());
    }
    Ok(port)
}

fn is_disallowed_push_host(host: &str) -> bool {
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let lower = bare.to_ascii_lowercase();
    if lower.is_empty()
        || lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
    {
        return true;
    }
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.is_unspecified()
                    || v4.is_broadcast()
                    || v4.is_multicast()
            }
            IpAddr::V6(v6) => {
                let seg0 = v6.segments()[0];
                let is_unique_local = (seg0 & 0xfe00) == 0xfc00;
                let is_link_local = (seg0 & 0xffc0) == 0xfe80;
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_multicast()
                    || is_unique_local
                    || is_link_local
            }
        };
    }
    false
}

struct HkdfLen(usize);

impl hkdf::KeyType for HkdfLen {
    fn len(&self) -> usize {
        self.0
    }
}

pub fn encrypt_rfc8291_aes128gcm(
    plaintext: &[u8],
    subscriber_p256dh: &[u8],
    subscriber_auth: &[u8],
) -> Result<Vec<u8>, String> {
    if subscriber_p256dh.len() != 65 || subscriber_p256dh[0] != 0x04 {
        return Err("Subscriber p256dh must be a 65-byte uncompressed P-256 point.".to_string());
    }
    if subscriber_auth.len() != 16 {
        return Err("Subscriber auth secret must be 16 bytes.".to_string());
    }
    if plaintext.len() + 1 + AES_128_GCM.tag_len() > AES128GCM_RECORD_SIZE as usize {
        return Err("Push payload exceeds single-record aes128gcm limit (4096 bytes).".to_string());
    }

    let rng = SystemRandom::new();
    let mut salt = [0u8; 16];
    rng.fill(&mut salt)
        .map_err(|_| "Failed generating RFC 8291 salt.".to_string())?;

    let as_priv = agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &rng)
        .map_err(|_| "Failed generating ephemeral P-256 key.".to_string())?;
    let as_pub = as_priv
        .compute_public_key()
        .map_err(|_| "Failed computing ephemeral P-256 public key.".to_string())?;
    let as_pub_bytes = as_pub.as_ref();
    if as_pub_bytes.len() != 65 {
        return Err("Unexpected ephemeral P-256 public key length.".to_string());
    }

    let ua_pub = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, subscriber_p256dh);
    let inner_res: Result<(Vec<u8>, [u8; 16], [u8; 12]), String> =
        agreement::agree_ephemeral(as_priv, &ua_pub, |shared_secret| {
            let auth_salt = hkdf::Salt::new(HKDF_SHA256, subscriber_auth);
            let prk_ikm = auth_salt.extract(shared_secret);
            let info_ikm = [b"WebPush: info\0".as_slice(), subscriber_p256dh, as_pub_bytes];
            let okm_ikm = prk_ikm
                .expand(&info_ikm, HkdfLen(32))
                .map_err(|_| "HKDF IKM expand failed.".to_string())?;
            let mut ikm = [0u8; 32];
            okm_ikm
                .fill(&mut ikm)
                .map_err(|_| "HKDF IKM fill failed.".to_string())?;

            let msg_salt = hkdf::Salt::new(HKDF_SHA256, &salt);
            let prk_msg = msg_salt.extract(&ikm);

            let mut cek = [0u8; 16];
            prk_msg
                .expand(&[b"Content-Encoding: aes128gcm\0".as_slice()], HkdfLen(16))
                .map_err(|_| "HKDF CEK expand failed.".to_string())?
                .fill(&mut cek)
                .map_err(|_| "HKDF CEK fill failed.".to_string())?;

            let mut nonce = [0u8; 12];
            prk_msg
                .expand(&[b"Content-Encoding: nonce\0".as_slice()], HkdfLen(12))
                .map_err(|_| "HKDF nonce expand failed.".to_string())?
                .fill(&mut nonce)
                .map_err(|_| "HKDF nonce fill failed.".to_string())?;

            Ok((as_pub_bytes.to_vec(), cek, nonce))
        })
        .map_err(|_| "ECDH P-256 key agreement failed.".to_string())?;

    let (ephem_pub, cek, nonce) = inner_res?;
    let unbound = UnboundKey::new(&AES_128_GCM, &cek)
        .map_err(|_| "Failed initializing AES-128-GCM key.".to_string())?;
    let key = LessSafeKey::new(unbound);

    let mut in_out = Vec::with_capacity(plaintext.len() + 1 + AES_128_GCM.tag_len());
    in_out.extend_from_slice(plaintext);
    in_out.push(0x02);
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::empty(),
        &mut in_out,
    )
    .map_err(|_| "AES-128-GCM encryption failed.".to_string())?;

    let mut out = Vec::with_capacity(16 + 4 + 1 + 65 + in_out.len());
    out.extend_from_slice(&salt);
    out.extend_from_slice(&AES128GCM_RECORD_SIZE.to_be_bytes());
    out.push(65u8);
    out.extend_from_slice(&ephem_pub);
    out.extend_from_slice(&in_out);
    Ok(out)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PushSubscription {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    pub device_name: String,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PushSubscriptionsDisk {
    #[serde(default)]
    subscriptions: Vec<PushSubscription>,
}

pub struct PushSubscriptionStore {
    path: PathBuf,
    subs: Mutex<Vec<PushSubscription>>,
}

impl PushSubscriptionStore {
    pub fn default_path() -> PathBuf {
        crate::persist::roaming_app_dir().join("web-push-subscriptions.json")
    }

    pub fn load_or_create(path: PathBuf) -> Self {
        let loaded = if path.is_file() {
            std::fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str::<PushSubscriptionsDisk>(&s).ok())
                .map(|d| d.subscriptions)
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        Self {
            path,
            subs: Mutex::new(loaded),
        }
    }

    pub fn upsert(&self, mut sub: PushSubscription) -> Result<usize, String> {
        let _ = extract_push_origin(&sub.endpoint)?;
        let p256dh = decode_b64url_flexible(&sub.p256dh)?;
        if p256dh.len() != 65 || p256dh[0] != 0x04 {
            return Err("Invalid p256dh key: expected 65-byte uncompressed P-256 point.".to_string());
        }
        let auth = decode_b64url_flexible(&sub.auth)?;
        if auth.len() != 16 {
            return Err("Invalid auth secret: expected 16 bytes.".to_string());
        }
        sub.endpoint = sub.endpoint.trim().to_string();
        sub.p256dh = URL_SAFE_NO_PAD.encode(p256dh);
        sub.auth = URL_SAFE_NO_PAD.encode(auth);
        sub.device_name = sanitize_single_line(&sub.device_name, 64, "Mobile Device");
        if sub.created_at_ms <= 0 {
            sub.created_at_ms = crate::remote::auth::now_unix_ms();
        }

        let mut guard = self.subs.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.iter_mut().find(|s| s.endpoint == sub.endpoint) {
            *existing = sub;
        } else {
            guard.push(sub);
            while guard.len() > MAX_PUSH_SUBSCRIPTIONS {
                if let Some((oldest_idx, _)) = guard.iter().enumerate().min_by_key(|(_, s)| s.created_at_ms) {
                    guard.remove(oldest_idx);
                } else {
                    break;
                }
            }
        }
        let count = guard.len();
        write_private_json_atomic(&self.path, &PushSubscriptionsDisk { subscriptions: guard.clone() })?;
        Ok(count)
    }

    pub fn unsubscribe(&self, endpoint: &str) -> Result<bool, String> {
        let target = endpoint.trim();
        let mut guard = self.subs.lock().unwrap_or_else(|e| e.into_inner());
        let before = guard.len();
        guard.retain(|s| s.endpoint != target);
        let removed = guard.len() != before;
        if removed {
            write_private_json_atomic(&self.path, &PushSubscriptionsDisk { subscriptions: guard.clone() })?;
        }
        Ok(removed)
    }

    pub fn prune_gone(&self, endpoint: &str) -> Result<bool, String> {
        self.unsubscribe(endpoint)
    }

    pub fn list(&self) -> Vec<PushSubscription> {
        self.subs.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn count(&self) -> usize {
        self.subs.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

pub fn global_push_store() -> &'static PushSubscriptionStore {
    static STORE: OnceLock<PushSubscriptionStore> = OnceLock::new();
    STORE.get_or_init(|| PushSubscriptionStore::load_or_create(PushSubscriptionStore::default_path()))
}

pub fn global_vapid_keys() -> Result<&'static VapidKeyPair, String> {
    static KEYS: OnceLock<Result<VapidKeyPair, String>> = OnceLock::new();
    match KEYS.get_or_init(|| VapidKeyPair::load_or_create(&VapidKeyPair::default_path())) {
        Ok(k) => Ok(k),
        Err(e) => Err(e.clone()),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PushSendSummary {
    pub sent: usize,
    pub failed: usize,
    pub pruned: usize,
    pub suppressed: bool,
}

pub async fn send_web_push_notice(
    notice: &ZeroContentPushNotice,
    force_bypass_suppression: bool,
) -> Result<PushSendSummary, String> {
    let now_ms = crate::remote::auth::now_unix_ms();
    if !force_bypass_suppression
        && global_active_viewers().is_thread_actively_viewed(&notice.thread_id, now_ms)
    {
        return Ok(PushSendSummary { sent: 0, failed: 0, pruned: 0, suppressed: true });
    }

    let store = global_push_store();
    let subs = store.list();
    if subs.is_empty() {
        return Ok(PushSendSummary { sent: 0, failed: 0, pruned: 0, suppressed: false });
    }

    let vapid = global_vapid_keys()?;
    let payload_bytes = serde_json::to_vec(notice)
        .map_err(|e| format!("Failed serializing push notice: {e}"))?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed building push HTTP client: {e}"))?;

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let urgency = if notice.confirm || notice.state == "needs_you" || notice.state == "failed" {
        "high"
    } else {
        "normal"
    };

    let mut sent = 0usize;
    let mut failed = 0usize;
    let mut pruned = 0usize;

    for sub in subs {
        let Ok(p256dh) = decode_b64url_flexible(&sub.p256dh) else {
            failed += 1;
            continue;
        };
        let Ok(auth) = decode_b64url_flexible(&sub.auth) else {
            failed += 1;
            continue;
        };
        let Ok(ciphertext) = encrypt_rfc8291_aes128gcm(&payload_bytes, &p256dh, &auth) else {
            failed += 1;
            continue;
        };
        let Ok(jwt) = sign_vapid_jwt(vapid, &sub.endpoint, DEFAULT_VAPID_SUBJECT, now_secs) else {
            failed += 1;
            continue;
        };
        let auth_hdr = format!("vapid t={jwt}, k={}", vapid.public_key_b64url);
        let resp = client
            .post(&sub.endpoint)
            .header("Content-Encoding", "aes128gcm")
            .header("Content-Type", "application/octet-stream")
            .header("TTL", WEB_PUSH_TTL_SECS.to_string())
            .header("Urgency", urgency)
            .header("Authorization", auth_hdr)
            .body(ciphertext)
            .send()
            .await;

        match resp {
            Ok(r) if r.status().is_success() => sent += 1,
            Ok(r) if r.status().as_u16() == 404 || r.status().as_u16() == 410 => {
                if store.prune_gone(&sub.endpoint).unwrap_or(false) {
                    pruned += 1;
                }
            }
            Ok(_) | Err(_) => failed += 1,
        }
    }

    Ok(PushSendSummary { sent, failed, pruned, suppressed: false })
}

pub(crate) fn decode_b64url_flexible(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim().trim_end_matches('=');
    URL_SAFE_NO_PAD
        .decode(trimmed)
        .map_err(|e| format!("Invalid base64url encoding: {e}"))
}

pub(crate) fn write_private_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating directory '{}': {e}", parent.display()))?;
    }
    let json = serde_json::to_string_pretty(value)
        .map_err(|e| format!("Failed serializing JSON: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &json)
        .map_err(|e| format!("Failed writing temp file '{}': {e}", tmp.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
        std::fs::write(path, &json)
            .map_err(|e| format!("Failed writing file '{}': {e}", path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
    }
    Ok(())
}
