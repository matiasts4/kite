use super::*;
use std::sync::Mutex;

static ENV_LOCK: Mutex<()> = Mutex::new(());

#[test]
fn parses_origins_and_ports_with_validation() {
    assert_eq!(
        parse_origin_and_port("http://localhost:5173/dashboard?tab=1"),
        Some(("http".to_string(), "localhost".to_string(), 5173))
    );
    assert_eq!(
        parse_origin_and_port("https://Example.COM/path"),
        Some(("https".to_string(), "example.com".to_string(), 443))
    );
    assert_eq!(
        parse_origin_and_port("http://[::1]:1420/"),
        Some(("http".to_string(), "::1".to_string(), 1420))
    );
    assert_eq!(parse_origin_and_port("file:///etc/passwd"), None);
    assert_eq!(parse_origin_and_port("javascript:alert(1)"), None);
    assert_eq!(parse_origin_and_port("http://localhost@evil.com/"), None);
    assert_eq!(parse_origin_and_port("http://localhost:0/"), None);
    assert_eq!(parse_origin_and_port("http://localhost:99999/"), None);
}

#[test]
fn recognizes_loopback_hosts() {
    assert!(is_loopback_host("localhost"));
    assert!(is_loopback_host("app.localhost"));
    assert!(is_loopback_host("127.0.0.1"));
    assert!(is_loopback_host("127.0.0.42"));
    assert!(is_loopback_host("::1"));
    assert!(is_loopback_host("[::1]"));
    assert!(!is_loopback_host("0.0.0.0"));
    assert!(!is_loopback_host("169.254.169.254"));
    assert!(!is_loopback_host("example.com"));
}

#[test]
fn blocks_ssrf_and_metadata_targets_even_with_obfuscation() {
    assert!(is_ssrf_or_metadata_target("http://169.254.169.254/latest/meta-data/"));
    assert!(is_ssrf_or_metadata_target("http://169.254.170.2/v2/credentials"));
    assert!(is_ssrf_or_metadata_target("http://100.100.100.200/latest/meta-data/"));
    assert!(is_ssrf_or_metadata_target("http://metadata.google.internal/computeMetadata/v1/"));
    assert!(is_ssrf_or_metadata_target("http://metadata.google.internal./"));
    assert!(is_ssrf_or_metadata_target("http://localhost@169.254.169.254/"));
    assert!(is_ssrf_or_metadata_target("http://0xa9fea9fe/"));
    assert!(is_ssrf_or_metadata_target("http://2852039166/"));
    assert!(is_ssrf_or_metadata_target("http://169.16689662/"));
    assert!(is_ssrf_or_metadata_target("http://169.254.43518/"));
    assert!(is_ssrf_or_metadata_target("http://[::169.254.169.254]/"));
    assert!(!is_ssrf_or_metadata_target("http://[::127.0.0.1]/"));
    assert_eq!(
        parse_ipv4_flexible("169.16689662"),
        Some(Ipv4Addr::new(169, 254, 169, 254))
    );
    assert_eq!(
        parse_ipv4_flexible("169.254.43518"),
        Some(Ipv4Addr::new(169, 254, 169, 254))
    );
    assert!(is_ssrf_or_metadata_target("http://[fe80::1]/"));
    assert!(is_ssrf_or_metadata_target("http://[fd00:ec2::254]/latest/api/token"));
    assert!(is_ssrf_or_metadata_target("http://0.0.0.0:8080/"));
    assert!(!is_ssrf_or_metadata_target("http://localhost:5173/"));
    assert!(!is_ssrf_or_metadata_target("https://example.com/"));

    let mut policy = BrowserActuationPolicy::default();
    add_or_update_rule(&mut policy, "169.254.169.254", PolicyDecision::Allow);
    let decision = evaluate_navigation_url("http://169.254.169.254/latest/meta-data/", &policy, &[]);
    assert!(matches!(decision, PolicyDecision::Deny { .. }));
}

