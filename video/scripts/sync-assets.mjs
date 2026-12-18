import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(VIDEO_ROOT, '..');
const PUBLIC_BRAND = path.join(VIDEO_ROOT, 'public', 'brand');

const VERIFIED_AGENT_LOGOS = [
  'agent-antigravity.png',
  'agent-claude.png',
  'agent-codex-onDark.png',
  'agent-gemini-onDark.png',
  'agent-cursor-onDark.png',
  'agent-copilot-onDark.png',
  'agent-grok-onDark.png',
  'agent-kimi-onDark.png',
];

// Symmetrical 8-logo TOOLS row matching the 8-logo AGENTS row in Scene12UnifiedClosing
const VERIFIED_PLUGIN_LOGOS = [
  'plugin-github-onDark.png',
  'plugin-supabase-onDark.png',
  'plugin-vercel-onDark.png',
  'plugin-sentry-onDark.png',
  'plugin-notion-onDark.png',
  'plugin-slack.png',
  'plugin-linear-onDark.png',
  'plugin-cloudflare-onDark.png',
];

const VERIFIED_WALLPAPERS = [
  'lunar-eclipse.jpg',
  'alpine-dusk.jpg',
];

const ARGOS_ASSETS = [
  'argos-hound-profile.png',
  'argos-pack-alpha.png',
  'argos-pack-tracker.png',
  'argos-pack-hunter.png',
  'argos-pack-sentinel.png',
];

// Built-in Kite Studio PixelFX strips (The Pack: Coordinator + La Manada wolves)
const BUILTIN_PIXELFX_PACK = [
  'coordinator-waiting.png',
  'coordinator-working.png',
  'coordinator-special.png',
  'alpha-working.png',
  'tracker-working.png',
  'hunter-working.png',
  'sentinel-working.png',
  'arctic-working.png',
];

const BUILTIN_PIXELFX_PACK_AURAS = [
  'pack-working-back.png',
  'pack-working-front.png',
  'pack-idle-back.png',
  'pack-idle-front.png',
];

// Original first-party Kite Studio v1.2.0 Character Packs with depth-layered Phase Auras
const FIRST_PARTY_V12_PACKS = [
  {
    id: 'spirits',
    zip: 'spirits.zip',
    files: [
      'sprites/coordinator-waiting.png',
      'sprites/coordinator-working.png',
      'sprites/coordinator-special.png',
      'auras/coordinator-idle-back.png',
      'auras/coordinator-idle-front.png',
      'auras/coordinator-active-back.png',
      'auras/coordinator-active-front.png',
      'auras/coordinator-surge-back.png',
      'auras/coordinator-surge-front.png',
    ],
  },
  {
    id: 'bots',
    zip: 'bots.zip',
    files: [
      'sprites/coordinator-waiting.png',
      'sprites/coordinator-working.png',
      'sprites/coordinator-special.png',
      'auras/coordinator-idle-back.png',
      'auras/coordinator-idle-front.png',
      'auras/coordinator-active-back.png',
      'auras/coordinator-active-front.png',
      'auras/coordinator-surge-back.png',
      'auras/coordinator-surge-front.png',
    ],
  },
  {
    id: 'owls',
    zip: 'owls.zip',
    files: [
      'sprites/coordinator-waiting.png',
      'sprites/coordinator-working.png',
      'sprites/coordinator-special.png',
      'auras/coordinator-idle-back.png',
      'auras/coordinator-idle-front.png',
      'auras/coordinator-active-back.png',
      'auras/coordinator-active-front.png',
      'auras/coordinator-surge-back.png',
      'auras/coordinator-surge-front.png',
    ],
  },
];

async function copyFileEnsureDir(src, dest) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(src, dest);
}

