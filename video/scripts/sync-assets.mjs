import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(VIDEO_ROOT, '..');
const PUBLIC_BRAND = path.join(VIDEO_ROOT, 'public', 'brand');

const AGENT_LOGOS = [
  'agent-claude.png',
  'agent-gemini-onDark.png',
  'agent-codex-onDark.png',
  'agent-antigravity.png',
  'agent-cursor-onDark.png',
  'agent-opencode-onDark.png',
  'agent-copilot-onDark.png',
  'agent-grok-onDark.png',
  'agent-deepseek.png',
  'agent-kimi-onDark.png',
  'agent-aider-onDark.png',
];

const PLUGIN_LOGOS = [
  'plugin-github-onDark.png',
  'plugin-supabase-onDark.png',
  'plugin-linear-onDark.png',
  'plugin-vercel-onDark.png',
  'plugin-sentry-onDark.png',
  'plugin-stripe-onDark.png',
  'plugin-slack.png',
  'plugin-notion-onDark.png',
];

const WALLPAPERS = [
  'event-horizon.jpg',
  'astral-nebula.jpg',
  'aurora-mesh.jpg',
  'lunar-eclipse.jpg',
];

async function copyIfExists(src, dest) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(src, dest);
}

async function main() {
  await copyIfExists(
    path.join(REPO_ROOT, 'public', 'assets', 'kite-symbol.svg'),
    path.join(PUBLIC_BRAND, 'kite-symbol.svg'),
  );
  await copyIfExists(
    path.join(REPO_ROOT, 'public', 'assets', 'kite-symbol.png'),
    path.join(PUBLIC_BRAND, 'kite-symbol.png'),
  );

  for (const name of AGENT_LOGOS) {
    await copyIfExists(
      path.join(REPO_ROOT, 'public', 'assets', 'logos', name),
      path.join(PUBLIC_BRAND, 'logos', name),
    );
  }

  for (const name of PLUGIN_LOGOS) {
    await copyIfExists(
      path.join(REPO_ROOT, 'public', 'assets', 'logos', name),
      path.join(PUBLIC_BRAND, 'logos', name),
    );
  }

  for (const name of WALLPAPERS) {
    await copyIfExists(
      path.join(REPO_ROOT, 'public', 'wallpapers', name),
      path.join(PUBLIC_BRAND, 'wallpapers', name),
    );
  }

  console.log(
    `Synced brand assets to ${PUBLIC_BRAND} (${AGENT_LOGOS.length} agents, ${PLUGIN_LOGOS.length} plugins, ${WALLPAPERS.length} wallpapers)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
