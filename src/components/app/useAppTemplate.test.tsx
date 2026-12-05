import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useAppTemplate } from './useAppTemplate';
import { DEFAULT_KITE_TEMPLATE, type KiteTemplateManifest } from '../../lib/templates/templateSchema';
import {
  ACTIVE_TEMPLATE_STORAGE_KEY,
  ACTIVE_TEMPLATE_SNAPSHOT_STORAGE_KEY,
  resetLayoutPreferencesForTests,
  resetTemplateRuntimeForTests,
  setScopedLayoutBinding,
} from '../../lib/templates/templateRuntime';

function makeInstalledTemplate(id: string): KiteTemplateManifest {
  return {
    ...DEFAULT_KITE_TEMPLATE,
    id,
    name: `Template ${id}`,
    density: 'compact',
    surfaceStyle: 'flush-ide',
    tabStyle: 'segmented',
    iconProfile: 'bold-geometric',
  };
}

describe('useAppTemplate hook (S2 + S3)', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    resetTemplateRuntimeForTests();
    resetLayoutPreferencesForTests();
    vi.restoreAllMocks();
  });

  it('boots with DEFAULT_KITE_TEMPLATE when no saved template exists', () => {
    const { result } = renderHook(() => useAppTemplate());

    expect(result.current.activeTemplateId).toBe('default');
    expect(result.current.activeTemplate.id).toBe('default');
    expect(result.current.isPreviewing).toBe(false);
    expect(result.current.fallbackNotice).toBeNull();
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('default');
  });

  it('applies an installed template by id via loadInstalledManifest and persists selection', async () => {
    const installed = makeInstalledTemplate('studio-compact');
    const loadInstalledManifest = vi.fn(async (id: string) =>
      id === 'studio-compact' ? installed : null
    );
    const persistActiveTemplateId = vi.fn(async () => {});

    const { result } = renderHook(() =>
      useAppTemplate({ loadInstalledManifest, persistActiveTemplateId })
    );

    await act(async () => {
      const outcome = await result.current.applyTemplate('studio-compact');
      expect(outcome.ok).toBe(true);
      expect(outcome.fellBack).toBe(false);
    });

    expect(result.current.activeTemplateId).toBe('studio-compact');
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('studio-compact');
    expect(document.documentElement.getAttribute('data-icon-pack')).toBe('bold-geometric');
    expect(localStorage.getItem(ACTIVE_TEMPLATE_STORAGE_KEY)).toBe('studio-compact');
    expect(persistActiveTemplateId).toHaveBeenCalledWith('studio-compact');
  });

  it('falls back to default with a user-visible notice when a saved or requested template is missing or invalid', async () => {
    localStorage.setItem(ACTIVE_TEMPLATE_STORAGE_KEY, 'missing-pack');
    localStorage.setItem(ACTIVE_TEMPLATE_SNAPSHOT_STORAGE_KEY, '{corrupt');

    const loadInstalledManifest = vi.fn(async () => null);
    const { result } = renderHook(() => useAppTemplate({ loadInstalledManifest }));

    await waitFor(() => {
      expect(result.current.activeTemplateId).toBe('default');
      expect(result.current.fallbackNotice).toBeTruthy();
    });

    act(() => {
      result.current.clearFallbackNotice();
    });
    expect(result.current.fallbackNotice).toBeNull();

    // Also test explicit applyTemplate of a corrupt payload
    await act(async () => {
      const badOutcome = await result.current.applyTemplate({
        ...DEFAULT_KITE_TEMPLATE,
        id: '../evil',
      });
      expect(badOutcome.ok).toBe(false);
      expect(badOutcome.fellBack).toBe(true);
    });
    expect(result.current.activeTemplateId).toBe('default');
    expect(result.current.fallbackNotice).toBeTruthy();
  });

  it('supports live startPreview -> revertPreview and startPreview -> commitPreview -> resetToDefault', async () => {
    const persistActiveTemplateId = vi.fn(async () => {});
    const { result } = renderHook(() => useAppTemplate({ persistActiveTemplateId }));

    const previewCandidate = makeInstalledTemplate('live-preview');

    act(() => {
      const res = result.current.startPreview(previewCandidate);
      expect(res.ok).toBe(true);
    });

    expect(result.current.isPreviewing).toBe(true);
    expect(result.current.previewTemplateManifest?.id).toBe('live-preview');
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('live-preview');
    expect(persistActiveTemplateId).not.toHaveBeenCalled();

    act(() => {
      result.current.revertPreview();
    });

    expect(result.current.isPreviewing).toBe(false);
    expect(result.current.previewTemplateManifest).toBeNull();
    expect(result.current.activeTemplateId).toBe('default');
    expect(document.documentElement.getAttribute('data-layout-template')).toBe('default');

    // Now preview again and commit
    act(() => {
      result.current.startPreview(previewCandidate);
    });

    await act(async () => {
      await result.current.commitPreview();
    });

    expect(result.current.isPreviewing).toBe(false);
    expect(result.current.activeTemplateId).toBe('live-preview');
    expect(persistActiveTemplateId).toHaveBeenCalledWith('live-preview');

    await act(async () => {
      await result.current.resetToDefault();
    });

    expect(result.current.activeTemplateId).toBe('default');
    expect(persistActiveTemplateId).toHaveBeenCalledWith('default');
  });

  it('resolves scoped layouts (workspace > mode > global) and switches reactively on mode, workspace, and scope changes', async () => {
    const codePack = makeInstalledTemplate('code-cockpit');
    const chatPack = makeInstalledTemplate('threads-inbox');
    const wsPack = makeInstalledTemplate('plans-workspace');
    const byId: Record<string, KiteTemplateManifest> = {
      'code-cockpit': codePack,
      'threads-inbox': chatPack,
      'plans-workspace': wsPack,
    };
    const loadInstalledManifest = vi.fn(async (id: string) => byId[id] ?? null);

    setScopedLayoutBinding('global', 'default');
    setScopedLayoutBinding('mode', 'code-cockpit', 'code');
    setScopedLayoutBinding('mode', 'threads-inbox', 'chat');
    setScopedLayoutBinding('workspace', 'plans-workspace', 'ws-plans');

    const { result, rerender } = renderHook(
      ({ mode, workspaceId }: { mode: 'code' | 'chat'; workspaceId: string | null }) =>
        useAppTemplate({ loadInstalledManifest, mode, workspaceId }),
      { initialProps: { mode: 'code' as 'code' | 'chat', workspaceId: 'ws-alpha' as string | null } }
    );

    await waitFor(() => {
      expect(result.current.activeTemplateId).toBe('code-cockpit');
    });
    expect(result.current.resolvedScopedTemplateId).toBe('code-cockpit');

    // Switching mode to chat resolves mode binding -> threads-inbox
    rerender({ mode: 'chat', workspaceId: 'ws-alpha' });
    await waitFor(() => {
      expect(result.current.activeTemplateId).toBe('threads-inbox');
    });

    // Switching to workspace with override resolves workspace binding -> plans-workspace
    rerender({ mode: 'chat', workspaceId: 'ws-plans' });
    await waitFor(() => {
      expect(result.current.activeTemplateId).toBe('plans-workspace');
    });

    // Clearing workspace binding via live preference event falls back to chat mode binding
    act(() => {
      setScopedLayoutBinding('workspace', null, 'ws-plans');
    });
    await waitFor(() => {
      expect(result.current.activeTemplateId).toBe('threads-inbox');
    });
  });
});
