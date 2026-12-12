// Kite Code — Secure Unified Credentials Vault & Resolution Engine
// Stores encrypted API keys in kite.sqlite with OS/user-bound protection
// Fallback hierarchy: User Vault (SQLite) -> Environment (.env / System) -> CLI / Local Session

use crate::persist::{body, db_connection};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CredentialSource {
    Vault,
    Env,
    Cli,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    pub provider: String,
    pub is_configured: bool,
    pub source: CredentialSource,
    pub preview: Option<String>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Derives a machine-and-user-bound encryption key using SHA-256.
/// This prevents trivial extraction of secrets if the database is copied to another machine or user.
fn derive_user_bound_key() -> [u8; 32] {
    let mut hasher = Sha256::new();
    let user_profile = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| "kite-default-user".to_string());
    let machine_hint = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "kite-host".to_string());

    hasher.update(b"kite-credentials-vault-salt-v1:");
    hasher.update(user_profile.as_bytes());
    hasher.update(b":");
    hasher.update(machine_hint.as_bytes());

    let result = hasher.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&result[..32]);
    key
}

/// Encrypts plaintext bytes using a keystream derived from the user-bound key.
pub(crate) fn encrypt_secret(plain: &str) -> String {
    let key = derive_user_bound_key();
    let plain_bytes = plain.as_bytes();
    let mut cipher = Vec::with_capacity(plain_bytes.len());

    for (i, &b) in plain_bytes.iter().enumerate() {
        let k = key[i % key.len()];
        // Shift with keystream byte and position offset
        cipher.push(b ^ k ^ ((i as u8).wrapping_mul(31)));
    }

    // Base64 encode for storage
    let mut s = String::new();
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for chunk in cipher.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = if chunk.len() > 1 { chunk[1] as usize } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as usize } else { 0 };

        s.push(CHARS[(b0 >> 2) & 0x3F] as char);
        s.push(CHARS[((b0 << 4) | (b1 >> 4)) & 0x3F] as char);
        if chunk.len() > 1 {
            s.push(CHARS[((b1 << 2) | (b2 >> 6)) & 0x3F] as char);
        } else {
            s.push('=');
        }
        if chunk.len() > 2 {
            s.push(CHARS[b2 & 0x3F] as char);
        } else {
            s.push('=');
        }
    }
    s
}

/// Decrypts ciphertext string using the user-bound key.
pub(crate) fn decrypt_secret(cipher_b64: &str) -> Option<String> {
    let trimmed = cipher_b64.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Simple Base64 decode
    let mut bytes = Vec::new();
    let mut buf = 0u32;
    let mut bits = 0;
    for &ch in trimmed.as_bytes() {
        let val = match ch {
            b'A'..=b'Z' => ch - b'A',
            b'a'..=b'z' => ch - b'a' + 26,
            b'0'..=b'9' => ch - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => continue,
            _ => continue,
        } as u32;
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }

    let key = derive_user_bound_key();
    let mut plain_bytes = Vec::with_capacity(bytes.len());
    for (i, &b) in bytes.iter().enumerate() {
        let k = key[i % key.len()];
        plain_bytes.push(b ^ k ^ ((i as u8).wrapping_mul(31)));
    }

    String::from_utf8(plain_bytes).ok()
}

/// Creates a safe preview of an API key (e.g., "xai-...3f9a")
pub fn mask_key_preview(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.len() <= 8 {
        return "••••••••".to_string();
    }
    let prefix = if let Some(idx) = trimmed.find('-') {
        &trimmed[..=idx]
    } else {
        &trimmed[..3.min(trimmed.len())]
    };
    let suffix = &trimmed[trimmed.len().saturating_sub(4)..];
    format!("{prefix}...{suffix}")
}

fn ensure_credentials_table_conn(conn: &rusqlite::Connection) {
    let _ = conn.execute(
        "CREATE TABLE IF NOT EXISTS credentials_vault (
            provider TEXT PRIMARY KEY,
            ciphertext TEXT NOT NULL,
            updated_at_unix_ms INTEGER NOT NULL
        )",
        [],
    );
}

