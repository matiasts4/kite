import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(VIDEO_ROOT, '..');
const OUT_ROOT = path.join(VIDEO_ROOT, 'public', 'brand', 'studio3d');

const CANDIDATE_BROWSERS = [
  process.env.REMOTION_BROWSER_EXECUTABLE,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

function detectBrowserExecutable() {
  for (const candidate of CANDIDATE_BROWSERS) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Curated high-craft Studio 3D cast baked at native 60 FPS (`10x6 = 60` frames per exact 1.000s loop).
 * Zero judder (1:1 with Remotion's 60fps timeline), 2x SSAA supersampling, and organic physics
 * matching `studio3dRenderer.ts`.
 */
function buildBakeJobs() {
  const heroSpecs = [
    // CLOVER-POD Default Signature
    { packId: 'studio3d', archetype: 'coordinator', emotion: 'happy' },
    { packId: 'studio3d', archetype: 'coordinator', emotion: 'working' },
    { packId: 'studio3d', archetype: 'alpha', emotion: 'working' },
    { packId: 'studio3d', archetype: 'tracker', emotion: 'working' },
    { packId: 'studio3d', archetype: 'arctic', emotion: 'working' },
    // Plush Crew (tactile microfiber fleece — highest studio craft)
    { packId: 'studio3d-plush', archetype: 'coordinator', emotion: 'working' },
    { packId: 'studio3d-plush', archetype: 'alpha', emotion: 'happy' },
    { packId: 'studio3d-plush', archetype: 'tracker', emotion: 'happy' },
    { packId: 'studio3d-plush', archetype: 'tracker', emotion: 'working' },
    { packId: 'studio3d-plush', archetype: 'hunter', emotion: 'error' },
    { packId: 'studio3d-plush', archetype: 'sentinel', emotion: 'working' },
    { packId: 'studio3d-plush', archetype: 'sentinel', emotion: 'happy' },
    { packId: 'studio3d-plush', archetype: 'arctic', emotion: 'working' },
    // Chrome Mecha (clean liquid-silver specular studio finish)
    { packId: 'studio3d-chrome', archetype: 'arctic', emotion: 'working' },
    // Crystal Lab (refractive jewel-glass specimens)
    { packId: 'studio3d-crystal', archetype: 'watcher', emotion: 'working' },
    { packId: 'studio3d-crystal', archetype: 'arctic', emotion: 'happy' },
    // Jelly Squad (translucent bubbly gummy bots — vivid on obsidian)
    { packId: 'studio3d-jelly', archetype: 'coordinator', emotion: 'alert' },
    { packId: 'studio3d-jelly', archetype: 'coordinator', emotion: 'happy' },
    { packId: 'studio3d-jelly', archetype: 'hunter', emotion: 'happy' },
    { packId: 'studio3d-jelly', archetype: 'tracker', emotion: 'happy' },
  ].map((s) => ({
    ...s,
    tier: 'hero',
    cellSize: 320,
    cols: 10,
    rows: 6,
    ssaa: 2,
    relOut: `hero/${s.packId}-${s.archetype}-${s.emotion}.png`,
  }));

  // Curated wave bots (native 60fps 10x6 @ 176px, 2x SSAA) — strictly photogenic high-contrast designs
  const waveSpecs = [
    { packId: 'studio3d', archetype: 'coordinator', emotion: 'happy' },
    { packId: 'studio3d', archetype: 'alpha', emotion: 'working' },
    { packId: 'studio3d', archetype: 'tracker', emotion: 'working' },
    { packId: 'studio3d', archetype: 'arctic', emotion: 'working' },
    { packId: 'studio3d-plush', archetype: 'coordinator', emotion: 'working' },
    { packId: 'studio3d-plush', archetype: 'alpha', emotion: 'happy' },
    { packId: 'studio3d-plush', archetype: 'tracker', emotion: 'happy' },
    { packId: 'studio3d-plush', archetype: 'hunter', emotion: 'working' },
    { packId: 'studio3d-plush', archetype: 'sentinel', emotion: 'happy' },
    { packId: 'studio3d-plush', archetype: 'arctic', emotion: 'working' },
    { packId: 'studio3d-plush', archetype: 'watcher', emotion: 'working' },
    { packId: 'studio3d-chrome', archetype: 'arctic', emotion: 'working' },
    { packId: 'studio3d-crystal', archetype: 'arctic', emotion: 'happy' },
    { packId: 'studio3d-crystal', archetype: 'watcher', emotion: 'working' },
    { packId: 'studio3d-crystal', archetype: 'coordinator', emotion: 'working' },
    { packId: 'studio3d-jelly', archetype: 'coordinator', emotion: 'happy' },
    { packId: 'studio3d-jelly', archetype: 'tracker', emotion: 'happy' },
    { packId: 'studio3d-jelly', archetype: 'hunter', emotion: 'happy' },
    { packId: 'studio3d-jelly', archetype: 'arctic', emotion: 'happy' },
    { packId: 'studio3d-jelly', archetype: 'watcher', emotion: 'working' },
  ].map((s) => ({
    ...s,
    tier: 'wave',
    cellSize: 176,
    cols: 10,
    rows: 6,
    ssaa: 2,
    relOut: `wave/${s.packId}-${s.archetype}.png`,
  }));

  return [...heroSpecs, ...waveSpecs];
}

const BAKER_ENTRY_TS = `
import * as THREE from 'three';
import {
  assembleBotRig,
  configureStudioRenderer,
  createStudioCamera,
  createStudioLighting,
} from './src/components/agent-presence/studio3d/studio3dSceneBuilder';
import {
  getAllStudio3DCharacterPacks,
} from './src/lib/pack/studio3dCharacterPacks';

const packsById = new Map(getAllStudio3DCharacterPacks().map((p) => [p.id, p]));

const glCanvas = document.createElement('canvas');
glCanvas.width = 640;
glCanvas.height = 640;
const renderer = new THREE.WebGLRenderer({
  canvas: glCanvas,
  alpha: true,
  antialias: true,
  powerPreference: 'default',
  preserveDrawingBuffer: true,
});
configureStudioRenderer(THREE, renderer);

const scene = new THREE.Scene();
const camera = createStudioCamera(THREE, 1);
createStudioLighting(THREE, scene);

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Smooth periodic bounce curve with realistic anticipation squash, parabolic apex hang-time,
 * and soft landing cushion (C1 continuous across u in [0, 1)).
 */
function smoothHop(t: number): { y: number; scaleY: number; velY: number } {
  const cyc = ((t % 1) + 1) % 1;
  // 0.00..0.16: anticipation squash | 0.16..0.82: parabolic air arc | 0.82..1.00: landing recovery
  if (cyc < 0.16) {
    const k = Math.sin((cyc / 0.16) * Math.PI);
    return {
      y: -0.018 * k,
      scaleY: 1 - 0.075 * k,
      velY: -0.6 * Math.cos((cyc / 0.16) * Math.PI),
    };
  }
  if (cyc < 0.82) {
    const a = (cyc - 0.16) / 0.66;
    const parabola = 4 * a * (1 - a); // smooth apex at a = 0.5
    const vel = 4 * (1 - 2 * a);
    // Stretch on launch & landing approach, settle near 1.0 at apex
    const stretch = Math.sin(a * Math.PI) * 0.068 * Math.abs(1 - 2 * a);
    return {
      y: parabola * 0.135,
      scaleY: 1 + stretch + (1 - parabola) * 0.015,
      velY: vel * 0.65,
    };
  }
  const r = (cyc - 0.82) / 0.18;
  const cushion = Math.sin(r * Math.PI);
  return {
    y: -0.022 * cushion,
    scaleY: 1 - 0.068 * cushion,
    velY: -0.45 * Math.cos(r * Math.PI),
  };
}

(window as any).__bakeStudio3DSheet = async function bakeSheet(job: any) {
  const pack = packsById.get(job.packId);
  if (!pack) throw new Error('Unknown packId: ' + job.packId);
  const config = pack.bots[job.archetype as keyof typeof pack.bots];
  if (!config) throw new Error('Unknown archetype: ' + job.archetype);

  const renderPx = job.cellSize * job.ssaa;
  renderer.setPixelRatio(1);
  renderer.setSize(renderPx, renderPx, false);
  camera.aspect = 1;
  camera.updateProjectionMatrix();

  const rig = assembleBotRig(THREE, renderer, config, job.emotion);
  scene.add(rig.root);

  const totalFrames = job.cols * job.rows;
  const sheetCanvas = document.createElement('canvas');
  sheetCanvas.width = job.cellSize * job.cols;
  sheetCanvas.height = job.cellSize * job.rows;
  const ctx = sheetCanvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, sheetCanvas.width, sheetCanvas.height);

  for (let i = 0; i < totalFrames; i += 1) {
    const u = i / totalFrames;
    const phase = u * Math.PI * 2;

    // Default 'working' motion: silky studio turntable breathing matching studio3dRenderer.ts
    let yaw = 0.16 + Math.sin(phase) * 0.21;
    let pitch = 0.035 + Math.sin(phase * 2 - 0.5) * 0.032;
    let rollZ = Math.sin(phase + 0.35) * 0.044;
    let bobY = Math.sin(phase * 2) * 0.042;
    let scaleY = 1 + Math.cos(phase * 2) * 0.024;
    let gazeX = Math.sin(phase + 0.25) * 0.026;
    let gazeY = Math.sin(phase * 2) * 0.012;
    let jellyWobble = Math.sin(phase * 2 - 0.4) * 0.034;
    let yawVel = Math.cos(phase) * 1.15;
    let bobVel = Math.cos(phase * 2) * 1.05;

    if (job.emotion === 'happy') {
      const h = smoothHop(u * 2);
      bobY = h.y;
      scaleY = h.scaleY;
      bobVel = h.velY * 1.8;
      yaw = 0.14 + Math.sin(phase) * 0.26;
      pitch = -0.015 + Math.cos(phase * 2) * 0.042;
      rollZ = Math.sin(phase) * 0.068;
      gazeX = Math.sin(phase) * 0.024;
      gazeY = 0.01 + h.y * 0.08;
      jellyWobble = Math.sin(phase * 2 - 0.4) * 0.06 + (1 - h.scaleY) * 0.4;
      yawVel = Math.cos(phase) * 1.45;
    } else if (job.emotion === 'alert') {
      const h = smoothHop(u * 2);
      bobY = h.y * 0.58;
      scaleY = 1 + (h.scaleY - 1) * 0.65;
      bobVel = h.velY * 1.25;
      yaw = 0.18 + Math.sin(phase) * 0.18;
      pitch = 0.02 + Math.sin(phase * 2) * 0.03;
      rollZ = -0.045 + Math.sin(phase * 2) * 0.082;
      gazeX = Math.sin(phase * 2) * 0.032;
      gazeY = 0.016;
      jellyWobble = Math.sin(phase * 2) * 0.048;
      yawVel = Math.cos(phase) * 1.2;
    } else if (job.emotion === 'error') {
      // Elastic worried tremor with smooth periodic envelope
      const env = 0.55 + 0.45 * Math.sin(phase);
      rollZ = Math.sin(phase * 6) * 0.068 * env;
      yaw = 0.14 + Math.sin(phase * 3) * 0.12;
      pitch = 0.055 + Math.sin(phase * 2) * 0.025;
      bobY = -0.018 + Math.sin(phase * 2) * 0.02;
      scaleY = 0.965 + Math.cos(phase * 6) * 0.022 * env;
      gazeX = Math.sin(phase * 3) * 0.026;
      gazeY = -0.012;
      yawVel = Math.cos(phase * 6) * 2.1 * env;
      bobVel = Math.cos(phase * 2) * 0.8;
    }

    const invSqrtScaleY = 1 / Math.sqrt(Math.max(0.76, scaleY));
    rig.bodyGroup.position.y = bobY;
    rig.bodyGroup.rotation.set(pitch, yaw, rollZ);
    rig.bodyGroup.scale.set(invSqrtScaleY, scaleY, invSqrtScaleY);

    rig.accessoriesGroup.position.y = clamp(-bobVel * 0.0038, -0.01, 0.012);
    rig.accessoriesGroup.rotation.z = clamp(-yawVel * 0.0038, -0.014, 0.014);

    if (rig.furRig) {
      rig.furRig.setBend(
        clamp(-yawVel * 0.034, -0.085, 0.085),
        clamp(-bobVel * 0.028, -0.075, 0.075),
        0,
      );
    }

    if (rig.jellyRig) {
      rig.jellyRig.update(u * 2.0, jellyWobble);
    }

    for (const target of rig.gazeTargets) {
      target.position.x = gazeX;
      target.position.y = gazeY;
    }

    // Natural 7-frame smooth blink at ~72% of 60fps cycle (working / alert)
    if (job.emotion === 'working' || job.emotion === 'alert') {
      const blinkStart = Math.round(totalFrames * 0.70);
      const blinkLen = Math.max(5, Math.round(totalFrames * 0.11));
      if (i >= blinkStart && i < blinkStart + blinkLen) {
        const bt = (i - blinkStart + 0.5) / blinkLen;
        rig.eyesGroup.scale.y = Math.max(0.10, 1 - Math.sin(bt * Math.PI) * 0.90);
      } else {
        rig.eyesGroup.scale.y = 1;
      }
    } else {
      rig.eyesGroup.scale.y = 1;
    }

    const shadowScale = clamp(1.0 - bobY * 0.45, 0.72, 1.08);
    rig.contactShadow.scale.set(shadowScale * invSqrtScaleY, shadowScale * invSqrtScaleY, 1);
    (rig.contactShadow.material as THREE.MeshBasicMaterial).opacity = clamp(0.62 - bobY * 0.5, 0.24, 0.66);

    renderer.render(scene, camera);

    const col = i % job.cols;
    const row = Math.floor(i / job.cols);
    ctx.drawImage(
      glCanvas,
      0,
      0,
      renderPx,
      renderPx,
      col * job.cellSize,
      row * job.cellSize,
      job.cellSize,
      job.cellSize,
    );
  }

  scene.remove(rig.root);
  rig.dispose();

  const dataUrl = sheetCanvas.toDataURL('image/png');
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
};

(window as any).__STUDIO3D_BAKER_READY__ = true;
console.log('[page] Studio 3D 60fps baker ready, webgl2=' + renderer.capabilities.isWebGL2 + ', packs=' + packsById.size);
`;

async function main() {
  const onlyArgIdx = process.argv.indexOf('--only');
  const onlyFilter = onlyArgIdx >= 0 ? process.argv[onlyArgIdx + 1] : null;

  const esbuildCandidates = [
    path.join(REPO_ROOT, 'node_modules', 'esbuild', 'lib', 'main.js'),
    path.join(REPO_ROOT, 'node_modules', 'vite', 'node_modules', 'esbuild', 'lib', 'main.js'),
  ];
  const esbuildPath = esbuildCandidates.find((p) => fs.existsSync(p));
  if (!esbuildPath) throw new Error('esbuild not found in node_modules');

  const pwUrl = pathToFileURL(path.join(REPO_ROOT, 'node_modules', 'playwright-core', 'index.mjs')).href;
  const [esbuild, { chromium }] = await Promise.all([
    import(pathToFileURL(esbuildPath).href),
    import(pwUrl),
  ]);

  const t0 = Date.now();
  const buildResult = await esbuild.build({
    stdin: {
      contents: BAKER_ENTRY_TS,
      resolveDir: REPO_ROOT,
      loader: 'ts',
      sourcefile: 'studio3d-baker-entry.ts',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });
  const bundleJs = buildResult.outputFiles[0].text;
  console.log(`[baker] Bundled real Studio 3D 60fps engine (${(bundleJs.length / 1024).toFixed(0)} KB) in ${Date.now() - t0}ms`);

  const server = http.createServer((req, res) => {
    if (req.url === '/baker.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(bundleJs);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body style="margin:0;background:transparent;"><script src="/baker.js"></script></body></html>');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const pageUrl = `http://127.0.0.1:${port}/`;

  const browserExe = detectBrowserExecutable();
  if (!browserExe) throw new Error('No Edge/Chrome executable found.');
  console.log(`[baker] HTTP server at ${pageUrl} | browser=${browserExe}`);

  const browser = await chromium.launch({
    executablePath: browserExe,
    headless: true,
    timeout: 20_000,
    args: [
      '--enable-webgl',
      '--ignore-gpu-blocklist',
    ],
  });

  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
    const errors = [];
    page.on('pageerror', (err) => {
      errors.push(err.message);
      console.error('[baker pageerror]', err.message);
    });
    page.on('console', (msg) => {
      console.log(`[baker console.${msg.type()}]`, msg.text());
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto(pageUrl, { waitUntil: 'load', timeout: 20_000 });
    await page.waitForFunction(() => Boolean(window.__STUDIO3D_BAKER_READY__), { timeout: 20_000 });

    const jobs = buildBakeJobs().filter((j) =>
      onlyFilter ? j.relOut.includes(onlyFilter) : true,
    );

    const startMs = Date.now();
    const manifestEntries = [];
    let totalBytes = 0;

    for (let i = 0; i < jobs.length; i += 1) {
      const job = jobs[i];
      const base64 = await page.evaluate((payload) => window.__bakeStudio3DSheet(payload), job);
      const buf = Buffer.from(base64, 'base64');
      const outPath = path.join(OUT_ROOT, job.relOut);
      await fsp.mkdir(path.dirname(outPath), { recursive: true });
      await fsp.writeFile(outPath, buf);
      totalBytes += buf.length;
      manifestEntries.push({
        packId: job.packId,
        archetype: job.archetype,
        emotion: job.emotion,
        tier: job.tier,
        src: `brand/studio3d/${job.relOut}`,
        cellSize: job.cellSize,
        cols: job.cols,
        rows: job.rows,
        frames: job.cols * job.rows,
        bytes: buf.length,
      });
      if (i === 0 || (i + 1) % 8 === 0 || i === jobs.length - 1) {
        console.log(`Baked ${i + 1}/${jobs.length} (${job.relOut}) — ${(totalBytes / 1024 / 1024).toFixed(2)} MB...`);
      }
    }

    if (errors.length > 0) {
      console.warn('Warnings/errors during bake:', errors);
    }

    if (!onlyFilter) {
      await fsp.writeFile(
        path.join(OUT_ROOT, 'manifest.json'),
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            nativeFps: 60,
            sheetCount: manifestEntries.length,
            totalBytes,
            sheets: manifestEntries,
          },
          null,
          2,
        ),
      );
    }

    console.log(
      `Done! Baked ${jobs.length} native-60fps Three.js Studio 3D sheets (${(totalBytes / 1024 / 1024).toFixed(2)} MB) in ${((Date.now() - startMs) / 1000).toFixed(1)}s.`,
    );
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error('bake-studio3d-sheets failed:', err);
  process.exit(1);
});
