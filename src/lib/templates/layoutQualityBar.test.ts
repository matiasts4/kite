import { describe, expect, it } from 'vitest';

interface DirentLike {
  name: string;
  isDirectory(): boolean;
}

interface LayoutQualityChecksModule {
  assertDistinctLayoutCatalog: (manifests: unknown[]) => {
    entries: unknown[];
    pairs: unknown[];
  };
  assertPreviewCoverage: (input: {
    templates?: unknown[];
    mods?: unknown[];
    packagedPreviews?: {
      layouts?: Record<string, { previewImages?: Record<string, string>; previewImageSha256?: string }>;
      mods?: Record<string, { previewImages?: Record<string, string>; previewImageSha256?: string }>;
    };
    builtinLayoutIds?: string[];
    builtinModIds?: string[];
    strictPreviews?: boolean;
  }) => void;
  computeLayoutStructuralSignature: (manifest: unknown) => Record<string, string>;
  computeStructuralDistance: (
    sigA: Record<string, string>,
    sigB: Record<string, string>
  ) => { distance: number; differingAxes: string[] };
}

interface LayoutManifestLike {
  id: string;
  name?: string;
  themeDefaults?: Record<string, unknown>;
  options?: Array<{
    id: string;
    choices?: Array<{ value: string; label: string; patch?: Record<string, unknown> }>;
  }>;
  layout?: Record<string, unknown>;
}

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const urlSpecifier = ['node', 'url'].join(':');
const checksSpecifier = ['..', '..', '..', 'scripts', 'templates', 'layout-quality-checks.mjs'].join('/');

const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  readdirSync: (dirPath: string, options: { withFileTypes: true }) => DirentLike[];
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  dirname: (p: string) => string;
  resolve: (...segments: string[]) => string;
  join: (...segments: string[]) => string;
};
const { fileURLToPath } = (await import(/* @vite-ignore */ urlSpecifier)) as {
  fileURLToPath: (url: string) => string;
};
const {
  assertDistinctLayoutCatalog,
  assertPreviewCoverage,
  computeLayoutStructuralSignature,
  computeStructuralDistance,
} = (await import(/* @vite-ignore */ checksSpecifier)) as LayoutQualityChecksModule;

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '..', '..', '..');
const PACKS_DIR = path.join(REPO_ROOT, 'template-packs', 'packs');

