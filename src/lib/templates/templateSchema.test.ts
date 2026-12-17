import { describe, it, expect } from 'vitest';
import {
  DEFAULT_KITE_TEMPLATE,
  KNOWN_DOCK_PANEL_IDS,
  KITE_TEMPLATE_JSON_SCHEMA,
  MAX_TEMPLATE_MANIFEST_BYTES,
  collectSurfaceTreeTargets,
  sanitizeTemplateManifest,
  validateTemplateManifest,
  type KiteTemplateManifest,
  type LayoutSurfaceTreeNode,
} from './templateSchema';
import { buildGalleryQuickPreviewItems } from '../../components/views/settings/buildGalleryQuickPreviewItems';

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  resolve: (...segments: string[]) => string;
  join: (...segments: string[]) => string;
};

function makeValidCustomManifest(
  overrides: Partial<KiteTemplateManifest> = {}
): KiteTemplateManifest {
  return {
    schemaVersion: 1,
    id: 'editorial-slate',
    name: 'Editorial Slate',
    version: '1.2.0',
    description: 'High-clarity editorial layout with hairline frames and thin icon rhythm.',
    author: 'Kite Design Team',
    minKiteVersion: '0.1.0',
    preview: {
      wireframe: 'editorial-canvas',
      swatches: ['#111318', '#1a1d24', '#60a5fa', '#e5e7eb'],
      previewImageUrl: 'https://assets.kitecode.dev/templates/editorial-slate.png',
    },
    shapes: {
      profile: 'soft',
      borderStyle: 'crisp',
      radiusOverrides: {
        md: 10,
        lg: 14,
      },
    },
    density: 'spacious',
    surfaceStyle: 'editorial-minimal',
    tabStyle: 'underline',
    iconProfile: 'thin-editorial',
    layout: {
      sidebarPosition: 'left',
      dockPosition: 'right',
      defaultDockPanels: ['dashboard', 'files'],
    },
    themeDefaults: {
      appearanceMode: 'dark',
      darkThemeId: 'kite-dark',
      surfaceTranslucent: false,
      surfaceOpacity: 85,
      surfaceBlur: 12,
      surfaceContrast: 55,
      accent: '#60a5fa',
    },
    ...overrides,
  };
}

