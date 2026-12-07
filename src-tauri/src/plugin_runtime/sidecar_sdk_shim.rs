//! Deterministic zero-Desktop Node ESM shim for `sidecar_sdk` and `/preload.js`.
//!
//! Materializes `register_loader.mjs`, `sidecar_sdk_loader.mjs`, `sidecar_sdk.mjs`,
//! and `preload.js` under `<data_root>/sidecar_sdk_shim/` so external Node
//! sidecars importing `'sidecar_sdk'` run standalone without Antigravity Desktop.

use std::fs;
use std::path::{Path, PathBuf};

const SHIM_DIR_NAME: &str = "sidecar_sdk_shim";

const REGISTER_LOADER_MJS: &str = r#"import * as nodeModule from 'node:module';
const SIDECAR_SDK_URL = new URL('./sidecar_sdk.mjs', import.meta.url).href;
if (typeof nodeModule.registerHooks === 'function') {
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'sidecar_sdk') {
        return { url: SIDECAR_SDK_URL, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
} else if (typeof nodeModule.register === 'function') {
  nodeModule.register('./sidecar_sdk_loader.mjs', import.meta.url);
}
"#;

const SIDECAR_SDK_LOADER_MJS: &str = r#"const SIDECAR_SDK_URL = new URL('./sidecar_sdk.mjs', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'sidecar_sdk') {
    return {
      url: SIDECAR_SDK_URL,
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}
"#;

const SIDECAR_SDK_MJS: &str = r#"import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PRELOAD_PATH = fileURLToPath(new URL('./preload.js', import.meta.url));
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeRoute(routePath) {
  const raw = String(routePath || '/').trim();
  if (!raw) return '/';
  return raw.startsWith('/') ? raw : `/${raw}`;
}

function toPayloadBuffer(value) {
  if (value === null || value === undefined) return Buffer.alloc(0);
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return Buffer.from(typeof value === 'string' ? value : String(value), 'utf-8');
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body exceeds size limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(null);
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    });
    req.on('error', reject);
  });
}

export class Response {
  constructor(body = '', init = {}) {
    this.body = body ?? '';
    const status = Number(init?.status);
    this.status = Number.isFinite(status) && status >= 100 && status <= 599 ? status : 200;
    this.contentType =
      typeof init?.contentType === 'string' && init.contentType.trim()
        ? init.contentType
        : 'text/plain; charset=utf-8';
    this.headers =
      init?.headers && typeof init.headers === 'object' ? { ...init.headers } : {};
  }
}

export class SidecarApp {
  constructor() {
    this.config = {
      conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID || '',
    };
    this._routes = new Map();
    this._server = null;
  }

  page(routePath, handler) {
    const normalized = normalizeRoute(routePath);
    this._routes.set(`GET:${normalized}`, { handler, isPage: true });
  }

  api(routePath, handler, method = 'GET') {
    const normalized = normalizeRoute(routePath);
    const verb = String(method || 'GET').trim().toUpperCase() || 'GET';
    this._routes.set(`${verb}:${normalized}`, { handler, isPage: false });
  }