/// Ensures the credentials_vault table exists in kite.sqlite
pub fn ensure_credentials_table() {
    let conn = db_connection().lock().unwrap();
    ensure_credentials_table_conn(&conn);
}

/// Sibling sqlite path (synchronizes Kite Code <-> Kite Code Dev vaults)
fn sibling_db_path() -> Option<std::path::PathBuf> {
    if cfg!(test) {
        return None;
    }
    let path = kite_cli_core::user_path::kite_app_data_dir(!cfg!(debug_assertions))
        .join("kite.sqlite");
    if path.exists() {
        Some(path)
    } else {
        None
    }
}

fn read_vault_map_from_conn(conn: &rusqlite::Connection) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(mut stmt) = conn.prepare("SELECT provider, ciphertext FROM credentials_vault") else {
        return map;
    };
    let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
    else {
        return map;
    };
    for row in rows.flatten() {
        let (provider, cipher) = row;
        if let Some(plain) = decrypt_secret(&cipher).filter(|k| !k.trim().is_empty()) {
            map.insert(provider, plain);
        }
    }
    map
}

fn upsert_vault_entries_conn(conn: &rusqlite::Connection, entries: &[(String, String)], now: i64) {
    for (provider, secret) in entries {
        let trimmed = secret.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cipher = encrypt_secret(trimmed);
        let _ = conn.execute(
            "INSERT INTO credentials_vault (provider, ciphertext, updated_at_unix_ms)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(provider) DO UPDATE SET
                ciphertext = excluded.ciphertext,
                updated_at_unix_ms = excluded.updated_at_unix_ms",
            params![provider, cipher, now],
        );
    }
}

/// Resolves stored credentials for `providers` in a single pass:
/// 1. Reads primary vault under a brief lock (never held across fallback opens).
/// 2. Opens sibling DB at most once if any requested provider is still missing.
/// 3. Opens shared ConnectionRegistry at most once if any requested provider is still missing.
/// 4. Batch-backfills fallback hits into the primary vault under a single brief lock.
fn get_vault_credentials_batch_with<FSib, FReg>(
    providers: &[&str],
    primary_mutex: &std::sync::Mutex<rusqlite::Connection>,
    enable_fallbacks: bool,
    open_sibling: FSib,
    open_registry: FReg,
) -> (HashMap<String, String>, Vec<(String, String)>)
where
    FSib: FnOnce() -> Option<rusqlite::Connection>,
    FReg: FnOnce() -> Option<crate::connections::ConnectionRegistry>,
{
    let mut resolved = HashMap::new();
    if providers.is_empty() {
        return (resolved, Vec::new());
    }

    let primary_map = {
        let conn = primary_mutex.lock().unwrap();
        ensure_credentials_table_conn(&conn);
        read_vault_map_from_conn(&conn)
    };
    for &p in providers {
        if let Some(val) = primary_map.get(p) {
            resolved.insert(p.to_string(), val.clone());
        }
    }

    if !enable_fallbacks || providers.iter().all(|p| resolved.contains_key(*p)) {
        return (resolved, Vec::new());
    }

    let mut backfill_to_primary: Vec<(String, String)> = Vec::new();
    let mut backfill_to_sibling: Vec<(String, String)> = Vec::new();

    // Fallback 1: Check sibling build vault at most once (Kite Code <-> Kite Code Dev)
    if let Some(sib_conn) = open_sibling() {
        let sib_map = read_vault_map_from_conn(&sib_conn);
        for &p in providers {
            if !resolved.contains_key(p) {
                if let Some(plain) = sib_map.get(p) {
                    resolved.insert(p.to_string(), plain.clone());
                    backfill_to_primary.push((p.to_string(), plain.clone()));
                }
            }
        }
    }

    // Fallback 2: Check shared ConnectionRegistry at most once
    if providers.iter().any(|p| !resolved.contains_key(*p)) {
        if let Some(registry) = open_registry() {
            let reg_secrets = registry.get_secrets_map();
            let default_identity = crate::connections::AccountIdentity::default();
            for &p in providers {
                if !resolved.contains_key(p) {
                    let conn_id =
                        crate::connections::connection_id_for(p, "api_key", &default_identity);
                    if let Some(secret) = reg_secrets.get(&conn_id) {
                        resolved.insert(p.to_string(), secret.clone());
                        backfill_to_primary.push((p.to_string(), secret.clone()));
                        backfill_to_sibling.push((p.to_string(), secret.clone()));
                    }
                }
            }
        }
    }

    if !backfill_to_primary.is_empty() {
        let now = now_ms();
        let conn = primary_mutex.lock().unwrap();
        ensure_credentials_table_conn(&conn);
        upsert_vault_entries_conn(&conn, &backfill_to_primary, now);
    }

    (resolved, backfill_to_sibling)
}

