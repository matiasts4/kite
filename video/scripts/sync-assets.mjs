import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const VERIFIED_PLUGIN_LOGOS = [
  'plugin-github-onDark.png',
  'plugin-supabase-onDark.png',
  'plugin-vercel-onDark.png',
  'plugin-sentry-onDark.png',
  'plugin-notion-onDark.png',
  'plugin-slack.png',
];

const VERIFIED_WALLPAPERS = [
  'lunar-eclipse.jpg',
];

const ARGOS_ASSETS = [
  'argos-hound-profile.png',
  'argos-pack-alpha.png',
  'argos-pack-tracker.png',
  'argos-pack-hunter.png',
  'argos-pack-sentinel.png',
];

async function copyFileEnsureDir(src, dest) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(src, dest);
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
    await copyFileEnsureDir(
      path.join(REPO_ROOT, 'public', 'wallpapers', name),
      path.join(PUBLIC_BRAND, 'wallpapers', name),
    );
  }

  console.log(
    `Synced clean v5 brand assets to ${PUBLIC_BRAND} (512px icon, ${ARGOS_ASSETS.length} argos renders, ${VERIFIED_AGENT_LOGOS.length} agents, ${VERIFIED_PLUGIN_LOGOS.length} plugins, ${VERIFIED_WALLPAPERS.length} 2.7K wallpapers)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
