import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  assertSafeSlug,
  exportDesignMd,
  fetchScreen,
  listCachedScreens,
  MAX_HTML_BYTES,
  pruneExpiredScreens,
  RETENTION_MS,
} from './stitch-assets.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `stitch-assets-test-${prefix}-`));
}

describe('stitch-assets', () => {
  let tmpRoot;
  let server;
  let baseUrl;
  const hubToken = 'test-hub-secret-token-123';
  const recordedRequests = [];
  let nextHtmlPayload = '<!doctype html><html><head><script src="https://cdn.tailwindcss.com"></script></head><body><h1>Variant A</h1></body></html>';
  let nextDownloadMode = 'default';
  const samplePngBase64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString('base64');

  before(async () => {
    tmpRoot = makeTempDir('suite');
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw ? JSON.parse(raw) : {};
        recordedRequests.push({
          url: req.url,
          auth: req.headers.authorization,
          rawHeader: req.headers['x-kite-raw-response'],
          method: body.method,
          params: body.params,
        });

        if (req.headers.authorization !== `Bearer ${hubToken}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Mcp-Session-Id': 'sess-1',
        });

        if (body.method === 'initialize') {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05' } }));
          return;
        }

        if (body.method === 'tools/call' && body.params?.name === 'get_screen') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      name: body.params.arguments.name,
                      htmlCode: { name: `${body.params.arguments.name}/html` },
                      screenshot: { name: `${body.params.arguments.name}/screenshot` },
                    }),
                  },
                ],
              },
            }),
          );
          return;
        }

        if (body.method === 'tools/call' && body.params?.name === 'download_file') {
          const fileName = body.params.arguments?.name || '';
          if (fileName.endsWith('/html')) {
            const result =
              nextDownloadMode === 'live-stitch-structured'
                ? { structuredContent: { html: nextHtmlPayload } }
                : { content: [{ type: 'text', text: nextHtmlPayload }] };
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result,
              }),
            );
            return;
          }
          if (fileName.endsWith('/screenshot')) {
            const result =
              nextDownloadMode === 'live-stitch-structured'
                ? {
                    content: [
                      {
                        type: 'text',
                        text: JSON.stringify({
                          image: samplePngBase64,
                          imageMetadata: { mimeType: 'png' },
                        }),
                      },
                    ],
                    structuredContent: {
                      image: samplePngBase64,
                      imageMetadata: { mimeType: 'png' },
                    },
                  }
                : { content: [{ type: 'image', mimeType: 'image/png', data: samplePngBase64 }] };
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result,
              }),
            );
            return;
          }
        }

        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'unknown' } }));
      });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    process.env.KITE_MCP_HUB_URL = baseUrl;
    process.env.KITE_MCP_HUB_TOKEN = hubToken;
  });

  after(async () => {
    delete process.env.KITE_MCP_HUB_URL;
    delete process.env.KITE_MCP_HUB_TOKEN;
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('fetches screen HTML and PNG via loopback MCP Hub and builds prototypeBlock', async () => {
    recordedRequests.length = 0;
    const pluginData = path.join(tmpRoot, 'plugin-data');
    const workspace = path.join(tmpRoot, 'ws');
    fs.mkdirSync(workspace, { recursive: true });

    const out = await fetchScreen({
      screen: 'projects/proj-1/screens/scr-alpha',
      thread: 'thread-42',
      pluginData,
      workspace,
      copyToWorkspace: true,
      variantLabel: 'Option A',
    });

    assert.equal(recordedRequests.length, 4);
    assert.equal(recordedRequests[0].url, '/mcp/pool/google-stitch_stitch');
    assert.equal(recordedRequests[0].rawHeader, '1');
    assert.equal(recordedRequests[1].params.name, 'get_screen');
    assert.equal(recordedRequests[2].params.name, 'download_file');
    assert.equal(recordedRequests[3].params.name, 'download_file');

    assert.ok(fs.existsSync(out.htmlPath));
    assert.ok(fs.existsSync(out.screenshotPath));
    assert.ok(fs.existsSync(out.metaPath));
    assert.ok(fs.existsSync(path.join(workspace, '.stitch', 'designs', 'scr-alpha', 'index.html')));

    assert.equal(out.prototypeBlock.type, 'prototype');
    assert.equal(out.prototypeBlock.htmlPath, out.htmlPath);
    assert.equal(out.prototypeBlock.screenshotPath, out.screenshotPath);
    assert.equal(out.prototypeBlock.allowExternalAssets, true);
    assert.equal(out.prototypeBlock.variantLabel, 'Option A');
    assert.equal(out.prototypeBlock.projectId, 'proj-1');
    assert.equal(out.prototypeBlock.screenId, 'scr-alpha');
  });

  it('extracts PNG and HTML from live Stitch download_file image and structuredContent payloads', async () => {
    const pluginData = path.join(tmpRoot, 'plugin-data-live-shape');
    nextDownloadMode = 'live-stitch-structured';
    try {
      const out = await fetchScreen({
        screen: 'projects/proj-2/screens/scr-live',
        thread: 'thread-live',
        pluginData,
        variantLabel: 'Live Shape',
      });
      assert.ok(fs.existsSync(out.htmlPath));
      assert.ok(fs.existsSync(out.screenshotPath));
      assert.deepEqual(fs.readFileSync(out.screenshotPath), Buffer.from(samplePngBase64, 'base64'));
      assert.equal(fs.readFileSync(out.htmlPath, 'utf8'), nextHtmlPayload);
    } finally {
      nextDownloadMode = 'default';
    }
  });

  it('rejects path traversal slugs and oversized HTML payloads', async () => {
    assert.throws(() => assertSafeSlug('../etc', 'thread'), /Unsafe thread/);
    assert.throws(() => assertSafeSlug('a/b', 'screenId'), /Unsafe screenId/);
    assert.throws(() => assertSafeSlug('..', 'thread'), /Unsafe thread/);

    const pluginData = path.join(tmpRoot, 'plugin-data-cap');
    const prev = nextHtmlPayload;
    nextHtmlPayload = 'x'.repeat(MAX_HTML_BYTES + 10);
    try {
      await assert.rejects(
        () =>
          fetchScreen({
            screen: 'projects/proj-1/screens/scr-big',
            thread: 'thread-cap',
            pluginData,
          }),
        /exceeds 2 MiB limit/,
      );
    } finally {
      nextHtmlPayload = prev;
    }
  });

  it('exports workspace CSS custom properties and radii into DESIGN.md', () => {
    const ws = path.join(tmpRoot, 'ws-design');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'src', 'visual-language.css'),
      `
      body.kite-app {
        --control-radius: 8px;
        --card-radius: 12px;
        --vl-control-md: 32px;
        --font-sans: "Geist", sans-serif;
        --vl-surface-canvas: var(--background);
      }
      `,
    );

    const res = exportDesignMd({ workspace: ws });
    assert.ok(fs.existsSync(res.outPath));
    const md = fs.readFileSync(res.outPath, 'utf8');
    assert.match(md, /--control-radius/);
    assert.match(md, /--card-radius/);
    assert.match(md, /--vl-control-md/);
    assert.match(md, /Zero hardcoded hex colors/);
  });

  it('lists cached screens and prunes entries older than 7 days', () => {
    const pluginData = path.join(tmpRoot, 'plugin-data-cache');
    const freshDir = path.join(pluginData, 'screens', 't1', 'fresh');
    const staleDir = path.join(pluginData, 'screens', 't1', 'stale');
    fs.mkdirSync(freshDir, { recursive: true });
    fs.mkdirSync(staleDir, { recursive: true });

    const now = Date.now();
    fs.writeFileSync(
      path.join(freshDir, 'meta.json'),
      JSON.stringify({ screenId: 'fresh', thread: 't1', fetchedAt: new Date(now - 1000).toISOString() }),
    );
    fs.writeFileSync(
      path.join(staleDir, 'meta.json'),
      JSON.stringify({
        screenId: 'stale',
        thread: 't1',
        fetchedAt: new Date(now - RETENTION_MS - 60_000).toISOString(),
      }),
    );

    const listedBefore = listCachedScreens({ pluginData, thread: 't1' });
    assert.equal(listedBefore.screens.length, 2);

    const pruned = pruneExpiredScreens(path.join(pluginData, 'screens'), now);
    assert.equal(pruned, 1);

    const listedAfter = listCachedScreens({ pluginData, thread: 't1' });
    assert.equal(listedAfter.screens.length, 1);
    assert.equal(listedAfter.screens[0].screenId, 'fresh');
  });
});