/// Batch-reads stored credentials for multiple providers with at most one primary lock,
/// one sibling vault open, and one shared registry open.
pub fn get_vault_credentials_batch(providers: &[&str]) -> HashMap<String, String> {
    let sib_path = sibling_db_path();
    let (resolved, backfill_to_sibling) = get_vault_credentials_batch_with(
        providers,
        db_connection(),
        !cfg!(test),
        || {
            sib_path
                .as_ref()
                .and_then(|path| rusqlite::Connection::open(path).ok())
        },
        || {
            crate::connections::ConnectionRegistry::open_if_exists()
                .ok()
                .flatten()
        },
    );

    if !backfill_to_sibling.is_empty() {
        if let Some(path) = sib_path {
            if let Ok(sib_conn) = rusqlite::Connection::open(&path) {
                ensure_credentials_table_conn(&sib_conn);
                upsert_vault_entries_conn(&sib_conn, &backfill_to_sibling, now_ms());
            }
        }
    }

    resolved
}

/// Reads a stored credential from the SQLite vault (with fallback to sibling build vault and shared connection registry)
pub fn get_vault_credential(provider: &str) -> Option<String> {
    get_vault_credentials_batch(&[provider]).remove(provider)
}

#[cfg(test)]
pub(crate) fn read_real_roaming_vault_read_only() -> HashMap<String, String> {
    let mut merged = HashMap::new();
    let candidate_roots: Vec<std::path::PathBuf> = if cfg!(windows) {
        let app_data = std::env::var_os("APPDATA")
            .filter(|v| !v.is_empty())
            .map(std::path::PathBuf::from)
            .unwrap_or_else(kite_cli_core::user_path::kite_app_data_base_dir);
        let base_roaming = if app_data.ends_with("Kite Code") || app_data.ends_with("Kite Code Dev") {
            app_data.parent().map(|p| p.to_path_buf()).unwrap_or(app_data)
        } else {
            app_data
        };
        vec![
            base_roaming.join("Kite Code"),
            base_roaming.join("Kite Code Dev"),
        ]
    } else {
        vec![
            kite_cli_core::user_path::kite_app_data_dir(false),
            kite_cli_core::user_path::kite_app_data_dir(true),
        ]
    };
    for root in candidate_roots {
        let path = root.join("kite.sqlite");
        if !path.exists() {
            continue;
        }
        let flags =
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
        if let Ok(conn) = rusqlite::Connection::open_with_flags(&path, flags) {
            for (k, v) in read_vault_map_from_conn(&conn) {
                merged.entry(k).or_insert(v);
            }
        }
    }
    merged
}

