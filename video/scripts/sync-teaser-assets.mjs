import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(VIDEO_ROOT, '..');

const ANIME_SRC = path.join(REPO_ROOT, 'template-packs', 'characters', 'anime-legends');
const ANIME_DEST = path.join(VIDEO_ROOT, 'public', 'brand', 'anime-legends');

const HEROES = ['coordinator', 'alpha', 'tracker', 'hunter', 'sentinel', 'arctic', 'watcher'];
const STATES = ['working', 'waiting', 'needs_you', 'done', 'issue', 'special'];
const AURA_PHASES = ['idle', 'active', 'surge', 'alert'];

const EXTRA_LOGOS = [
  'agent-deepseek.png',
  'agent-qwen-code-onDark.png',
  'agent-aider-onDark.png',
  'agent-opencode-onDark.png',
  'agent-cline-onDark.png',
  'agent-goose-onDark.png',
  'agent-kiro.png',
  'plugin-gmail.png',
  'plugin-stripe-onDark.png',
];

async function copyEnsure(src, dest) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(src, dest);
}

async function main() {
  let count = 0;

  // Sync all 7 Anime Legends heroes across 6 expressive states + back/front auras
  for (const hero of HEROES) {
    for (const state of STATES) {
      await copyEnsure(
        path.join(ANIME_SRC, 'sprites', `${hero}-${state}.png`),
        path.join(ANIME_DEST, 'sprites', `${hero}-${state}.png`),
      );
      count += 1;
    }
    for (const phase of AURA_PHASES) {
      for (const layer of ['back', 'front']) {
        await copyEnsure(
          path.join(ANIME_SRC, 'auras', `${hero}-${phase}-${layer}.png`),
          path.join(ANIME_DEST, 'auras', `${hero}-${phase}-${layer}.png`),
        );
        count += 1;
      }
    }
  }

  // Atmospheric monochrome-ready backdrop
  await copyEnsure(
    path.join(REPO_ROOT, 'template-packs', 'wallpapers', 'tokyo-rain', 'wallpaper.jpg'),
    path.join(VIDEO_ROOT, 'public', 'brand', 'wallpapers', 'tokyo-rain.jpg'),
  );

  // Additional real verified agent & integration logos
  for (const file of EXTRA_LOGOS) {
    await copyEnsure(
      path.join(REPO_ROOT, 'public', 'assets', 'logos', file),
      path.join(VIDEO_ROOT, 'public', 'brand', 'logos', file),
    );
  }

  console.log(
    `Synced teaser assets cleanly: ${count} anime-legends strips/auras + tokyo-rain.jpg + ${EXTRA_LOGOS.length} extra logos.`,
  );
}

main().catch((err) => {
  console.error('sync-teaser-assets failed:', err);
  process.exit(1);
});
