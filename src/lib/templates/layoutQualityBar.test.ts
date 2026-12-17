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
  it('passes assertDistinctLayoutCatalog for all 5 flagship live-workspace layouts and verifies zero workspace-hiding stages', () => {
    const manifests = loadAllLayoutManifests();
    expect(manifests).toHaveLength(5);

    const { entries, pairs } = assertDistinctLayoutCatalog(manifests);
    expect(entries.length).toBe(6); // 5 flagship packs + default
    expect(pairs.length).toBeGreaterThan(0);

    const expectedIds = ['board', 'plans', 'threads', 'workbench', 'zen'];
    expect(manifests.map((m) => m.id).sort()).toEqual(expectedIds);

    for (const manifest of manifests) {
      // Every rebuilt layout keeps the live workspace mounted (`stagePreset: 'default'`)
      expect(manifest.layout?.stagePreset).toBe('default');
      expect(manifest.layout?.shellComposition).toBeDefined();
    }

    const byId = new Map(manifests.map((m) => [m.id, m]));
    const boardSig = computeLayoutStructuralSignature(byId.get('board'));
    const plansSig = computeLayoutStructuralSignature(byId.get('plans'));
    const threadsSig = computeLayoutStructuralSignature(byId.get('threads'));
    const workbenchSig = computeLayoutStructuralSignature(byId.get('workbench'));
    const zenSig = computeLayoutStructuralSignature(byId.get('zen'));

    expect(computeStructuralDistance(boardSig, plansSig).distance).toBeGreaterThanOrEqual(2);
    expect(computeStructuralDistance(boardSig, workbenchSig).distance).toBeGreaterThanOrEqual(2);
    expect(computeStructuralDistance(threadsSig, zenSig).distance).toBeGreaterThanOrEqual(2);
    expect(computeStructuralDistance(workbenchSig, plansSig).distance).toBeGreaterThanOrEqual(2);
  });

  it('rejects a synthetic cosmetic-only theme/color clone in assertDistinctLayoutCatalog', () => {
    const manifests = loadAllLayoutManifests();
    const board = manifests.find((m) => m.id === 'board');
    expect(board).toBeDefined();

    const cosmeticClone = {
      ...board,
      id: 'board-purple',
      name: 'Agent Board Purple',
      themeDefaults: {
        ...board?.themeDefaults,
        accent: '#a855f7',
      },
    };

    expect(() => assertDistinctLayoutCatalog([...manifests, cosmeticClone])).toThrow(
      /board <-> board-purple/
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

  it('normalizes themeDefaults across all 5 shipped flagship packs', () => {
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