#[test]
fn enforces_strict_per_port_localhost_isolation() {
    let mut policy = BrowserActuationPolicy {
        auto_allow_discovered_loopback: false,
        ..Default::default()
    };
    add_or_update_rule(&mut policy, "localhost:5173", PolicyDecision::Allow);

    assert_eq!(
        evaluate_navigation_url("http://localhost:5173/app", &policy, &[]),
        PolicyDecision::Allow
    );
    let other_port = evaluate_navigation_url("http://localhost:8080/admin", &policy, &[]);
    assert!(matches!(
        other_port,
        PolicyDecision::Ask { ref rule_hint, .. } if rule_hint == "localhost:8080"
    ));

    // Bare localhost matches all ports on localhost, but not 127.0.0.1
    add_or_update_rule(&mut policy, "localhost", PolicyDecision::Allow);
    assert_eq!(
        evaluate_navigation_url("http://localhost:8080/admin", &policy, &[]),
        PolicyDecision::Allow
    );
    assert!(matches!(
        evaluate_navigation_url("http://127.0.0.1:8080/admin", &policy, &[]),
        PolicyDecision::Ask { .. }
    ));
}

#[test]
fn enforces_deny_over_ask_over_allow_precedence() {
    let mut policy = BrowserActuationPolicy::default();
    add_or_update_rule(&mut policy, "example.com", PolicyDecision::Allow);
    policy.rules.push(DomainRule {
        pattern: "api.example.com".to_string(),
        decision: PolicyDecision::Ask {
            reason: "Confirm API mutation".to_string(),
            rule_hint: "api.example.com".to_string(),
        },
    });
    policy.rules.push(DomainRule {
        pattern: "admin.api.example.com".to_string(),
        decision: PolicyDecision::Deny {
            reason: "Admin blocked".to_string(),
        },
    });

    assert_eq!(
        evaluate_navigation_url("https://app.example.com/", &policy, &[]),
        PolicyDecision::Allow
    );
    assert!(matches!(
        evaluate_navigation_url("https://api.example.com/v1", &policy, &[]),
        PolicyDecision::Ask { .. }
    ));
    assert!(matches!(
        evaluate_navigation_url("https://admin.api.example.com/", &policy, &[]),
        PolicyDecision::Deny { .. }
    ));
}

#[test]
fn excludes_sensitive_google_subdomains_from_general_rules() {
    let mut policy = BrowserActuationPolicy::default();
    add_or_update_rule(&mut policy, "google.com", PolicyDecision::Allow);
    add_or_update_rule(&mut policy, "cloud.google.com", PolicyDecision::Allow);

    assert_eq!(
        evaluate_navigation_url("https://www.google.com/search?q=rust", &policy, &[]),
        PolicyDecision::Allow
    );
    for sensitive in [
        "https://mail.google.com/mail/u/0/",
        "https://docs.google.com/document/d/1",
        "https://drive.google.com/drive/my-drive",
        "https://calendar.google.com/calendar/",
        "https://chat.google.com/",
        "https://console.cloud.google.com/iam-admin",
    ] {
        let decision = evaluate_navigation_url(sensitive, &policy, &[]);
        assert!(
            matches!(decision, PolicyDecision::Ask { .. }),
            "expected Ask for sensitive subdomain {sensitive}, got {decision:?}"
        );
    }

    // Explicit exact rule can still allow or deny a specific subdomain
    add_or_update_rule(&mut policy, "docs.google.com", PolicyDecision::Allow);
    assert_eq!(
        evaluate_navigation_url("https://docs.google.com/document/d/1", &policy, &[]),
        PolicyDecision::Allow
    );
}

