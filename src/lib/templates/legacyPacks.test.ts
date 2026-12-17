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

describe('legacyPacks (S9 + v3 rebuild)', () => {
  it('identifies retired v1 and v2 layout packs and maps each to its v3 live-workspace replacement', () => {
    expect(isLegacyV1LayoutId('atelier-editorial')).toBe(true);
    expect(isLegacyV1LayoutId('obsidian-grid')).toBe(true);
    expect(isLegacyV1LayoutId('prism-liquid')).toBe(true);
    expect(isLegacyV1LayoutId('focus-studio')).toBe(true);
    expect(isLegacyV1LayoutId('agent-kanban')).toBe(true);
    expect(isLegacyV1LayoutId('code-cockpit')).toBe(true);
    expect(isLegacyV1LayoutId('swarm-deck')).toBe(true);
    expect(isLegacyV1LayoutId('mission')).toBe(true);
    expect(isLegacyV1LayoutId('review')).toBe(true);
    expect(isLegacyV1LayoutId('board')).toBe(false);
    expect(isLegacyV1LayoutId('zen')).toBe(false);
    expect(isLegacyV1LayoutId('workbench')).toBe(false);

    expect(getLegacyV1LayoutInfo('atelier-editorial')?.replacementId).toBe('zen');
    expect(getLegacyV1LayoutInfo('obsidian-grid')?.replacementId).toBe('workbench');
    expect(getLegacyV1LayoutInfo('prism-liquid')?.replacementId).toBe('board');
    expect(getLegacyV1LayoutInfo('code-cockpit')?.replacementId).toBe('workbench');
    expect(getLegacyV1LayoutInfo('swarm-deck')?.replacementId).toBe('board');
    expect(getLegacyV1LayoutInfo('mission')?.replacementId).toBe('board');
    expect(getLegacyV1LayoutInfo('review')?.replacementId).toBe('workbench');
    expect(getLegacyV1LayoutInfo('agent-kanban')?.replacementId).toBe('board');
    expect(getLegacyV1LayoutInfo('default')).toBeNull();
  });

  it('filters only retired v1/v2 packs from an installed layouts list', () => {
    const installed = [
      makeInstalled('atelier-editorial', 'Editorial Atelier'),
      makeInstalled('board', 'Agent Board'),
      makeInstalled('code-cockpit', 'Code Cockpit'),
      makeInstalled('workbench', 'Code Workbench'),
    ];
    const legacy = filterLegacyV1InstalledLayouts(installed);
    expect(legacy.map((p) => p.id)).toEqual(['atelier-editorial', 'code-cockpit']);
  });
});
