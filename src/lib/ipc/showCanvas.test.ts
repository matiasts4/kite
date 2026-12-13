import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteShowView,
  exportShowBrowserPage,
  getShowVersion,
  getShowView,
  listShowVersions,
  listShowViews,
  normalizeShowBlock,
  normalizeShowView,
  OPEN_SHOW_PANE_EVENT,
  readShowLocalHtml,
  readShowLocalImage,
  requestOpenShowPane,
  runShowLogCommand,
  SHOW_UPDATED_EVENT,
  submitShowAnswer,
  subscribeShowUpdated,
  upsertShowView,
} from './showCanvas';
import { clearShowViewsCache, useThreadShowViews } from '../show/showStore';
import type { ShowUpdatedEventPayload, ShowViewSpec } from '../show/types';

function makeView(pane: string, updatedAt: number, threadId = 'thread-1'): ShowViewSpec {
  return {
    pane,
    title: `Title ${pane}`,
    threadId,
    placement: 'right',
    at: updatedAt - 10,
    updatedAt,
    version: 1,
    versionCount: 1,
    blocks: [{ type: 'markdown', body: `Body for ${pane}` }],
  };
}

describe('showCanvas IPC & showStore', () => {
  const invokeMock = vi.fn();

  beforeEach(() => {
    invokeMock.mockReset();
    clearShowViewsCache();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown })
      .__TAURI_EVENT_PLUGIN_INTERNALS__;
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown })
      .__TAURI_EVENT_PLUGIN_INTERNALS__;
    vi.restoreAllMocks();
  });

  it('returns clean empty defaults for reads outside Tauri and passes URLs through', async () => {
    expect(await listShowViews('thread-1')).toEqual([]);
    expect(await getShowView('thread-1', 'metrics')).toBeNull();
    expect(await listShowVersions('thread-1', 'metrics')).toEqual([]);
    expect(await getShowVersion('thread-1', 'metrics', 1)).toBeNull();
    expect(await readShowLocalImage('https://example.com/a.png')).toBe(
      'https://example.com/a.png'
    );
    expect(await readShowLocalImage('/tmp/local.png')).toBe('/tmp/local.png');
  });

  const installTauriMock = () => {
    (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: typeof invokeMock;
          transformCallback: (cb: unknown) => number;
          unregisterCallback: () => void;
        };
        __TAURI_EVENT_PLUGIN_INTERNALS__?: {
          unregisterListener: (event: string, id: number) => void;
        };
      }
    ).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
      transformCallback: () => 1,
      unregisterCallback: () => {},
    };
    (
      window as unknown as {
        __TAURI_EVENT_PLUGIN_INTERNALS__: {
          unregisterListener: (event: string, id: number) => void;
        };
      }
    ).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => {},
    };
  };

  it('invokes all show_* Tauri commands with normalized parameters and propagates errors', async () => {
    installTauriMock();

    const view = makeView('kpi-board', 5000);
    invokeMock.mockResolvedValueOnce([view]);
    expect(await listShowViews('  thread-1  ')).toEqual([view]);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'show_list_views',
      { threadId: 'thread-1' },
      undefined
    );

    invokeMock.mockResolvedValueOnce(view);
    expect(await getShowView('thread-1', 'kpi-board')).toEqual(view);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'show_get_view',
      { threadId: 'thread-1', pane: 'kpi-board' },
      undefined
    );

    invokeMock.mockResolvedValueOnce({ view, created: true, updated: false });
    await upsertShowView({
      pane: 'kpi-board',
      title: 'Title kpi-board',
      threadId: 'thread-1',
      blocks: view.blocks,
    });
    expect(invokeMock).toHaveBeenLastCalledWith(
      'show_upsert_view',
      {
        input: {
          pane: 'kpi-board',
          title: 'Title kpi-board',
          threadId: 'thread-1',
          blocks: view.blocks,
        },
      },
      undefined
    );

    invokeMock.mockResolvedValueOnce(true);
    expect(await deleteShowView('thread-1', 'kpi-board')).toBe(true);

    invokeMock.mockResolvedValueOnce({
      view,
      dispatched: true,
      formattedMessage: 'Selected option 1',
    });
    await submitShowAnswer({
      threadId: 'thread-1',
      pane: 'kpi-board',
      blockIndex: 0,
      kind: 'choice',
      optionIndex: 0,
    });

    invokeMock.mockResolvedValueOnce({
      command: 'git status',
      exitCode: 0,
      stdout: 'clean',
      stderr: '',
      lines: ['clean'],
      truncated: false,
      timedOut: false,
      ranAt: 5001,
      approved: true,
    });
    await runShowLogCommand({
      threadId: 'thread-1',
      pane: 'kpi-board',
      blockIndex: 0,
      command: 'git status',
      approved: true,
    });

    invokeMock.mockResolvedValueOnce({
      pane: 'kpi-board',
      threadId: 'thread-1',
      url: 'file:///tmp/kpi-board.html',
    });
    await exportShowBrowserPage('thread-1', 'kpi-board');

    invokeMock.mockResolvedValueOnce('data:image/png;base64,AAA');
    expect(await readShowLocalImage('C:\\images\\shot.png')).toBe(
      'data:image/png;base64,AAA'
    );

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invokeMock.mockRejectedValueOnce(new Error('Validation failed at /blocks/0'));
    await expect(listShowViews('thread-1')).rejects.toThrow('Validation failed');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('normalizes version & versionCount and invokes show_list_versions / show_get_version safely', async () => {
    const fallbackView = normalizeShowView({
      pane: 'p1',
      title: 'T',
      threadId: 'th-1',
      placement: 'right',
      at: 100,
      updatedAt: 200,
      blocks: [],
    });
    expect(fallbackView.version).toBe(1);
    expect(fallbackView.versionCount).toBe(1);

    const snakeView = normalizeShowView({
      pane: 'p1',
      title: 'T',
      threadId: 'th-1',
      placement: 'right',
      at: 100,
      updatedAt: 200,
      version: 2,
      version_count: 4,
      blocks: [],
    } as unknown as ShowViewSpec);
    expect(snakeView.version).toBe(2);
    expect(snakeView.versionCount).toBe(4);

    installTauriMock();

    invokeMock.mockResolvedValueOnce([
      {
        version: 2,
        title: 'v2 title',
        updated_at: 2000,
        block_count: 2,
        block_types: ['stats', 'invalid_kind', 'chart'],
      },
      {
        version: 1,
        title: 'v1 title',
        updatedAt: 1000,
        blockCount: 1,
        blockTypes: ['markdown'],
      },
    ]);

    const summaries = await listShowVersions('  thread-1 ', '  kpi-board ');
    expect(invokeMock).toHaveBeenLastCalledWith(
      'show_list_versions',
      { threadId: 'thread-1', pane: 'kpi-board' },
      undefined
    );
    expect(summaries).toEqual([
      {
        version: 2,
        title: 'v2 title',
        updatedAt: 2000,
        blockCount: 2,
        blockTypes: ['stats', 'chart'],
      },
      {
        version: 1,
        title: 'v1 title',
        updatedAt: 1000,
        blockCount: 1,
        blockTypes: ['markdown'],
      },
    ]);

    invokeMock.mockResolvedValueOnce({
      pane: 'kpi-board',
      title: 'v1 title',
      threadId: 'thread-1',
      placement: 'right',
      at: 900,
      updatedAt: 1000,
      version: 1,
      versionCount: 2,
      blocks: [{ type: 'markdown', text: 'Snap' }],
    });

    const snap = await getShowVersion('thread-1', 'kpi-board', 1);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'show_get_version',
      { threadId: 'thread-1', pane: 'kpi-board', version: 1 },
      undefined
    );
    expect(snap).toMatchObject({
      version: 1,
      versionCount: 2,
      blocks: [{ type: 'markdown', body: 'Snap' }],
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invokeMock.mockRejectedValueOnce(new Error('History read error'));
    expect(await listShowVersions('thread-1', 'kpi-board')).toEqual([]);
    invokeMock.mockRejectedValueOnce(new Error('Snapshot missing'));
    expect(await getShowVersion('thread-1', 'kpi-board', 1)).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('normalizes Rust MCP wire blocks (text, tuple charts, resolved_patch, string compare/answered) seamlessly', () => {
    const rawView = {
      pane: 'quota-overview',
      title: 'Quota Overview',
      threadId: 'thread-9',
      placement: 'right' as const,
      at: 1000,
      updatedAt: 2000,
      blocks: [
        { type: 'markdown', text: 'Hello **world**' },
        {
          type: 'chart',
          kind: 'line',
          columns: ['day', 'calls'],
          rows: [
            ['Mon', 120],
            ['Tue', 240],
          ],
          show_values: true,
        },
        { type: 'blueprint', text: 'flowchart TD\nA-->B', updated_at: 2500 },
        { type: 'compare', before: '/tmp/a.png', after: '/tmp/b.png' },
        { type: 'diff', repo: '/repo', resolved_patch: 'diff --git a/x b/x' },
        {
          type: 'choice',
          prompt: 'Pick one',
          options: [{ label: 'Alpha' }, { label: 'Beta' }],
          answered: 'Alpha',
        },
      ],
    } as unknown as ShowViewSpec;

    const normalized = normalizeShowView(rawView);
    expect(normalized.blocks[0]).toMatchObject({ type: 'markdown', body: 'Hello **world**' });
    expect(normalized.blocks[1]).toMatchObject({
      type: 'chart',
      x: 'day',
      y: ['calls'],
      showValues: true,
      rows: [
        { day: 'Mon', calls: 120 },
        { day: 'Tue', calls: 240 },
      ],
    });
    expect(normalized.blocks[2]).toMatchObject({
      type: 'blueprint',
      code: 'flowchart TD\nA-->B',
      updatedAt: 2500,
    });
    expect(normalized.blocks[3]).toMatchObject({
      type: 'compare',
      before: { src: '/tmp/a.png', label: 'Antes' },
      after: { src: '/tmp/b.png', label: 'Después' },
    });
    expect(normalized.blocks[4]).toMatchObject({
      type: 'diff',
      patch: 'diff --git a/x b/x',
    });
    expect(normalized.blocks[5]).toMatchObject({
      type: 'choice',
      answered: expect.objectContaining({ label: 'Alpha' }),
    });
  });

  it('subscribes to kite-show-updated and dispatches requestOpenShowPane events', () => {
    const received: ShowUpdatedEventPayload[] = [];
    const unsub = subscribeShowUpdated((p) => received.push(p));

    const payload: ShowUpdatedEventPayload = {
      threadId: 'thread-1',
      pane: 'chart-1',
      action: 'upsert',
      view: makeView('chart-1', 9000),
      updatedAt: 9000,
    };
    window.dispatchEvent(new CustomEvent(SHOW_UPDATED_EVENT, { detail: payload }));
    expect(received).toEqual([payload]);

    unsub();
    window.dispatchEvent(new CustomEvent(SHOW_UPDATED_EVENT, { detail: payload }));
    expect(received).toHaveLength(1);

    const openEvents: Array<{ threadId?: string; pane?: string }> = [];
    const onOpen = (e: Event) => {
      openEvents.push((e as CustomEvent<{ threadId?: string; pane?: string }>).detail);
    };
    window.addEventListener(OPEN_SHOW_PANE_EVENT, onOpen);
    requestOpenShowPane({ threadId: 'thread-1', pane: 'chart-1' });
    window.removeEventListener(OPEN_SHOW_PANE_EVENT, onOpen);
    expect(openEvents).toEqual([{ threadId: 'thread-1', pane: 'chart-1' }]);
  });

  it('manages per-thread cached views and live event updates in useThreadShowViews', async () => {
    installTauriMock();

    const older = makeView('older-pane', 1000);
    const newer = makeView('newer-pane', 2000);
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'show_list_views') return [older, newer];
      if (cmd === 'show_delete_view') return true;
      return 1;
    });

    const { result, unmount } = renderHook(() => useThreadShowViews('thread-1'));
    await waitFor(() => expect(result.current.views).toHaveLength(2));

    expect(result.current.views.map((v) => v.pane)).toEqual(['newer-pane', 'older-pane']);
    expect(result.current.activePane).toBe('newer-pane');

    act(() => {
      requestOpenShowPane({ threadId: 'thread-1', pane: 'older-pane' });
    });
    expect(result.current.activePane).toBe('older-pane');

    const added = makeView('live-pane', 3000);
    act(() => {
      window.dispatchEvent(
        new CustomEvent<ShowUpdatedEventPayload>(SHOW_UPDATED_EVENT, {
          detail: {
            threadId: 'thread-1',
            pane: 'live-pane',
            action: 'upsert',
            view: added,
            updatedAt: 3000,
          },
        })
      );
    });

    expect(result.current.views[0].pane).toBe('live-pane');
    expect(result.current.activePane).toBe('live-pane');

    invokeMock.mockResolvedValueOnce(true);
    await act(async () => {
      await result.current.removeView('live-pane');
    });
    expect(result.current.views.some((v) => v.pane === 'live-pane')).toBe(false);
    unmount();
  });

  it('normalizes prototype blocks, reads confined local HTML, and submits prototype answers', async () => {
    await expect(readShowLocalHtml('C:/show/index.html')).rejects.toThrow(
      'Local prototype HTML loading requires the desktop runtime.'
    );

    const normalized = normalizeShowBlock({
      type: 'prototype',
      title: 'Pricing',
      path: 'C:/show/pricing.html',
      screenshot_path: 'C:/show/pricing.png',
      screenshot_url: 'https://example.com/pricing.png',
      viewport: 'tablet',
      width: 768,
      height: 900,
      project_id: 'proj-1',
      screen_id: 'scr-1',
      variant_label: 'V1',
      allow_external_assets: true,
    });

    expect(normalized).toEqual({
      type: 'prototype',
      title: 'Pricing',
      htmlPath: 'C:/show/pricing.html',
      screenshotPath: 'C:/show/pricing.png',
      screenshotUrl: 'https://example.com/pricing.png',
      viewport: 'tablet',
      width: 768,
      height: 900,
      projectId: 'proj-1',
      screenId: 'scr-1',
      variantLabel: 'V1',
      allowExternalAssets: true,
    });

    installTauriMock();
    invokeMock.mockResolvedValueOnce('<html><body>Ok</body></html>');
    await expect(readShowLocalHtml('C:/show/pricing.html')).resolves.toBe(
      '<html><body>Ok</body></html>'
    );
    expect(invokeMock).toHaveBeenLastCalledWith(
      'show_read_local_html',
      { path: 'C:/show/pricing.html' },
      undefined
    );

    const view = makeView('proto-pane', 7000);
    invokeMock.mockResolvedValueOnce({
      view,
      dispatched: true,
      formattedMessage: 'Feedback sent',
    });

    const ans = await submitShowAnswer({
      threadId: 'thread-1',
      pane: 'proto-pane',
      blockIndex: 0,
      kind: 'prototype',
      prototypeAction: 'feedback',
      prototypeLabel: 'V1',
      note: 'Use rounded cards',
      screenId: 'scr-1',
      variantLabel: 'V1',
      htmlPath: 'C:/show/pricing.html',
    });

    expect(ans.dispatched).toBe(true);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'show_submit_answer',
      {
        request: {
          threadId: 'thread-1',
          pane: 'proto-pane',
          blockIndex: 0,
          answerType: 'prototype',
          label: 'V1',
          value: {
            action: 'feedback',
            note: 'Use rounded cards',
            screenId: 'scr-1',
            variantLabel: 'V1',
            htmlPath: 'C:/show/pricing.html',
          },
        },
      },
      undefined
    );
  });
});