#[test]
fn pauses_for_user_on_sensitive_pages_even_when_domain_allowed() {
    let mut policy = BrowserActuationPolicy::default();
    add_or_update_rule(&mut policy, "github.com", PolicyDecision::Allow);
    add_or_update_rule(&mut policy, "stripe.com", PolicyDecision::Allow);
    add_or_update_rule(&mut policy, "challenges.cloudflare.com", PolicyDecision::Allow);

    assert!(matches!(
        evaluate_navigation_url("https://github.com/login", &policy, &[]),
        PolicyDecision::PauseForUser {
            kind: SensitivePageKind::SignIn,
            ..
        }
    ));
    assert!(matches!(
        evaluate_navigation_url("https://checkout.stripe.com/c/pay/cs_test_123", &policy, &[]),
        PolicyDecision::PauseForUser {
            kind: SensitivePageKind::Payment,
            ..
        }
    ));
    assert!(matches!(
        evaluate_navigation_url("https://challenges.cloudflare.com/turnstile", &policy, &[]),
        PolicyDecision::PauseForUser {
            kind: SensitivePageKind::Captcha,
            ..
        }
    ));
    assert_eq!(
        detect_sensitive_page(
            "http://localhost:5173/step",
            Some("Security Check"),
            Some("Please verify you are human to continue")
        ),
        Some(SensitivePageKind::Captcha)
    );
    assert_eq!(
        detect_sensitive_page(
            "http://localhost:5173/billing",
            Some("Checkout"),
            Some("Card number and CVV")
        ),
        Some(SensitivePageKind::Payment)
    );
    // Localhost dev login pages with social auth buttons must NOT falsely pause the agent,
    // while external domains displaying the same OAuth text still pause.
    assert_eq!(
        detect_sensitive_page(
            "http://localhost:3000/login",
            Some("Conecta Logistica CRM"),
            Some("Sign in with Google or continue with email")
        ),
        None
    );
    assert_eq!(
        detect_sensitive_page(
            "https://app.example.com/login",
            Some("Example CRM"),
            Some("Sign in with Google")
        ),
        Some(SensitivePageKind::SignIn)
    );
}

#[test]
fn auto_allows_all_loopback_urls_when_enabled() {
    let policy = BrowserActuationPolicy::default();
    for url in [
        "http://localhost:5173/",
        "http://localhost:9000/preview.html",
        "http://127.0.0.1:43210/__kite_preview/tok/index.html",
        "http://app.localhost:8080/dashboard",
        "http://[::1]:3000/",
        "https://localhost:8443/app",
    ] {
        assert_eq!(
            evaluate_navigation_url(url, &policy, &[]),
            PolicyDecision::Allow,
            "expected loopback URL to be allowed by default: {url}"
        );
    }

    // External URLs still ask for approval by default.
    assert!(matches!(
        evaluate_navigation_url("https://example.com/", &policy, &[]),
        PolicyDecision::Ask { .. }
    ));

    // Explicit Deny / Ask rules and sensitive-page pauses still win over loopback auto-allow.
    let mut restricted = policy.clone();
    add_or_update_rule(
        &mut restricted,
        "localhost:9999",
        PolicyDecision::Deny {
            reason: "Blocked port".to_string(),
        },
    );
    assert!(matches!(
        evaluate_navigation_url("http://localhost:9999/", &restricted, &[]),
        PolicyDecision::Deny { .. }
    ));
    assert!(matches!(
        evaluate_navigation_url("http://localhost:5173/oauth/authorize?client_id=x", &policy, &[]),
        PolicyDecision::PauseForUser {
            kind: SensitivePageKind::SignIn,
            ..
        }
    ));

    let disabled = BrowserActuationPolicy {
        auto_allow_discovered_loopback: false,
        ..Default::default()
    };
    assert!(matches!(
        evaluate_navigation_url("http://localhost:5173/", &disabled, &[5173]),
        PolicyDecision::Ask { .. }
    ));
}