/// Stores a credential into the SQLite vault with user-bound encryption
pub fn set_vault_credential(provider: &str, key: &str) -> Result<(), String> {
    let trimmed = key.trim();
    let now = now_ms();

    {
        let conn = db_connection().lock().unwrap();
        ensure_credentials_table_conn(&conn);
        if trimmed.is_empty() {
            let _ = conn.execute(
                "DELETE FROM credentials_vault WHERE provider = ?1",
                params![provider],
            );
        } else {
            let cipher = encrypt_secret(trimmed);
            conn.execute(
                "INSERT INTO credentials_vault (provider, ciphertext, updated_at_unix_ms)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(provider) DO UPDATE SET
                    ciphertext = excluded.ciphertext,
                    updated_at_unix_ms = excluded.updated_at_unix_ms",
                params![provider, cipher, now],
            )
            .map_err(|e| format!("Failed to save credential for '{provider}': {e}"))?;
        }
    }

    // Mirror credential changes into sibling build database if present
    if let Some(sib_path) = sibling_db_path() {
        if let Ok(sib_conn) = rusqlite::Connection::open(&sib_path) {
            ensure_credentials_table_conn(&sib_conn);
            if trimmed.is_empty() {
                let _ = sib_conn.execute(
                    "DELETE FROM credentials_vault WHERE provider = ?1",
                    params![provider],
                );
            } else {
                let cipher = encrypt_secret(trimmed);
                let _ = sib_conn.execute(
                    "INSERT INTO credentials_vault (provider, ciphertext, updated_at_unix_ms)
                     VALUES (?1, ?2, ?3)
                     ON CONFLICT(provider) DO UPDATE SET
                        ciphertext = excluded.ciphertext,
                        updated_at_unix_ms = excluded.updated_at_unix_ms",
                    params![provider, cipher, now],
                );
            }
        }
    }

    // Also mirror deletions into shared connection registry to prevent resurrection
    if trimmed.is_empty() && !cfg!(test) {
        if let Ok(Some(mut registry)) = crate::connections::ConnectionRegistry::open_if_exists() {
            let conn_id = crate::connections::connection_id_for(
                provider,
                "api_key",
                &crate::connections::AccountIdentity::default(),
            );
            let _ = registry.remove_secret(&conn_id);
        }
    }

    Ok(())
}

/// Removes a credential from the vault
pub fn remove_vault_credential(provider: &str) -> Result<(), String> {
    {
        let conn = db_connection().lock().unwrap();
        ensure_credentials_table_conn(&conn);
        conn.execute(
            "DELETE FROM credentials_vault WHERE provider = ?1",
            params![provider],
        )
        .map_err(|e| format!("Failed to delete credential for '{provider}': {e}"))?;
    }

    if let Some(sib_path) = sibling_db_path() {
        if let Ok(sib_conn) = rusqlite::Connection::open(&sib_path) {
            let _ = sib_conn.execute(
                "DELETE FROM credentials_vault WHERE provider = ?1",
                params![provider],
            );
        }
    }

    if !cfg!(test) {
        if let Ok(Some(mut registry)) = crate::connections::ConnectionRegistry::open_if_exists() {
            let conn_id = crate::connections::connection_id_for(
                provider,
                "api_key",
                &crate::connections::AccountIdentity::default(),
            );
            let _ = registry.remove_secret(&conn_id);
        }
    }

    Ok(())
}

/// Environment variable names associated with each provider
pub fn provider_env_vars(provider: &str) -> &'static [&'static str] {
    match provider {
        "deepseek" => &["DEEPSEEK_API_KEY"],
        "grok" => &["GROK_API_KEY", "XAI_API_KEY"],
        "grok_transcription" => &["GROK_TRANSCRIPTION_API_KEY", "GROK_API_KEY", "XAI_API_KEY"],
        "opencode" => &["OPENCODE_API_KEY"],
        "vercel" => &["VERCEL_API_KEY", "VERCEL_AI_GATEWAY_TOKEN"],
        "cloudflare" => &["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_AUTH_TOKEN"],
        "cloudflare_account_id" => &["CLOUDFLARE_ACCOUNT_ID"],
        "elevenlabs" => &["ELEVENLABS_API_KEY", "XI_API_KEY"],
        "gemini" => &["GEMINI_API_KEY"],
        "antigravity" => &[],
        "kimi" => &["KIMI_API_KEY", "MOONSHOT_API_KEY"],
        "claude" => &["CLAUDE_CODE_TOKEN", "ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_API_KEY"],
        "codex" => &["CODEX_ACCESS_TOKEN", "CODEX_TOKEN", "OPENAI_API_KEY"],
        _ => &[],
    }
}

