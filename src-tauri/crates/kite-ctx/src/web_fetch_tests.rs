use super::*;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use tempfile::TempDir;

#[test]
fn ssrf_policy_enforces_loopback_strict_and_allow_cidrs() {
    let allow = vec![IpCidr::parse("10.0.0.0/8").unwrap()];

    let loopback_ip = Url::parse("http://127.0.0.1:8080/health").unwrap();
    assert!(validate_url_ssrf(&loopback_ip, SsrfPolicy::LoopbackOnly, &[]).is_ok());
    assert!(validate_url_ssrf(&loopback_ip, SsrfPolicy::Strict, &[]).is_err());

    let imds = Url::parse("http://169.254.169.254/latest/meta-data/").unwrap();
    assert!(validate_url_ssrf(&imds, SsrfPolicy::LoopbackOnly, &allow).is_err());
    assert!(validate_url_ssrf(&imds, SsrfPolicy::Strict, &allow).is_err());

    let rfc1918 = Url::parse("http://10.0.0.1/api").unwrap();
    assert!(validate_url_ssrf(&rfc1918, SsrfPolicy::LoopbackOnly, &[]).is_err());
    assert!(validate_url_ssrf(&rfc1918, SsrfPolicy::LoopbackOnly, &allow).is_ok());
    assert!(validate_url_ssrf(&rfc1918, SsrfPolicy::Strict, &allow).is_err());

    let cgnat = Url::parse("http://100.64.0.1/").unwrap();
    assert!(validate_url_ssrf(&cgnat, SsrfPolicy::LoopbackOnly, &[]).is_err());
    assert!(validate_url_ssrf(&cgnat, SsrfPolicy::Strict, &[]).is_err());

    let mapped = Url::parse("http://[::ffff:169.254.169.254]/").unwrap();
    assert!(validate_url_ssrf(&mapped, SsrfPolicy::LoopbackOnly, &[]).is_err());
    assert!(validate_url_ssrf(&mapped, SsrfPolicy::Strict, &[]).is_err());

    let ula = Url::parse("http://[fc00::1]/").unwrap();
    assert!(validate_url_ssrf(&ula, SsrfPolicy::LoopbackOnly, &[]).is_err());
    assert!(validate_url_ssrf(&ula, SsrfPolicy::Strict, &[]).is_err());

    let internal = Url::parse("https://service.internal/config").unwrap();
    assert!(validate_url_ssrf(&internal, SsrfPolicy::LoopbackOnly, &[]).is_err());
    assert!(validate_url_ssrf(&internal, SsrfPolicy::Strict, &[]).is_err());

    let file_scheme = Url::parse("file:///etc/passwd").unwrap();
    assert!(validate_url_ssrf(&file_scheme, SsrfPolicy::LoopbackOnly, &[]).is_err());
}

#[test]
fn parse_allow_cidrs_rejects_wildcards_and_metadata_ranges() {
    assert!(parse_allow_cidrs(Some("10.0.0.0/8")).is_ok());
    assert!(parse_allow_cidrs(Some("0.0.0.0/0")).is_err());
    assert!(parse_allow_cidrs(Some("::/0")).is_err());
    assert!(parse_allow_cidrs(Some("169.254.0.0/16")).is_err());
    assert!(parse_allow_cidrs(Some("169.254.169.254/32")).is_err());
    assert!(parse_allow_cidrs(Some("fe80::/10")).is_err());
}

#[test]
fn initial_ssrf_policy_is_strict_for_non_loopback_hostnames() {
    assert_eq!(
        initial_ssrf_policy(&Url::parse("http://127.0.0.1:8080/").unwrap()),
        SsrfPolicy::LoopbackOnly
    );
    assert_eq!(
        initial_ssrf_policy(&Url::parse("http://localhost:3000/").unwrap()),
        SsrfPolicy::LoopbackOnly
    );
    assert_eq!(
        initial_ssrf_policy(&Url::parse("http://sub.localhost:3000/").unwrap()),
        SsrfPolicy::LoopbackOnly
    );
    assert_eq!(
        initial_ssrf_policy(&Url::parse("http://[::1]:8080/").unwrap()),
        SsrfPolicy::LoopbackOnly
    );
    assert_eq!(
        initial_ssrf_policy(&Url::parse("https://rebind.attacker.tld/").unwrap()),
        SsrfPolicy::Strict
    );
    assert_eq!(
        initial_ssrf_policy(&Url::parse("https://example.com/").unwrap()),
        SsrfPolicy::Strict
    );
}

