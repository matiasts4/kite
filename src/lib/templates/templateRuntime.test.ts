import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DEFAULT_KITE_TEMPLATE, type KiteTemplateManifest } from './templateSchema';
import {
  ACTIVE_TEMPLATE_STORAGE_KEY,
  ACTIVE_TEMPLATE_SNAPSHOT_STORAGE_KEY,
  SHAPE_PROFILE_RADII,
  TEMPLATE_CHANGED_EVENT,
  applyTemplateToDocument,
  commitPreviewTemplate,
  getActiveTemplateState,
  preseedTemplateOnBoot,
  previewTemplate,
  resetLayoutPreferencesForTests,
  resetTemplateRuntimeForTests,
  revertPreviewTemplate,
  setLayoutOption,
  writeStoredActiveTemplate,
} from './templateRuntime';

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  resolve: (...segments: string[]) => string;
};

function makeManifest(id: string, overrides: Partial<KiteTemplateManifest> = {}): KiteTemplateManifest {
  return {
    ...DEFAULT_KITE_TEMPLATE,
    id,
    name: `Template ${id}`,
    shapes: {
      profile: 'soft',
      borderStyle: 'crisp',
      radiusOverrides: { md: 11, lg: 16 },
    },
    density: 'compact',
    surfaceStyle: 'flush-ide',
    tabStyle: 'underline',
    iconProfile: 'thin-editorial',
    layout: {
      sidebarPosition: 'right',
      dockPosition: 'bottom',
      defaultDockPanels: ['dashboard', 'tasks'],
    },
    ...overrides,
  };
}