/// Resolves an API key using injected vault/env lookup functions so caller
/// isolation is deterministic in production and tests.
/// Antigravity and Gemini are strictly isolated: Antigravity Google OAuth accounts
/// must not silently inherit a separate `gemini` API key override.
pub fn resolve_provider_credential_with(
    provider: &str,
    vault_lookup: &dyn Fn(&str) -> Option<String>,
    env_lookup: &dyn Fn(&str) -> Option<String>,
) -> Option<(String, CredentialSource)> {
    // 1. User Vault
    if let Some(key) = vault_lookup(provider) {
        if !key.trim().is_empty() {
            return Some((key, CredentialSource::Vault));
        }
    }

    // Fallbacks for linked providers (excluding cross-provider gemini <-> antigravity)
    if provider == "grok_transcription" {
        if let Some(key) = vault_lookup("grok") {
            if !key.trim().is_empty() {
                return Some((key, CredentialSource::Vault));
            }
        }
    }

    // 2. Environment Variables
    for &var_name in provider_env_vars(provider) {
        if let Some(val) = env_lookup(var_name) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some((trimmed.to_string(), CredentialSource::Env));
            }
        }
    }

    None
}

/// Resolves an explicit Antigravity API-key override configured directly for
/// `antigravity` in Kite Vault (never falling back to `gemini` or ambient env).
pub fn resolve_explicit_antigravity_api_key() -> Option<String> {
    get_vault_credential("antigravity").filter(|k| !k.trim().is_empty())
}

/// Resolves an API key for any provider following the 3-tier hierarchy:
/// 1. User Vault (SQLite)
/// 2. Environment Variables (.env / OS)
/// 3. Returns None (caller can check local CLI if applicable)
pub fn resolve_provider_credential(provider: &str) -> Option<(String, CredentialSource)> {
    resolve_provider_credential_with(
        provider,
        &get_vault_credential,
        &|var_name| std::env::var(var_name).ok().filter(|s| !s.trim().is_empty()),
    )
}

/// Convenience helper to get just the key string if available
pub fn resolve_provider_key(provider: &str) -> Option<String> {
    resolve_provider_credential(provider).map(|(k, _)| k)
}

// -----------------------------------------------------------------------------
// Tauri IPC Handlers
// -----------------------------------------------------------------------------

