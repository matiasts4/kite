import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ChatItem } from '../../../../types';
import { groupTranscriptRows } from '../ChatItemRow';
import { ThreadTurnRail } from '../ThreadTurnRail';
import {
  VIRTUALIZE_ROW_THRESHOLD,
  resetTranscriptVirtualizerCacheForTest,
  useTranscriptVirtualizer,
} from './useTranscriptVirtualizer';

function makeItem(id: string, kind: ChatItem['kind'], text: string): ChatItem {
  return {
    id,
    kind,
    text,
    title: null,
    detail: null,
    status: 'completed',
    streaming: false,
    exitCode: null,
    createdAtUnixMs: 1_760_000_000_000,
    attachments: [],
  };
}

function buildRows(turns: number) {
  const items: ChatItem[] = [];
  for (let i = 1; i <= turns; i += 1) {
    items.push(makeItem(`u-${i}`, 'user', `Prompt number ${i} asking for analysis.`));
    items.push(
      makeItem(
        `a-${i}`,
        'assistant',
        `Response number ${i}: `.padEnd(320, 'detailed engineering context '),
      ),
    );
  }
  return groupTranscriptRows(items);
}

describe('useTranscriptVirtualizer', () => {
  beforeEach(() => {
    resetTranscriptVirtualizerCacheForTest();
  });

  afterEach(() => {
    resetTranscriptVirtualizerCacheForTest();
    vi.restoreAllMocks();
  });

  it('bypasses virtualization for short threads <= threshold and bounds mounted rows for long threads > threshold', async () => {
    const shortRows = buildRows(12); // 24 rows <= 40
    const longRows = buildRows(80); // 160 rows > 40
    expect(shortRows.length).toBeLessThanOrEqual(VIRTUALIZE_ROW_THRESHOLD);
    expect(longRows.length).toBeGreaterThan(VIRTUALIZE_ROW_THRESHOLD);

    let scrollTopVal = 0;
    let clientHeightVal = 640;

    function Harness({
      rows,
      pinnedItemId = null,
    }: {
      rows: ReturnType<typeof groupTranscriptRows>;
      pinnedItemId?: string | null;
    }) {
      const ref = useRef<HTMLDivElement | null>(null);
      const virt = useTranscriptVirtualizer({
        threadId: 'thread-virt-1',
        rows,
        transcriptRef: ref,
        pinnedItemId,
      });

      const visibleSlice = virt.virtualized
        ? rows.slice(virt.startIndex, virt.endIndex + 1)
        : rows;

      return (
        <div>
          <div
            data-testid="scroller"
            ref={(el) => {
              ref.current = el;
              if (el) {
                Object.defineProperty(el, 'clientHeight', {
                  configurable: true,
                  get: () => clientHeightVal,
                });
                Object.defineProperty(el, 'scrollTop', {
                  configurable: true,
                  get: () => scrollTopVal,
                  set: (v: number) => {
                    scrollTopVal = v;
                  },
                });
              }
            }}
          >
            {virt.virtualized && virt.topSpacerPx > 0 ? (
              <div data-testid="top-spacer" style={{ height: virt.topSpacerPx }} />
            ) : null}
            {visibleSlice.map((row) => {
              const key = row.kind === 'item' ? row.item.id : row.id;
              return (
                <div
                  key={key}
                  data-testid="vrow"
                  data-row-key={key}
                  ref={virt.virtualized ? virt.measureRowRef(key) : undefined}
                >
                  {key}
                </div>
              );
            })}
            {virt.virtualized && virt.bottomSpacerPx > 0 ? (
              <div data-testid="bottom-spacer" style={{ height: virt.bottomSpacerPx }} />
            ) : null}
          </div>
          <div data-testid="virtualized-flag">{String(virt.virtualized)}</div>
          <div data-testid="turn-offsets-size">{virt.virtualTurnOffsets?.size ?? 0}</div>
          <button
            type="button"
            data-testid="jump-turn-60"
            onClick={() => virt.scrollToItemId('u-60', 'start')}
          />
        </div>
      );
    }

    // 1. Short chat renders all 24 rows directly with virtualization off
    const { rerender } = render(<Harness rows={shortRows} />);
    expect(screen.getByTestId('virtualized-flag').textContent).toBe('false');
    expect(screen.getAllByTestId('vrow')).toHaveLength(24);

    // 2. Long expanded chat (160 rows) virtualizes down to viewport + overscan (<< 160 DOM rows)
    rerender(<Harness rows={longRows} />);
    expect(screen.getByTestId('virtualized-flag').textContent).toBe('true');
    const mountedInitial = screen.getAllByTestId('vrow');
    expect(mountedInitial.length).toBeLessThan(30);
    expect(mountedInitial.length).toBeGreaterThan(5);
    expect(screen.getByTestId('bottom-spacer')).toBeInTheDocument();
    // All 80 user turns are indexed in virtualTurnOffsets even when unmounted
    expect(screen.getByTestId('turn-offsets-size').textContent).toBe('80');

    // 3. Jumping to unmounted turn #60 updates scrollTop and mounts u-60 immediately
    expect(document.querySelector('[data-row-key="u-60"]')).toBeNull();
    fireEvent.click(screen.getByTestId('jump-turn-60'));
    expect(scrollTopVal).toBeGreaterThan(5000);
    expect(document.querySelector('[data-row-key="u-60"]')).not.toBeNull();
    expect(screen.getByTestId('top-spacer')).toBeInTheDocument();

    // 4. Scrolling back near top releases jump pin and remounts u-1 cleanly while unmounting u-60
    act(() => {
      scrollTopVal = 0;
      fireEvent.scroll(screen.getByTestId('scroller'));
    });
    await waitFor(() => {
      expect(document.querySelector('[data-row-key="u-1"]')).not.toBeNull();
      expect(document.querySelector('[data-row-key="u-60"]')).toBeNull();
    });
  });

  it('tracks active ThreadTurnRail dot from virtualTurnOffsets without DOM sweeps and jumps cleanly to unmounted turns', async () => {
    const items: ChatItem[] = [];
    for (let i = 1; i <= 60; i += 1) {
      items.push(makeItem(`u-${i}`, 'user', `Turn ${i} prompt`));
      items.push(makeItem(`a-${i}`, 'assistant', `Turn ${i} answer `.padEnd(260, 'text ')));
    }
    const rows = groupTranscriptRows(items);
    let scrollTopVal = 0;

    function RailVirtHarness() {
      const ref = useRef<HTMLDivElement | null>(null);
      const virt = useTranscriptVirtualizer({
        threadId: 'thread-rail-virt',
        rows,
        transcriptRef: ref,
      });
      const visibleSlice = virt.virtualized
        ? rows.slice(virt.startIndex, virt.endIndex + 1)
        : rows;
      return (
        <div>
          <ThreadTurnRail
            items={items}
            displayedRowCount={rows.length}
            threadId="thread-rail-virt"
            transcriptRef={ref}
            virtualTurnOffsets={virt.virtualTurnOffsets}
            onScrollToVirtualTurn={(uid) => virt.scrollToItemId(uid, 'start')}
          />
          <div
            data-testid="rail-scroller"
            ref={(el) => {
              ref.current = el;
              if (el) {
                Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 600 });
                Object.defineProperty(el, 'scrollHeight', {
                  configurable: true,
                  get: () => virt.totalHeightPx,
                });
                Object.defineProperty(el, 'scrollTop', {
                  configurable: true,
                  get: () => scrollTopVal,
                  set: (v: number) => {
                    scrollTopVal = v;
                  },
                });
              }
            }}
          >
            {visibleSlice.map((row) => {
              const key = row.kind === 'item' ? row.item.id : row.id;
              return (
                <div
                  key={key}
                  data-row-key={key}
                  data-turn-user-id={row.kind === 'item' && row.item.kind === 'user' ? key : undefined}
                >
                  {key}
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    render(<RailVirtHarness />);
    expect(document.querySelector('[data-turn-user-id="u-50"]')).toBeNull();

    const dots = screen.getAllByRole('listitem');
    expect(dots).toHaveLength(60);

    // Clicking dot #50 scrolls the virtualizer to turn #50 and mounts it
    fireEvent.click(dots[49]!);
    await waitFor(() => {
      expect(scrollTopVal).toBeGreaterThan(4000);
      expect(document.querySelector('[data-turn-user-id="u-50"]')).not.toBeNull();
    });
  });

  it('triggers zero React re-renders while scrolling within the hysteresis overscan buffer and keeps measureRowRef callbacks referentially stable', async () => {
    const longRows = buildRows(80);
    let scrollTopVal = 0;
    let renderCount = 0;
    const capturedRefCallbacks: Array<(node: HTMLDivElement | null) => void> = [];

    function HysteresisHarness() {
      renderCount += 1;
      const ref = useRef<HTMLDivElement | null>(null);
      const virt = useTranscriptVirtualizer({
        threadId: 'thread-hysteresis',
        rows: longRows,
        transcriptRef: ref,
      });
      capturedRefCallbacks.push(virt.measureRowRef('u-1'));
      const visibleSlice = virt.virtualized
        ? longRows.slice(virt.startIndex, virt.endIndex + 1)
        : longRows;
      return (
        <div
          data-testid="hyst-scroller"
          ref={(el) => {
            ref.current = el;
            if (el) {
              Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 640 });
              Object.defineProperty(el, 'scrollTop', {
                configurable: true,
                get: () => scrollTopVal,
                set: (v: number) => {
                  scrollTopVal = v;
                },
              });
            }
          }}
        >
          {visibleSlice.map((row) => {
            const key = row.kind === 'item' ? row.item.id : row.id;
            return (
              <div key={key} ref={virt.measureRowRef(key)}>
                {key}
              </div>
            );
          })}
        </div>
      );
    }

    render(<HysteresisHarness />);
    const settledRenders = renderCount;
    expect(capturedRefCallbacks[0]).toBe(capturedRefCallbacks[capturedRefCallbacks.length - 1]);

    // Multiple small wheel scroll ticks well inside the 1,200px overscan buffer cause ZERO extra React commits
    for (const nextTop of [60, 120, 180, 240, 300, 360]) {
      act(() => {
        scrollTopVal = nextTop;
        fireEvent.scroll(screen.getByTestId('hyst-scroller'));
      });
      await new Promise((r) => requestAnimationFrame(r));
    }

    expect(renderCount).toBe(settledRenders);
  });
});
