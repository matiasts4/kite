import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createFeedServer, isAllowedFeedOrigin } from './feed-server.mjs';

function rawGet(port, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: 'GET', path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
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
    req.end();
  });
}

test('isAllowedFeedOrigin restricts CORS to tauri and loopback origins', () => {
  assert.equal(isAllowedFeedOrigin('tauri://localhost'), true);
  assert.equal(isAllowedFeedOrigin('http://tauri.localhost'), true);
  assert.equal(isAllowedFeedOrigin('https://tauri.localhost'), true);
  assert.equal(isAllowedFeedOrigin('http://127.0.0.1:1420'), true);
  assert.equal(isAllowedFeedOrigin('http://localhost:1430'), true);

  assert.equal(isAllowedFeedOrigin('https://evil.example'), false);
  assert.equal(isAllowedFeedOrigin('http://127.0.0.1.evil.example:1420'), false);
  assert.equal(isAllowedFeedOrigin('*'), false);
  assert.equal(isAllowedFeedOrigin(undefined), false);
});

test('feed-server blocks traversal, handles malformed %ZZ without crashing, and restricts CORS', async (t) => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-feed-sec-'));
  const feedDir = path.join(tmpBase, 'feed');
  const siblingDir = path.join(tmpBase, 'feed-private');
  fs.mkdirSync(path.join(feedDir, 'studio'), { recursive: true });
  fs.mkdirSync(siblingDir, { recursive: true });
  fs.writeFileSync(path.join(feedDir, 'studio', 'latest.json'), '{"version":"1.0.0"}', 'utf8');
  fs.writeFileSync(path.join(siblingDir, 'secret.json'), '{"secret":true}', 'utf8');

  const server = createFeedServer(() => feedDir);
  server.listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  // 1. Malformed percent-encoding returns 400 and does not crash
  const malformed = await rawGet(port, '/%ZZ');
  assert.equal(malformed.status, 400);

  // Server still alive
  const health = await rawGet(port, '/health');
  assert.equal(health.status, 200);
  assert.equal(health.text, 'ok');

  // 2. Sibling-prefix traversal rejected
  const sibling = await rawGet(port, '/../feed-private/secret.json');
  assert.equal(sibling.status, 404);

  const encodedSibling = await rawGet(port, '/%2e%2e/feed-private/secret.json');
  assert.equal(encodedSibling.status, 404);

  // 3. Valid file served
  const valid = await rawGet(port, '/studio/latest.json');
  assert.equal(valid.status, 200);
  assert.equal(valid.text, '{"version":"1.0.0"}');

  // 4. Non-loopback Origin does not receive wildcard or echoed CORS
  const evilCors = await rawGet(port, '/health', { Origin: 'https://evil.example' });
  assert.equal(evilCors.status, 200);
  assert.equal(evilCors.headers['access-control-allow-origin'], undefined);

  // 5. Tauri Origin receives echoed CORS
  const tauriCors = await rawGet(port, '/health', { Origin: 'tauri://localhost' });
  assert.equal(tauriCors.status, 200);
  assert.equal(tauriCors.headers['access-control-allow-origin'], 'tauri://localhost');
});
