import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BrandLogo } from './BrandLogo';
import {
  BrandLogo as EngineBrandLogo,
  TEAMMATE_ENGINE_IDS,
  resolveBrandLogoVariant,
} from '../views/agents/engineMetadata';
import { CHAT_PROVIDER_IDS } from '../views/chat/types';
import { ALL_SUPPORTED_PROVIDERS, PROVIDER_ICONS } from '../../lib/quota/types';

async function loadFsHelpers() {
  const fsMod = (await import(/* @vite-ignore */ ['node', 'fs'].join(':'))) as {
    existsSync: (filePath: string) => boolean;
  };
  const pathMod = (await import(/* @vite-ignore */ ['node', 'path'].join(':'))) as {
    resolve: (...segments: string[]) => string;
    join: (...segments: string[]) => string;
  };
  return { fs: fsMod, path: pathMod };
}

async function assertVariantFilesExist(id: string) {
  const { fs, path } = await loadFsHelpers();
  const logosDir = path.resolve('public', 'assets', 'logos');
  const variant = resolveBrandLogoVariant(id);
  expect(variant, `Provider "${id}" must have a real brand logo variant`).not.toBeNull();
  if (!variant) return;
  if ('file' in variant) {
    const filePath = path.join(logosDir, `${variant.file}.png`);
    expect(fs.existsSync(filePath), `Missing logo file for "${id}": ${filePath}`).toBe(true);
  } else {
    const darkPath = path.join(logosDir, `${variant.onDark}.png`);
    const lightPath = path.join(logosDir, `${variant.onLight}.png`);
    expect(fs.existsSync(darkPath), `Missing dark logo file for "${id}": ${darkPath}`).toBe(true);
    expect(fs.existsSync(lightPath), `Missing light logo file for "${id}": ${lightPath}`).toBe(true);
  }
}

describe('BrandLogo provider icon parity', () => {
  it('resolves existing real brand logo files for all 23 chat providers', async () => {
    for (const id of CHAT_PROVIDER_IDS) {
      await assertVariantFilesExist(id);
    }
  });

  it('resolves existing real brand logo files for all 29 teammate engines', async () => {
    for (const id of TEAMMATE_ENGINE_IDS) {
      await assertVariantFilesExist(id);
    }
  });

  it('resolves existing real brand logo files for all quota and Argos gateway providers', async () => {
    const { fs, path } = await loadFsHelpers();
    const extra = [...ALL_SUPPORTED_PROVIDERS, 'gemini', 'vercel', 'cloudflare', 'agy', 'qodercli'];
    for (const id of extra) {
      await assertVariantFilesExist(id);
    }

    for (const [id, iconPath] of Object.entries(PROVIDER_ICONS)) {
      const diskPath = path.resolve('public', iconPath.replace(/^\/+/, ''));
      expect(fs.existsSync(diskPath), `Missing PROVIDER_ICONS file for "${id}": ${diskPath}`).toBe(
        true
      );
    }
  });

  it('renders img tags (never terminal fallback) in both ui/BrandLogo and engineMetadata/BrandLogo', () => {
    const sample = [
      'kiro',
      'cline',
      'goose',
      'qwen-code',
      'hermes',
      'aug',
      'devin',
      'omp',
      'kilo',
      'mimo-code',
      'codebuddy',
      'pi',
      'qoder',
      'muse',
      'vercel',
      'cloudflare',
    ];
    for (const id of sample) {
      const uiRender = render(<BrandLogo engine={id} size={18} />);
      expect(uiRender.container.querySelector('img'), `ui/BrandLogo fell back for ${id}`).not.toBeNull();
      expect(uiRender.container.querySelector('.brand-logo--fallback')).toBeNull();
      uiRender.unmount();

      const engineRender = render(<EngineBrandLogo engine={id} size={18} />);
      expect(
        engineRender.container.querySelector('img'),
        `engineMetadata/BrandLogo fell back for ${id}`
      ).not.toBeNull();
      expect(engineRender.container.querySelector('.brand-logo--fallback')).toBeNull();
      engineRender.unmount();
    }
  });
});