  run() {
    const rawPort =
      process.env.ANTIGRAVITY_SIDECAR_WEB_PORT ||
      process.env.KITE_SIDECAR_WEB_PORT ||
      '0';
    const parsedPort = Number(rawPort);
    const port = Number.isFinite(parsedPort) && parsedPort >= 0 ? parsedPort : 0;

    const server = http.createServer(async (req, res) => {
      try {
        const method = String(req.method || 'GET').toUpperCase();
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = url.pathname;

        if ((method === 'GET' || method === 'HEAD') && pathname === '/preload.js') {
          const preloadJs = readFileSync(PRELOAD_PATH, 'utf-8');
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(method === 'HEAD' ? undefined : preloadJs);
          return;
        }

        const route =
          this._routes.get(`${method}:${pathname}`) ||
          (method === 'HEAD' ? this._routes.get(`GET:${pathname}`) : null);

        if (!route) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Not found' }));
          return;
        }

        const data = {};
        for (const [k, v] of url.searchParams.entries()) {
          if (!UNSAFE_KEYS.has(k)) {
            data[k] = v;
          }
        }

        if (method !== 'GET' && method !== 'HEAD') {
          const bodyObj = await readJsonBody(req);
          if (bodyObj && typeof bodyObj === 'object' && !Array.isArray(bodyObj)) {
            for (const [k, v] of Object.entries(bodyObj)) {
              if (!UNSAFE_KEYS.has(k)) {
                data[k] = v;
              }
            }
          }
        }

        const result = await route.handler(data);

        if (result instanceof Response) {
          const headers = {};
          let hasContentType = false;
          let hasLengthOrTransfer = false;
          for (const [k, v] of Object.entries(result.headers)) {
            if (v !== undefined && v !== null) {
              headers[k] = v;
              const lower = k.toLowerCase();
              if (lower === 'content-type') hasContentType = true;
              if (lower === 'content-length' || lower === 'transfer-encoding') {
                hasLengthOrTransfer = true;
              }
            }
          }
          if (!hasContentType) {
            headers['Content-Type'] = result.contentType;
          }
          const buf = toPayloadBuffer(result.body);
          if (!hasLengthOrTransfer) {
            headers['Content-Length'] = String(buf.length);
          }
          res.writeHead(result.status, headers);
          res.end(method === 'HEAD' ? undefined : buf);
          return;
        }

        if (route.isPage) {
          const buf = toPayloadBuffer(result);
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': String(buf.length),
          });
          res.end(method === 'HEAD' ? undefined : buf);
          return;
        }

        if (
          typeof result === 'string' ||
          Buffer.isBuffer(result) ||
          result instanceof Uint8Array
        ) {
          const buf = toPayloadBuffer(result);
          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Length': String(buf.length),
          });
          res.end(method === 'HEAD' ? undefined : buf);
          return;
        }

        const jsonBuf = Buffer.from(
          JSON.stringify(result === undefined ? null : result),
          'utf-8',
        );
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(jsonBuf.length),
        });
        res.end(method === 'HEAD' ? undefined : jsonBuf);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        }
        if (!res.writableEnded) {
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      }
    });

    this._server = server;
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      console.log(`[sidecar_sdk] listening on 127.0.0.1:${boundPort}`);
    });
    return server;
  }
}
"#;

const PRELOAD_JS: &str = r#"(() => {
  let conversationId = new URLSearchParams(location.search).get('conversationId') || '';

  const notifyParent = (message) => {
    try {
      window.parent?.postMessage(message, '*');
    } catch {
      // Ignore postMessage failures when detached.
    }
  };

  window.sidecar = {
    get conversationId() {
      return conversationId;
    },
    set conversationId(value) {
      conversationId = String(value || '');
    },
    fetch: (url, init) => fetch(url, init),
    ui: {
      toggleConversation(nextConversationId) {
        notifyParent({
          type: 'toggle-conversation',
          payload: { conversationId: String(nextConversationId || '') },
        });
      },
      toggleAuxPane(payload) {
        notifyParent({
          type: 'toggle-aux-pane',
          payload,
        });
      },
    },
  };

  window.addEventListener('message', (event) => {
    if (window.parent && window.parent !== window && event.source !== window.parent) return;
    const msg = event?.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'theme-change') {
      const vars = msg.payload?.cssVariables;
      if (vars && typeof vars === 'object') {
        for (const [key, value] of Object.entries(vars)) {
          if (typeof key === 'string' && key.startsWith('--') && value != null) {
            document.documentElement.style.setProperty(key, String(value));
          }
        }
      }
    } else if (msg.type === 'conversation-change') {
      conversationId = String(msg.payload?.conversationId || '');
    }
  });

  const emitReady = () => notifyParent({ type: 'sidecar-preload-ready' });
  emitReady();
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', emitReady, { once: true });
  }
})();
"#;

fn write_if_changed(path: &Path, content: &str) -> Result<(), String> {
    if let Ok(existing) = fs::read_to_string(path) {
        if existing == content {
            return Ok(());
        }
    }
    fs::write(path, content)
        .map_err(|err| format!("Failed writing shim file '{}': {err}", path.display()))
}

