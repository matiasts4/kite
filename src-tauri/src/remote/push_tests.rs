use crate::remote::notify::{
    build_ntfy_headers, validate_ntfy_topic_url, NtfyConfig, NtfyPublicStatus,
};
use crate::remote::push::{
    build_zero_content_notice, encrypt_rfc8291_aes128gcm, extract_push_origin, sign_vapid_jwt,
    ActiveViewerRegistry, PushSubscription, PushSubscriptionStore, VapidKeyPair,
    ACTIVE_VIEWER_WINDOW_MS, AES128GCM_RECORD_SIZE, MAX_PUSH_SUBSCRIPTIONS, VAPID_TOKEN_TTL_SECS,
};
use crate::remote::push_quota_rpc::{
    find_push_quota_rpc_spec, normalize_quota_snapshot_for_mobile,
};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_128_GCM};
use ring::agreement;
use ring::hkdf::{self, HKDF_SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};
use serde_json::{json, Value};

struct TestHkdfLen(usize);

impl hkdf::KeyType for TestHkdfLen {
    fn len(&self) -> usize {
        self.0
    }
}

#[test]
fn vapid_keypair_and_es256_jwt_verify_round_trip() {
    let key = VapidKeyPair::generate().expect("generate VAPID P-256 keypair");
    let pub_bytes = URL_SAFE_NO_PAD
        .decode(&key.public_key_b64url)
        .expect("decode public key");
    assert_eq!(pub_bytes.len(), 65);
    assert_eq!(pub_bytes[0], 0x04);

    let now_secs = 1_750_000_000u64;
    let jwt = sign_vapid_jwt(
        &key,
        "https://fcm.googleapis.com/fcm/send/abc123",
        "mailto:ops@kite.local",
        now_secs,
    )
    .expect("sign VAPID JWT");

    let parts: Vec<&str> = jwt.split('.').collect();
    assert_eq!(parts.len(), 3, "JWT must have 3 compact JWS segments");

    let header_val: Value = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(parts[0])
            .expect("decode JWT header"),
    )
    .expect("parse JWT header JSON");
    assert_eq!(header_val["alg"], "ES256");
    assert_eq!(header_val["typ"], "JWT");

    let claims_val: Value = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(parts[1])
            .expect("decode JWT claims"),
    )
    .expect("parse JWT claims JSON");
    assert_eq!(claims_val["aud"], "https://fcm.googleapis.com");
    assert_eq!(claims_val["sub"], "mailto:ops@kite.local");
    let exp = claims_val["exp"].as_u64().expect("exp claim");
    assert!(exp > now_secs && exp <= now_secs + VAPID_TOKEN_TTL_SECS);

    let sig_bytes = URL_SAFE_NO_PAD
        .decode(parts[2])
        .expect("decode JWT signature");
    assert_eq!(sig_bytes.len(), 64, "ES256 raw R||S signature is 64 bytes");

    let signing_input = format!("{}.{}", parts[0], parts[1]);
    let verifier = UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &pub_bytes);
    verifier
        .verify(signing_input.as_bytes(), &sig_bytes)
        .expect("VAPID ES256 signature must verify with public key");
}

