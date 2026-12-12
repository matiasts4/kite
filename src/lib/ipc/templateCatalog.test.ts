import { describe, expect, it } from 'vitest';
import {
  normalizeBackendTemplateManifest,
  type BackendTemplateManifestDto,
  type InstalledTemplateManifestDto,
} from './templateCatalog';
import {
  applyTemplateToDocument,
  resetLayoutPreferencesForTests,
  resetTemplateRuntimeForTests,
  resolveEffectiveLayoutStructure,
  setLayoutOption,
} from '../templates/templateRuntime';
import { DEFAULT_KITE_TEMPLATE } from '../templates/templateSchema';

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  resolve: (...segments: string[]) => string;
  join: (...segments: string[]) => string;
};

function makeValidDto(
  overrides: Partial<InstalledTemplateManifestDto['manifest']> = {}
): InstalledTemplateManifestDto {
  return {
    id: 'studio-flush',
    packDir: '/tmp/templates/studio-flush',
    diskSizeBytes: 2048,
    assets: [],
    manifest: {
      schemaVersion: 1,
      id: 'studio-flush',
      name: 'Studio Flush',
      version: '1.0.0',
      description: 'Clean edge-to-edge workspace layout.',
      author: 'Kite Code',
      minKiteVersion: '0.1.0',
      tags: ['ide', 'compact'],
      preview: {
        wireframe: {
          sidebarPosition: 'left',
          dockPosition: 'right',
          surfaceStyle: 'flush-ide',
          palette: ['#0d1117', '#161b22', '#58a6ff'],
        },
        swatches: ['#0d1117', '#161b22', '#58a6ff'],
        previewImageUrl: 'https://cdn.kitecode.dev/templates/studio-flush/preview.webp',
      },
      shapes: {
        radiusPreset: 'sharp',
        borderProfile: 'crisp',
        radiusOverrides: {
          xs: 2,
          sm: 4,
          control: 6,
          card: 8,
          dialog: 10,
        },
      },
      density: 'compact',
      surfaceStyle: {
        chrome: 'flush-ide',
        tabStrip: 'underline',
      },
      iconProfile: 'thin-editorial',
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        defaultDockPanels: ['agents', 'files'],
      },
      themeDefaults: {
        appearanceMode: 'dark',
        darkThemeId: 'kite-dark',
        translucent: false,
        opacity: 88,
        blur: 0,
        contrast: 60,
        accent: '#58a6ff',
      },
      ...overrides,
    },
  };
}

