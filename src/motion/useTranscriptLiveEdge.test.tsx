import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { useTranscriptLiveEdge } from './useTranscriptMotion';

type Callback = () => void;
const observers: Array<{ cb: Callback; disconnect: ReturnType<typeof vi.fn>; targets: Element[] }> = [];

class FakeResizeObserver {
  disconnect = vi.fn();
  targets: Element[] = [];
  constructor(cb: Callback) {
    observers.push({ cb, disconnect: this.disconnect, targets: this.targets });
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  unobserve() {}
}

function Harness({
  mounted,
  edge = true,
  threadId = 'thread-1',
  contentKey,
  followTrigger,
  overflowPauseMinPx,
  onPauseChange,
}: {
  mounted: boolean;
  edge?: boolean;
  threadId?: string;
  contentKey?: unknown;
  followTrigger?: unknown;
  overflowPauseMinPx?: number;
  onPauseChange?: (paused: boolean) => void;
}) {
  const transcriptRef = useRef<HTMLDivElement>(null);
  const atLiveEdgeRef = useRef(edge);
  const { handleScroll, scrollToBottom, pauseLiveEdge, syncLiveEdge } = useTranscriptLiveEdge(
    transcriptRef,
    threadId,
    atLiveEdgeRef,
    {
      contentKey,
      followTrigger,
      overflowPauseMinPx,
      onPauseChange,
    },
  );
  return mounted ? (
    <>
      <div
        data-testid="scroller"
        className="chat-transcript"
        ref={transcriptRef}
        onScroll={handleScroll}
      >
        <div className="chat-transcript__column" />
      </div>
      <button type="button" data-testid="sync" onClick={syncLiveEdge} />
      <button type="button" data-testid="jump-bottom" onClick={scrollToBottom} />
      <button type="button" data-testid="pause" onClick={pauseLiveEdge} />
    </>
  ) : null;
}

describe('useTranscriptLiveEdge', () => {
  beforeEach(() => {
    observers.length = 0;
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('attaches when the transcript mounts after the thread id was already set', () => {
    const { rerender } = render(<Harness mounted={false} />);
    expect(observers).toHaveLength(0);
    rerender(<Harness mounted />);
    expect(observers).toHaveLength(1);
    expect(observers[0].targets.length).toBeGreaterThanOrEqual(2);
  });

  it('does not re-attach on unrelated re-renders and disconnects on unmount', () => {
    const { rerender, unmount } = render(<Harness mounted />);
    rerender(<Harness mounted />);
    expect(observers).toHaveLength(1);
    unmount();
    expect(observers[0].disconnect).toHaveBeenCalled();
  });

  it('pins to scrollHeight on content updates and scroller resizes without delta drift, and snaps back on followTrigger', () => {
    const onPauseChange = vi.fn();
    let scrollHeight = 500;
    let clientHeight = 300;
    let scrollTop = 0;

    const { getByTestId, rerender } = render(
      <Harness
        mounted
        contentKey="k1"
        followTrigger="u1"
        onPauseChange={onPauseChange}
      />,
    );
    const scroller = getByTestId('scroller');
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    // Simulate content growing while pinned (even when column ResizeObserver has not fired)
    scrollHeight = 820;
    rerender(
      <Harness
        mounted
        contentKey="k2"
        followTrigger="u1"
        onPauseChange={onPauseChange}
      />,
    );
    expect(scrollTop).toBe(520);

    // Simulate scroller shrinking (e.g. composer or ChangedFilesCard expanding)
    clientHeight = 220;
    observers[0].cb();
    expect(scrollTop).toBe(600);

    // Simulate user scrolling up -> pauses auto-scroll
    scrollTop = 100;
    fireEvent.scroll(scroller);
    expect(onPauseChange).toHaveBeenLastCalledWith(true);

    scrollHeight = 980;
    rerender(
      <Harness
        mounted
        contentKey="k3"
        followTrigger="u1"
        onPauseChange={onPauseChange}
      />,
    );
    expect(scrollTop).toBe(100);

    // Sending a new message (followTrigger changes) re-pins to bottom
    rerender(
      <Harness
        mounted
        contentKey="k4"
        followTrigger="u2"
        onPauseChange={onPauseChange}
      />,
    );
    expect(onPauseChange).toHaveBeenLastCalledWith(false);
    expect(scrollTop).toBe(760);
  });

  it('pauses auto-scroll while the user has an active pointer selection inside the transcript', () => {
    let scrollHeight = 800;
    const clientHeight = 300;
    let scrollTop = 500;

    const { getByTestId, rerender } = render(
      <Harness mounted contentKey="k1" followTrigger="u1" />,
    );
    const scroller = getByTestId('scroller');
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    fireEvent.pointerDown(scroller);
    scrollHeight = 1100;
    rerender(<Harness mounted contentKey="k2" followTrigger="u1" />);
    expect(scrollTop).toBe(500);

    fireEvent.pointerUp(window);
    expect(scrollTop).toBe(800);
  });

  it('attaches pointer selection pause listeners when the scroller mounts after draft state', () => {
    const { getByTestId, rerender } = render(<Harness mounted={false} contentKey="draft" />);
    rerender(<Harness mounted contentKey="k1" followTrigger="u1" />);

    const scroller = getByTestId('scroller') as HTMLDivElement;
    let scrollHeight = 800;
    let scrollTop = 500;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 300 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => scrollHeight });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.min(value, Math.max(0, scrollHeight - 300));
      },
    });

    fireEvent.pointerDown(scroller);
    scrollHeight = 1100;
    rerender(<Harness mounted contentKey="k2" followTrigger="u1" />);
    expect(scrollTop).toBe(500);

    fireEvent.pointerUp(window);
    expect(scrollTop).toBe(800);
  });

  it('re-pins synchronously via syncLiveEdge when scroller clientHeight shrinks before ResizeObserver fires', () => {
    const scrollHeight = 820;
    let clientHeight = 300;
    let scrollTop = 520;

    const { getByTestId } = render(
      <Harness mounted contentKey="k1" followTrigger="u1" />,
    );
    const scroller = getByTestId('scroller');
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    // Shrink viewport height (e.g. composer wrapping to a new line) without firing ResizeObserver yet.
    clientHeight = 264;
    fireEvent.click(getByTestId('sync'));
    expect(scrollTop).toBe(556);

    // Once user scrolls up, syncLiveEdge respects paused state and does not snap back.
    scrollTop = 120;
    fireEvent.scroll(scroller);
    clientHeight = 240;
    fireEvent.click(getByTestId('sync'));
    expect(scrollTop).toBe(120);
  });

  it('ignores unrelated document selectionchange events and only resumes pinning after a transcript selection clears', () => {
    let scrollHeight = 800;
    const clientHeight = 300;
    let scrollTop = 480;
    const scrollWrites: number[] = [];

    const { getByTestId, rerender } = render(
      <Harness mounted contentKey="k1" followTrigger="u1" />,
    );
    const scroller = getByTestId('scroller');
    const column = scroller.querySelector('.chat-transcript__column') as HTMLDivElement;
    const textNode = document.createTextNode('assistant reply');
    column.appendChild(textNode);

    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollWrites.push(val);
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    let selectionState: { isCollapsed: boolean; rangeCount: number; anchorNode: Node | null; focusNode: Node | null } = {
      isCollapsed: true,
      rangeCount: 0,
      anchorNode: null,
      focusNode: null,
    };
    const getSelectionSpy = vi
      .spyOn(window, 'getSelection')
      .mockImplementation(() => selectionState as unknown as Selection);

    // Unrelated selectionchange (e.g. caret moving in the composer textarea) must not touch scrollTop.
    document.dispatchEvent(new Event('selectionchange'));
    expect(scrollWrites).toHaveLength(0);
    expect(scrollTop).toBe(480);

    // Selecting text inside the transcript pauses auto-scroll during content growth.
    selectionState = {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: textNode,
      focusNode: textNode,
    };
    document.dispatchEvent(new Event('selectionchange'));
    scrollHeight = 1000;
    rerender(<Harness mounted contentKey="k2" followTrigger="u1" />);
    expect(scrollWrites).toHaveLength(0);
    expect(scrollTop).toBe(480);

    // Clearing the transcript selection resumes pinning to the latest bottom edge.
    selectionState = {
      isCollapsed: true,
      rangeCount: 0,
      anchorNode: null,
      focusNode: null,
    };
    document.dispatchEvent(new Event('selectionchange'));
    expect(scrollWrites).toEqual([1000]);
    expect(scrollTop).toBe(700);

    getSelectionSpy.mockRestore();
  });

  it('skips ResizeObserver work when mounted inside a hidden mode-layer', () => {
    const HiddenHarness = () => {
      const transcriptRef = useRef<HTMLDivElement>(null);
      const atLiveEdgeRef = useRef(true);
      const { handleScroll } = useTranscriptLiveEdge(transcriptRef, 'thread-hidden', atLiveEdgeRef);
      return (
        <div className="mode-layer" aria-hidden={true}>
          <div className="chat-transcript" ref={transcriptRef} onScroll={handleScroll}>
            <div className="chat-transcript__column" />
          </div>
        </div>
      );
    };

    render(<HiddenHarness />);
    expect(observers).toHaveLength(0);
  });

  it('holds the live edge across multi-frame programmatic scroll settlement and late scrollHeight expansion', () => {
    const onPauseChange = vi.fn();
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    let scrollHeight = 600;
    const clientHeight = 300;
    let scrollTop = 300;

    const { getByTestId, rerender } = render(
      <Harness mounted contentKey="k1" onPauseChange={onPauseChange} />,
    );
    const scroller = getByTestId('scroller');
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    // Programmatic pin to 1000 -> scrollTop becomes 700
    scrollHeight = 1000;
    rerender(<Harness mounted contentKey="k2" onPauseChange={onPauseChange} />);
    expect(scrollTop).toBe(700);

    // Late layout growth happens BEFORE Chromium flushes the async scroll event
    scrollHeight = 1350;
    fireEvent.scroll(scroller);

    // Programmatic guard treats the matching scrollTop as programmatic and catches up to new bottom
    expect(scrollTop).toBe(1050);
    expect(onPauseChange).not.toHaveBeenCalledWith(true);
  });

  it('cancels pending programmatic scroll guard immediately on upward wheel input', () => {
    const onPauseChange = vi.fn();
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    let scrollHeight = 600;
    const clientHeight = 300;
    let scrollTop = 300;

    const { getByTestId, rerender } = render(
      <Harness mounted contentKey="k1" onPauseChange={onPauseChange} />,
    );
    const scroller = getByTestId('scroller');
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    scrollHeight = 1000;
    rerender(<Harness mounted contentKey="k2" onPauseChange={onPauseChange} />);
    expect(scrollTop).toBe(700);

    // User wheels upward before the 2-rAF guard clears
    fireEvent.wheel(scroller, { deltaY: -40 });
    scrollTop = 200;
    fireEvent.scroll(scroller);
    expect(onPauseChange).toHaveBeenLastCalledWith(true);

    // Subsequent growth does not pull the user back down
    scrollHeight = 1200;
    rerender(<Harness mounted contentKey="k3" onPauseChange={onPauseChange} />);
    expect(scrollTop).toBe(200);
  });

  it('supports pauseLiveEdge and scrollToBottom with stale selection reset and post-paint settle', () => {
    const onPauseChange = vi.fn();
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    let scrollHeight = 1200;
    const clientHeight = 300;
    let scrollTop = 900;

    const { getByTestId, rerender } = render(
      <Harness mounted contentKey="k1" overflowPauseMinPx={48} onPauseChange={onPauseChange} />,
    );
    const scroller = getByTestId('scroller');
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    // Explicit pause (e.g. TurnRail click or Show earlier) pauses live edge
    fireEvent.click(getByTestId('pause'));
    expect(onPauseChange).toHaveBeenLastCalledWith(true);

    scrollTop = 100;
    scrollHeight = 1400;
    rerender(
      <Harness mounted contentKey="k2" overflowPauseMinPx={48} onPauseChange={onPauseChange} />,
    );
    expect(scrollTop).toBe(100);

    // Even if a stale pointerdown left pointerSelecting active, scrollToBottom clears it and pins
    fireEvent.pointerDown(scroller);
    rafQueue.length = 0;
    fireEvent.click(getByTestId('jump-bottom'));
    expect(onPauseChange).toHaveBeenLastCalledWith(false);
    expect(scrollTop).toBe(1100);

    // Late post-paint height increase is picked up by the settle rAF
    scrollHeight = 1600;
    while (rafQueue.length > 0) {
      rafQueue.shift()?.(16);
    }
    expect(scrollTop).toBe(1300);
  });

  it('ignores scroll notifications when clientHeight is zero (hidden layer)', () => {
    const onPauseChange = vi.fn();
    let scrollHeight = 1000;
    let clientHeight = 300;
    let scrollTop = 700;

    const { getByTestId, rerender } = render(
      <Harness mounted contentKey="k1" onPauseChange={onPauseChange} />,
    );
    const scroller = getByTestId('scroller');
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    // Simulate switching mode layer -> hidden geometry reports clientHeight 0
    clientHeight = 0;
    scrollTop = 0;
    fireEvent.scroll(scroller);
    expect(onPauseChange).not.toHaveBeenCalledWith(true);

    // Returning to visible mode keeps live edge pinned
    clientHeight = 300;
    scrollHeight = 1200;
    rerender(<Harness mounted contentKey="k2" onPauseChange={onPauseChange} />);
    expect(scrollTop).toBe(900);
  });

  it('re-pins to the bottom when a retained surface host is reparented across slots and fires kite:retained-surface-attached', () => {
    const onPauseChange = vi.fn();
    let scrollHeight = 1600;
    const clientHeight = 400;
    let scrollTop = 1200;

    const { getByTestId, rerender } = render(
      <div data-testid="slot-a">
        <div className="workbench-retained-surface" data-resource-key="primary-chat-singleton">
          <Harness mounted threadId="thread-a" contentKey="k1" onPauseChange={onPauseChange} />
        </div>
      </div>,
    );

    const scroller = getByTestId('scroller');
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    // Tick 1: Switch to thread-b while still inside slot-a; live edge pins to bottom.
    scrollHeight = 1800;
    rerender(
      <div data-testid="slot-a">
        <div className="workbench-retained-surface" data-resource-key="primary-chat-singleton">
          <Harness mounted threadId="thread-b" contentKey="b1" onPauseChange={onPauseChange} />
        </div>
      </div>,
    );
    expect(scrollTop).toBe(1400);

    // Tick 2: RetainedSurfaceHost detaches into display:none parking and attaches into slot-b
    // without changing SingleThreadPane props; Chromium resets scrollTop to 0 during reparenting.
    const slotB = document.createElement('div');
    document.body.appendChild(slotB);
    const parking = document.createElement('div');
    parking.hidden = true;
    parking.setAttribute('aria-hidden', 'true');
    parking.style.display = 'none';
    document.body.appendChild(parking);
    const retainedHost = scroller.closest('.workbench-retained-surface') as HTMLDivElement;

    try {
      retainedHost.setAttribute('aria-hidden', 'true');
      parking.appendChild(retainedHost);
      scrollTop = 0;

      retainedHost.setAttribute('aria-hidden', 'false');
      slotB.appendChild(retainedHost);
      window.dispatchEvent(
        new CustomEvent('kite:retained-surface-attached', {
          detail: { resourceKey: 'primary-chat-singleton' },
        }),
      );

      expect(scrollTop).toBe(1400);
      expect(onPauseChange).not.toHaveBeenCalledWith(true);

      // A queued browser clamp scroll event at scrollTop=0 right after re-attach must not unpin.
      fireEvent.scroll(scroller);
      expect(onPauseChange).not.toHaveBeenCalledWith(true);
    } finally {
      slotB.remove();
      parking.remove();
    }
  });

  it('ignores kite:retained-surface-attached when scrolled up or for a different resourceKey', () => {
    const onPauseChange = vi.fn();
    const scrollHeight = 1600;
    const clientHeight = 400;
    let scrollTop = 1200;

    const { getByTestId } = render(
      <div className="workbench-retained-surface" data-resource-key="primary-chat-singleton">
        <Harness mounted threadId="thread-a" contentKey="k1" overflowPauseMinPx={48} onPauseChange={onPauseChange} />
      </div>,
    );

    const scroller = getByTestId('scroller');
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    // Unrelated surface re-attach never pokes this scroller even while pinned.
    scrollTop = 0;
    window.dispatchEvent(
      new CustomEvent('kite:retained-surface-attached', {
        detail: { resourceKey: 'terminal:other-pane' },
      }),
    );
    expect(scrollTop).toBe(0);

    // Explicitly paused (user scrolled up) must not be yanked back down on re-attach.
    fireEvent.click(getByTestId('pause'));
    scrollTop = 240;
    window.dispatchEvent(
      new CustomEvent('kite:retained-surface-attached', {
        detail: { resourceKey: 'primary-chat-singleton' },
      }),
    );
    expect(scrollTop).toBe(240);
  });

  it('attaches ResizeObserver and pins to bottom when a thread switches while parked and later re-attaches', () => {
    let scrollHeight = 1500;
    const clientHeight = 400;
    let scrollTop = 0;

    const { getByTestId } = render(
      <div
        className="workbench-retained-surface"
        data-resource-key="primary-chat-singleton"
        aria-hidden="true"
        style={{ display: 'none' }}
      >
        <Harness mounted threadId="thread-parked" contentKey="p1" />
      </div>,
    );

    const scroller = getByTestId('scroller');
    const retainedHost = scroller.closest('.workbench-retained-surface') as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    expect(observers).toHaveLength(0);

    retainedHost.setAttribute('aria-hidden', 'false');
    retainedHost.style.display = 'flex';
    window.dispatchEvent(
      new CustomEvent('kite:retained-surface-attached', {
        detail: { resourceKey: 'primary-chat-singleton' },
      }),
    );

    expect(scrollTop).toBe(1100);
    expect(observers.length).toBe(1);

    scrollHeight = 1900;
    observers[0]!.cb();
    expect(scrollTop).toBe(1500);
  });

  it('supports passive native scroll listeners, coalesces multi-tick frames, and deduplicates onPauseChange transitions', async () => {
    const {
      createTranscriptPauseChannel,
      JumpToLatestButton,
    } = await import('../components/views/chat/pane/JumpToLatestButton');

    const onPauseChange = vi.fn();
    const channel = createTranscriptPauseChannel(false);
    let parentRenderCount = 0;

    let scrollHeight = 1200;
    const clientHeight = 300;
    let scrollTop = 900;

    function PassiveHarness() {
      parentRenderCount += 1;
      const transcriptRef = useRef<HTMLDivElement>(null);
      const atLiveEdgeRef = useRef(true);
      const { scrollToBottom } = useTranscriptLiveEdge(
        transcriptRef,
        'thread-passive',
        atLiveEdgeRef,
        {
          contentKey: 'p-1',
          passiveScroll: true,
          onPauseChange: (paused) => {
            onPauseChange(paused);
            channel.setPaused(paused);
          },
        },
      );
      return (
        <div>
          <div data-testid="passive-scroller" className="chat-transcript" ref={transcriptRef}>
            <div className="chat-transcript__column" />
          </div>
          <JumpToLatestButton channel={channel} label="Jump to latest" onClick={scrollToBottom} />
        </div>
      );
    }

    const { getByTestId, queryByTestId } = render(<PassiveHarness />);
    const scroller = getByTestId('passive-scroller');
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    const initialRenders = parentRenderCount;
    expect(queryByTestId('thread-jump-latest')).toBeNull();

    // Scroll away multiple times -> JumpToLatestButton mounts, onPauseChange fires ONCE, parent renders ZERO extra times
    scrollTop = 200;
    fireEvent.scroll(scroller);
    scrollTop = 180;
    fireEvent.scroll(scroller);
    scrollTop = 150;
    fireEvent.scroll(scroller);

    expect(onPauseChange).toHaveBeenCalledTimes(1);
    expect(onPauseChange).toHaveBeenLastCalledWith(true);
    expect(getByTestId('thread-jump-latest')).toBeInTheDocument();
    expect(parentRenderCount).toBe(initialRenders);

    // Clicking Jump to latest scrolls to bottom and unmounts JumpToLatestButton without re-rendering parent
    fireEvent.click(getByTestId('thread-jump-latest'));
    expect(scrollTop).toBe(900);
    expect(queryByTestId('thread-jump-latest')).toBeNull();
    expect(parentRenderCount).toBe(initialRenders);
  });
});