/// Synchronous core for reading status and previews of all known providers in one SQLite pass.
pub fn get_provider_credentials_direct() -> Value {
    let known_providers = [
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

    let vault_map = get_vault_credentials_batch(&known_providers);
    let vault_lookup = |provider: &str| vault_map.get(provider).cloned();
    let env_lookup = |var_name: &str| std::env::var(var_name).ok().filter(|s| !s.trim().is_empty());

    let mut list = Vec::with_capacity(known_providers.len());
    for &p in &known_providers {
        let (is_configured, source, preview) =
            match resolve_provider_credential_with(p, &vault_lookup, &env_lookup) {
                Some((key, src)) => (true, src, Some(mask_key_preview(&key))),
                None => (false, CredentialSource::None, None),
            };
        list.push(CredentialStatus {
            provider: p.to_string(),
            is_configured,
            source,
            preview,
        });
    }

    json!({
        "success": true,
        "credentials": list
    })
}

/// IPC: Get status and previews of all known providers
#[tauri::command]
pub async fn get_provider_credentials() -> Value {
    tauri::async_runtime::spawn_blocking(get_provider_credentials_direct)
        .await
        .unwrap_or_else(|e| json!({ "success": false, "credentials": [], "error": e.to_string() }))
}

/// Synchronous core for getting active key for execution (e.g. Zed Operator)
pub fn get_active_provider_key_direct(request: Option<Value>) -> Value {
    let provider = body(&request)
        .and_then(|b| b.get("provider"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    if provider.is_empty() {
        return json!({ "success": false, "error": "Provider name is required" });
    }

    match resolve_provider_credential(provider) {
        Some((key, source)) => json!({
            "success": true,
            "provider": provider,
            "key": key,
            "source": source
        }),
        None => json!({
            "success": false,
            "provider": provider,
            "key": Value::Null,
            "source": "none"
        }),
    }
}

/// IPC: Get active key for execution (e.g. Zed Operator)
#[tauri::command]
pub async fn get_active_provider_key(request: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || get_active_provider_key_direct(request))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}

/// Synchronous core for saving a key into the local SQLite vault
pub fn save_provider_credential_direct(request: Option<Value>) -> Value {
    let b = match body(&request) {
        Some(b) => b,
        None => return json!({ "success": false, "error": "Missing request payload" }),
    };

    let provider = b.get("provider").and_then(|v| v.as_str()).unwrap_or("");
    let key = b.get("key").and_then(|v| v.as_str()).unwrap_or("");

    if provider.is_empty() {
        return json!({ "success": false, "error": "Provider name is required" });
    }

    match set_vault_credential(provider, key) {
        Ok(_) => {
            crate::chat::models::invalidate_thread_providers_cache();
            // The key is already in the vault; also record the chat connection
            // both builds share. A failure here must not look like a failed
            // save of the key itself.
            if let Err(error) = crate::connections::sync_api_key_connection(provider, key) {
                return json!({
                    "success": false,
                    "provider": provider,
                    "error": format!(
                        "The key was saved to the local vault, but the shared connection registry could not be updated: {error}"
                    )
                });
            }
            json!({
                "success": true,
                "provider": provider,
                "preview": mask_key_preview(key)
            })
        }
        Err(e) => json!({ "success": false, "error": e }),
    }
}

/// IPC: Save a key into the local SQLite vault
#[tauri::command]
pub async fn save_provider_credential(request: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || save_provider_credential_direct(request))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}

/// Synchronous core for deleting a key from the vault
pub fn delete_provider_credential_direct(request: Option<Value>) -> Value {
    let provider = body(&request)
        .and_then(|b| b.get("provider"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    if provider.is_empty() {
        return json!({ "success": false, "error": "Provider name is required" });
    }

    match remove_vault_credential(provider) {
        Ok(_) => {
            crate::chat::models::invalidate_thread_providers_cache();
            json!({ "success": true, "provider": provider })
        }
        Err(e) => json!({ "success": false, "error": e }),
    }
}

/// IPC: Delete a key from the vault
#[tauri::command]
pub async fn delete_provider_credential(request: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || delete_provider_credential_direct(request))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}

/// Synchronous core for migrating credentials found in localStorage to the native SQLite vault
pub fn migrate_localstorage_credentials_direct(request: Option<Value>) -> Value {
    let b = match body(&request) {
        Some(b) => b,
        None => return json!({ "success": false, "migrated": 0 }),
    };

    let records = match b.get("records").and_then(|v| v.as_object()) {
        Some(obj) => obj,
        None => return json!({ "success": false, "migrated": 0 }),
    };

    let candidates: Vec<(&str, &str)> = records
        .iter()
        .filter_map(|(k, v)| {
            let trimmed = v.as_str()?.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some((k.as_str(), trimmed))
            }
        })
        .collect();

    if candidates.is_empty() {
        return json!({ "success": true, "migrated": 0 });
    }

    let keys: Vec<&str> = candidates.iter().map(|(k, _)| *k).collect();
    let existing = get_vault_credentials_batch(&keys);

    let mut migrated = 0;
    for (k, trimmed) in candidates {
        if !existing.contains_key(k) && set_vault_credential(k, trimmed).is_ok() {
            migrated += 1;
        }
    }

    if migrated > 0 {
        crate::chat::models::invalidate_thread_providers_cache();
    }

    json!({ "success": true, "migrated": migrated })
}

/// IPC: One-time migration of credentials found in localStorage to the native SQLite vault
#[tauri::command]
pub async fn migrate_localstorage_credentials(request: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || migrate_localstorage_credentials_direct(request))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "migrated": 0, "error": e.to_string() }))
}

#[cfg(test)]
mod tests {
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
}