/// Ensures deterministic `sidecar_sdk` Node ESM shim files exist under `<data_root>/sidecar_sdk_shim/`
/// and returns the path to `register_loader.mjs`.
pub fn ensure_sidecar_sdk_shim(data_root: &Path) -> Result<PathBuf, String> {
    let shim_dir = data_root.join(SHIM_DIR_NAME);
    fs::create_dir_all(&shim_dir).map_err(|err| {
        format!(
            "Failed creating sidecar_sdk_shim directory '{}': {err}",
            shim_dir.display()
        )
    })?;

    let files = [
        ("register_loader.mjs", REGISTER_LOADER_MJS),
        ("sidecar_sdk_loader.mjs", SIDECAR_SDK_LOADER_MJS),
        ("sidecar_sdk.mjs", SIDECAR_SDK_MJS),
        ("preload.js", PRELOAD_JS),
    ];

    for (name, content) in files {
        write_if_changed(&shim_dir.join(name), content)?;
    }

    Ok(shim_dir.join("register_loader.mjs"))
}

fn percent_encode_file_url_path(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '/' | ':' | '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Converts a filesystem path into a `file://` URL suitable for Node's `--import` flag on Windows and Unix.
pub fn path_to_file_url(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    };

    let slashed = stripped.replace('\\', "/");
    let encoded = percent_encode_file_url_path(&slashed);

    if encoded.starts_with("//") {
        format!("file:{encoded}")
    } else if encoded.starts_with('/') {
        format!("file://{encoded}")
    } else {
        format!("file:///{encoded}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::utils::find_in_path;
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpListener, TcpStream};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "kite-shim-test-{label}-{}-{}",
                std::process::id(),
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self { path: dir }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn resolve_node_bin() -> PathBuf {
        if let Some(p) = find_in_path("node") {
            return p;
        }
        #[cfg(windows)]
        {
            let fallback = PathBuf::from(r"C:\Program Files\nodejs\node.exe");
            if fallback.is_file() {
                return fallback;
            }
        }
        PathBuf::from("node")
    }

    fn http_get(port: u16, path: &str) -> (u16, String, Vec<u8>) {
        let mut stream =
            TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], port))).expect("connect");
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .expect("set timeout");
        let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
        stream.write_all(req.as_bytes()).expect("write request");

        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).expect("read response");
        let split_idx = buf
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("HTTP header separator");
        let head = String::from_utf8_lossy(&buf[..split_idx]).into_owned();
        let body = buf[split_idx + 4..].to_vec();
        let status = head
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .expect("status code");
        (status, head, body)
    }

    #[test]
    fn path_to_file_url_handles_windows_paths_and_spaces() {
        assert_eq!(
            path_to_file_url(Path::new(r"C:\Users\Test User\sidecar_sdk_shim\register_loader.mjs")),
            "file:///C:/Users/Test%20User/sidecar_sdk_shim/register_loader.mjs"
        );
        assert_eq!(
            path_to_file_url(Path::new(r"\\?\D:\Data\register_loader.mjs")),
            "file:///D:/Data/register_loader.mjs"
        );
        assert_eq!(
            path_to_file_url(Path::new("/tmp/shim dir/register_loader.mjs")),
            "file:///tmp/shim%20dir/register_loader.mjs"
        );
    }

    #[test]
    fn ensure_sidecar_sdk_shim_materializes_deterministic_files() {
        let tmp = TempDir::new("materialize");
        let loader = ensure_sidecar_sdk_shim(&tmp.path).expect("create shim");
        assert!(loader.is_file());
        assert_eq!(
            loader,
            tmp.path.join("sidecar_sdk_shim").join("register_loader.mjs")
        );

        let shim_dir = tmp.path.join("sidecar_sdk_shim");
        for name in [
            "register_loader.mjs",
            "sidecar_sdk_loader.mjs",
            "sidecar_sdk.mjs",
            "preload.js",
        ] {
            assert!(shim_dir.join(name).is_file(), "missing {name}");
        }

        // Calling again is idempotent and restores drifted content.
        fs::write(shim_dir.join("preload.js"), "drifted").expect("overwrite preload");
        ensure_sidecar_sdk_shim(&tmp.path).expect("re-ensure shim");
        let restored = fs::read_to_string(shim_dir.join("preload.js")).expect("read preload");
        assert_eq!(restored, PRELOAD_JS);
    }

    #[test]
    fn node_executes_esm_script_with_sidecar_sdk_shim_and_serves_routes() {
        let tmp = TempDir::new("node-exec");
        let data_root = tmp.path.join("data with spaces");
        let loader = ensure_sidecar_sdk_shim(&data_root).expect("materialize shim");
        let loader_url = path_to_file_url(&loader);

        let script = tmp.path.join("test_sidecar.mjs");
        fs::write(
            &script,
            r#"
import { SidecarApp, Response } from 'sidecar_sdk';

const app = new SidecarApp();
app.page('/', () => '<!doctype html><html><body>hi</body></html>');
app.api('/api/test', (data) => ({
  foo: data.foo || null,
  conv: data.conversationId || app.config.conversationId,
}));
app.api('/api/bin', () => new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
  status: 201,
  contentType: 'image/png',
  headers: { 'X-Custom': 'ok' },
}), 'GET');
app.run();
"#,
        )
        .expect("write test script");

        let listener = TcpListener::bind("127.0.0.1:0").expect("allocate port");
        let port = listener.local_addr().expect("port").port();
        drop(listener);

        let node_bin = resolve_node_bin();
        struct ChildGuard(Option<std::process::Child>);
        impl Drop for ChildGuard {
            fn drop(&mut self) {
                if let Some(mut child) = self.0.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }

        let spawned = crate::hidden_exec::hidden_command(&node_bin)
            .arg("--import")
            .arg(&loader_url)
            .arg(&script)
            .env("ANTIGRAVITY_SIDECAR_WEB_PORT", port.to_string())
            .env("ANTIGRAVITY_CONVERSATION_ID", "conv-from-env")
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn node with sidecar_sdk shim");
        let mut child_guard = ChildGuard(Some(spawned));
        let child = child_guard.0.as_mut().expect("child");

        let deadline = Instant::now() + Duration::from_secs(6);
        let mut connected = false;
        while Instant::now() < deadline {
            if TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], port))).is_ok() {
                connected = true;
                break;
            }
            if let Ok(Some(status)) = child.try_wait() {
                let mut err_buf = String::new();
                if let Some(mut se) = child.stderr.take() {
                    let _ = se.read_to_string(&mut err_buf);
                }
                panic!("node exited early ({status}): {err_buf}");
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(connected, "expected shim server on port {port} to listen");

        let (status_root, head_root, body_root) = http_get(port, "/");
        assert_eq!(status_root, 200);
        assert!(head_root.to_ascii_lowercase().contains("text/html"));
        assert_eq!(
            String::from_utf8_lossy(&body_root),
            "<!doctype html><html><body>hi</body></html>"
        );

        let (status_preload, head_preload, body_preload) = http_get(port, "/preload.js");
        assert_eq!(status_preload, 200);
        assert!(head_preload
            .to_ascii_lowercase()
            .contains("application/javascript"));
        let preload_str = String::from_utf8_lossy(&body_preload);
        assert!(preload_str.contains("sidecar-preload-ready"));
        assert!(preload_str.contains("toggleConversation"));
        assert!(preload_str.contains("toggleAuxPane"));
        assert!(preload_str.contains("theme-change"));
        assert!(preload_str.contains("conversation-change"));
        assert!(preload_str.contains("event.source !== window.parent"));
        assert!(preload_str.contains("key.startsWith('--')"));

        let (status_api, head_api, body_api) = http_get(port, "/api/test?foo=bar");
        assert_eq!(status_api, 200);
        assert!(head_api.to_ascii_lowercase().contains("application/json"));
        let json: serde_json::Value =
            serde_json::from_slice(&body_api).expect("parse api json");
        assert_eq!(json["foo"], "bar");
        assert_eq!(json["conv"], "conv-from-env");

        let (status_bin, head_bin, body_bin) = http_get(port, "/api/bin");
        assert_eq!(status_bin, 201);
        assert!(head_bin.to_ascii_lowercase().contains("image/png"));
        assert!(head_bin.contains("X-Custom: ok") || head_bin.to_ascii_lowercase().contains("x-custom: ok"));
        assert_eq!(body_bin, vec![0x89, 0x50, 0x4e, 0x47]);
    }
}