#[test]
fn gates_js_eval_according_to_policy() {
    let mut policy = BrowserActuationPolicy::default();
    // Loopback JS eval is allowed by default when loopback auto-allow is enabled and js_eval_policy is Ask.
    assert_eq!(
        evaluate_js_eval("http://localhost:5173/", &policy),
        PolicyDecision::Allow
    );
    // External JS eval still asks when js_eval_policy is Ask.
    assert!(matches!(
        evaluate_js_eval("https://example.com/", &policy),
        PolicyDecision::Ask { .. }
    ));

    // Disabling loopback auto-allow restores Ask on loopback JS eval.
    let disabled_loopback = BrowserActuationPolicy {
        auto_allow_discovered_loopback: false,
        ..Default::default()
    };
    assert!(matches!(
        evaluate_js_eval("http://localhost:5173/", &disabled_loopback),
        PolicyDecision::Ask { .. }
    ));

    policy.js_eval_policy = JsEvalPolicy::Allow;
    assert_eq!(
        evaluate_js_eval("http://localhost:5173/", &policy),
        PolicyDecision::Allow
    );
    assert_eq!(
        evaluate_js_eval("https://example.com/", &policy),
        PolicyDecision::Allow
    );
    assert!(matches!(
        evaluate_js_eval("https://checkout.stripe.com/pay", &policy),
        PolicyDecision::PauseForUser {
            kind: SensitivePageKind::Payment,
            ..
        }
    ));

    policy.js_eval_policy = JsEvalPolicy::Deny;
    assert!(matches!(
        evaluate_js_eval("http://localhost:5173/", &policy),
        PolicyDecision::Deny { .. }
    ));
}

#[test]
fn scrubs_headers_and_text_secrets() {
    let mut headers = serde_json::Map::new();
    headers.insert(
        "Authorization".to_string(),
        serde_json::Value::String("Bearer secret-jwt-token".to_string()),
    );
    headers.insert(
        "Cookie".to_string(),
        serde_json::Value::String("sid=abc123; HttpOnly".to_string()),
    );
    headers.insert(
        "X-Api-Key".to_string(),
        serde_json::Value::String("sk_live_1234567890abcdef".to_string()),
    );
    headers.insert(
        "Content-Type".to_string(),
        serde_json::Value::String("application/json".to_string()),
    );

    let scrubbed = scrub_headers(&headers);
    assert_eq!(scrubbed["Authorization"], "[REDACTED]");
    assert_eq!(scrubbed["Cookie"], "[REDACTED]");
    assert_eq!(scrubbed["X-Api-Key"], "[REDACTED]");
    assert_eq!(scrubbed["Content-Type"], "application/json");

    let jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    let raw = format!(
        "Authorization: Bearer abcdef123456\njwt={jwt}\n{{\"password\":\"hunter2\",\"name\":\"alice\"}}\nhttps://app.local/cb?access_token=tok_secret_99&ok=1\nkey=ghp_1234567890abcdefghij123456"
    );
    let cleaned = scrub_text_secrets(&raw);
    assert!(!cleaned.contains("abcdef123456"));
    assert!(!cleaned.contains("dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"));
    assert!(!cleaned.contains("hunter2"));
    assert!(!cleaned.contains("tok_secret_99"));
    assert!(!cleaned.contains("ghp_1234567890abcdefghij123456"));
    assert!(cleaned.contains("\"name\":\"alice\""));
    assert!(cleaned.contains("&ok=1"));
}