#[test]
fn wininet_proxy_parser_handles_single_and_per_protocol_rules() {
    let (h, s, a) = parse_wininet_proxy_server("proxy.corp.local:8080");
    assert_eq!(h, None);
    assert_eq!(s, None);
    assert_eq!(a.as_deref(), Some("http://proxy.corp.local:8080"));

    let (h2, s2, a2) =
        parse_wininet_proxy_server("http=127.0.0.1:8888;https=https://sec.proxy:8443;socks=127.0.0.1:1080");
    assert_eq!(h2.as_deref(), Some("http://127.0.0.1:8888"));
    assert_eq!(s2.as_deref(), Some("https://sec.proxy:8443"));
    assert_eq!(a2.as_deref(), Some("socks5://127.0.0.1:1080"));

    let no_proxy = normalize_wininet_proxy_override("*.internal;10.*;<local>").unwrap();
    assert!(no_proxy.contains("*.internal"));
    assert!(no_proxy.contains("localhost,127.0.0.1,[::1]"));
}

fn spawn_http_once(
    handler: impl FnOnce(&str, &str) -> String + Send + 'static,
) -> (u16, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut req_line = String::new();
        let _ = reader.read_line(&mut req_line);
        let mut headers = String::new();
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" || line == "\n" {
                break;
            }
            headers.push_str(&line);
        }
        let resp = handler(&req_line, &headers);
        let _ = stream.write_all(resp.as_bytes());
        let _ = stream.flush();
    });
    (port, handle)
}

