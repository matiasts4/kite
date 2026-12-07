import { describe, expect, it } from 'vitest';
import type { InstalledTemplateDto } from '../ipc/templateCatalog';
import {
  filterLegacyV1InstalledLayouts,
  getLegacyV1LayoutInfo,
  isLegacyV1LayoutId,
} from './legacyPacks';

function makeInstalled(id: string, name: string): InstalledTemplateDto {
  return {
    id,
    name,
    version: '1.0.0',
    description: 'Legacy test pack',
    tags: [],
    diskSizeBytes: 1600,
    installedAt: 1700000000,
    previewWireframe: {},
    swatches: [],
  };
}

describe('legacyPacks (S9)', () => {
  it('identifies retired v1 cosmetic layout packs and maps each to its v2 structural replacement', () => {
    expect(isLegacyV1LayoutId('atelier-editorial')).toBe(true);
    expect(isLegacyV1LayoutId('obsidian-grid')).toBe(true);
    expect(isLegacyV1LayoutId('prism-liquid')).toBe(true);
    expect(isLegacyV1LayoutId('focus-studio')).toBe(false);
    expect(isLegacyV1LayoutId('agent-kanban')).toBe(false);

    expect(getLegacyV1LayoutInfo('atelier-editorial')?.replacementId).toBe('focus-studio');
    expect(getLegacyV1LayoutInfo('obsidian-grid')?.replacementId).toBe('ide-workbench');
    expect(getLegacyV1LayoutInfo('prism-liquid')?.replacementId).toBe('agent-kanban');
    expect(getLegacyV1LayoutInfo('default')).toBeNull();
  });

  it('filters only retired v1 packs from an installed layouts list', () => {
    const installed = [
      makeInstalled('atelier-editorial', 'Editorial Atelier'),
      makeInstalled('focus-studio', 'Focus Studio'),
      makeInstalled('obsidian-grid', 'Obsidian Grid'),
      makeInstalled('agent-kanban', 'Agent Board'),
    ];
    const legacy = filterLegacyV1InstalledLayouts(installed);
    expect(legacy.map((p) => p.id)).toEqual(['atelier-editorial', 'obsidian-grid']);
  });
});