#[test]
fn rfc8291_aes128gcm_header_and_roundtrip_decryption() {
    let rng = SystemRandom::new();
    let ua_priv = agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &rng)
        .expect("generate subscriber P-256 key");
    let ua_pub = ua_priv
        .compute_public_key()
        .expect("compute subscriber public key");
    let ua_pub_bytes = ua_pub.as_ref().to_vec();

    let mut auth_secret = [0u8; 16];
    rng.fill(&mut auth_secret).expect("random auth secret");

    let plaintext = r#"{"title":"Build","body":"Needs you · VPS","confirm":true}"#.as_bytes();
    let encrypted = encrypt_rfc8291_aes128gcm(plaintext, &ua_pub_bytes, &auth_secret)
        .expect("encrypt RFC 8291 aes128gcm payload");

    // Header: salt[16] || rs[4 BE = 4096] || idlen[1 = 65] || as_pub[65]
    assert!(encrypted.len() > 86 + 16);
    let salt = &encrypted[0..16];
    let rs = u32::from_be_bytes(encrypted[16..20].try_into().unwrap());
    assert_eq!(rs, AES128GCM_RECORD_SIZE);
    let idlen = encrypted[20];
    assert_eq!(idlen, 65);
    let as_pub_bytes = &encrypted[21..86];
    assert_eq!(as_pub_bytes[0], 0x04);
    let ciphertext = &encrypted[86..];

    // Subscriber-side decryption
    let as_pub_peer = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, as_pub_bytes);
    let (cek, nonce) = agreement::agree_ephemeral(ua_priv, &as_pub_peer, |shared_secret| {
        let auth_salt = hkdf::Salt::new(HKDF_SHA256, &auth_secret);
        let prk_ikm = auth_salt.extract(shared_secret);
        let info_ikm = [b"WebPush: info\0".as_slice(), &ua_pub_bytes, as_pub_bytes];
        let mut ikm = [0u8; 32];
        prk_ikm
            .expand(&info_ikm, TestHkdfLen(32))
            .unwrap()
            .fill(&mut ikm)
            .unwrap();

        let msg_salt = hkdf::Salt::new(HKDF_SHA256, salt);
        let prk_msg = msg_salt.extract(&ikm);
        let mut cek = [0u8; 16];
        prk_msg
            .expand(&[b"Content-Encoding: aes128gcm\0".as_slice()], TestHkdfLen(16))
            .unwrap()
            .fill(&mut cek)
            .unwrap();
        let mut nonce = [0u8; 12];
        prk_msg
            .expand(&[b"Content-Encoding: nonce\0".as_slice()], TestHkdfLen(12))
            .unwrap()
            .fill(&mut nonce)
            .unwrap();
        (cek, nonce)
    })
    .expect("ECDH agreement");

    let key = LessSafeKey::new(UnboundKey::new(&AES_128_GCM, &cek).unwrap());
    let mut buf = ciphertext.to_vec();
    let decrypted = key
        .open_in_place(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut buf)
        .expect("decrypt RFC 8291 ciphertext");

    assert_eq!(decrypted.last().copied(), Some(0x02));
    assert_eq!(&decrypted[..decrypted.len() - 1], plaintext);
}

#[test]
fn zero_content_notice_clamps_title_and_never_leaks_content() {
    let long_title = format!("{}\n\tsecret prompt", "A".repeat(150));
    let notice = build_zero_content_notice(
        "needs_you",
        "VPS-01",
        &long_title,
        "thread-42",
        Some("apr-9"),
    );
    assert!(notice.title.chars().count() <= 120);
    assert!(!notice.title.contains('\n'));
    assert_eq!(notice.body, "Needs you · VPS-01");
    assert!(notice.confirm);
    assert_eq!(notice.approval_id.as_deref(), Some("apr-9"));
}

#[test]
fn active_viewer_registry_suppresses_within_90s_and_expires() {
    let reg = ActiveViewerRegistry::new();
    let t0 = 1_000_000i64;
    reg.set_focused_thread("phone-1", Some("thread-a"), t0);
    assert!(reg.is_thread_actively_viewed("thread-a", t0 + 30_000));
    assert!(!reg.is_thread_actively_viewed("thread-b", t0 + 30_000));
    assert!(!reg.is_thread_actively_viewed("thread-a", t0 + ACTIVE_VIEWER_WINDOW_MS + 1));

    reg.set_focused_thread("phone-2", Some("thread-c"), t0 + ACTIVE_VIEWER_WINDOW_MS + 10);
    assert!(reg.is_thread_actively_viewed("thread-c", t0 + ACTIVE_VIEWER_WINDOW_MS + 20));
    reg.set_focused_thread("phone-2", None, t0 + ACTIVE_VIEWER_WINDOW_MS + 25);
    assert!(!reg.is_thread_actively_viewed("thread-c", t0 + ACTIVE_VIEWER_WINDOW_MS + 30));
}

