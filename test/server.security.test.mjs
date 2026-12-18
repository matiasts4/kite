import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  createServerApp,
  isAllowedApiOrigin,
  isAllowedExternalUrl,
  isAllowedHost,
  isAllowedProxyUrl,
  isValidBearerToken,
  resolveWorkspacePath,
  startServer,
} from '../server/server.mjs';

function rawHttpRequest({ port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== null) {
      req.write(body);
    }
    req.end();
  });
}

test('isAllowedHost accepts only loopback hosts', () => {
  assert.equal(isAllowedHost('127.0.0.1:1420'), true);
  assert.equal(isAllowedHost('127.0.0.1'), true);
  assert.equal(isAllowedHost('localhost:1430'), true);
  assert.equal(isAllowedHost('LOCALHOST:1420'), true);
  assert.equal(isAllowedHost('[::1]:1420'), true);

  assert.equal(isAllowedHost('evil.example:1420'), false);
  assert.equal(isAllowedHost('127.0.0.1.evil.example:1420'), false);
  assert.equal(isAllowedHost(''), false);
  assert.equal(isAllowedHost(undefined), false);
});

test('isAllowedApiOrigin accepts only http loopback origins', () => {
  assert.equal(isAllowedApiOrigin('http://127.0.0.1:1430'), true);
  assert.equal(isAllowedApiOrigin('http://localhost:1420'), true);
  assert.equal(isAllowedApiOrigin('http://localhost'), true);

  assert.equal(isAllowedApiOrigin('https://evil.example'), false);
  assert.equal(isAllowedApiOrigin('http://127.0.0.1.evil.example:1430'), false);
  assert.equal(isAllowedApiOrigin('*'), false);
  assert.equal(isAllowedApiOrigin('null'), false);
});

test('isValidBearerToken validates timing-safe exact tokens', () => {
  const token = 'a'.repeat(64);
  assert.equal(isValidBearerToken(`Bearer ${token}`, token), true);
  assert.equal(isValidBearerToken(`bearer ${token}`, token), true);
  assert.equal(isValidBearerToken(`Bearer ${'b'.repeat(64)}`, token), false);
  assert.equal(isValidBearerToken('Bearer short', token), false);
  assert.equal(isValidBearerToken(token, token), false);
  assert.equal(isValidBearerToken(undefined, token), false);
});

test('isAllowedExternalUrl restricts to http, https, and mailto', () => {
  assert.equal(isAllowedExternalUrl('https://example.com/docs?a=1&b=2'), true);
  assert.equal(isAllowedExternalUrl('http://127.0.0.1:1420'), true);
  assert.equal(isAllowedExternalUrl('mailto:team@example.com'), true);

  assert.equal(isAllowedExternalUrl('file:///C:/Windows/System32/calc.exe'), false);
  assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedExternalUrl('cmd://calc.exe'), false);
  assert.equal(isAllowedExternalUrl('https://example.com\r\ncalc.exe'), false);
  assert.equal(isAllowedExternalUrl(''), false);
});

test('isAllowedProxyUrl blocks private, loopback, metadata IPs and non-http schemes', () => {
  assert.equal(isAllowedProxyUrl('https://api.github.com/zen'), true);

  assert.equal(isAllowedProxyUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isAllowedProxyUrl('http://127.0.0.1:1420/api/quota'), false);
  assert.equal(isAllowedProxyUrl('http://10.0.0.1/admin'), false);
  assert.equal(isAllowedProxyUrl('http://192.168.1.1/'), false);
  assert.equal(isAllowedProxyUrl('http://172.16.0.1/'), false);
  assert.equal(isAllowedProxyUrl('http://[::1]:8080/'), false);
  assert.equal(isAllowedProxyUrl('http://localhost:8080/'), false);
  assert.equal(isAllowedProxyUrl('http://metadata.google.internal/'), false);
  assert.equal(isAllowedProxyUrl('file:///C:/Windows/win.ini'), false);
});

