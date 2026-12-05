import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LAYOUT_OPTIONS_STORAGE_KEY,
  LAYOUT_PREFERENCES_CHANGED_EVENT,
  LAYOUT_RESIZE_OVERRIDES_STORAGE_KEY,
  LAYOUT_SCOPE_BINDINGS_STORAGE_KEY,
  clearScopedLayoutBinding,
  getLayoutOptions,
  getLayoutResizeOverrides,
  getLayoutScopeBindings,
  resetLayoutOptions,
  resetLayoutPreferencesForTests,
  resetLayoutResizeOverrides,
  resolveLayoutOptionValues,
  resolveScopedLayoutId,
  setLayoutOption,
  setLayoutResizeOverride,
  setScopedLayoutBinding,
} from './layoutPreferences';
import { DEFAULT_KITE_TEMPLATE, type KiteTemplateManifest } from './templateTypes';

const MANIFEST_WITH_OPTIONS: KiteTemplateManifest = {
  ...DEFAULT_KITE_TEMPLATE,
  schemaVersion: 2,
  id: 'focus-studio',
  name: 'Focus Studio',
  layout: {
    ...DEFAULT_KITE_TEMPLATE.layout,
    sidebarMode: 'icon-rail',
    readingMeasure: 'focused',
    bottomDrawer: {
      visibility: 'peek-strip',
      heightPx: 228,
      defaultPanels: ['terminal', 'files', 'agents'],
    },
  },
  options: [
    {
      id: 'sidebar-mode',
      label: 'Sidebar',
      kind: 'choice',
      defaultValue: 'icon-rail',
      choices: [
        {
          value: 'icon-rail',
          label: 'Icon Rail',
          patch: { sidebarMode: 'icon-rail', sidebarVisibility: 'visible' },
        },
        {
          value: 'hidden',
          label: 'Oculta',
          patch: { sidebarMode: 'hidden', sidebarVisibility: 'hidden' },
        },
      ],
    },
    {
      id: 'zen-dock',
      label: 'Ocultar dock',
      kind: 'switch',
      defaultValue: false,
      truePatch: { dockVisibility: 'hidden' },
      falsePatch: { dockVisibility: 'visible' },
    },
  ],
};

