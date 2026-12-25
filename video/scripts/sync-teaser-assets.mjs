import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(VIDEO_ROOT, '..');

const PIXEL_PACKS_DEST = path.join(VIDEO_ROOT, 'public', 'brand', 'pixel-packs');
const PIXELFX_DEST = path.join(VIDEO_ROOT, 'public', 'brand', 'pixelfx');

const MARKETPLACE_PACK_MAP = [
  { srcDir: 'anime-legends', destId: 'anime' },
  { srcDir: 'bots', destId: 'bots' },
  { srcDir: 'spirits', destId: 'spirits' },
  { srcDir: 'kittens', destId: 'kittens' },
  { srcDir: 'owls', destId: 'owls' },
];
const HEROES = ['coordinator', 'alpha', 'tracker', 'hunter', 'sentinel', 'arctic', 'watcher'];
const STATES = ['working', 'waiting', 'needs_you', 'done', 'issue', 'special'];
const AURA_PHASES = ['idle', 'active', 'surge', 'alert'];

const STANDALONE_PIXELFX = [
  'argos-listening',
  'argos-speaking',
  'argos-thinking',
  'pack-working',
  'pack-alert',
  'pack-complete',
  'pack-glitch',
  'pack-warp',
  'pack-idle',
];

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
  let packSprites = 0;
  let marketplaceFiles = 0;
  let pixelfxFiles = 0;

  // 1. Built-in `The Pack` canines (7 archetypes x 6 states + 12f special)
  const builtinCharsSrc = path.join(REPO_ROOT, 'public', 'assets', 'pixelfx', 'chars');
  for (const hero of HEROES) {
    for (const state of STATES) {
      await copyEnsure(
        path.join(builtinCharsSrc, `${hero}-${state}.png`),
        path.join(PIXEL_PACKS_DEST, 'pack', 'sprites', `${hero}-${state}.png`),
      );
      packSprites += 1;
    }
  }

  // 2. Standalone dual-layer PixelFX energy effects (back + front strips)
  const builtinFxSrc = path.join(REPO_ROOT, 'public', 'assets', 'pixelfx');
  for (const fxId of STANDALONE_PIXELFX) {
    for (const layer of ['back', 'front']) {
      await copyEnsure(
        path.join(builtinFxSrc, `${fxId}-${layer}.png`),
        path.join(PIXELFX_DEST, `${fxId}-${layer}.png`),
      );
      pixelfxFiles += 1;
    }
  }

  // 3. Marketplace Pixel Packs (`anime`, `bots`, `spirits`, `kittens`, `owls`) with powers & phase auras
  for (const { srcDir, destId } of MARKETPLACE_PACK_MAP) {
    const packSrc = path.join(REPO_ROOT, 'template-packs', 'characters', srcDir);
    const packDest = path.join(PIXEL_PACKS_DEST, destId);
    for (const hero of HEROES) {
      for (const state of STATES) {
        await copyEnsure(
          path.join(packSrc, 'sprites', `${hero}-${state}.png`),
          path.join(packDest, 'sprites', `${hero}-${state}.png`),
        );
        marketplaceFiles += 1;
      }
      for (const phase of AURA_PHASES) {
        for (const layer of ['back', 'front']) {
          await copyEnsure(
            path.join(packSrc, 'auras', `${hero}-${phase}-${layer}.png`),
            path.join(packDest, 'auras', `${hero}-${phase}-${layer}.png`),
          );
          marketplaceFiles += 1;
        }
      }
    }
  }

  // 4. Atmospheric backdrops
  await copyEnsure(
    path.join(REPO_ROOT, 'template-packs', 'wallpapers', 'tokyo-rain', 'wallpaper.jpg'),
    path.join(VIDEO_ROOT, 'public', 'brand', 'wallpapers', 'tokyo-rain.jpg'),
  );
  await copyEnsure(
    path.join(REPO_ROOT, 'template-packs', 'wallpapers', 'alpine-dusk', 'wallpaper.jpg'),
    path.join(VIDEO_ROOT, 'public', 'brand', 'mobile-backdrop.jpg'),
  );

  // 5. Additional real verified agent & integration logos
  for (const file of EXTRA_LOGOS) {
    await copyEnsure(
      path.join(REPO_ROOT, 'public', 'assets', 'logos', file),
      path.join(VIDEO_ROOT, 'public', 'brand', 'logos', file),
    );
  }

  console.log(
    `Synced teaser assets cleanly: ${packSprites} built-in Pack sprites + ${pixelfxFiles} PixelFX strips + ${marketplaceFiles} Marketplace pixel strips/auras (anime/bots/spirits/kittens/owls) + backdrops + ${EXTRA_LOGOS.length} logos.`,
  );
}

main().catch((err) => {
  console.error('sync-teaser-assets failed:', err);
  process.exit(1);
});