describe('templateSchema (S1)', () => {
  it('validates DEFAULT_KITE_TEMPLATE as exact baseline matching current Kite defaults', () => {
    const result = validateTemplateManifest(DEFAULT_KITE_TEMPLATE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.manifest.id).toBe('default');
    expect(result.manifest.schemaVersion).toBe(1);
    expect(result.manifest.shapes.profile).toBe('default');
    expect(result.manifest.shapes.borderStyle).toBe('hairline');
    expect(result.manifest.shapes.radiusOverrides).toBeUndefined();
    expect(result.manifest.density).toBe('balanced');
    expect(result.manifest.surfaceStyle).toBe('islands');
    expect(result.manifest.tabStyle).toBe('pills');
    expect(result.manifest.iconProfile).toBe('lucide-default');
    expect(result.manifest.layout).toEqual({
      sidebarPosition: 'left',
      dockPosition: 'right',
      defaultDockPanels: ['agents'],
    });
    expect(result.manifest.preview.previewImageUrl).toBe(
      'https://templates.kitecode.dev/v1/previews/layouts/default.webp'
    );
    expect(result.manifest.preview.previewImages).toEqual({
      default: 'https://templates.kitecode.dev/v1/previews/layouts/default.webp',
      code: 'https://templates.kitecode.dev/v1/previews/layouts/default--code.webp',
    });
  });

  it('accepts a well-formed declarative custom template manifest', () => {
    const manifest = makeValidCustomManifest();
    const result = validateTemplateManifest(manifest);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.manifest.id).toBe('editorial-slate');
    expect(result.manifest.shapes.radiusOverrides?.md).toBe(10);
    expect(result.manifest.themeDefaults?.accent).toBe('#60a5fa');
  });

  it('rejects manifests exceeding MAX_TEMPLATE_MANIFEST_BYTES (128 KiB)', () => {
    const manifest = makeValidCustomManifest();
    const overLimit = validateTemplateManifest(manifest, MAX_TEMPLATE_MANIFEST_BYTES + 1);
    expect(overLimit.ok).toBe(false);
    if (!overLimit.ok) {
      expect(overLimit.errors.some((e) => /128\s*KiB|size|bytes/i.test(e))).toBe(true);
    }

    // Also rejects oversized JSON payload when rawByteLength is omitted
    const giantSwatches = Array.from({ length: 20_000 }, () => '#112233');
    const hugeObj = {
      ...manifest,
      preview: {
        ...manifest.preview,
        swatches: giantSwatches,
      },
    };
    const hugeResult = validateTemplateManifest(hugeObj);
    expect(hugeResult.ok).toBe(false);
  });

  it('rejects unknown top-level and nested keys to block injection vectors', () => {
    const withUnknownTop = {
      ...makeValidCustomManifest(),
      customCss: 'body { display: none; }',
    };
    const topResult = validateTemplateManifest(withUnknownTop);
    expect(topResult.ok).toBe(false);
    if (!topResult.ok) {
      expect(topResult.errors.some((e) => /customCss|unknown/i.test(e))).toBe(true);
    }

    const withUnknownNested = {
      ...makeValidCustomManifest(),
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        defaultDockPanels: ['dashboard'],
        renderHook: 'eval("alert(1)")',
      },
    };
    const nestedResult = validateTemplateManifest(withUnknownNested);
    expect(nestedResult.ok).toBe(false);
  });

  it('rejects executable/code fields and prototype pollution keys', () => {
    const parsedWithProto = JSON.parse(
      JSON.stringify(makeValidCustomManifest()).replace(
        '"id":"editorial-slate"',
        '"id":"editorial-slate","__proto__":{"polluted":true}'
      )
    );
    const protoResult = validateTemplateManifest(parsedWithProto);
    expect(protoResult.ok).toBe(false);

    const withScriptField = {
      ...makeValidCustomManifest(),
      script: 'window.location="https://evil.example"',
    };
    expect(validateTemplateManifest(withScriptField).ok).toBe(false);
  });

  it('rejects CSS injection patterns (url(), @import, expression(), semicolons, braces)', () => {
    const payloads = [
      'Slate; background: url(https://evil.example)',
      'Slate { color: red }',
      '@import url("evil.css")',
      'expression(alert(1))',
      'url(javascript:alert(1))',
    ];

    for (const payload of payloads) {
      const badName = makeValidCustomManifest({ name: payload });
      const resName = validateTemplateManifest(badName);
      expect(resName.ok).toBe(false);

      const badAccent = makeValidCustomManifest({
        themeDefaults: { accent: payload },
      });
      const resAccent = validateTemplateManifest(badAccent);
      expect(resAccent.ok).toBe(false);
    }
  });

  it('rejects unsafe URIs (javascript:, data:text/html, vbscript:, http://) in preview URLs', () => {
    const unsafeUrls = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'vbscript:msgbox(1)',
      'http://insecure.example/preview.png',
      'file:///etc/passwd',
    ];

    for (const url of unsafeUrls) {
      const candidate = makeValidCustomManifest({
        preview: {
          wireframe: 'split-islands',
          swatches: ['#090a0c'],
          previewImageUrl: url,
        },
      });
      const res = validateTemplateManifest(candidate);
      expect(res.ok).toBe(false);
    }
  });

  it('rejects path traversal (.., backslashes, encoded traversal) in id and asset paths', () => {
    const badIds = ['../escape', 'foo\\bar', 'foo/bar', '..'];
    for (const badId of badIds) {
      const res = validateTemplateManifest(makeValidCustomManifest({ id: badId }));
      expect(res.ok).toBe(false);
    }

    const badAssetPaths = [
      '../../secrets.json',
      'assets\\icon.svg',
      '/abs/path/preview.png',
      'assets/%2e%2e/preview.png',
    ];
    for (const assetPath of badAssetPaths) {
      const res = validateTemplateManifest(
        makeValidCustomManifest({
          preview: {
            wireframe: 'split-islands',
            swatches: ['#090a0c'],
            previewAssetPath: assetPath,
          },
        })
      );
      expect(res.ok).toBe(false);
    }
  });

  it('rejects unknown panel IDs in defaultDockPanels and out-of-range numeric radii', () => {
    const unknownPanel = makeValidCustomManifest({
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        defaultDockPanels: ['dashboard', 'arbitrary-remote-iframe'],
      },
    });
    expect(validateTemplateManifest(unknownPanel).ok).toBe(false);

    const outOfRangeRadius = makeValidCustomManifest({
      shapes: {
        profile: 'soft',
        borderStyle: 'hairline',
        radiusOverrides: {
          md: 999,
          lg: -4,
        },
      },
    });
    expect(validateTemplateManifest(outOfRangeRadius).ok).toBe(false);
  });

  it('sanitizeTemplateManifest clamps out-of-range radii/surface values and strips unsafe strings', () => {
    const raw = {
      schemaVersion: 1,
      id: 'clamped-pack',
      name: 'Clamped Pack',
      version: '1.0.0',
      description: 'Safe pack with out-of-range numeric hints.',
      author: 'Kite',
      minKiteVersion: '0.1.0',
      preview: {
        wireframe: 'compact-grid',
        swatches: ['#090a0c', 'javascript:evil'],
        previewImageUrl: 'http://insecure.example/x.png',
      },
      shapes: {
        profile: 'sharp',
        borderStyle: 'crisp',
        radiusOverrides: {
          xs: -5,
          md: 42,
        },
      },
      density: 'compact',
      surfaceStyle: 'flush-ide',
      tabStyle: 'segmented',
      iconProfile: 'bold-geometric',
      layout: {
        sidebarPosition: 'right',
        dockPosition: 'bottom',
        defaultDockPanels: ['dashboard', 'unknown-panel'],
      },
      themeDefaults: {
        surfaceOpacity: 200,
        surfaceBlur: -10,
        accent: 'url(evil)',
      },
    };

    const sanitized = sanitizeTemplateManifest(raw);
    expect(sanitized.id).toBe('clamped-pack');
    expect(sanitized.shapes.radiusOverrides?.xs).toBe(0);
    expect(sanitized.shapes.radiusOverrides?.md).toBe(16);
    expect(sanitized.preview.swatches).toEqual(['#090a0c']);
    expect(sanitized.preview.previewImageUrl).toBeUndefined();
    expect(sanitized.layout.defaultDockPanels).toEqual(['dashboard']);
    expect(sanitized.themeDefaults?.surfaceOpacity).toBe(95);
    expect(sanitized.themeDefaults?.surfaceBlur).toBe(0);
    expect(sanitized.themeDefaults?.accent).toBeNull();
  });

  it('sanitizeTemplateManifest preserves safe relative previews/* refs, previewImages, previewImageSha256, and legacy themeDefaults keys', () => {
    const validSha = 'C'.repeat(64);
    const sanitized = sanitizeTemplateManifest({
      ...makeValidCustomManifest(),
      preview: {
        wireframe: 'split-islands',
        swatches: ['#090a0c'],
        previewImageUrl: 'previews/layouts/editorial-slate.webp',
        previewImages: {
          default: 'previews/layouts/editorial-slate.webp',
          composer: 'https://templates.kitecode.dev/v1/previews/layouts/editorial-slate--composer.png',
          context: 'previews/layouts/editorial-slate--context.png',
          unknown: 'previews/layouts/ignored.webp',
          sidebar: '../escape.webp',
          code: 'previews\\backslash.webp',
          thread: 'previews/layouts/query.webp?v=1',
          'right-dock': 'assets/not-previews.webp',
          'status-bar': 'https://evil.example/untrusted.webp',
        },
        previewImageSha256: validSha,
      },
      themeDefaults: {
        translucent: true,
        opacity: 72,
        blur: 14,
        contrast: 65,
      },
    });

    expect(sanitized.preview.previewImageUrl).toBe('previews/layouts/editorial-slate.webp');
    expect(sanitized.preview.previewImages).toEqual({
      default: 'previews/layouts/editorial-slate.webp',
      composer: 'https://templates.kitecode.dev/v1/previews/layouts/editorial-slate--composer.png',
      context: 'previews/layouts/editorial-slate--context.png',
    });
    expect(sanitized.preview.previewImageSha256).toBe(validSha.toLowerCase());
    expect(sanitized.themeDefaults).toEqual({
      surfaceTranslucent: true,
      surfaceOpacity: 72,
      surfaceBlur: 14,
      surfaceContrast: 65,
    });
  });

  it('buildGalleryQuickPreviewItems resolves default layout in both layouts-installed and layouts-catalog', () => {
    const baseParams = {
      installedLayouts: [],
      manifestById: new Map(),
      isLayoutActiveForScope: (id: string) => id === DEFAULT_KITE_TEMPLATE.id,
      layoutCatalogById: new Map(),
      layoutCatalog: null,
      availableMods: [],
      installedModSizeById: new Map(),
      isModEnabled: () => false,
      modCatalogById: new Map(),
    };

    const installedItems = buildGalleryQuickPreviewItems({
      ...baseParams,
      quickPreview: { source: 'layouts-installed', orderedIds: ['default'], activeId: 'default' },
    });
    expect(installedItems).toHaveLength(1);
    expect(installedItems[0]?.id).toBe('default');
    expect(installedItems[0]?.kind).toBe('layout');

    const catalogItems = buildGalleryQuickPreviewItems({
      ...baseParams,
      quickPreview: { source: 'layouts-catalog', orderedIds: ['default'], activeId: 'default' },
    });
    expect(catalogItems).toHaveLength(1);
    expect(catalogItems[0]?.id).toBe('default');
    expect(catalogItems[0]?.kind).toBe('layout');
  });

  it('exports a deterministic KITE_TEMPLATE_JSON_SCHEMA v3-compatible contract', () => {
    expect(KITE_TEMPLATE_JSON_SCHEMA.$schema).toMatch(/json-schema\.org/);
    expect(KITE_TEMPLATE_JSON_SCHEMA.type).toBe('object');
    expect(KITE_TEMPLATE_JSON_SCHEMA.additionalProperties).toBe(false);
    expect(KITE_TEMPLATE_JSON_SCHEMA.required).toContain('schemaVersion');
    expect(KITE_TEMPLATE_JSON_SCHEMA.required).toContain('iconProfile');
    expect(KITE_TEMPLATE_JSON_SCHEMA.properties.schemaVersion.enum).toEqual([1, 2, 3]);
  });

  it('validates structural layout fields (stagePreset, visibility, statusBar, proportions, recommendedMods, regions)', () => {
    const structural = makeValidCustomManifest({
      layout: {
        sidebarPosition: 'left',
        sidebarVariant: 'compact-rail',
        dockPosition: 'right',
        stagePreset: 'command-center',
        sidebarVisibility: 'visible',
        dockVisibility: 'collapsed',
        statusBar: 'visible',
        proportions: {
          sidebarWidthPx: 204,
          dockRatioPct: 32,
          bottomDockHeightPx: 256,
        },
        recommendedMods: ['agent-pulse', 'focus-hud'],
        regions: {
          direction: 'row',
          regions: [
            { role: 'sidebar', weight: 16 },
            { role: 'main-stage', weight: 52 },
            { role: 'right-dock', weight: 32, panelIds: ['agents', 'quotas', 'diffs'] },
          ],
        },
        defaultDockPanels: ['agents', 'quotas', 'diffs'],
      },
    });
    const res = validateTemplateManifest(structural);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.manifest.layout.stagePreset).toBe('command-center');
    expect(res.manifest.layout.proportions).toEqual({
      sidebarWidthPx: 204,
      dockRatioPct: 32,
      bottomDockHeightPx: 256,
    });
    expect(res.manifest.layout.recommendedMods).toEqual(['agent-pulse', 'focus-hud']);
    expect(res.manifest.layout.regions?.regions).toHaveLength(3);
  });

  it('rejects out-of-bounds proportions, invalid recommendedMods, and invalid regions in validateTemplateManifest', () => {
    const badProps = makeValidCustomManifest({
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        defaultDockPanels: ['dashboard'],
        proportions: { sidebarWidthPx: 900, dockRatioPct: 10 },
      },
    });
    expect(validateTemplateManifest(badProps).ok).toBe(false);

    const badMods = makeValidCustomManifest({
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        defaultDockPanels: ['dashboard'],
        recommendedMods: ['default', '../bad'],
      },
    });
    expect(validateTemplateManifest(badMods).ok).toBe(false);

    const badRegions = makeValidCustomManifest({
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        defaultDockPanels: ['dashboard'],
        regions: {
          direction: 'row',
          regions: [{ role: 'sidebar', weight: 95, panelIds: ['not-a-panel'] }],
        },
      },
    });
    expect(validateTemplateManifest(badRegions).ok).toBe(false);
  });

  it('sanitizeTemplateManifest clamps proportions and filters invalid recommendedMods and regions', () => {
    const sanitized = sanitizeTemplateManifest({
      ...makeValidCustomManifest(),
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'bottom',
        stagePreset: 'plans-board',
        sidebarVisibility: 'collapsed',
        dockVisibility: 'hidden',
        statusBar: 'visible',
        proportions: {
          sidebarWidthPx: 50,
          dockRatioPct: 80,
          bottomDockHeightPx: 900,
        },
        recommendedMods: ['agent-pulse', 'default', 'bad;mod', 'focus-hud'],
        regions: {
          direction: 'col',
          regions: [
            { role: 'main-stage', weight: 5 },
            { role: 'bottom-drawer', weight: 99, panelIds: ['tasks', 'unknown'] },
          ],
        },
        defaultDockPanels: ['tasks'],
      },
    });
    expect(sanitized.layout.stagePreset).toBe('plans-board');
    expect(sanitized.layout.proportions).toEqual({
      sidebarWidthPx: 180,
      dockRatioPct: 52,
      bottomDockHeightPx: 420,
    });
    expect(sanitized.layout.recommendedMods).toEqual(['agent-pulse', 'focus-hud']);
    expect(sanitized.layout.regions).toEqual({
      direction: 'col',
      regions: [
        { role: 'main-stage', weight: 10 },
        { role: 'bottom-drawer', weight: 90, panelIds: ['tasks'] },
      ],
    });
  });

  it('includes terminal in KNOWN_DOCK_PANEL_IDS and normalizes legacy dashboard/subagents aliases to agents', () => {
    expect(KNOWN_DOCK_PANEL_IDS.has('terminal')).toBe(true);
    expect(KNOWN_DOCK_PANEL_IDS.has('dashboard')).toBe(true);
    expect(KNOWN_DOCK_PANEL_IDS.has('subagents')).toBe(true);

    const manifest = makeValidCustomManifest({
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'bottom',
        defaultDockPanels: ['dashboard', 'terminal', 'subagents', 'agents', 'files'],
        regions: {
          direction: 'col',
          regions: [
            { role: 'main-stage', weight: 70 },
            {
              role: 'bottom-drawer',
              weight: 30,
              panelIds: ['subagents', 'terminal', 'dashboard', 'diffs'],
            },
          ],
        },
      },
    });

    const result = validateTemplateManifest(manifest);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.manifest.layout.defaultDockPanels).toEqual(['agents', 'terminal', 'files']);
    expect(result.manifest.layout.regions?.regions[1]?.panelIds).toEqual([
      'agents',
      'terminal',
      'diffs',
    ]);
  });

  it('first-party template packs omit inert slots blocks, preserve live workspace stage, and zen avoids inaccurate floating-island composer claims', () => {
    const packsDir = path.resolve('template-packs', 'packs');
    const packIds = [
      'board',
      'plans',
      'threads',
      'workbench',
      'zen',
    ] as const;

    const activeModIds = new Set([
      'browser-annotator',
      'database-explorer',
      'decisions-inbox',
      'git-workbench',
      'interactive-docs',
      'kite-verse',
      'mcp-hub',
      'plan-blueprint-map',
      'services-hub',
      'usage-insights',
    ]);

    for (const id of packIds) {
      const raw = JSON.parse(
        fs.readFileSync(path.join(packsDir, id, 'template.json'), 'utf8')
      ) as Record<string, unknown>;
      const normalized = sanitizeTemplateManifest(raw);
      const validated = validateTemplateManifest(normalized);
      expect(
        validated.ok,
        `pack '${id}' failed validateTemplateManifest after normalization: ${validated.ok ? '' : validated.errors.join('; ')}`
      ).toBe(true);
      expect(raw.slots, `pack '${id}' should not include dead slots config`).toBeUndefined();
      const layout = raw.layout as Record<string, unknown> | undefined;
      const layoutRecs = Array.isArray(layout?.recommendedMods)
        ? (layout?.recommendedMods as string[])
        : [];
      const wireframeRecs = Array.isArray(
        (raw.preview as { wireframe?: { recommendedMods?: unknown } } | undefined)?.wireframe
          ?.recommendedMods
      )
        ? ((raw.preview as { wireframe: { recommendedMods: string[] } }).wireframe.recommendedMods)
        : [];
      expect(layoutRecs.length, `pack '${id}' must declare layout.recommendedMods`).toBeGreaterThan(0);
      expect(wireframeRecs, `pack '${id}' preview.wireframe.recommendedMods must match layout.recommendedMods`).toEqual(layoutRecs);
      for (const modId of layoutRecs) {
        expect(activeModIds.has(modId), `pack '${id}' recommends retired/unknown mod '${modId}'`).toBe(true);
      }
      expect(layout?.stagePreset, `pack '${id}' must preserve live workspace stage`).toBe('default');
      const comp = layout?.shellComposition as Record<string, unknown> | undefined;
      expect(comp, `pack '${id}' must declare shellComposition`).toBeDefined();
      expect(
        comp?.frameWorkspace,
        `pack '${id}' must keep live workspace flush (frameWorkspace: false)`
      ).toBe(false);
      if (id === 'zen') {
        expect(comp?.workspaceCompanion).toBe('zen-rail-left');
        expect(comp?.topBand).toBe('none');
        expect(comp?.bottomBand).toBe('none');
        expect(String(raw.description)).not.toMatch(/floating-island/i);
        expect(Array.isArray(raw.tags) ? raw.tags : []).not.toContain('floating-island');
      }
    }
  });

  it('validates Template Schema v2 layout extensions, mcp-app/sidecar panels, and bounded functional options', () => {
    expect(KNOWN_DOCK_PANEL_IDS.has('mcp-app')).toBe(true);
    expect(KNOWN_DOCK_PANEL_IDS.has('sidecar')).toBe(true);

    const v2Manifest = makeValidCustomManifest({
      schemaVersion: 2,
      tags: ['cockpit', 'code'],
      spacing: {
        panelGapPx: 8,
        controlHeightSmPx: 26,
        controlHeightMdPx: 32,
        controlHeightLgPx: 38,
      },
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        sidebarMode: 'workspace-tree',
        stageArrangement: 'split-pair',
        readingMeasure: 'focused',
        sideDockSplit: true,
        bottomDrawer: {
          visibility: 'open',
          heightPx: 220,
          defaultPanels: ['dashboard', 'diffs', 'odd-tracker'] as unknown as KiteTemplateManifest['layout']['bottomDrawer'] extends { defaultPanels?: infer P } ? P : never,
        },
        defaultDockPanels: ['browser', 'show', 'mcp-app'],
      },
      options: [
        {
          id: 'stage-mode',
          label: 'Stage',
          kind: 'choice',
          defaultValue: 'split-pair',
          choices: [
            {
              value: 'split-pair',
              label: 'Split Par',
              patch: { stageArrangement: 'split-pair' },
            },
            {
              value: 'single',
              label: 'Simple',
              patch: { stageArrangement: 'single' },
            },
          ],
        },
        {
          id: 'hide-sidebar',
          label: 'Ocultar barra',
          kind: 'switch',
          defaultValue: false,
          truePatch: { sidebarMode: 'hidden', sidebarVisibility: 'hidden' },
          falsePatch: {
            sidebarMode: 'icon-rail',
            bottomDrawer: {
              visibility: 'peek-strip',
              defaultPanels: ['subagents', 'terminal'] as unknown as KiteTemplateManifest['layout']['bottomDrawer'] extends { defaultPanels?: infer P } ? P : never,
            },
          },
        },
      ],
      themeDefaults: {
        appearanceMode: 'dark',
        darkThemeId: 'kite-dark',
        accent: '#2dd4bf',
        surface: '#0b1018',
        ink: '#f1f5f9',
        diffAdded: '#22c55e',
        diffRemoved: '#ef4444',
        daltonizedDiffs: false,
        backdropPreset: 'none',
        uiFont: 'Inter',
        codeFont: 'JetBrains Mono',
      },
      assets: {
        previewImage: 'assets/preview.webp',
        thumbnail: 'thumb.png',
      },
    });

    const validRes = validateTemplateManifest(v2Manifest);
    expect(validRes.ok).toBe(true);
    if (!validRes.ok) return;

    expect(validRes.manifest.schemaVersion).toBe(2);
    expect(validRes.manifest.layout.sidebarMode).toBe('workspace-tree');
    expect(validRes.manifest.layout.stageArrangement).toBe('split-pair');
    expect(validRes.manifest.layout.readingMeasure).toBe('focused');
    expect(validRes.manifest.layout.sideDockSplit).toBe(true);
    expect(validRes.manifest.layout.bottomDrawer).toEqual({
      visibility: 'open',
      heightPx: 220,
      defaultPanels: ['agents', 'diffs', 'odd-tracker'],
    });
    expect(validRes.manifest.options).toHaveLength(2);
    expect(validRes.manifest.options?.[1]?.falsePatch?.bottomDrawer?.defaultPanels).toEqual([
      'agents',
      'terminal',
    ]);
    expect(validRes.manifest.tags).toEqual(['cockpit', 'code']);
    expect(validRes.manifest.spacing?.panelGapPx).toBe(8);
    expect(validRes.manifest.themeDefaults?.uiFont).toBe('Inter');
    expect(validRes.manifest.assets?.thumbnail).toBe('thumb.png');

    // Reject schemaVersion 4 (while v3 is supported).
    expect(validateTemplateManifest({ ...v2Manifest, schemaVersion: 3 }).ok).toBe(true);
    expect(validateTemplateManifest({ ...v2Manifest, schemaVersion: 4 } as unknown as KiteTemplateManifest).ok).toBe(false);

    // Reject > 3 options.
    expect(
      validateTemplateManifest({
        ...v2Manifest,
        options: [
          { id: 'o1', label: '1', kind: 'switch', defaultValue: false },
          { id: 'o2', label: '2', kind: 'switch', defaultValue: false },
          { id: 'o3', label: '3', kind: 'switch', defaultValue: false },
          { id: 'o4', label: '4', kind: 'switch', defaultValue: false },
        ],
      }).ok
    ).toBe(false);

    // Reject cosmetic or non-structural fields inside option patch.
    expect(
      validateTemplateManifest({
        ...v2Manifest,
        options: [
          {
            id: 'cosmetic',
            label: 'Bad',
            kind: 'switch',
            defaultValue: false,
            truePatch: { accent: '#ff0000' },
          },
        ],
      }).ok
    ).toBe(false);

    // Reject choice with defaultValue not matching choices.
    expect(
      validateTemplateManifest({
        ...v2Manifest,
        options: [
          {
            id: 'mismatch',
            label: 'Mismatch',
            kind: 'choice',
            defaultValue: 'missing',
            choices: [
              { value: 'a', label: 'A', patch: { readingMeasure: 'fluid' } },
              { value: 'b', label: 'B', patch: { readingMeasure: 'focused' } },
            ],
          },
        ],
      }).ok
    ).toBe(false);

    // Reject out-of-bounds bottomDrawer.heightPx.
    expect(
      validateTemplateManifest({
        ...v2Manifest,
        layout: {
          ...v2Manifest.layout,
          bottomDrawer: { visibility: 'open', heightPx: 80 },
        },
      }).ok
    ).toBe(false);
  });

  it('validates Template Schema v3 surfaceTree and enforces depth, node count, workspace, and target invariants', () => {
    const validTree: LayoutSurfaceTreeNode = {
      kind: 'row',
      id: 'root-row',
      gapPx: 8,
      chrome: 'canvas',
      children: [
        {
          kind: 'surface',
          id: 'files-pane',
          surface: 'files',
          title: 'Explorer',
          size: { px: 320 },
          minPx: 220,
          maxPx: 640,
          resizable: true,
          props: { showHidden: false, tabLimit: 8 },
          paneHeader: { visible: true, revealOnHover: true },
        },
        {
          kind: 'column',
          id: 'main-col',
          size: { weight: 2 },
          children: [
            {
              kind: 'surface',
              id: 'primary-stage',
              surface: 'workspace',
              size: { weight: 1 },
            },
            {
              kind: 'stack',
              id: 'aux-stack',
              activeId: 'diffs-tab',
              stateKey: 'workbench.aux.tab',
              size: { px: 240 },
              children: [
                { kind: 'surface', id: 'diffs-tab', surface: 'diffs' },
                { kind: 'surface', id: 'mod-tab', surface: 'mod:git-radar' },
              ],
            },
          ],
        },
      ],
    };

    const v3Manifest = makeValidCustomManifest({
      schemaVersion: 3,
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        defaultDockPanels: ['agents'],
        surfaceTree: validTree,
      },
    });

    const validRes = validateTemplateManifest(v3Manifest);
    expect(validRes.ok).toBe(true);
    if (!validRes.ok) return;
    expect(validRes.manifest.schemaVersion).toBe(3);
    expect(validRes.manifest.layout.surfaceTree).toEqual(validTree);
    expect(collectSurfaceTreeTargets(validTree)).toEqual([
      'files',
      'workspace',
      'diffs',
      'mod:git-radar',
    ]);
    expect(KITE_TEMPLATE_JSON_SCHEMA.properties.schemaVersion.enum).toEqual([1, 2, 3]);

    const sanitized = sanitizeTemplateManifest(v3Manifest);
    expect(sanitized.layout.surfaceTree).toEqual(validTree);

    // Reject missing workspace surface.
    const noWorkspace = structuredClone(v3Manifest);
    (noWorkspace.layout.surfaceTree as { children: Array<{ children?: Array<{ surface?: string }> }> })
      .children[1].children![0].surface = 'browser';
    expect(validateTemplateManifest(noWorkspace).ok).toBe(false);

    // Reject duplicate workspace surface.
    const dupWorkspace = structuredClone(v3Manifest);
    (dupWorkspace.layout.surfaceTree as { children: Array<{ surface?: string }> }).children[0].surface =
      'workspace';
    expect(validateTemplateManifest(dupWorkspace).ok).toBe(false);

    // Reject duplicate node id.
    const dupId = structuredClone(v3Manifest);
    (dupId.layout.surfaceTree as { children: Array<{ children?: Array<{ id?: string }> }> })
      .children[1].children![0].id = 'files-pane';
    expect(validateTemplateManifest(dupId).ok).toBe(false);

    // Reject invalid surface target.
    const badTarget = structuredClone(v3Manifest);
    (badTarget.layout.surfaceTree as { children: Array<{ surface?: string }> }).children[0].surface =
      'unknown:foo';
    expect(validateTemplateManifest(badTarget).ok).toBe(false);

    // Reject Stack activeId mismatch.
    const badStack = structuredClone(v3Manifest);
    (
      badStack.layout.surfaceTree as {
        children: Array<{ children?: Array<{ activeId?: string }> }>;
      }
    ).children[1].children![1].activeId = 'missing';
    expect(validateTemplateManifest(badStack).ok).toBe(false);

    // Reject depth > 5.
    const deepManifest = makeValidCustomManifest({
      schemaVersion: 3,
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        defaultDockPanels: ['agents'],
        surfaceTree: {
          kind: 'row',
          id: 'd1',
          children: [
            {
              kind: 'column',
              id: 'd2',
              children: [
                {
                  kind: 'row',
                  id: 'd3',
                  children: [
                    {
                      kind: 'column',
                      id: 'd4',
                      children: [
                        {
                          kind: 'row',
                          id: 'd5',
                          children: [{ kind: 'surface', id: 'd6', surface: 'workspace' }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    });
    expect(validateTemplateManifest(deepManifest).ok).toBe(false);

    // Reject > 24 nodes.
    const tooManyManifest = makeValidCustomManifest({
      schemaVersion: 3,
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        defaultDockPanels: ['agents'],
        surfaceTree: {
          kind: 'row',
          id: 'root',
          children: [
            { kind: 'surface', id: 'ws', surface: 'workspace' },
            ...Array.from({ length: 24 }, (_, i) => ({
              kind: 'surface' as const,
              id: `s-${i}`,
              surface: 'files',
            })),
          ],
        },
      },
    });
    expect(validateTemplateManifest(tooManyManifest).ok).toBe(false);

    // Reject prototype pollution key in props.
    const protoProp = structuredClone(v3Manifest);
    (
      protoProp.layout.surfaceTree as {
        children: Array<{ props?: Record<string, unknown> }>;
      }
    ).children[0].props = JSON.parse('{"__proto__":"bad"}');
    expect(validateTemplateManifest(protoProp).ok).toBe(false);

    // Reject unsafe injection in props.
    const injectionProp = structuredClone(v3Manifest);
    (
      injectionProp.layout.surfaceTree as {
        children: Array<{ props?: Record<string, unknown> }>;
      }
    ).children[0].props = { label: '<script>alert(1)</script>' };
    expect(validateTemplateManifest(injectionProp).ok).toBe(false);
  });
});