describe('layoutPreferences (S2 runtime stores)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetLayoutPreferencesForTests();
  });

  it('persists per-layout functional option values under kite.layoutOptions.v1 and validates against manifest defaults', () => {
    expect(getLayoutOptions('focus-studio')).toEqual({});
    expect(resolveLayoutOptionValues(MANIFEST_WITH_OPTIONS)).toEqual({
      'sidebar-mode': 'icon-rail',
      'zen-dock': false,
    });

    const events: string[] = [];
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ kind: string; layoutId?: string }>).detail;
      events.push(`${detail.kind}:${detail.layoutId ?? ''}`);
    };
    window.addEventListener(LAYOUT_PREFERENCES_CHANGED_EVENT, listener);

    setLayoutOption('focus-studio', 'sidebar-mode', 'hidden');
    setLayoutOption('focus-studio', 'zen-dock', true);
    setLayoutOption('mission-control', 'side-dock-split', 'tabbed');

    expect(getLayoutOptions('focus-studio')).toEqual({
      'sidebar-mode': 'hidden',
      'zen-dock': true,
    });
    expect(getLayoutOptions('mission-control')).toEqual({
      'side-dock-split': 'tabbed',
    });

    const persistedRaw = localStorage.getItem(LAYOUT_OPTIONS_STORAGE_KEY);
    expect(persistedRaw).toBeTruthy();
    expect(JSON.parse(persistedRaw!)).toEqual({
      'focus-studio': { 'sidebar-mode': 'hidden', 'zen-dock': true },
      'mission-control': { 'side-dock-split': 'tabbed' },
    });

    expect(resolveLayoutOptionValues(MANIFEST_WITH_OPTIONS)).toEqual({
      'sidebar-mode': 'hidden',
      'zen-dock': true,
    });

    // Invalid persisted choice or mismatched type falls back to manifest defaultValue.
    localStorage.setItem(
      LAYOUT_OPTIONS_STORAGE_KEY,
      JSON.stringify({
        'focus-studio': { 'sidebar-mode': 'unknown-mode', 'zen-dock': 'not-a-bool' },
      })
    );
    expect(resolveLayoutOptionValues(MANIFEST_WITH_OPTIONS)).toEqual({
      'sidebar-mode': 'icon-rail',
      'zen-dock': false,
    });

    resetLayoutOptions('focus-studio');
    expect(getLayoutOptions('focus-studio')).toEqual({});
    expect(events).toContain('options:focus-studio');

    window.removeEventListener(LAYOUT_PREFERENCES_CHANGED_EVENT, listener);
  });

  it('persists clamped per-layoutId drag-resize overrides under kite.layoutResizeOverrides.v1', () => {
    expect(getLayoutResizeOverrides('code-cockpit')).toEqual({});

    const updated = setLayoutResizeOverride('code-cockpit', {
      sidebarWidthPx: 236.4,
      sideDockWidthPx: 420,
      bottomDrawerHeightPx: 260,
    });
    expect(updated).toEqual({
      sidebarWidthPx: 236,
      sideDockWidthPx: 420,
      bottomDrawerHeightPx: 260,
    });

    // Partial update preserves sibling dimensions and clamps extremes.
    const clamped = setLayoutResizeOverride('code-cockpit', {
      sidebarWidthPx: 10,
      bottomDrawerHeightPx: 9999,
    });
    expect(clamped).toEqual({
      sidebarWidthPx: 52,
      sideDockWidthPx: 420,
      bottomDrawerHeightPx: 560,
    });

    // Separate layoutId stays isolated.
    setLayoutResizeOverride('threads-inbox', { sideDockWidthPx: 510 });
    expect(getLayoutResizeOverrides('threads-inbox')).toEqual({ sideDockWidthPx: 510 });
    expect(getLayoutResizeOverrides('code-cockpit').sideDockWidthPx).toBe(420);

    const raw = JSON.parse(localStorage.getItem(LAYOUT_RESIZE_OVERRIDES_STORAGE_KEY) || '{}');
    expect(raw['code-cockpit']).toEqual({
      sidebarWidthPx: 52,
      sideDockWidthPx: 420,
      bottomDrawerHeightPx: 560,
    });

    // Single-dimension reset vs full reset.
    resetLayoutResizeOverrides('code-cockpit', 'sidebarWidthPx');
    expect(getLayoutResizeOverrides('code-cockpit')).toEqual({
      sideDockWidthPx: 420,
      bottomDrawerHeightPx: 560,
    });

    resetLayoutResizeOverrides('code-cockpit');
    expect(getLayoutResizeOverrides('code-cockpit')).toEqual({});
    expect(getLayoutResizeOverrides('threads-inbox')).toEqual({ sideDockWidthPx: 510 });
  });

  it('resolves layout scope bindings with workspace > mode > global precedence under kite.layoutScopeBindings.v1', () => {
    expect(getLayoutScopeBindings()).toEqual({ globalId: 'default' });
    expect(resolveScopedLayoutId({ mode: 'code', workspaceId: 'ws-alpha' })).toBe('default');

    setScopedLayoutBinding('global', 'mission-control');
    expect(resolveScopedLayoutId({})).toBe('mission-control');
    expect(resolveScopedLayoutId({ mode: 'code', workspaceId: 'ws-alpha' })).toBe(
      'mission-control'
    );

    setScopedLayoutBinding('mode', 'code-cockpit', 'code');
    expect(resolveScopedLayoutId({ mode: 'code' })).toBe('code-cockpit');
    expect(resolveScopedLayoutId({ mode: 'chat' })).toBe('mission-control');

    setScopedLayoutBinding('workspace', 'plans-workspace', 'ws-alpha');
    expect(resolveScopedLayoutId({ mode: 'code', workspaceId: 'ws-alpha' })).toBe(
      'plans-workspace'
    );
    expect(resolveScopedLayoutId({ mode: 'code', workspaceId: 'ws-beta' })).toBe('code-cockpit');

    // Explicit 'default' override on a workspace wins over mode/global.
    setScopedLayoutBinding('workspace', 'default', 'ws-alpha');
    expect(resolveScopedLayoutId({ mode: 'code', workspaceId: 'ws-alpha' })).toBe('default');

    // Clearing workspace binding falls back to mode, then clearing mode falls back to global.
    clearScopedLayoutBinding('workspace', 'ws-alpha');
    expect(resolveScopedLayoutId({ mode: 'code', workspaceId: 'ws-alpha' })).toBe('code-cockpit');

    setScopedLayoutBinding('mode', null, 'code');
    expect(resolveScopedLayoutId({ mode: 'code', workspaceId: 'ws-alpha' })).toBe(
      'mission-control'
    );

    const persisted = JSON.parse(localStorage.getItem(LAYOUT_SCOPE_BINDINGS_STORAGE_KEY) || '{}');
    expect(persisted.globalId).toBe('mission-control');
  });

  it('handles corrupt localStorage payloads gracefully without throwing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem(LAYOUT_OPTIONS_STORAGE_KEY, '{corrupt');
    localStorage.setItem(LAYOUT_RESIZE_OVERRIDES_STORAGE_KEY, '[]');
    localStorage.setItem(LAYOUT_SCOPE_BINDINGS_STORAGE_KEY, 'not-json');

    expect(getLayoutOptions('focus-studio')).toEqual({});
    expect(getLayoutResizeOverrides('focus-studio')).toEqual({});
    expect(getLayoutScopeBindings()).toEqual({ globalId: 'default' });
    expect(resolveScopedLayoutId({ mode: 'chat', workspaceId: 'ws-1' })).toBe('default');

    warnSpy.mockRestore();
  });
});