function loadAllLayoutManifests(): LayoutManifestLike[] {
  const dirs = fs
    .readdirSync(PACKS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  return dirs.map((dir) => {
    const raw = fs.readFileSync(path.join(PACKS_DIR, dir, 'template.json'), 'utf8');
    return JSON.parse(raw) as LayoutManifestLike;
  });
}

describe('Layout & Mods Quality Bar', () => {
  it('passes assertDistinctLayoutCatalog for all 9 shipped layouts and enforces >= 3 axis distance between code-cockpit and ide-workbench', () => {
    const manifests = loadAllLayoutManifests();
    expect(manifests).toHaveLength(9);

    const { entries, pairs } = assertDistinctLayoutCatalog(manifests);
    expect(entries.length).toBe(10); // 9 packs + default
    expect(pairs.length).toBeGreaterThan(0);

    const byId = new Map(manifests.map((m) => [m.id, m]));
    const cockpitSig = computeLayoutStructuralSignature(byId.get('code-cockpit'));
    const ideSig = computeLayoutStructuralSignature(byId.get('ide-workbench'));
    const swarmSig = computeLayoutStructuralSignature(byId.get('swarm-deck'));

    const cockpitVsIde = computeStructuralDistance(cockpitSig, ideSig);
    expect(cockpitVsIde.distance).toBeGreaterThanOrEqual(3);
    expect(cockpitVsIde.differingAxes).toEqual(
      expect.arrayContaining(['sidebarMode', 'sideDockMode', 'bottomDrawerVisibility'])
    );

    const cockpitVsSwarm = computeStructuralDistance(cockpitSig, swarmSig);
    expect(cockpitVsSwarm.distance).toBeGreaterThanOrEqual(2);
    expect(cockpitVsSwarm.differingAxes).toEqual(
      expect.arrayContaining(['sidebarMode', 'bottomDrawerVisibility'])
    );
  });

  it('rejects a synthetic cosmetic-only theme/color clone in assertDistinctLayoutCatalog', () => {
    const manifests = loadAllLayoutManifests();
    const agentKanban = manifests.find((m) => m.id === 'agent-kanban');
    expect(agentKanban).toBeDefined();

    const cosmeticClone = {
      ...agentKanban,
      id: 'agent-kanban-purple',
      name: 'Agent Board Purple',
      themeDefaults: {
        ...agentKanban?.themeDefaults,
        accent: '#a855f7',
      },
    };

    expect(() => assertDistinctLayoutCatalog([...manifests, cosmeticClone])).toThrow(
      /agent-kanban <-> agent-kanban-purple/
    );

    const singleAxisClone = {
      id: 'default-focused-clone',
      layout: {
        stagePreset: 'default',
        stageArrangement: 'single',
        sidebarMode: 'workspace-tree',
        sidebarPosition: 'left',
        dockPosition: 'right',
        dockVisibility: 'visible',
        sideDockSplit: false,
        bottomDrawer: { visibility: 'closed' },
        readingMeasure: 'focused',
      },
    };

    expect(() => assertDistinctLayoutCatalog([singleAxisClone])).toThrow(
      /default <-> default-focused-clone/
    );
  });

  it('normalizes themeDefaults across all 9 shipped packs and removes agent-kanban readingMeasure proxy patch', () => {
    const manifests = loadAllLayoutManifests();
    const legacyKeys = ['translucent', 'opacity', 'blur', 'contrast'];
    const canonicalKeys = ['surfaceTranslucent', 'surfaceOpacity', 'surfaceBlur', 'surfaceContrast'];

    for (const manifest of manifests) {
      expect(manifest.themeDefaults).toBeDefined();
      for (const legacy of legacyKeys) {
        expect(manifest.themeDefaults).not.toHaveProperty(legacy);
      }
      for (const canonical of canonicalKeys) {
        expect(manifest.themeDefaults).toHaveProperty(canonical);
      }
    }

    const agentKanban = manifests.find((m) => m.id === 'agent-kanban');
    const columnsOption = agentKanban?.options?.find((opt) => opt.id === 'columns');
    expect(columnsOption).toBeDefined();
    for (const choice of columnsOption?.choices ?? []) {
      expect(choice.patch).toEqual({});
    }
  });

  it('requires all 5 built-in mods including project-roadmap in assertPreviewCoverage', () => {
    const validSha = 'a'.repeat(64);
    const basePreviews = {
      layouts: {
        default: { previewImages: { default: 'previews/layouts/default.webp' }, previewImageSha256: validSha },
      },
      mods: {
        show: { previewImages: { default: 'previews/mods/show.webp' }, previewImageSha256: validSha },
        'odd-tracker': { previewImages: { default: 'previews/mods/odd-tracker.webp' }, previewImageSha256: validSha },
        quotas: { previewImages: { default: 'previews/mods/quotas.webp' }, previewImageSha256: validSha },
        skills: { previewImages: { default: 'previews/mods/skills.webp' }, previewImageSha256: validSha },
      },
    };

    expect(() =>
      assertPreviewCoverage({ templates: [], mods: [], packagedPreviews: basePreviews })
    ).toThrow(/mod 'project-roadmap' is missing/);

    expect(() =>
      assertPreviewCoverage({
        templates: [],
        mods: [],
        packagedPreviews: {
          ...basePreviews,
          mods: {
            ...basePreviews.mods,
            'project-roadmap': {
              previewImages: { default: 'previews/mods/project-roadmap.webp' },
              previewImageSha256: validSha,
            },
          },
        },
      })
    ).not.toThrow();
  });
});