#[test]
fn push_subscription_store_evicts_oldest_at_16_and_prunes_gone() {
    let dir = std::env::temp_dir().join(format!("kite-push-test-{}", uuid::Uuid::new_v4().simple()));
    let path = dir.join("subs.json");
    let store = PushSubscriptionStore::load_or_create(path);

    let rng = SystemRandom::new();
    let priv_k = agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &rng).unwrap();
    let pub_b64 = URL_SAFE_NO_PAD.encode(priv_k.compute_public_key().unwrap().as_ref());
    let auth_b64 = URL_SAFE_NO_PAD.encode([7u8; 16]);

    assert!(extract_push_origin("http://fcm.googleapis.com/send").is_err());
    assert!(extract_push_origin("https://127.0.0.1/send").is_err());

    for i in 0..=MAX_PUSH_SUBSCRIPTIONS {
        let count = store
            .upsert(PushSubscription {
                endpoint: format!("https://fcm.googleapis.com/fcm/send/sub-{i}"),
                p256dh: pub_b64.clone(),
                auth: auth_b64.clone(),
                device_name: format!("Phone {i}"),
                created_at_ms: 1000 + i as i64,
            })
            .expect("upsert subscription");
        assert!(count <= MAX_PUSH_SUBSCRIPTIONS);
    }

    let list = store.list();
    assert_eq!(list.len(), MAX_PUSH_SUBSCRIPTIONS);
    assert!(
        !list.iter().any(|s| s.endpoint.ends_with("/sub-0")),
        "oldest subscription should be evicted"
    );

    assert!(store
        .prune_gone("https://fcm.googleapis.com/fcm/send/sub-1")
        .unwrap());
    assert_eq!(store.count(), MAX_PUSH_SUBSCRIPTIONS - 1);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ntfy_redacts_token_and_builds_headers() {
    assert!(validate_ntfy_topic_url("http://ntfy.sh/kite").is_err());
    assert!(validate_ntfy_topic_url("https://user:pass@ntfy.sh/kite").is_err());
    assert!(validate_ntfy_topic_url("https://ntfy.sh/").is_err());
    assert_eq!(
        validate_ntfy_topic_url("https://ntfy.sh/kite-alerts/").unwrap(),
        "https://ntfy.sh/kite-alerts"
    );

    let cfg = NtfyConfig {
        enabled: true,
        topic_url: "https://ntfy.sh/kite-alerts".to_string(),
        access_token: Some("tk_super_secret".to_string()),
        include_click_url: false,
        click_base_url: Some("https://kite.tailnet.ts.net".to_string()),
    };
    let pub_status = NtfyPublicStatus::from(&cfg);
    assert!(pub_status.has_token);
    let serialized = serde_json::to_string(&pub_status).unwrap();
    assert!(!serialized.contains("tk_super_secret"));

    let notice = build_zero_content_notice("needs_you", "VPS", "Deploy", "t-9", Some("apr-1"));
    let headers = build_ntfy_headers(&notice, &cfg);
    assert!(headers.iter().any(|(k, v)| k == "Priority" && v == "high"));
    assert!(headers
        .iter()
        .any(|(k, v)| k == "Authorization" && v == "Bearer tk_super_secret"));
    assert!(!headers.iter().any(|(k, _)| k == "Click"));
}

#[test]
fn quota_snapshot_normalizes_tones_and_rpc_registry_exists() {
    assert!(find_push_quota_rpc_spec("push.vapid_key").is_some());
    assert!(find_push_quota_rpc_spec("quota.snapshot").is_some());
    assert!(find_push_quota_rpc_spec("notify.config.set").is_some());

    let raw = json!({
        "claude": {
            "providerId": "claude",
            "displayName": "Claude",
            "isAvailable": true,
            "isAuth": true,
            "primaryUsagePercent": 82.5,
            "primaryRemainingPercent": 17.5,
            "lastUpdatedMs": 555_000,
            "windows": [{ "name": "5h", "usagePercent": 82.5, "remainingFraction": 0.175, "isExhausted": false }]
        },
        "codex": {
            "providerId": "codex",
            "displayName": "Codex",
            "isAvailable": true,
            "isAuth": true,
            "primaryUsagePercent": 96.0,
            "primaryRemainingPercent": 4.0,
            "lastUpdatedMs": 600_000,
            "windows": [{ "name": "5h", "usagePercent": 96.0, "remainingFraction": 0.04, "isExhausted": false }]
        },
        "gemini": {
            "providerId": "gemini",
            "displayName": "Gemini",
            "isAvailable": true,
            "isAuth": true,
            "primaryUsagePercent": 20.0,
            "primaryRemainingPercent": 80.0,
            "lastUpdatedMs": 500_000,
            "windows": []
        }
    });

    let norm = normalize_quota_snapshot_for_mobile(&raw, 123_456);
    assert_eq!(norm["cachedAtMs"], 600_000);
    assert_eq!(norm["summary"]["total"], 3);
    assert_eq!(norm["summary"]["warningCount"], 1);
    assert_eq!(norm["summary"]["dangerCount"], 1);

    let providers = norm["providers"].as_array().unwrap();
    assert_eq!(providers[0]["providerId"], "claude");
    assert_eq!(providers[0]["tone"], "warning");
    assert_eq!(providers[1]["providerId"], "codex");
    assert_eq!(providers[1]["tone"], "danger");
    assert_eq!(providers[2]["providerId"], "gemini");
    assert_eq!(providers[2]["tone"], "ok");
}
