use super::*;

#[test]
fn test_encryption_roundtrip() {
    let original = "sk-test-secret-1234567890-xyz";
    let encrypted = encrypt_secret(original);
    assert_ne!(original, encrypted);
    let decrypted = decrypt_secret(&encrypted).expect("decryption failed");
    assert_eq!(original, decrypted);
}

#[test]
fn test_mask_preview() {
    assert_eq!(mask_key_preview("xai-1234567890abcdef"), "xai-...cdef");
    assert_eq!(mask_key_preview("sk-ant-1234567890"), "sk-...7890");
    assert_eq!(mask_key_preview("short"), "••••••••");
    assert_eq!(mask_key_preview(""), "");
}

#[test]
fn test_vault_persistence_and_resolution() {
    let test_provider = "test_custom_provider";
    let test_key = "sk-vault-test-key-5555";

    // Save
    set_vault_credential(test_provider, test_key).expect("save failed");

    // Read
    let read_back = get_vault_credential(test_provider).expect("read failed");
    assert_eq!(read_back, test_key);

    // Resolve
    let (resolved, source) = resolve_provider_credential(test_provider).expect("resolve failed");
    assert_eq!(resolved, test_key);
    assert_eq!(source, CredentialSource::Vault);

    // Delete
    remove_vault_credential(test_provider).expect("delete failed");
    assert_eq!(get_vault_credential(test_provider), None);
}

#[test]
fn test_antigravity_isolated_from_gemini_vault_api_key_fallback() {
    let lookup_vault = |provider: &str| -> Option<String> {
        match provider {
            "gemini" => Some("AIza-gemini-only-key".to_string()),
            _ => None,
        }
    };
    let lookup_env = |var_name: &str| -> Option<String> {
        match var_name {
            "GEMINI_API_KEY" => Some("AIza-ambient-gemini-env".to_string()),
            _ => None,
        }
    };

    assert_eq!(
        resolve_provider_credential_with("antigravity", &lookup_vault, &lookup_env),
        None,
        "antigravity must not inherit unrelated gemini vault API key or ambient GEMINI_API_KEY"
    );
    assert_eq!(
        resolve_provider_credential_with("gemini", &lookup_vault, &lookup_env).map(|(k, _)| k),
        Some("AIza-gemini-only-key".to_string())
    );

    let explicit_vault = |provider: &str| -> Option<String> {
        match provider {
            "antigravity" => Some("AIza-explicit-agy-key".to_string()),
            "gemini" => Some("AIza-gemini-only-key".to_string()),
            _ => None,
        }
    };
    assert_eq!(
        resolve_provider_credential_with("antigravity", &explicit_vault, &lookup_env)
            .map(|(k, _)| k),
        Some("AIza-explicit-agy-key".to_string())
    );
}