async function extractZipSubset(zipPath, entries, destDir) {
  await fs.mkdir(destDir, { recursive: true });
  const tarBin = process.platform === 'win32' ? 'tar.exe' : 'tar';
  await execFileAsync(tarBin, ['-xf', zipPath, '-C', destDir, ...entries], {
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
}

async function main() {
  // Rebuild public/brand cleanly so stale low-res assets and broken icons cannot linger.
  await fs.rm(PUBLIC_BRAND, { recursive: true, force: true });
  await fs.mkdir(PUBLIC_BRAND, { recursive: true });

  await copyFileEnsureDir(
    path.join(REPO_ROOT, 'src-tauri', 'icons', 'icon.png'),
    path.join(PUBLIC_BRAND, 'kite-icon-512.png'),
  );

  for (const name of ARGOS_ASSETS) {
    await copyFileEnsureDir(
      path.join(REPO_ROOT, 'public', 'assets', 'argos', name),
      path.join(PUBLIC_BRAND, 'argos', name),
    );
  }

  for (const name of [...VERIFIED_AGENT_LOGOS, ...VERIFIED_PLUGIN_LOGOS]) {
    await copyFileEnsureDir(
      path.join(REPO_ROOT, 'public', 'assets', 'logos', name),
      path.join(PUBLIC_BRAND, 'logos', name),
    );
  }

  for (const name of VERIFIED_WALLPAPERS) {
    const directSrc = path.join(REPO_ROOT, 'public', 'wallpapers', name);
    const dest = path.join(PUBLIC_BRAND, 'wallpapers', name);
    if (fsSync.existsSync(directSrc)) {
      await copyFileEnsureDir(directSrc, dest);
    } else {
      const stem = name.replace(/\.(jpg|jpeg|png|webp)$/i, '');
      const zipPath = path.join(REPO_ROOT, 'template-packs', 'dist', 'wallpapers', `${stem}.zip`);
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kite-wp-sync-'));
      try {
        await extractZipSubset(zipPath, ['wallpaper.jpg'], tmpDir);
        await copyFileEnsureDir(path.join(tmpDir, 'wallpaper.jpg'), dest);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  // Dedicated mobile backdrop for Spot08KiteMobile (Kite Mobile atmospheric alpine dusk)
  await copyFileEnsureDir(
    path.join(PUBLIC_BRAND, 'wallpapers', 'alpine-dusk.jpg'),
    path.join(PUBLIC_BRAND, 'mobile-backdrop.jpg'),
  );

  // Built-in Pack PixelFX character strips & depth-layered auras
  for (const name of BUILTIN_PIXELFX_PACK) {
    await copyFileEnsureDir(
      path.join(REPO_ROOT, 'public', 'assets', 'pixelfx', 'chars', name),
      path.join(PUBLIC_BRAND, 'pixelfx', 'pack', name),
    );
  }
  for (const name of BUILTIN_PIXELFX_PACK_AURAS) {
    await copyFileEnsureDir(
      path.join(REPO_ROOT, 'public', 'assets', 'pixelfx', name),
      path.join(PUBLIC_BRAND, 'pixelfx', 'pack', 'auras', name),
    );
  }

  // First-party Kite Studio v1.2.0 Character Packs (sprites + depth-layered phase auras)
  let extractedPackFiles = 0;
  for (const pack of FIRST_PARTY_V12_PACKS) {
    const zipPath = path.join(REPO_ROOT, 'template-packs', 'dist', 'characters', pack.zip);
    const outDir = path.join(PUBLIC_BRAND, 'pixelfx', pack.id);
    await extractZipSubset(zipPath, pack.files, outDir);
    extractedPackFiles += pack.files.length;
  }

  console.log(
    `Synced clean v11 brand assets to ${PUBLIC_BRAND} (512px icon, ${ARGOS_ASSETS.length} argos renders, ${VERIFIED_AGENT_LOGOS.length} agents, ${VERIFIED_PLUGIN_LOGOS.length} plugins, ${VERIFIED_WALLPAPERS.length} wallpapers, ${BUILTIN_PIXELFX_PACK.length + extractedPackFiles} PixelFX v1.2.0 strips)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
