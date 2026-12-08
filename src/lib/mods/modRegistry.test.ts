import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  OFFICIAL_BUILTIN_MODS,
  getModsForRegion,
  getModsForSlot,
  getRegisteredModById,
  listBuiltInMods,
  listRegisteredMods,
  registerInstalledMod,
  resetModRegistryForTests,
  unregisterInstalledMod,
} from './modRegistry';
import {
  REGION_MODS_CHANGED_EVENT,
  REGION_MODS_STORAGE_KEY,
  RETIRED_MOD_MIGRATIONS,
  clearModConfig,
  disableMod,
  enableMod,
  getActiveModsForRegion,
  getActiveModsForSlot,
  getDockAvailableMods,
  getModAssignedRegion,
  getModAssignedRegions,
  getModConfig,
  getModScope,
  isModEnabled,
  readRegionModsState,
  reorderRegionMod,
  resetRegionModsState,
  setModConfigValue,
  setModRegion,
  setModRegions,
  setModScope,
  toggleModRegion,
} from './modRuntime';
import { validateModManifest } from './modSchema';
import {
  useDockAvailableMods,
  useRegionMods,
  useRegionModsForSlot,
} from './useRegionMods';

describe('modRegistry + modRuntime + useRegionMods', () => {
  beforeEach(() => {
    localStorage.clear();
    resetModRegistryForTests();
    resetRegionModsState();
  });

  it('registers official built-in mods (quotas, skills, odd-tracker, project-roadmap, show) conforming strictly to validateModManifest', () => {
    expect(OFFICIAL_BUILTIN_MODS.map((m) => m.manifest.id)).toEqual([
      'quotas',
      'skills',
      'odd-tracker',
      'project-roadmap',
      'show',
    ]);
    for (const entry of listBuiltInMods()) {
      expect(entry.origin).toBe('built-in');
      const res = validateModManifest(entry.manifest);
      expect(res.ok, `built-in mod ${entry.manifest.id} must validate`).toBe(true);
    }

    const quotas = getRegisteredModById('quotas');
    expect(quotas?.manifest.schemaVersion).toBe(2);
    expect(quotas?.manifest.allowedRegions).toEqual(['right-dock', 'sidebar', 'status-bar']);
    expect(quotas?.manifest.allowedSlots).toEqual(
      expect.arrayContaining(['right-dock', 'sidebar.mod-dock', 'sidebar.footer-slot', 'status-bar'])
    );
    expect(quotas?.manifest.dataSlices).toContain('quotas');
    expect(quotas?.manifest.defaultRegion).toBe('right-dock');
    expect(JSON.stringify(quotas?.manifest)).not.toContain('Open Quotas');

    const skills = getRegisteredModById('skills');
    expect(skills?.manifest.schemaVersion).toBe(2);
    expect(skills?.manifest.name).toBe('Skills y Macros Fijados');
    expect(skills?.manifest.allowedSlots).toEqual(
      expect.arrayContaining(['right-dock', 'sidebar.mod-dock', 'composer.toolbar'])
    );
    expect(skills?.manifest.dataSlices).toContain('skills');
    expect(skills?.manifest.widgets.some((w) => w.kind === 'item-list' && w.itemsSource === 'skills' && w.itemAction?.type === 'prompt.insert')).toBe(true);
    expect(skills?.manifest.configSchema?.some((f) => f.key === 'pinnedTriggers')).toBe(true);
    expect(skills?.manifest.defaultRegion).toBe('right-dock');

    const oddTracker = getRegisteredModById('odd-tracker');
    expect(oddTracker?.manifest.schemaVersion).toBe(2);
    expect(oddTracker?.manifest.allowedRegions).toEqual(['right-dock', 'sidebar', 'status-bar']);
    expect(oddTracker?.manifest.defaultRegion).toBe('right-dock');
    expect(oddTracker?.builtInPanelId).toBe('odd-tracker');
    expect(oddTracker?.manifest.configSchema?.find((f) => f.key === 'includeInternal')).toMatchObject({
      kind: 'boolean',
      defaultValue: false,
    });

    const roadmap = getRegisteredModById('project-roadmap');
    expect(roadmap?.manifest.schemaVersion).toBe(2);
    expect(roadmap?.manifest.allowedRegions).toEqual(['right-dock', 'sidebar', 'status-bar']);
    expect(roadmap?.manifest.defaultRegion).toBe('right-dock');
    expect(roadmap?.builtInPanelId).toBe('project-roadmap');
    expect(roadmap?.manifest.previewImages?.['status-bar']).toBe(
      'https://templates.kitecode.dev/v1/previews/mods/project-roadmap--status-bar.webp'
    );

    for (const id of ['quotas', 'skills', 'odd-tracker', 'project-roadmap', 'show'] as const) {
      const mod = getRegisteredModById(id);
      expect(mod?.manifest.previewImageUrl).toBe(
        `https://templates.kitecode.dev/v1/previews/mods/${id}.webp`
      );
      expect(mod?.manifest.previewImages?.default).toBe(
        `https://templates.kitecode.dev/v1/previews/mods/${id}.webp`
      );
      expect(mod?.manifest.previewImages?.sidebar).toBe(
        `https://templates.kitecode.dev/v1/previews/mods/${id}--sidebar.webp`
      );
      expect(mod?.manifest.previewImages?.context).toBe(
        `https://templates.kitecode.dev/v1/previews/mods/${id}--context.webp`
      );
    }

    const show = getRegisteredModById('show');
    expect(show?.manifest.schemaVersion).toBe(2);
    expect(show?.manifest.allowedRegions).toContain('status-bar');
    expect(show?.manifest.allowedSlots).toContain('status-bar');
    expect(show?.manifest.dataSlices).toContain('asks');
    expect(getModsForSlot('composer.toolbar').map((m) => m.manifest.id)).toContain('skills');
    expect(getModsForSlot('sidebar.footer-slot').map((m) => m.manifest.id)).toContain('quotas');
  });

  it('keeps default layout untouched on clean boot (zero enabled mods in any region)', () => {
    expect(localStorage.getItem(REGION_MODS_STORAGE_KEY)).toBeNull();
    expect(readRegionModsState()).toEqual({ enabledById: {} });
    expect(getActiveModsForRegion()).toEqual([]);
    expect(getActiveModsForRegion('status-bar')).toEqual([]);
    expect(getActiveModsForRegion('sidebar')).toEqual([]);
    expect(getActiveModsForRegion('right-dock')).toEqual([]);
    expect(isModEnabled('quotas')).toBe(false);
    expect(isModEnabled('skills')).toBe(false);
    expect(isModEnabled('odd-tracker')).toBe(false);
    expect(isModEnabled('project-roadmap')).toBe(false);
  });

  it('registers installed mods, blocks overwriting built-ins, and filters by region', () => {
    const overrideBuiltin = registerInstalledMod({
      ...OFFICIAL_BUILTIN_MODS[0].manifest,
      name: 'Hijacked Quotas',
    });
    expect(overrideBuiltin.ok).toBe(false);

    const installed = registerInstalledMod({
      schemaVersion: 1,
      id: 'agent-pulse',
      name: 'Agent Activity Monitor',
      version: '1.0.0',
      description: 'Live active runs and waiting alerts.',
      author: 'Kite Code',
      minKiteVersion: '0.1.0',
      category: 'telemetry',
      runtimeKind: 'declarative',
      tags: ['agents'],
      iconName: 'activity',
      allowedRegions: ['status-bar', 'right-dock'],
      defaultRegion: 'status-bar',
      dataSources: ['agents'],
      widgets: [
        {
          id: 'agents-running',
          kind: 'metric-row',
          label: 'Running',
          dataKey: 'agents.runningCount',
          compactInStatusBar: true,
        },
      ],
    });
    expect(installed.ok).toBe(true);
    expect(listRegisteredMods().map((m) => m.manifest.id)).toEqual([
      'quotas',
      'skills',
      'odd-tracker',
      'project-roadmap',
      'show',
      'agent-pulse',
    ]);
    expect(getModsForRegion('status-bar').map((m) => m.manifest.id)).toEqual([
      'quotas',
      'odd-tracker',
      'project-roadmap',
      'show',
      'agent-pulse',
    ]);
    expect(getModsForRegion('sidebar').map((m) => m.manifest.id)).toEqual([
      'quotas',
      'skills',
      'odd-tracker',
      'project-roadmap',
      'show',
    ]);

    expect(unregisterInstalledMod('quotas')).toBe(false);
    expect(unregisterInstalledMod('agent-pulse')).toBe(true);
  });

  it('persists enable/disable/region changes to kite.regionModsState.v1 and emits kite:region-mods-changed', () => {
    const events: unknown[] = [];
    const listener = (e: Event) => {
      events.push((e as CustomEvent).detail);
    };
    window.addEventListener(REGION_MODS_CHANGED_EVENT, listener);

    enableMod('quotas', 'status-bar');
    expect(isModEnabled('quotas')).toBe(true);
    expect(getActiveModsForRegion('status-bar')).toHaveLength(1);
    expect(getActiveModsForRegion('right-dock')).toHaveLength(0);
    expect(localStorage.getItem(REGION_MODS_STORAGE_KEY)).toContain('status-bar');

    setModRegion('quotas', 'right-dock');
    expect(getActiveModsForRegion('status-bar')).toHaveLength(0);
    expect(getActiveModsForRegion('right-dock')).toHaveLength(1);

    disableMod('quotas');
    expect(isModEnabled('quotas')).toBe(false);
    expect(localStorage.getItem(REGION_MODS_STORAGE_KEY)).toBeNull();
    expect(events).toHaveLength(3);

    window.removeEventListener(REGION_MODS_CHANGED_EVENT, listener);
  });

  it('useRegionMods(region?) reacts to enable, toggle, setRegion, and resetAll', () => {
    const statusHook = renderHook(() => useRegionMods('status-bar'));
    const allHook = renderHook(() => useRegionMods());

    expect(statusHook.result.current.enabledMods).toEqual([]);
    expect(statusHook.result.current.availableMods.map((m) => m.manifest.id)).toEqual([
      'quotas',
      'odd-tracker',
      'project-roadmap',
      'show',
    ]);
    expect(allHook.result.current.availableMods.map((m) => m.manifest.id)).toEqual([
      'quotas',
      'skills',
      'odd-tracker',
      'project-roadmap',
      'show',
    ]);

    act(() => {
      statusHook.result.current.enable('quotas');
    });

    expect(statusHook.result.current.enabledMods).toHaveLength(1);
    expect(statusHook.result.current.enabledMods[0].region).toBe('status-bar');
    expect(allHook.result.current.isEnabled('quotas')).toBe(true);

    act(() => {
      allHook.result.current.toggle('skills', 'sidebar');
    });
    expect(allHook.result.current.enabledMods).toHaveLength(2);
    expect(statusHook.result.current.enabledMods).toHaveLength(1);

    act(() => {
      allHook.result.current.resetAll();
    });
    expect(allHook.result.current.enabledMods).toEqual([]);
    expect(statusHook.result.current.enabledMods).toEqual([]);
  });

  it('setModRegion updates region without force-enabling a disabled mod and preserves enabled state', () => {
    expect(isModEnabled('quotas')).toBe(false);
    expect(getModAssignedRegion('quotas')).toBe('right-dock');

    // Changing region on a disabled mod must NOT enable it
    setModRegion('quotas', 'status-bar');
    expect(isModEnabled('quotas')).toBe(false);
    expect(getActiveModsForRegion('status-bar')).toEqual([]);
    expect(getActiveModsForRegion()).toEqual([]);
    expect(getModAssignedRegion('quotas')).toBe('status-bar');

    // Enabling later uses the previously selected region
    enableMod('quotas');
    expect(isModEnabled('quotas')).toBe(true);
    expect(getActiveModsForRegion('status-bar').map((m) => m.manifest.id)).toEqual(['quotas']);

    // Changing region on an enabled mod preserves enabled=true and moves it
    setModRegion('quotas', 'right-dock');
    expect(isModEnabled('quotas')).toBe(true);
    expect(getActiveModsForRegion('status-bar')).toEqual([]);
    expect(getActiveModsForRegion('right-dock').map((m) => m.manifest.id)).toEqual(['quotas']);
  });

  it('auto-migrates v1 persisted preferences seamlessly into v2 multi-region structure', () => {
    localStorage.setItem(
      REGION_MODS_STORAGE_KEY,
      JSON.stringify({
        enabledById: {
          quotas: { enabled: true, region: 'status-bar' },
          skills: { enabled: false, region: 'sidebar' },
        },
      })
    );

    const migrated = readRegionModsState();
    expect(migrated.enabledById.quotas).toMatchObject({
      enabled: true,
      region: 'status-bar',
      regions: ['status-bar'],
      order: 0,
    });
    expect(migrated.enabledById.skills).toMatchObject({
      enabled: false,
      region: 'sidebar',
      regions: ['sidebar'],
      order: 1,
    });
  });

  it('decouples RightDock availability from ambient projections via getDockAvailableMods & useDockAvailableMods', () => {
    const dockHook = renderHook(() => useDockAvailableMods());
    expect(dockHook.result.current).toEqual([]);

    // Enable quotas ONLY in status-bar and skills ONLY in sidebar
    act(() => {
      enableMod('quotas', 'status-bar');
      enableMod('skills', 'sidebar');
    });

    // Neither is projected as an active right-dock ambient item, yet BOTH allow right-dock
    expect(getActiveModsForRegion('right-dock')).toEqual([]);
    expect(getDockAvailableMods().map((m) => m.manifest.id)).toEqual(['quotas', 'skills']);
    expect(dockHook.result.current.map((m) => m.manifest.id)).toEqual(['quotas', 'skills']);
  });

  it('supports toggleModRegion (without force-enabling), setModRegions, reorderRegionMod, scope, and workspace/global config', () => {
    // Toggling a region on a disabled mod does NOT force-enable it
    toggleModRegion('odd-tracker', 'status-bar');
    expect(isModEnabled('odd-tracker')).toBe(false);
    expect(isModEnabled('project-roadmap')).toBe(false);
    expect(getModAssignedRegions('odd-tracker')).toEqual(['right-dock', 'status-bar']);

    // Multi-region projection when enabled
    enableMod('odd-tracker');
    setModRegions('odd-tracker', ['sidebar', 'status-bar']);
    expect(getActiveModsForRegion('sidebar').map((m) => m.manifest.id)).toEqual(['odd-tracker']);
    expect(getActiveModsForRegion('status-bar').map((m) => m.manifest.id)).toEqual(['odd-tracker']);
    expect(getActiveModsForSlot('sidebar.mod-dock').map((m) => m.manifest.id)).toEqual([
      'odd-tracker',
    ]);
    // Sub-slot isolation: sidebar.mod-dock mod must NOT leak into sidebar.top-bar
    expect(getActiveModsForSlot('sidebar.top-bar')).toEqual([]);

    // Reordering within sidebar
    enableMod('skills', 'sidebar');
    enableMod('show', 'sidebar');
    expect(getActiveModsForRegion('sidebar').map((m) => m.manifest.id)).toEqual([
      'odd-tracker',
      'skills',
      'show',
    ]);
    reorderRegionMod('sidebar', 'show', 'up');
    expect(getActiveModsForRegion('sidebar').map((m) => m.manifest.id)).toEqual([
      'odd-tracker',
      'show',
      'skills',
    ]);
    reorderRegionMod('sidebar', 'skills', 0);
    expect(getActiveModsForRegion('sidebar').map((m) => m.manifest.id)).toEqual([
      'skills',
      'odd-tracker',
      'show',
    ]);

    // Scope filtering via useRegionModsForSlot
    setModScope('skills', 'workspace');
    expect(getModScope('skills')).toBe('workspace');
    const slotHookNoWs = renderHook(() =>
      useRegionModsForSlot('sidebar.mod-dock', { workspaceId: null })
    );
    expect(slotHookNoWs.result.current.enabledMods.map((m) => m.manifest.id)).toEqual([
      'odd-tracker',
      'show',
    ]);
    const slotHookWithWs = renderHook(() =>
      useRegionModsForSlot('sidebar.mod-dock', { workspaceId: 'ws-1' })
    );
    expect(slotHookWithWs.result.current.enabledMods.map((m) => m.manifest.id)).toEqual([
      'skills',
      'odd-tracker',
      'show',
    ]);
    slotHookNoWs.unmount();
    slotHookWithWs.unmount();

    // Config schema defaults + global & workspace overrides + clearModConfig
    registerInstalledMod({
      schemaVersion: 2,
      id: 'cfg-mod',
      name: 'Config Mod',
      version: '1.0.0',
      description: 'Mod with configSchema',
      author: 'Kite Code',
      minKiteVersion: '0.1.0',
      category: 'workflow',
      runtimeKind: 'declarative',
      tags: ['cfg'],
      iconName: 'layers',
      allowedRegions: ['sidebar.mod-dock'],
      defaultRegion: 'sidebar.mod-dock',
      dataSources: ['session'],
      configSchema: [
        { key: 'limit', label: 'Limit', kind: 'number', defaultValue: 5, min: 1, max: 10 },
        { key: 'showHidden', label: 'Show Hidden', kind: 'boolean', defaultValue: false },
      ],
      widgets: [{ id: 'w1', kind: 'callout', label: 'Config' }],
    });

    expect(getModConfig('cfg-mod')).toEqual({ limit: 5, showHidden: false });
    setModConfigValue('cfg-mod', 'limit', 8);
    expect(getModConfig('cfg-mod')).toEqual({ limit: 8, showHidden: false });
    // Invalid out-of-range value rejected
    setModConfigValue('cfg-mod', 'limit', 999);
    expect(getModConfig('cfg-mod')).toEqual({ limit: 8, showHidden: false });
    // Workspace override layered over global
    setModConfigValue('cfg-mod', 'showHidden', true, 'ws-a');
    expect(getModConfig('cfg-mod', undefined, 'ws-a')).toEqual({ limit: 8, showHidden: true });
    expect(getModConfig('cfg-mod', undefined, 'ws-b')).toEqual({ limit: 8, showHidden: false });
    expect(isModEnabled('cfg-mod')).toBe(false);

    clearModConfig('cfg-mod');
    expect(getModConfig('cfg-mod', undefined, 'ws-a')).toEqual({ limit: 5, showHidden: false });
  });

  it('migrates enabled retired mod IDs onto successors without duplicating and drops orphaned disabled entries', () => {
    expect(RETIRED_MOD_MIGRATIONS).toEqual({
      'bomb-sprint': 'focus-timer',
      'focus-hud': 'quotas',
      'review-radar': 'git-worktree-pulse',
      'workspace-vitals': 'git-worktree-pulse',
    });

    // Legacy localStorage with enabled retired mods (including 2 mapping to same successor) + disabled retired mod
    localStorage.setItem(
      REGION_MODS_STORAGE_KEY,
      JSON.stringify({
        enabledById: {
          'bomb-sprint': { enabled: true, region: 'status-bar', order: 0 },
          'focus-hud': { enabled: false, region: 'status-bar', order: 1 },
          'review-radar': { enabled: true, region: 'sidebar', regions: ['sidebar'], order: 2 },
          'workspace-vitals': { enabled: true, region: 'status-bar', regions: ['status-bar'], order: 3 },
        },
      })
    );

    const migrated = readRegionModsState();
    expect(migrated.enabledById['bomb-sprint']).toBeUndefined();
    expect(migrated.enabledById['focus-hud']).toBeUndefined();
    expect(migrated.enabledById['review-radar']).toBeUndefined();
    expect(migrated.enabledById['workspace-vitals']).toBeUndefined();

    // Enabled bomb-sprint migrated cleanly to focus-timer
    expect(migrated.enabledById['focus-timer']).toMatchObject({
      enabled: true,
      regions: ['status-bar'],
    });
    // Disabled focus-hud dropped cleanly instead of enabling quotas
    expect(migrated.enabledById.quotas).toBeUndefined();
    // Both review-radar and workspace-vitals merged cleanly into git-worktree-pulse without duplicating
    expect(migrated.enabledById['git-worktree-pulse']).toMatchObject({
      enabled: true,
      regions: ['sidebar', 'status-bar'],
    });

    // Persisted storage should also be cleaned up without throwing
    const persistedRaw = localStorage.getItem(REGION_MODS_STORAGE_KEY) ?? '';
    expect(persistedRaw).not.toContain('bomb-sprint');
    expect(persistedRaw).not.toContain('focus-hud');
    expect(persistedRaw).not.toContain('review-radar');
    expect(persistedRaw).not.toContain('workspace-vitals');
  });

  it('does not overwrite existing successor preferences when migrating a retired mod ID', () => {
    localStorage.setItem(
      REGION_MODS_STORAGE_KEY,
      JSON.stringify({
        enabledById: {
          quotas: {
            enabled: true,
            region: 'right-dock',
            regions: ['right-dock', 'sidebar.footer-slot'],
            order: 5,
            scope: 'workspace',
          },
          'focus-hud': {
            enabled: true,
            region: 'status-bar',
            regions: ['status-bar'],
            order: 0,
          },
        },
      })
    );

    const migrated = readRegionModsState();
    expect(migrated.enabledById['focus-hud']).toBeUndefined();
    expect(migrated.enabledById.quotas).toMatchObject({
      enabled: true,
      order: 5,
      scope: 'workspace',
      regions: ['right-dock', 'sidebar.footer-slot', 'status-bar'],
    });
  });

  it('validates all 4 retained v2 catalog packs and confirms the 4 retired packs are deleted', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const pathSpecifier = ['node', 'path'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      existsSync: (p: string) => boolean;
      readFileSync: (p: string, enc: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segs: string[]) => string;
    };

    for (const retiredId of ['bomb-sprint', 'focus-hud', 'review-radar', 'workspace-vitals']) {
      expect(
        fs.existsSync(path.resolve('template-packs', 'mods', retiredId, 'mod.json')),
        `${retiredId} mod.json must be deleted`
      ).toBe(false);
    }

    for (const retainedId of ['focus-timer', 'scratchpad', 'kite-verse', 'agent-pulse']) {
      const rawText = fs.readFileSync(
        path.resolve('template-packs', 'mods', retainedId, 'mod.json'),
        'utf8'
      );
      const parsed = JSON.parse(rawText);
      const result = validateModManifest(parsed, rawText.length);
      expect(result.ok, `${retainedId} v2 manifest must validate: ${!result.ok ? result.errors.join('; ') : ''}`).toBe(true);
      if (result.ok) {
        expect(result.manifest.schemaVersion).toBe(2);
      }
    }

    const kiteVerseRaw = JSON.parse(
      fs.readFileSync(path.resolve('template-packs', 'mods', 'kite-verse', 'mod.json'), 'utf8')
    ) as { tags: string[] };
    expect(kiteVerseRaw.tags).toEqual(expect.arrayContaining(['showcase', 'observatorio']));

    const agentPulseRaw = JSON.parse(
      fs.readFileSync(path.resolve('template-packs', 'mods', 'agent-pulse', 'mod.json'), 'utf8')
    ) as { widgets: Array<{ showWhen?: { key: string; op: string; value?: unknown } }> };
    expect(
      agentPulseRaw.widgets.some(
        (w) => w.showWhen?.key === 'agents.needsYouCount' && w.showWhen?.op === 'gt' && w.showWhen?.value === 0
      )
    ).toBe(true);
  });
});