test('resolveWorkspacePath blocks traversal, UNC paths, and sibling prefix escapes', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-ws-sec-'));
  const wsDir = path.join(tmpBase, 'ws');
  const siblingDir = path.join(tmpBase, 'ws-private');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(siblingDir, { recursive: true });
  const allowedFile = path.join(wsDir, 'hello.txt');
  const siblingFile = path.join(siblingDir, 'secret.txt');
  fs.writeFileSync(allowedFile, 'hello', 'utf8');
  fs.writeFileSync(siblingFile, 'secret', 'utf8');

  try {
    assert.equal(resolveWorkspacePath(allowedFile, [wsDir]), fs.realpathSync(allowedFile));
    assert.equal(resolveWorkspacePath(path.join(wsDir, '..', 'ws-private', 'secret.txt'), [wsDir]), null);
    assert.equal(resolveWorkspacePath(siblingFile, [wsDir]), null);
    assert.equal(resolveWorkspacePath('\\\\attacker-share\\c$\\secret.txt', [wsDir]), null);
    assert.equal(resolveWorkspacePath('//attacker-share/c$/secret.txt', [wsDir]), null);
    assert.equal(resolveWorkspacePath('C:\\Windows\\System32\\drivers\\etc\\hosts', [wsDir]), null);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('server HTTP middleware enforces Host, Origin, Bearer auth, and IPC guards', async (t) => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-srv-sec-'));
  const wsDir = path.join(tmpBase, 'workspace');
  const outsideFile = path.join(tmpBase, 'outside.txt');
  fs.mkdirSync(wsDir, { recursive: true });
  const insideFile = path.join(wsDir, 'readme.txt');
  fs.writeFileSync(insideFile, 'ok-content', 'utf8');
  fs.writeFileSync(outsideFile, 'secret', 'utf8');

  const wsMap = new Map([['ws-1', wsDir]]);
  const { server, token } = startServer({
    port: 0,
    skipDb: true,
    browserTestLane: false,
    allowShell: false,
    workspacePaths: wsMap,
  });

  t.after(() => {
    server.close();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  });

  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  // 1. Host header DNS rebinding rejection
  const badHost = await rawHttpRequest({
    port,
    method: 'GET',
    reqPath: '/api/quota',
    headers: { Host: 'rebind.attacker.example:1420' },
  });
  assert.equal(badHost.status, 403);

  // 2. Cross-origin rejection on /api/*
  const badOrigin = await rawHttpRequest({
    port,
    method: 'GET',
    reqPath: '/api/quota',
    headers: {
      Host: `127.0.0.1:${port}`,
      Origin: 'https://attacker.example',
    },
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.headers['access-control-allow-origin'], undefined);

  // 3. Missing / invalid Bearer token on /api/tauri/*
  const noAuth = await rawHttpRequest({
    port,
    method: 'POST',
    reqPath: '/api/tauri/invoke',
    headers: {
      Host: `127.0.0.1:${port}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ cmd: 'bootstrap', args: {} }),
  });
  assert.equal(noAuth.status, 401);

  const badAuth = await rawHttpRequest({
    port,
    method: 'POST',
    reqPath: '/api/tauri/invoke',
    headers: {
      Host: `127.0.0.1:${port}`,
      Authorization: 'Bearer wrong-token',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ cmd: 'bootstrap', args: {} }),
  });
  assert.equal(badAuth.status, 401);

  // 4. Valid Bearer token succeeds
  const authedHeaders = {
    Host: `127.0.0.1:${port}`,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const okBootstrap = await rawHttpRequest({
    port,
    method: 'POST',
    reqPath: '/api/tauri/invoke',
    headers: authedHeaders,
    body: JSON.stringify({ cmd: 'bootstrap', args: {} }),
  });
  assert.equal(okBootstrap.status, 200);
  const bootJson = JSON.parse(okBootstrap.text);
  assert.notEqual(bootJson.browserDocumentToken, token);

  // 5. Path traversal / outside workspace rejected
  const readOutside = await rawHttpRequest({
    port,
    method: 'POST',
    reqPath: '/api/tauri/invoke',
    headers: authedHeaders,
    body: JSON.stringify({ cmd: 'read_files_text', args: { path: outsideFile } }),
  });
  assert.equal(readOutside.status, 403);

  const readInside = await rawHttpRequest({
    port,
    method: 'POST',
    reqPath: '/api/tauri/invoke',
    headers: authedHeaders,
    body: JSON.stringify({ cmd: 'read_files_text', args: { path: insideFile } }),
  });
  assert.equal(readInside.status, 200);
  assert.equal(JSON.parse(readInside.text).content, 'ok-content');

  // 6. Invalid external link scheme rejected
  const badLink = await rawHttpRequest({
    port,
    method: 'POST',
    reqPath: '/api/tauri/invoke',
    headers: authedHeaders,
    body: JSON.stringify({ cmd: 'open_external_link', args: { url: 'file:///C:/Windows/System32/calc.exe' } }),
  });
  assert.equal(badLink.status, 400);

  // 7. SSRF metadata IP rejected
  const ssrf = await rawHttpRequest({
    port,
    method: 'POST',
    reqPath: '/api/tauri/invoke',
    headers: authedHeaders,
    body: JSON.stringify({ cmd: 'proxy_operator_http', args: { url: 'http://169.254.169.254/latest/meta-data/' } }),
  });
  assert.equal(ssrf.status, 403);

  // 8. Real shell disabled without KITE_DEV_ALLOW_SHELL=1
  const shellDenied = await rawHttpRequest({
    port,
    method: 'POST',
    reqPath: '/api/tauri/invoke',
    headers: authedHeaders,
    body: JSON.stringify({ cmd: 'start_terminal', args: {} }),
  });
  assert.equal(shellDenied.status, 403);
});

test('browserTestLane allows stubbed /api/tauri/invoke without Bearer token', async (t) => {
  const { app } = createServerApp({
    browserTestLane: true,
    allowShell: false,
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  const res = await rawHttpRequest({
    port,
    method: 'POST',
    reqPath: '/api/tauri/invoke',
    headers: {
      Host: `127.0.0.1:${port}`,
      Origin: 'http://127.0.0.1:1430',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ cmd: 'bootstrap', args: {} }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers['access-control-allow-origin'], 'http://127.0.0.1:1430');
});