#[test]
fn live_http_fetch_distills_caches_revalidates_304_and_blocks_cross_origin_redirects() {
    let html_body = r#"<html><body>
      <nav>Top Nav</nav>
      <main>
        <h1>Kite Fetch Docs</h1>
        <p>Overview of structural web distillation.</p>
        <h2>Limits</h2>
        <p>Maximum payload body size is 2 MiB and cache TTL is 3600 seconds.</p>
        <h2>Examples</h2>
        <pre><code class="language-bash">kite ctx tool fetch https://example.com</code></pre>
      </main>
    </body></html>"#;

    let body_clone = html_body.to_string();
    let (port, server) = spawn_http_once(move |_, _| {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body_clone.len(),
            body_clone
        )
    });

    let tmp = TempDir::new().unwrap();
    let engine = ContextEngine::open_in_memory().unwrap();
    let url = format!("http://127.0.0.1:{port}/docs");

    // 1. Live fetch -> HTML to Markdown structural map + CCR spillover
    let map_res = execute_web_fetch_with_cache_dir(
        Some(&engine),
        &WebFetchRequest {
            url: url.clone(),
            mode: Some("map".to_string()),
            max_bytes: Some(500),
            ..Default::default()
        },
        tmp.path(),
    )
    .unwrap();
    assert_eq!(map_res.status, 200);
    assert_eq!(map_res.doc_kind, "markdown");
    assert!(!map_res.cache_hit);
    assert!(!map_res.not_modified_304);
    assert!(map_res.text.contains("Kite Fetch Docs"));
    assert!(map_res.text.contains("[## Limits]"));
    assert!(map_res.output_bytes <= 500);
    let ccr_hash = map_res.ccr_hash.expect("expected CCR hash");
    assert!(map_res.text.contains(&format!("<<ccr:{ccr_hash}>>")));
    assert!(engine.ccr().retrieve(&ccr_hash).unwrap().original_text.contains("2 MiB"));

    server.join().unwrap();

    // 2. Warm cache hit for query, section, find, lines (server is dead!)
    let q_res = execute_web_fetch_with_cache_dir(
        None,
        &WebFetchRequest {
            url: url.clone(),
            mode: Some("query".to_string()),
            query: Some("3600 seconds payload".to_string()),
            ..Default::default()
        },
        tmp.path(),
    )
    .unwrap();
    assert!(q_res.cache_hit);
    assert!(q_res.text.contains("2 MiB"));

    let s_res = execute_web_fetch_with_cache_dir(
        None,
        &WebFetchRequest {
            url: url.clone(),
            mode: Some("section".to_string()),
            section: Some("Examples".to_string()),
            ..Default::default()
        },
        tmp.path(),
    )
    .unwrap();
    assert!(s_res.cache_hit);
    assert!(s_res.text.contains("kite ctx tool fetch"));

    let f_res = execute_web_fetch_with_cache_dir(
        None,
        &WebFetchRequest {
            url: url.clone(),
            mode: Some("find".to_string()),
            find: Some("3600".to_string()),
            ..Default::default()
        },
        tmp.path(),
    )
    .unwrap();
    assert!(f_res.text.contains("[Kite Fetch Docs > Limits]"));

    let l_res = execute_web_fetch_with_cache_dir(
        None,
        &WebFetchRequest {
            url: url.clone(),
            mode: Some("lines".to_string()),
            lines: Some("1-3".to_string()),
            ..Default::default()
        },
        tmp.path(),
    )
    .unwrap();
    assert!(l_res.text.contains("L1: # Kite Fetch Docs"));

    // 3. Expire cached timestamp and verify ETag If-None-Match -> 304 Not Modified
    let cache_key = sha256_hex(&url);
    let disk_path = tmp.path().join("web").join(format!("{cache_key}.json"));
    let mut disk_rec: CachedWebRecord =
        serde_json::from_slice(&fs::read(&disk_path).unwrap()).unwrap();
    disk_rec.fetched_at_unix = 1;
    fs::write(&disk_path, serde_json::to_vec(&disk_rec).unwrap()).unwrap();
    {
        let mut ram = global_ram_cache().lock();
        ram.entries.remove(&(tmp.path().to_path_buf(), cache_key));
    }

    let listener_304 = TcpListener::bind("127.0.0.1:0").unwrap();
    let port_304 = listener_304.local_addr().unwrap().port();
    // Store a fresh expired record pointing at port_304 so URL matches listener
    let url_304 = format!("http://127.0.0.1:{port_304}/docs");
    let key_304 = sha256_hex(&url_304);
    let mut rec_304 = disk_rec;
    rec_304.url = url_304.clone();
    rec_304.final_url = url_304.clone();
    fs::write(
        tmp.path().join("web").join(format!("{key_304}.json")),
        serde_json::to_vec(&rec_304).unwrap(),
    )
    .unwrap();

    let srv_304 = std::thread::spawn(move || {
        let (mut stream, _) = listener_304.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut headers = String::new();
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" || line == "\n" {
                break;
            }
            headers.push_str(&line);
        }
        assert!(headers.to_ascii_lowercase().contains("if-none-match: \"v1\""));
        let _ = stream.write_all(b"HTTP/1.1 304 Not Modified\r\nConnection: close\r\n\r\n");
        let _ = stream.flush();
    });

    let reval_res = execute_web_fetch_with_cache_dir(
        None,
        &WebFetchRequest {
            url: url_304,
            mode: Some("section".to_string()),
            section: Some("Limits".to_string()),
            ..Default::default()
        },
        tmp.path(),
    )
    .unwrap();
    srv_304.join().unwrap();
    assert!(reval_res.cache_hit);
    assert!(reval_res.not_modified_304);
    assert!(reval_res.text.contains("3600 seconds"));

    // 4. Cross-origin redirect escalates to Strict and blocks loopback target
    let (target_port, _target_guard) = spawn_http_once(|_, _| {
        "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_string()
    });
    let (redir_port, redir_srv) = spawn_http_once(move |_, _| {
        format!(
            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{target_port}/secret\r\nConnection: close\r\n\r\n"
        )
    });
    let redir_err = execute_web_fetch_with_cache_dir(
        None,
        &WebFetchRequest {
            url: format!("http://127.0.0.1:{redir_port}/start"),
            ..Default::default()
        },
        tmp.path(),
    )
    .unwrap_err();
    redir_srv.join().unwrap();
    assert!(redir_err.contains("strict policy"));
}
