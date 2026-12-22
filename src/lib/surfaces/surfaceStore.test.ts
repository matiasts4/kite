import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_UI_MODE_CHANGED_EVENT,
  getAgentUiMode,
  INSERT_COMPOSER_TEXT_EVENT,
  requestInsertComposerText,
  setAgentUiMode,
} from './surfaceIpc';
import {
  resetSurfaceStoreCache,
  resolveTranscriptSurfaceHomes,
  useThreadSurfaceUi,
  type TranscriptItemLike,
} from './surfaceStore';

describe('surfaceStore & surfaceIpc', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetSurfaceStoreCache();
  });

  it('persists pin/unpin state per thread in localStorage and manages expand/collapse', () => {
    const { result, unmount } = renderHook(() => useThreadSurfaceUi('thread-1'));

    expect(result.current.pinnedIds).toEqual([]);
    expect(result.current.activePinnedId).toBeNull();
    expect(result.current.expandedId).toBeNull();

    act(() => {
      result.current.pinSurface('arch-diagram');
      result.current.pinSurface('schema-erd');
    });

    expect(result.current.pinnedIds).toEqual(['arch-diagram', 'schema-erd']);
    expect(result.current.activePinnedId).toBe('schema-erd');
    expect(result.current.isPinned('arch-diagram')).toBe(true);

    act(() => {
      result.current.selectPinnedSurface('arch-diagram');
      result.current.expandSurface('arch-diagram');
    });
    expect(result.current.activePinnedId).toBe('arch-diagram');
    expect(result.current.isExpanded('arch-diagram')).toBe(true);

    act(() => {
      result.current.collapseSurface();
    });
    expect(result.current.expandedId).toBeNull();

    // Unmount and reset memory cache to verify localStorage rehydration
    unmount();
    resetSurfaceStoreCache();

    const rehydrated = renderHook(() => useThreadSurfaceUi('thread-1'));
    expect(rehydrated.result.current.pinnedIds).toEqual(['arch-diagram', 'schema-erd']);
    expect(rehydrated.result.current.activePinnedId).toBe('arch-diagram');

    act(() => {
      rehydrated.result.current.unpinSurface('arch-diagram');
    });
    expect(rehydrated.result.current.pinnedIds).toEqual(['schema-erd']);
    expect(rehydrated.result.current.activePinnedId).toBe('schema-erd');
  });

  it('resolves latest live transcript homes and marks older versions as superseded', () => {
    const items: TranscriptItemLike[] = [
      { kind: 'user', text: 'Draw the architecture' },
      {
        kind: 'tool',
        toolName: 'kite_show',
        detail: JSON.stringify({ id: 'arch', kind: 'diagram', spec: { nodes: [] } }),
      },
      {
        kind: 'tool',
        toolName: 'kite_show',
        status: 'failed',
        detail: JSON.stringify({ id: 'arch', kind: 'diagram', spec: { nodes: [] } }),
      },
      {
        kind: 'tool',
        toolName: 'mcp_kite-dispatch_kite_show',
        detail: JSON.stringify({ pane: 'metrics', blocks: [{ type: 'stats', items: [] }] }),
      },
      {
        kind: 'tool',
        toolName: 'call_mcp_tool',
        detail: JSON.stringify({
          ToolName: 'kite_show',
          Arguments: { id: 'arch', action: 'update', patch: { nodes: [] } },
        }),
      },
      {
        kind: 'tool',
        toolName: 'read_file',
        detail: JSON.stringify({ path: 'README.md' }),
      },
    ];

    const homes = resolveTranscriptSurfaceHomes(items);
    expect(homes.size).toBe(3);

    // Index 1 was superseded by index 4
    expect(homes.get(1)).toEqual({
      isHome: false,
      latestItemIndex: 4,
      pane: 'arch',
      versionHint: 1,
    });
    // Index 2 failed so it is ignored
    expect(homes.has(2)).toBe(false);
    // Index 3 is the live home for 'metrics'
    expect(homes.get(3)).toEqual({
      isHome: true,
      latestItemIndex: 3,
      pane: 'metrics',
      versionHint: 1,
    });
    // Index 4 is the live home for 'arch' (v2)
    expect(homes.get(4)).toEqual({
      isHome: true,
      latestItemIndex: 4,
      pane: 'arch',
      versionHint: 2,
    });
  });

  it('caches Agent UI mode in localStorage and emits mode/composer window events', async () => {
    const modeListener = vi.fn();
    const composerListener = vi.fn();
    window.addEventListener(AGENT_UI_MODE_CHANGED_EVENT, modeListener);
    window.addEventListener(INSERT_COMPOSER_TEXT_EVENT, composerListener);

    expect(await getAgentUiMode()).toBe('proactive');
    const updated = await setAgentUiMode('asked');
    expect(updated).toBe('asked');
    expect(await getAgentUiMode()).toBe('asked');
    expect(modeListener).toHaveBeenCalledTimes(1);

    requestInsertComposerText({ threadId: 't-1', text: 'Explain API Gateway' });
    expect(composerListener).toHaveBeenCalledTimes(1);

    window.removeEventListener(AGENT_UI_MODE_CHANGED_EVENT, modeListener);
    window.removeEventListener(INSERT_COMPOSER_TEXT_EVENT, composerListener);
  });
});