#[test]
fn test_batch_vault_resolution_opens_fallbacks_at_most_once_without_holding_primary_lock() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    let primary_db = Mutex::new(rusqlite::Connection::open_in_memory().unwrap());
    {
        let conn = primary_db.lock().unwrap();
        ensure_credentials_table_conn(&conn);
        let cipher = encrypt_secret("sk-primary-grok-1111");
        conn.execute(
            "INSERT INTO credentials_vault (provider, ciphertext, updated_at_unix_ms) VALUES (?1, ?2, ?3)",
            params!["grok", cipher, 1i64],
        )
        .unwrap();
    }

    let temp_dir = std::env::temp_dir().join(format!(
        "kite-cred-batch-test-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&temp_dir).unwrap();

    let sibling_path = temp_dir.join("sibling.sqlite");
    {
        let sib_conn = rusqlite::Connection::open(&sibling_path).unwrap();
        ensure_credentials_table_conn(&sib_conn);
        let cipher = encrypt_secret("ds-sibling-key-2222");
        sib_conn
            .execute(
                "INSERT INTO credentials_vault (provider, ciphertext, updated_at_unix_ms) VALUES (?1, ?2, ?3)",
                params!["deepseek", cipher, 1i64],
            )
            .unwrap();
    }

    let registry_appdata = temp_dir.join("appdata");
    {
        let mut reg = crate::connections::ConnectionRegistry::open_at(&registry_appdata).unwrap();
        let opencode_conn_id = crate::connections::connection_id_for(
            "opencode",
            "api_key",
            &crate::connections::AccountIdentity::default(),
        );
        reg.set_secret(&opencode_conn_id, "oc-registry-key-3333").unwrap();
    }

    let sibling_opens = AtomicUsize::new(0);
    let registry_opens = AtomicUsize::new(0);
    let providers = [
        "grok",
        "grok_transcription",
        "opencode",
        "deepseek",
        "vercel",
        "cloudflare",
        "cloudflare_account_id",
        "elevenlabs",
        "gemini",
        "kimi",
        "claude",
        "codex",
    ];

    let (resolved, to_sibling) = get_vault_credentials_batch_with(
        &providers,
        &primary_db,
        true,
        || {
            assert!(
                primary_db.try_lock().is_ok(),
                "primary DB lock must not be held while opening sibling DB"
            );
            sibling_opens.fetch_add(1, Ordering::SeqCst);
            rusqlite::Connection::open(&sibling_path).ok()
        },
        || {
            assert!(
                primary_db.try_lock().is_ok(),
                "primary DB lock must not be held while opening ConnectionRegistry"
            );
            registry_opens.fetch_add(1, Ordering::SeqCst);
            crate::connections::ConnectionRegistry::open_if_exists_at(&registry_appdata)
                .ok()
                .flatten()
        },
    );

    assert_eq!(sibling_opens.load(Ordering::SeqCst), 1);
    assert_eq!(registry_opens.load(Ordering::SeqCst), 1);
    assert_eq!(resolved.get("grok").map(String::as_str), Some("sk-primary-grok-1111"));
    assert_eq!(resolved.get("deepseek").map(String::as_str), Some("ds-sibling-key-2222"));
    assert_eq!(resolved.get("opencode").map(String::as_str), Some("oc-registry-key-3333"));
    assert_eq!(to_sibling, vec![("opencode".to_string(), "oc-registry-key-3333".to_string())]);

    // Backfilled into primary DB, so subsequent reads need 0 fallback opens.
    let sibling_opens_2 = AtomicUsize::new(0);
    let registry_opens_2 = AtomicUsize::new(0);
    let (resolved_2, _) = get_vault_credentials_batch_with(
        &["grok", "deepseek", "opencode"],
        &primary_db,
        true,
        || {
            sibling_opens_2.fetch_add(1, Ordering::SeqCst);
            rusqlite::Connection::open(&sibling_path).ok()
        },
        || {
            registry_opens_2.fetch_add(1, Ordering::SeqCst);
            crate::connections::ConnectionRegistry::open_if_exists_at(&registry_appdata)
                .ok()
                .flatten()
        },
    );
    assert_eq!(sibling_opens_2.load(Ordering::SeqCst), 0);
    assert_eq!(registry_opens_2.load(Ordering::SeqCst), 0);
    assert_eq!(resolved_2.get("deepseek").map(String::as_str), Some("ds-sibling-key-2222"));
    assert_eq!(resolved_2.get("opencode").map(String::as_str), Some("oc-registry-key-3333"));

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_async_provider_credential_commands_roundtrip() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let test_provider = "test_async_custom_provider_t1";
    let test_key = "sk-async-vault-test-9999";

    let saved = rt.block_on(save_provider_credential(Some(json!({
        "provider": test_provider,
        "key": test_key,
    }))));
    assert_eq!(saved.get("success").and_then(|v| v.as_bool()), Some(true));

    let active = rt.block_on(get_active_provider_key(Some(json!({
        "provider": test_provider,
    }))));
    assert_eq!(active.get("success").and_then(|v| v.as_bool()), Some(true));
    assert_eq!(active.get("key").and_then(|v| v.as_str()), Some(test_key));

    let all = rt.block_on(get_provider_credentials());
    assert_eq!(all.get("success").and_then(|v| v.as_bool()), Some(true));

    let deleted = rt.block_on(delete_provider_credential(Some(json!({
        "provider": test_provider,
    }))));
    assert_eq!(deleted.get("success").and_then(|v| v.as_bool()), Some(true));
}

#[test]
fn test_v2_aes_gcm_prefix_random_nonce_and_tamper_rejection() {
    let plain = "sk-ant-api03-secret-token-value";
    let c1 = encrypt_secret(plain);
    let c2 = encrypt_secret(plain);
    assert!(c1.starts_with("v2:"), "expected v2: prefix, got {c1}");
    assert!(c2.starts_with("v2:"), "expected v2: prefix, got {c2}");
    assert_ne!(c1, c2, "random nonce must produce distinct ciphertexts");
    assert_eq!(decrypt_secret(&c1).as_deref(), Some(plain));
    assert_eq!(decrypt_secret(&c2).as_deref(), Some(plain));

    // Tamper with a byte in the v2 payload -> must fail closed (None)
    let mut raw = base64::engine::general_purpose::STANDARD
        .decode(c1.strip_prefix("v2:").unwrap())
        .unwrap();
    let last_idx = raw.len() - 1;
    raw[last_idx] ^= 0x01;
    let tampered = format!(
        "v2:{}",
        base64::engine::general_purpose::STANDARD.encode(&raw)
    );
    assert_eq!(decrypt_secret(&tampered), None);
}

#[test]
fn test_decrypt_secret_reads_legacy_v1_ciphertext() {
    let plain = "sk-legacy-v1-secret-1234";
    let key = derive_user_bound_key();
    let mut cipher = Vec::with_capacity(plain.len());
    for (i, &b) in plain.as_bytes().iter().enumerate() {
        cipher.push(b ^ key[i % key.len()] ^ ((i as u8).wrapping_mul(31)));
    }
    let legacy_b64 = base64::engine::general_purpose::STANDARD.encode(&cipher);
    assert!(!legacy_b64.starts_with("v2:"));
    assert_eq!(decrypt_secret(&legacy_b64).as_deref(), Some(plain));
}