describe('templateRuntime (S2 + S3)', () => {
  const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    resetTemplateRuntimeForTests();
    vi.restoreAllMocks();
    if (originalRevokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL);
    } else {
      delete (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL;
    }
  });

  function stubRevokeObjectURL() {
    const fn = vi.fn();
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: fn,
    });
    return fn;
  }

  it('applies DEFAULT_KITE_TEMPLATE with zero custom CSS variable overrides so baseline CSS stays untouched', () => {
    const custom = makeManifest('custom-first');
    applyTemplateToDocument(custom);
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('custom-first');
    expect(document.documentElement.style.getPropertyValue('--vl-radius-md')).toBe('11px');
    expect(document.documentElement.style.getPropertyValue('--icon-stroke-width')).toBe('1.35');

    // Switching back to default must clear all custom overrides
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('default');
    expect(document.documentElement.getAttribute('data-density')).toBe('balanced');
    expect(document.documentElement.getAttribute('data-surface-style')).toBe('islands');
    expect(document.documentElement.getAttribute('data-tab-style')).toBe('pills');
    expect(document.documentElement.getAttribute('data-icon-pack')).toBe('lucide-default');

    expect(document.documentElement.style.getPropertyValue('--vl-radius-md')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--icon-stroke-width')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--tpl-id')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--tpl-density-scale')).toBe('');
  });

  it('enforces single-active-template lifecycle and revokes previous blob object URLs on switch', () => {
    const revokeSpy = stubRevokeObjectURL();

    const first = makeManifest('pack-alpha');
    applyTemplateToDocument(first, { hero: 'blob:kite-alpha-1', badge: 'blob:kite-alpha-2' });

    expect(getActiveTemplateState().activeTemplate.id).toBe('pack-alpha');
    expect(getActiveTemplateState().activeAssetUrls.size).toBe(2);
    expect(document.documentElement.style.getPropertyValue('--tpl-asset-hero')).toBe(
      'url(blob:kite-alpha-1)'
    );

    const second = makeManifest('pack-beta', { iconProfile: 'bold-geometric' });
    applyTemplateToDocument(second, { hero: 'blob:kite-beta-1' });

    expect(revokeSpy).toHaveBeenCalledWith('blob:kite-alpha-1');
    expect(revokeSpy).toHaveBeenCalledWith('blob:kite-alpha-2');
    expect(getActiveTemplateState().activeTemplate.id).toBe('pack-beta');
    expect(getActiveTemplateState().activeAssetUrls.size).toBe(1);
    expect(document.documentElement.style.getPropertyValue('--tpl-asset-badge')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--tpl-asset-hero')).toBe(
      'url(blob:kite-beta-1)'
    );
    expect(document.documentElement.style.getPropertyValue('--icon-stroke-width')).toBe('2.25');

    // Switching back to default revokes pack-beta's blob URL too
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    expect(revokeSpy).toHaveBeenCalledWith('blob:kite-beta-1');
    expect(getActiveTemplateState().activeAssetUrls.size).toBe(0);
  });

  it('preseedTemplateOnBoot loads valid cached snapshot synchronously and falls back to default when corrupt', () => {
    const cached = makeManifest('cached-studio');
    writeStoredActiveTemplate(cached);

    resetTemplateRuntimeForTests();
    const bootOk = preseedTemplateOnBoot();
    expect(bootOk.fellBack).toBe(false);
    expect(bootOk.manifest.id).toBe('cached-studio');
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('cached-studio');

    // Corrupt snapshot must fall back cleanly to default without throwing
    localStorage.setItem(ACTIVE_TEMPLATE_STORAGE_KEY, 'broken-pack');
    localStorage.setItem(ACTIVE_TEMPLATE_SNAPSHOT_STORAGE_KEY, '{not-valid-json');
    resetTemplateRuntimeForTests();

    const bootFallback = preseedTemplateOnBoot();
    expect(bootFallback.fellBack).toBe(true);
    expect(bootFallback.manifest.id).toBe('default');
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('default');
    expect(localStorage.getItem(ACTIVE_TEMPLATE_STORAGE_KEY)).toBe('default');
  });

  it('supports ephemeral previewTemplate -> revertPreviewTemplate restoring exact prior state with zero leaked vars', () => {
    const revokeSpy = stubRevokeObjectURL();
    const events: string[] = [];
    const listener = (e: Event) => {
      const detail = (e as CustomEvent<{ templateId: string; isPreview: boolean }>).detail;
      events.push(`${detail.templateId}:${detail.isPreview}`);
    };
    window.addEventListener(TEMPLATE_CHANGED_EVENT, listener);

    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    writeStoredActiveTemplate(DEFAULT_KITE_TEMPLATE);

    const candidate = makeManifest('preview-candidate');
    const previewRes = previewTemplate(candidate, { previewBanner: 'blob:preview-only' });
    expect(previewRes.ok).toBe(true);
    expect(getActiveTemplateState().isPreviewing).toBe(true);
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('preview-candidate');
    expect(document.documentElement.style.getPropertyValue('--vl-radius-md')).toBe('11px');
    // Persisted ID must NOT change during preview
    expect(localStorage.getItem(ACTIVE_TEMPLATE_STORAGE_KEY)).toBe('default');

    const reverted = revertPreviewTemplate();
    expect(reverted.id).toBe('default');
    expect(getActiveTemplateState().isPreviewing).toBe(false);
    expect(revokeSpy).toHaveBeenCalledWith('blob:preview-only');
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('default');
    expect(document.documentElement.style.getPropertyValue('--vl-radius-md')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--tpl-asset-previewBanner')).toBe('');
    expect(events).toEqual(['preview-candidate:true', 'default:false']);

    window.removeEventListener(TEMPLATE_CHANGED_EVENT, listener);
  });

  it('commitPreviewTemplate persists previewed template and revokes superseded active blobs', () => {
    const revokeSpy = stubRevokeObjectURL();
    const initial = makeManifest('initial-pack');
    applyTemplateToDocument(initial, { bg: 'blob:initial-bg' });
    writeStoredActiveTemplate(initial);

    const next = makeManifest('committed-pack', { density: 'spacious' });
    const previewRes = previewTemplate(next, { bg: 'blob:next-bg' });
    expect(previewRes.ok).toBe(true);

    // During preview, initial blob is still retained in case of revert
    expect(revokeSpy).not.toHaveBeenCalledWith('blob:initial-bg');

    const committed = commitPreviewTemplate();
    expect(committed.id).toBe('committed-pack');
    expect(getActiveTemplateState().isPreviewing).toBe(false);
    expect(revokeSpy).toHaveBeenCalledWith('blob:initial-bg');
    expect(localStorage.getItem(ACTIVE_TEMPLATE_STORAGE_KEY)).toBe('committed-pack');
  });

  it('rejects invalid manifests in previewTemplate without mutating the current template', () => {
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    const badManifest = {
      ...DEFAULT_KITE_TEMPLATE,
      id: '../hacked',
    } as unknown as KiteTemplateManifest;

    const res = previewTemplate(badManifest);
    expect(res.ok).toBe(false);
    expect(getActiveTemplateState().isPreviewing).toBe(false);
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('default');
  });

  it('applies structural layout CSS variables and attributes on non-default layouts and clears 100% on default', () => {
    const structural = makeManifest('mission-control', {
      layout: {
        sidebarPosition: 'left',
        sidebarVariant: 'compact-rail',
        dockPosition: 'right',
        stagePreset: 'command-center',
        sidebarVisibility: 'collapsed',
        dockVisibility: 'hidden',
        statusBar: 'visible',
        proportions: {
          sidebarWidthPx: 204,
          dockRatioPct: 32,
          bottomDockHeightPx: 256,
        },
        recommendedMods: ['agent-pulse', 'focus-hud'],
        defaultDockPanels: ['agents', 'quotas', 'diffs'],
      },
    });

    applyTemplateToDocument(structural);
    expect(document.documentElement.style.getPropertyValue('--layout-sidebar-width')).toBe('204px');
    expect(document.documentElement.style.getPropertyValue('--layout-dock-ratio')).toBe('32%');
    expect(document.documentElement.style.getPropertyValue('--layout-bottom-height')).toBe('256px');
    expect(document.documentElement.getAttribute('data-shell-statusbar')).toBe('visible');
    expect(document.documentElement.getAttribute('data-shell-stage-preset')).toBe('command-center');
    expect(document.documentElement.getAttribute('data-shell-sidebar-visibility')).toBe('collapsed');
    expect(document.documentElement.getAttribute('data-shell-dock-visibility')).toBe('hidden');

    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    expect(document.documentElement.style.getPropertyValue('--layout-sidebar-width')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--layout-dock-ratio')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--layout-bottom-height')).toBe('');
    expect(document.documentElement.hasAttribute('data-shell-statusbar')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-stage-preset')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-sidebar-visibility')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-dock-visibility')).toBe(false);
  });

  it('snaps all SHAPE_PROFILE_RADII onto Kite semantic radius scale (0/4/6/8/12/14px)', () => {
    const allowedScale = new Set([0, 4, 6, 8, 12, 14]);
    const profiles = ['sharp', 'soft', 'pill-accent'] as const;

    for (const profile of profiles) {
      const radii = SHAPE_PROFILE_RADII[profile];
      const values = [radii.xs, radii.sm, radii.md, radii.lg, radii.xl];
      for (const value of values) {
        expect(allowedScale.has(value), `${profile} contains non-semantic radius ${value}px`).toBe(
          true
        );
      }
      expect(radii.xs).toBeLessThanOrEqual(radii.sm);
      expect(radii.sm).toBeLessThanOrEqual(radii.md);
      expect(radii.md).toBeLessThanOrEqual(radii.lg);
      expect(radii.lg).toBeLessThanOrEqual(radii.xl);
    }

    const sharpManifest = makeManifest('sharp-semantic', {
      shapes: { profile: 'sharp', borderStyle: 'crisp' },
    });
    applyTemplateToDocument(sharpManifest);
    expect(document.documentElement.style.getPropertyValue('--vl-radius-xs')).toBe('0px');
    expect(document.documentElement.style.getPropertyValue('--control-radius')).toBe('4px');
    expect(document.documentElement.style.getPropertyValue('--card-radius')).toBe('6px');
    expect(document.documentElement.style.getPropertyValue('--dialog-radius')).toBe('8px');

    const softManifest = makeManifest('soft-semantic', {
      shapes: { profile: 'soft', borderStyle: 'elevated' },
    });
    applyTemplateToDocument(softManifest);
    expect(document.documentElement.style.getPropertyValue('--control-radius')).toBe('8px');
    expect(document.documentElement.style.getPropertyValue('--card-radius')).toBe('14px');
    expect(document.documentElement.style.getPropertyValue('--dialog-radius')).toBe('14px');
  });

  it('uses real DOM selectors and semantic elevated border styling in visual-language.css template hooks', () => {
    const css = fs.readFileSync(path.resolve('src', 'visual-language.css'), 'utf8');
    const marker = '/* ==========================================================================\r\n   Malleable Visual & Layout Template Hooks';
    const altMarker = '/* ==========================================================================\n   Malleable Visual & Layout Template Hooks';
    const startIdx = Math.max(css.indexOf(marker), css.indexOf(altMarker));
    expect(startIdx).toBeGreaterThan(-1);
    const section = css.slice(startIdx);

    // Dead selectors must be completely removed from template hooks
    expect(section).not.toMatch(/\.app-body\b/);
    expect(section).not.toMatch(/\.right-dock\b/);
    expect(section).not.toMatch(/\.sidebar-thread-row--active\b/);
    expect(section).not.toMatch(/\.settings-nav__item(?:\b|--active\b)/);
    expect(section).not.toMatch(/\.side-panel-tab--active\b/);

    // Real DOM selectors must be targeted instead
    expect(section).toMatch(/\.workspace-shell\b/);
    expect(section).toMatch(/\.app-browser-sidebar\b/);
    expect(section).toMatch(/\.chat-thread-row--selected\b/);
    expect(section).toMatch(/\.settings-rail__row\.sidebar-row--selected\b/);
    expect(section).toMatch(/\.settings-rail__row\b/);
    expect(section).toMatch(/\.side-panel-tab--selected\b/);

    // Elevated border style must exist with zero hardcoded hex colors
    expect(section).toMatch(/\[data-border-style='elevated'\]/);
    expect(section).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('emits v2 structural data-shell-* attributes on non-default layouts, updates live on option change, and clears 100% on default', () => {
    resetLayoutPreferencesForTests();
    const v2 = makeManifest('code-cockpit', {
      schemaVersion: 2,
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        sidebarMode: 'workspace-tree',
        stageArrangement: 'split-pair',
        readingMeasure: 'fluid',
        sideDockSplit: true,
        bottomDrawer: {
          visibility: 'open',
          heightPx: 200,
          defaultPanels: ['diffs', 'odd-tracker', 'tasks'],
        },
        statusBar: 'visible',
        defaultDockPanels: ['browser', 'show', 'mcp-app'],
      },
      options: [
        {
          id: 'bottom-drawer',
          label: 'Drawer inferior',
          kind: 'choice',
          defaultValue: 'open',
          choices: [
            { value: 'open', label: 'Abierto', patch: { bottomDrawer: { visibility: 'open' } } },
            { value: 'peek-strip', label: 'Peek', patch: { bottomDrawer: { visibility: 'peek-strip' } } },
          ],
        },
      ],
    });

    applyTemplateToDocument(v2);
    expect(document.documentElement.getAttribute('data-shell-sidebar-mode')).toBe('workspace-tree');
    expect(document.documentElement.getAttribute('data-shell-stage-arrangement')).toBe('split-pair');
    expect(document.documentElement.getAttribute('data-shell-reading-measure')).toBe('fluid');
    expect(document.documentElement.getAttribute('data-shell-bottom-drawer')).toBe('open');
    expect(document.documentElement.getAttribute('data-shell-side-dock-split')).toBe('true');
    expect(document.documentElement.style.getPropertyValue('--layout-bottom-height')).toBe('200px');

    setLayoutOption('code-cockpit', 'bottom-drawer', 'peek-strip');
    expect(document.documentElement.getAttribute('data-shell-bottom-drawer')).toBe('peek-strip');

    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    expect(document.documentElement.hasAttribute('data-shell-sidebar-mode')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-stage-arrangement')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-reading-measure')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-bottom-drawer')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-side-dock-split')).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--layout-bottom-height')).toBe('');
  });

  it('supports agent-board, review-studio stagePresets and files-first sidebarMode with clean reset on default', () => {
    resetLayoutPreferencesForTests();

    const ideWorkbench = makeManifest('ide-workbench', {
      schemaVersion: 2,
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        sidebarMode: 'files-first',
        stageArrangement: 'split-pair',
        defaultDockPanels: ['agents', 'skills'],
      },
      options: [
        {
          id: 'sidebar-mode',
          label: 'Panel lateral',
          kind: 'choice',
          defaultValue: 'files-first',
          choices: [
            { value: 'files-first', label: 'Archivos primero', patch: { sidebarMode: 'files-first' } },
            { value: 'workspace-tree', label: 'Workspaces', patch: { sidebarMode: 'workspace-tree' } },
          ],
        },
      ],
    });
    const ideRes = applyTemplateToDocument(ideWorkbench);
    expect(ideRes.fellBack).toBe(false);
    expect(document.documentElement.getAttribute('data-shell-sidebar-mode')).toBe('files-first');

    setLayoutOption('ide-workbench', 'sidebar-mode', 'workspace-tree');
    expect(document.documentElement.getAttribute('data-shell-sidebar-mode')).toBe('workspace-tree');

    const agentBoard = makeManifest('agent-kanban', {
      schemaVersion: 2,
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        sidebarMode: 'icon-rail',
        stagePreset: 'agent-board',
        defaultDockPanels: ['diffs', 'agents', 'show'],
      },
    });
    const agentRes = applyTemplateToDocument(agentBoard);
    expect(agentRes.fellBack).toBe(false);
    expect(document.documentElement.getAttribute('data-shell-stage-preset')).toBe('agent-board');

    const reviewStudio = makeManifest('review-studio', {
      schemaVersion: 2,
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        sidebarMode: 'triage-inbox',
        stagePreset: 'review-studio',
        defaultDockPanels: ['agents', 'show', 'files'],
      },
    });
    const reviewRes = applyTemplateToDocument(reviewStudio);
    expect(reviewRes.fellBack).toBe(false);
    expect(document.documentElement.getAttribute('data-shell-stage-preset')).toBe('review-studio');
    expect(document.documentElement.getAttribute('data-shell-sidebar-mode')).toBe('triage-inbox');

    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    expect(document.documentElement.hasAttribute('data-shell-stage-preset')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-sidebar-mode')).toBe(false);
  });
});