#[test]
fn persists_and_updates_policy_file() {
    let _guard = ENV_LOCK.lock().expect("env lock");
    let temp_dir = std::env::temp_dir().join(format!(
        "kite_browser_policy_test_{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&temp_dir);
    let policy_path = temp_dir.join("nested").join("browser_policy.json");

    std::env::set_var("KITE_BROWSER_POLICY_PATH", &policy_path);

    let initial = load_policy_from_disk().expect("missing file loads default");
    assert!(initial.auto_allow_discovered_loopback);
    assert_eq!(initial.js_eval_policy, JsEvalPolicy::Ask);

    let mut updated = initial;
    add_or_update_rule(&mut updated, "localhost:5173/", PolicyDecision::Allow);
    add_or_update_rule(&mut updated, "LOCALHOST:5173", PolicyDecision::Deny {
        reason: "Revoked".to_string(),
    });
    assert_eq!(updated.rules.len(), 1);
    assert!(matches!(updated.rules[0].decision, PolicyDecision::Deny { .. }));

    save_policy_to_disk(&updated).expect("save policy");
    let reloaded = load_policy_from_disk().expect("reload policy");
    assert_eq!(reloaded, updated);

    std::env::remove_var("KITE_BROWSER_POLICY_PATH");
    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn approval_registry_scopes_allow_once_persists_allow_domain_and_handles_deny() {
    let _guard = ENV_LOCK.lock().expect("env lock");
    clear_approval_registry_for_tests();
    let temp_dir = std::env::temp_dir().join(format!(
        "kite_browser_approval_test_{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&temp_dir);
    let policy_path = temp_dir.join("browser_policy.json");
    std::env::set_var("KITE_BROWSER_POLICY_PATH", &policy_path);

    // 1. AllowOnce is scoped strictly to (kind, rule_hint) and never bleeds to another port or JsEval
    let (pending1, mut rx1) = enqueue_approval(
        ApprovalKind::Navigation,
        "http://localhost:5173/app",
        "localhost:5173",
        "Approve localhost:5173",
        Some("tab-1"),
        Some("t-1"),
    );
    assert_eq!(list_pending_approvals().len(), 1);
    let (_, _) = resolve_pending_approval(&pending1.id, ApprovalResolution::AllowOnce, false)
        .expect("resolve allow once");
    assert_eq!(rx1.try_recv().unwrap(), ApprovalResolution::AllowOnce);
    assert!(is_session_approved(ApprovalKind::Navigation, "localhost:5173"));
    assert!(!is_session_approved(ApprovalKind::Navigation, "localhost:8080"));
    assert!(!is_session_approved(ApprovalKind::JsEval, "localhost:5173"));

    // 2. AllowDomain persists Navigation rule and JsEval per-domain rule without global JsEval::Allow
    let (pending_nav, _) = enqueue_approval(
        ApprovalKind::Navigation,
        "https://staging.example.com/",
        "staging.example.com",
        "Approve staging",
        None,
        None,
    );
    let (_, policy_after_nav) =
        resolve_pending_approval(&pending_nav.id, ApprovalResolution::AllowDomain, false)
            .expect("allow domain nav");
    assert_eq!(
        evaluate_navigation_url("https://staging.example.com/dash", &policy_after_nav, &[]),
        PolicyDecision::Allow
    );

    let (pending_eval, _) = enqueue_approval(
        ApprovalKind::JsEval,
        "https://staging.example.com/dash",
        "staging.example.com",
        "Approve JS eval",
        None,
        None,
    );
    let (_, policy_after_eval) =
        resolve_pending_approval(&pending_eval.id, ApprovalResolution::AllowDomain, false)
            .expect("allow domain eval");
    assert_eq!(
        evaluate_js_eval("https://staging.example.com/dash", &policy_after_eval),
        PolicyDecision::Allow
    );
    assert!(matches!(
        evaluate_js_eval("https://other.example.com/", &policy_after_eval),
        PolicyDecision::Ask { .. }
    ));

    // 3. Cancel / timeout cleanup and Deny notification
    let (pending_timeout, _) = enqueue_approval(
        ApprovalKind::Navigation,
        "https://timeout.example.com/",
        "timeout.example.com",
        "Approve timeout",
        None,
        None,
    );
    assert!(cancel_pending_approval(&pending_timeout.id).is_some());
    assert!(list_pending_approvals().is_empty());

    let (pending_deny, mut rx_deny) = enqueue_approval(
        ApprovalKind::Navigation,
        "https://blocked.example.com/",
        "blocked.example.com",
        "Approve blocked",
        None,
        None,
    );
    let (_, policy_after_deny) =
        resolve_pending_approval(&pending_deny.id, ApprovalResolution::Deny, true)
            .expect("deny persisted");
    assert_eq!(rx_deny.try_recv().unwrap(), ApprovalResolution::Deny);
    assert!(matches!(
        evaluate_navigation_url("https://blocked.example.com/", &policy_after_deny, &[]),
        PolicyDecision::Deny { .. }
    ));

    clear_approval_registry_for_tests();
    std::env::remove_var("KITE_BROWSER_POLICY_PATH");
    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn download_policy_blocks_executables_gates_blob_data_and_honors_rules() {
    let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    clear_approval_registry_for_tests();
    let temp_dir = std::env::temp_dir().join(format!("kite-bpol-dl-{}", Uuid::new_v4()));
    let policy_path = temp_dir.join("browser_policy.json");
    std::env::set_var("KITE_BROWSER_POLICY_PATH", &policy_path);

    // Backward-compatible deserialization of legacy policy JSON without downloadRules.
    let legacy: BrowserActuationPolicy = serde_json::from_str(
        r#"{"rules":[],"autoAllowDiscoveredLoopback":true,"jsEvalPolicy":"ask","jsEvalAllowedDomains":[],"allowCrossOriginIframes":false}"#,
    )
    .expect("legacy policy parses");
    assert!(legacy.download_rules.is_empty());
    assert!(legacy.download_dir.is_none());

    let mut policy = BrowserActuationPolicy::default();
    // Dangerous extensions auto-blocked under agent control.
    for bad in ["setup.exe", "script.PS1", "vector.svg", "payload.hta."] {
        assert!(
            matches!(
                evaluate_download_request("https://cdn.example.com/file", bad, true, &policy),
                PolicyDecision::Deny { .. }
            ),
            "expected {bad} to be blocked under agent control"
        );
    }
    // Safe file from unallowlisted origin asks user under agent control.
    assert!(matches!(
        evaluate_download_request("https://cdn.example.com/report.csv", "report.csv", true, &policy),
        PolicyDecision::Ask { ref rule_hint, .. } if rule_hint == "cdn.example.com"
    ));
    // Manual user download allowed unless explicitly denied.
    assert_eq!(
        evaluate_download_request("https://cdn.example.com/report.csv", "report.csv", false, &policy),
        PolicyDecision::Allow
    );
    // blob: and data: always ask under agent control and never persist permanent allow rules.
    let blob_dec = evaluate_download_request("blob:https://app.example.com/123", "export.json", true, &policy);
    assert!(matches!(blob_dec, PolicyDecision::Ask { ref rule_hint, .. } if rule_hint == "blob:download"));

    let (pending_blob, _) = enqueue_approval(
        ApprovalKind::Download,
        "blob:https://app.example.com/123",
        "blob:download",
        "Approve blob download",
        None,
        None,
    );
    let (_, after_blob) =
        resolve_pending_approval(&pending_blob.id, ApprovalResolution::AllowDomain, false)
            .expect("blob approval resolves");
    assert!(after_blob.download_rules.is_empty());
    assert!(is_session_approved(ApprovalKind::Download, "blob:download"));

    // Domain allowlist allows safe downloads from matching host.
    add_or_update_download_rule(&mut policy, "cdn.example.com", PolicyDecision::Allow);
    assert_eq!(
        evaluate_download_request("https://cdn.example.com/report.csv", "report.csv", true, &policy),
        PolicyDecision::Allow
    );
    // Explicit deny blocks even manual downloads.
    add_or_update_download_rule(
        &mut policy,
        "evil.example.com",
        PolicyDecision::Deny {
            reason: "Denied".to_string(),
        },
    );
    assert!(matches!(
        evaluate_download_request("https://evil.example.com/a.pdf", "a.pdf", false, &policy),
        PolicyDecision::Deny { .. }
    ));

    clear_approval_registry_for_tests();
    std::env::remove_var("KITE_BROWSER_POLICY_PATH");
    let _ = fs::remove_dir_all(&temp_dir);
}
