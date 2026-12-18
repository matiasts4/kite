#!/usr/bin/env node
// Feed estático local para el updater de Tauri: sirve dist/feed/<producto>/{latest.json,*.exe}
// en http://127.0.0.1:9101. El script de release lo arranca solo (desacoplado) si hace falta.
//   npm run feed          # arranque manual en primer plano

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FEED_PORT = Number(process.env.KITE_FEED_PORT || 9101);
const here = path.dirname(fileURLToPath(import.meta.url));
const rootFeed = path.resolve(here, '..', 'feed');
export const getFeedDir = () => rootFeed;
const TYPES = { '.json': 'application/json; charset=utf-8', '.exe': 'application/octet-stream', '.sig': 'text/plain' };

export async function isFeedUp(port = FEED_PORT) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
    return r.ok;
  } catch { return false; }
}

/** Arranca el servidor en segundo plano (sin ventana) si no responde. */
export async function ensureFeedServer() {
  if (await isFeedUp()) return true;
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve'], {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  child.unref();
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await isFeedUp()) return true;
  }
  return false;
}

export function isAllowedFeedOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return false;
  if (origin === 'tauri://localhost' || origin === 'http://tauri.localhost' || origin === 'https://tauri.localhost') {
    return true;
  }
  return /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(origin);
}

export function resolveFeedFile(feedDir, rawUrlPath) {
  if (typeof rawUrlPath !== 'string') return { status: 400, file: null };
  let decoded;
  try {
    decoded = decodeURIComponent(rawUrlPath.split('?')[0]);
  } catch {
    return { status: 400, file: null };
  }
  if (decoded === '/health') {
    return { status: 200, health: true, file: null };
  }
  if (decoded.includes('\0')) {
    return { status: 404, file: null };
  }
  let realFeedDir;
  try {
    realFeedDir = fs.realpathSync(feedDir);
  } catch {
    return { status: 404, file: null };
  }
  const relUrl = decoded.replace(/^\/+/, '');
  if (!relUrl) {
    return { status: 404, file: null };
  }
  const target = path.resolve(realFeedDir, relUrl);
  const rel = path.relative(realFeedDir, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { status: 404, file: null };
  }
  if (!fs.existsSync(target)) {
    return { status: 404, file: null };
  }
  let realTarget;
  try {
    realTarget = fs.realpathSync(target);
  } catch {
    return { status: 404, file: null };
  }
  const realRel = path.relative(realFeedDir, realTarget);
  if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
    return { status: 404, file: null };
  }
  if (!fs.statSync(realTarget).isFile()) {
    return { status: 404, file: null };
  }
  return { status: 200, file: realTarget };
}

export function createFeedServer(feedDirResolver = getFeedDir) {
  return http.createServer((req, res) => {
    const origin = req.headers.origin;
    if (isAllowedFeedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    const resolved = resolveFeedFile(feedDirResolver(), req.url || '/');
    if (resolved.status === 400) {
      res.writeHead(400);
      return res.end('bad request');
    }
    if (resolved.health) {
      res.writeHead(200);
      return res.end('ok');
    }
    if (resolved.status !== 200 || !resolved.file) {
      res.writeHead(404);
      return res.end('not found');
    }
    const stat = fs.statSync(resolved.file);
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(resolved.file)] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') {
      return res.end();
    }
    fs.createReadStream(resolved.file).pipe(res);
  });
}

function serve() {
  const server = createFeedServer(getFeedDir);
  server.on('error', (e) => { console.error('feed server:', e.message); process.exit(1); });
  server.listen(FEED_PORT, '127.0.0.1', () => console.log(`Feed en http://127.0.0.1:${FEED_PORT} (${getFeedDir()})`));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) serve();