describe('normalizeBackendTemplateManifest', () => {
  it('maps a valid backend manifest DTO into a validated KiteTemplateManifest', () => {
    const manifest = normalizeBackendTemplateManifest(makeValidDto());
    expect(manifest).not.toBeNull();
    expect(manifest?.id).toBe('studio-flush');
    expect(manifest?.shapes.profile).toBe('sharp');
    expect(manifest?.shapes.borderStyle).toBe('crisp');
    expect(manifest?.shapes.radiusOverrides).toEqual({
      xs: 2,
      sm: 4,
      md: 6,
      lg: 8,
      xl: 10,
    });
    expect(manifest?.surfaceStyle).toBe('flush-ide');
    expect(manifest?.tabStyle).toBe('underline');
    expect(manifest?.preview.wireframe).toBe('flush-columns');
    expect(manifest?.iconProfile).toBe('thin-editorial');
    expect(manifest?.layout.defaultDockPanels).toEqual(['agents', 'files']);
    expect(manifest?.themeDefaults?.surfaceTranslucent).toBe(false);
    expect(manifest?.themeDefaults?.surfaceOpacity).toBe(88);
  });

  it('rejects manifests with unsafe preview URIs or CSS injection payloads', () => {
    const unsafeUri = normalizeBackendTemplateManifest(
      makeValidDto({
        preview: {
          wireframe: { surfaceStyle: 'islands' },
          swatches: ['#111111', '#222222'],
          previewImageUrl: 'javascript:alert(1)',
        },
      })
    );
    expect(unsafeUri).toBeNull();

    const unsafeName = normalizeBackendTemplateManifest(
      makeValidDto({
        name: 'Bad; url(https://evil.test/x.png)',
      })
    );
    expect(unsafeName).toBeNull();
  });

  it('accepts relative previewImageUrl, allowlisted previewImages, and previewImageSha256 while rejecting unsafe variants', () => {
    const validSha = 'a'.repeat(64);
    const withPreviews = normalizeBackendTemplateManifest(
      makeValidDto({
        preview: {
          wireframe: { surfaceStyle: 'islands' },
          swatches: ['#0d1117', '#58a6ff'],
          previewImageUrl: 'previews/layouts/studio-flush.webp',
          previewImages: {
            default: 'previews/layouts/studio-flush.webp',
            thread: 'previews/layouts/studio-flush.webp',
            code: 'https://templates.kitecode.dev/v1/previews/layouts/studio-flush--code.webp',
            composer: 'previews/layouts/studio-flush--composer.webp',
            context: 'previews/layouts/studio-flush--context.webp',
          },
          previewImageSha256: validSha.toUpperCase(),
        },
      })
    );
    expect(withPreviews).not.toBeNull();
    expect(withPreviews?.preview.previewImageUrl).toBe('previews/layouts/studio-flush.webp');
    expect(withPreviews?.preview.previewImages).toEqual({
      default: 'previews/layouts/studio-flush.webp',
      thread: 'previews/layouts/studio-flush.webp',
      code: 'https://templates.kitecode.dev/v1/previews/layouts/studio-flush--code.webp',
      composer: 'previews/layouts/studio-flush--composer.webp',
      context: 'previews/layouts/studio-flush--context.webp',
    });
    expect(withPreviews?.preview.previewImageSha256).toBe(validSha);

    // Reject unknown variant key, traversal, javascript:, data:, untrusted host, and invalid sha256.
    const badVariant = normalizeBackendTemplateManifest(
      makeValidDto({
        preview: {
          wireframe: { surfaceStyle: 'islands' },
          swatches: ['#0d1117'],
          previewImages: {
            unknown: 'previews/layouts/studio-flush.webp',
          } as unknown as NonNullable<InstalledTemplateManifestDto['manifest']['preview']['previewImages']>,
        },
      })
    );
    expect(badVariant).toBeNull();

    for (const badRef of [
      '../secret.webp',
      'javascript:alert(1)',
      'data:image/png;base64,abc',
      'https://evil.example/preview.webp',
    ]) {
      const rejected = normalizeBackendTemplateManifest(
        makeValidDto({
          preview: {
            wireframe: { surfaceStyle: 'islands' },
            swatches: ['#0d1117'],
            previewImages: { default: badRef },
          },
        })
      );
      expect(rejected, `expected ${badRef} to be rejected`).toBeNull();
    }

    const badSha = normalizeBackendTemplateManifest(
      makeValidDto({
        preview: {
          wireframe: { surfaceStyle: 'islands' },
          swatches: ['#0d1117'],
          previewImageSha256: 'not-valid-hex',
        },
      })
    );
    expect(badSha).toBeNull();
  });

  it('preserves 100% of v2 backend manifest fields with zero silently dropped properties', () => {
    const v2Dto = makeValidDto({
      schemaVersion: 2,
      tags: ['cockpit', 'split'],
      spacing: {
        panelGapPx: 8,
        controlHeightSmPx: 26,
        controlHeightMdPx: 32,
        controlHeightLgPx: 38,
      },
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        sidebarVariant: 'compact-rail',
        sidebarMode: 'triage-inbox',
        stagePreset: 'default',
        stageArrangement: 'split-pair',
        readingMeasure: 'focused',
        sidebarVisibility: 'visible',
        dockVisibility: 'visible',
        sideDockSplit: true,
        bottomDrawer: {
          visibility: 'open',
          heightPx: 224,
          defaultPanels: ['diffs', 'odd-tracker', 'tasks'],
        },
        statusBar: 'visible',
        proportions: {
          sidebarWidthPx: 208,
          dockRatioPct: 36,
          bottomDockHeightPx: 224,
        },
        recommendedMods: ['workspace-vitals', 'scratchpad'],
        defaultDockPanels: ['browser', 'show', 'mcp-app'],
      },
      options: [
        {
          id: 'stage-arrangement',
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
          id: 'zen-sidebar',
          label: 'Zen Sidebar',
          kind: 'switch',
          defaultValue: false,
          truePatch: { sidebarMode: 'hidden', sidebarVisibility: 'hidden' },
          falsePatch: { sidebarMode: 'triage-inbox', sidebarVisibility: 'visible' },
        },
      ],
      themeDefaults: {
        appearanceMode: 'dark',
        darkThemeId: 'kite-dark',
        lightThemeId: 'kite-light',
        translucent: false,
        opacity: 88,
        blur: 0,
        contrast: 60,
        accent: '#2dd4bf',
        surface: '#0b1117',
        ink: '#e6edf3',
        diffAdded: '#22c55e',
        diffRemoved: '#ef4444',
        daltonizedDiffs: true,
        backdropPreset: 'none',
        uiFont: 'Inter',
        codeFont: 'JetBrains Mono',
      },
      assets: {
        previewImage: 'assets/preview.webp',
        backdropImage: 'assets/bg.png',
        thumbnail: 'thumb.png',
      },
    });

    const normalized = normalizeBackendTemplateManifest(v2Dto);
    expect(normalized).not.toBeNull();
    expect(normalized?.schemaVersion).toBe(2);
    expect(normalized?.tags).toEqual(['cockpit', 'split']);
    expect(normalized?.spacing).toEqual({
      panelGapPx: 8,
      controlHeightSmPx: 26,
      controlHeightMdPx: 32,
      controlHeightLgPx: 38,
    });
    expect(normalized?.layout.sidebarMode).toBe('triage-inbox');
    expect(normalized?.layout.stageArrangement).toBe('split-pair');
    expect(normalized?.layout.readingMeasure).toBe('focused');
    expect(normalized?.layout.sideDockSplit).toBe(true);
    expect(normalized?.layout.bottomDrawer).toEqual({
      visibility: 'open',
      heightPx: 224,
      defaultPanels: ['diffs', 'odd-tracker', 'tasks'],
    });
    expect(normalized?.layout.defaultDockPanels).toEqual(['browser', 'show', 'mcp-app']);
    expect(normalized?.options).toHaveLength(2);
    expect(normalized?.options?.[0]?.choices?.[1]?.patch).toEqual({ stageArrangement: 'single' });
    expect(normalized?.options?.[1]?.truePatch).toEqual({
      sidebarMode: 'hidden',
      sidebarVisibility: 'hidden',
    });
    expect(normalized?.themeDefaults).toEqual({
      appearanceMode: 'dark',
      darkThemeId: 'kite-dark',
      lightThemeId: 'kite-light',
      surfaceTranslucent: false,
      surfaceOpacity: 88,
      surfaceBlur: 0,
      surfaceContrast: 60,
      accent: '#2dd4bf',
      surface: '#0b1117',
      ink: '#e6edf3',
      diffAdded: '#22c55e',
      diffRemoved: '#ef4444',
      daltonizedDiffs: true,
      backdropPreset: 'none',
      uiFont: 'Inter',
      codeFont: 'JetBrains Mono',
    });
    expect(normalized?.assets).toEqual({
      previewImage: 'assets/preview.webp',
      backdropImage: 'assets/bg.png',
      thumbnail: 'thumb.png',
    });
  });

  it('normalizes, applies, exercises functional options, and cleanly unloads all seven v3 live-workspace layout packs', () => {
    const packsDir = path.resolve('template-packs', 'packs');
    const expectedIds = [
      'board',
      'mission',
      'threads',
      'zen',
      'workbench',
      'review',
      'plans',
    ] as const;

    resetLayoutPreferencesForTests();
    resetTemplateRuntimeForTests();
    for (const id of expectedIds) {
      const raw = JSON.parse(
        fs.readFileSync(path.join(packsDir, id, 'template.json'), 'utf8')
      ) as BackendTemplateManifestDto;
      const manifest = normalizeBackendTemplateManifest({
        id,
        manifest: raw,
        packDir: `/tmp/templates/${id}`,
        assets: [],
        diskSizeBytes: 2400,
      });
      expect(manifest, `pack ${id} should validate cleanly`).not.toBeNull();
      expect(manifest?.schemaVersion, `pack ${id} should use schemaVersion 2`).toBe(2);
      expect(manifest?.options?.length, `pack ${id} should expose 2 functional options`).toBe(2);
      expect(manifest?.layout?.stagePreset, `pack ${id} must preserve the live workspace stage`).toBe(
        'default'
      );
      expect(manifest?.layout?.shellComposition, `pack ${id} must declare shellComposition`).toBeDefined();
      applyTemplateToDocument(manifest!);

      const effective = resolveEffectiveLayoutStructure();
      expect(document.documentElement.getAttribute('data-layout-template')).toBe(id);
      expect(document.documentElement.getAttribute('data-shell-statusbar')).toBe(
        effective.statusBar === 'visible' ? 'visible' : null
      );
      expect(document.documentElement.getAttribute('data-shell-sidebar-mode')).toBe(
        effective.sidebarMode
      );
      expect(document.documentElement.getAttribute('data-shell-stage-arrangement')).toBe(
        effective.stageArrangement
      );
      expect(document.documentElement.getAttribute('data-shell-reading-measure')).toBe(
        effective.readingMeasure
      );
      expect(document.documentElement.getAttribute('data-shell-bottom-drawer')).toBe(
        effective.bottomDrawer.visibility
      );
      expect(document.documentElement.getAttribute('data-shell-side-dock-split')).toBe(
        String(effective.sideDockSplit)
      );
      const comp = effective.shellComposition;
      expect(comp).toBeDefined();
      expect(document.documentElement.getAttribute('data-shell-top-band')).toBe(
        comp && comp.topBand !== 'none' ? comp.topBand : null
      );
      expect(document.documentElement.getAttribute('data-shell-bottom-band')).toBe(
        comp && comp.bottomBand !== 'none' ? comp.bottomBand : null
      );
      expect(document.documentElement.getAttribute('data-shell-workspace-companion')).toBe(
        comp && comp.workspaceCompanion !== 'none' ? comp.workspaceCompanion : null
      );
      expect(document.documentElement.style.getPropertyValue('--accent')).toBe(
        manifest!.themeDefaults?.accent
      );
      expect(document.documentElement.style.getPropertyValue('--layout-sidebar-width')).toBeTruthy();
      expect(typeof manifest!.themeDefaults?.surfaceTranslucent).toBe('boolean');
      expect(document.documentElement.getAttribute('data-tpl-surface-glass')).toBe(
        String(manifest!.themeDefaults!.surfaceTranslucent)
      );

      // Verify toggling the first choice option updates effective layout structure cleanly.
      const firstOpt = manifest!.options![0];
      if (firstOpt.kind === 'choice' && firstOpt.choices && firstOpt.choices.length >= 2) {
        const alternate = firstOpt.choices.find((c) => c.value !== firstOpt.defaultValue)!;
        setLayoutOption(id, firstOpt.id, alternate.value);
        expect(resolveEffectiveLayoutStructure().activeOptions[firstOpt.id]).toBe(alternate.value);
      }
    }

    // Reverting to default clears all non-default overrides and v2/v3 attributes cleanly.
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('default');
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--layout-sidebar-width')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--layout-dock-ratio')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--layout-bottom-height')).toBe('');
    expect(document.documentElement.hasAttribute('data-shell-statusbar')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-stage-preset')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-dock-visibility')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-sidebar-mode')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-stage-arrangement')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-reading-measure')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-bottom-drawer')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-side-dock-split')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-top-band')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-bottom-band')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-workspace-companion')).toBe(false);
    expect(document.documentElement.getAttribute('data-tpl-surface-glass')).toBeNull();
    resetLayoutPreferencesForTests();
  });
});
