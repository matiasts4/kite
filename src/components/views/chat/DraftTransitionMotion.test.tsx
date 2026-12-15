import React, { useRef } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import {
  COMPOSER_DOCK_DURATION_MS,
  MOTION_EASE_OUT_EXPO,
  PROMPT_LAUNCH_DURATION_MS,
  PROMPT_LAUNCH_FALLBACK_OFFSET_PX,
  PROMPT_LAUNCH_MAX_DISTANCE_PX,
  computeComposerDockDeltaY,
  computePromptLaunchDeltaY,
  useDraftAndTurnTransition,
} from './DraftTransitionMotion';

describe('DraftTransitionMotion math helpers', () => {
  it('computes bottom-anchored composer dock deltaY with zero upward snap on multiline collapse', () => {
    // 4-line draft composer main bottom sits at 562px; docked active main bottom sits at 702px
    expect(computeComposerDockDeltaY(562, 702)).toBe(-140);
    // Tiny <2px noise does not trigger a pointless animation
    expect(computeComposerDockDeltaY(701, 702)).toBe(0);
    // Never animates upward when afterBottom <= beforeBottom
    expect(computeComposerDockDeltaY(702, 562)).toBe(0);
  });

  it('computes continuous upward prompt launch deltaY for draft-to-conversation handoff', () => {
    const delta = computePromptLaunchDeltaY({
      bubbleTop: 85,
      bubbleHeight: 42,
      composerTop: 437,
      scrollerBottom: 595,
      enteredFromDraft: true,
    });
    // Starts directly at composerTop (437) and flies up to bubbleTop (85) => +352px
    expect(delta).toBe(352);

    // Tall prompt near bottom of scroller clamps start so top of bubble stays unclipped
    const clampedTall = computePromptLaunchDeltaY({
      bubbleTop: 85,
      bubbleHeight: 160,
      composerTop: 580,
      scrollerBottom: 595,
      enteredFromDraft: true,
    });
    expect(clampedTall).toBeLessThanOrEqual(PROMPT_LAUNCH_MAX_DISTANCE_PX);
    expect(85 + clampedTall).toBeLessThanOrEqual(595 - 48);
  });

  it('computes visible composer-lip launch deltaY for both short and long active-conversation follow-ups', () => {
    // Long scrolled conversation: bubble at top=481 (height=42), scrollerBottom=595, composerTop=595
    const longChatDelta = computePromptLaunchDeltaY({
      bubbleTop: 481,
      bubbleHeight: 42,
      composerTop: 595,
      scrollerBottom: 595,
      enteredFromDraft: false,
    });
    // Starts emerging cleanly from top lip of composer (partially visible above scrollerBottom, >= 24px lift)
    expect(longChatDelta).toBeGreaterThanOrEqual(60);
    expect(481 + longChatDelta).toBeLessThan(595);

    // Short active conversation (1 prior turn): bubble at top=220, composer at bottom=595
    const shortChatDelta = computePromptLaunchDeltaY({
      bubbleTop: 220,
      bubbleHeight: 42,
      composerTop: 595,
      scrollerBottom: 595,
      enteredFromDraft: false,
    });
    expect(shortChatDelta).toBeGreaterThanOrEqual(200);
    expect(shortChatDelta).toBeLessThanOrEqual(PROMPT_LAUNCH_MAX_DISTANCE_PX);

    // Missing composer rect falls back to subtle upward lift
    expect(
      computePromptLaunchDeltaY({
        bubbleTop: 200,
        bubbleHeight: 42,
        composerTop: null,
        scrollerBottom: null,
        enteredFromDraft: false,
      }),
    ).toBe(PROMPT_LAUNCH_FALLBACK_OFFSET_PX);
  });
});

describe('useDraftAndTurnTransition WAAPI choreography', () => {
  let animateSpy: ReturnType<typeof vi.fn>;
  let originalAnimate: typeof Element.prototype.animate;

  beforeEach(() => {
    originalAnimate = Element.prototype.animate;
    animateSpy = vi.fn().mockImplementation(() => ({
      cancel: vi.fn(),
      finish: vi.fn(),
      onfinish: null,
    }));
    Element.prototype.animate = animateSpy;
  });

  afterEach(() => {
    Element.prototype.animate = originalAnimate;
    vi.restoreAllMocks();
  });

  interface HarnessProps {
    threadId: string | null;
    isDraft: boolean;
    userIds: string[];
    reducedMotion?: boolean;
    composerMainRect: { top: number; bottom: number; height: number };
    scrollerBottom?: number;
    bubbleRects?: Record<string, { top: number; height: number }>;
  }

  function TransitionHarness({
    threadId,
    isDraft,
    userIds,
    reducedMotion = false,
    composerMainRect,
    scrollerBottom = 595,
    bubbleRects = {},
  }: HarnessProps) {
    const transcriptRef = useRef<HTMLDivElement>(null);
    const composerRegionRef = useRef<HTMLDivElement>(null);

    const { enteredFromDraft, capturePreSendGeometry } = useDraftAndTurnTransition({
      threadId,
      isDraft,
      userItemIds: userIds,
      reducedMotion,
      transcriptRef,
      composerRegionRef,
    });

    return (
      <div>
        <button type="button" data-testid="capture" onClick={capturePreSendGeometry}>
          capture
        </button>
        <div
          ref={(node) => {
            (transcriptRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
            if (node) {
              node.getBoundingClientRect = () =>
                ({ top: 71, bottom: scrollerBottom, left: 0, right: 800, width: 800, height: scrollerBottom - 71, x: 0, y: 71, toJSON: () => ({}) }) as DOMRect;
            }
          }}
          className="chat-transcript"
          data-entered-from-draft={enteredFromDraft ? 'true' : 'false'}
        >
          <div className="chat-transcript__column" data-testid="transcript-column">
            {userIds.map((id) => {
              const br = bubbleRects[id] ?? { top: 85, height: 42 };
              return (
                <article
                  key={id}
                  data-turn-user-id={id}
                  className="chat-user-row--bubble"
                  ref={(node) => {
                    if (node) {
                      node.getBoundingClientRect = () =>
                        ({ top: br.top, bottom: br.top + br.height, left: 400, right: 760, width: 360, height: br.height, x: 400, y: br.top, toJSON: () => ({}) }) as DOMRect;
                    }
                  }}
                >
                  {id}
                </article>
              );
            })}
          </div>
        </div>
        <div ref={composerRegionRef} data-testid="thread-composer-region">
          <div
            className="kite-composer-main"
            ref={(node) => {
              if (node) {
                node.getBoundingClientRect = () =>
                  ({
                    top: composerMainRect.top,
                    bottom: composerMainRect.bottom,
                    left: 80,
                    right: 760,
                    width: 680,
                    height: composerMainRect.height,
                    x: 80,
                    y: composerMainRect.top,
                    toJSON: () => ({}),
                  }) as DOMRect;
              }
            }}
          />
        </div>
      </div>
    );
  }

  it('launches both composer dock glide and user bubble flight via GPU WAAPI on draft-to-conversation send, and skips replay on materialization', () => {
    const view = render(
      <TransitionHarness
        threadId="draft-1"
        isDraft={true}
        userIds={[]}
        composerMainRect={{ top: 417, bottom: 562, height: 145 }}
      />,
    );

    expect(animateSpy).not.toHaveBeenCalled();

    // Pre-send snapshot (multiline draft composer main bottom=562)
    act(() => {
      view.getByTestId('capture').click();
    });

    // Frame 0 send: draft -> active, composer collapses to 1-line docked at bottom=702, first bubble at top=85
    view.rerender(
      <TransitionHarness
        threadId="draft-1"
        isDraft={false}
        userIds={['u-1']}
        composerMainRect={{ top: 595, bottom: 702, height: 107 }}
        bubbleRects={{ 'u-1': { top: 85, height: 42 } }}
      />,
    );

    // Expect both composer dock glide (-140px bottom-anchored) and bubble launch (+332px from 417->85)
    expect(animateSpy).toHaveBeenCalledTimes(2);
    const [dockCall, bubbleCall] = animateSpy.mock.calls;
    expect(dockCall[0]).toEqual([
      { transform: 'translate3d(0, -140px, 0)' },
      { transform: 'translate3d(0, 0, 0)' },
    ]);
    expect(dockCall[1]).toMatchObject({
      duration: COMPOSER_DOCK_DURATION_MS,
      easing: MOTION_EASE_OUT_EXPO,
    });
    expect(bubbleCall[0]).toEqual([
      { transform: 'translate3d(0, 332px, 0) scale(0.985)', opacity: 1 },
      { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
    ]);
    expect(bubbleCall[1]).toMatchObject({
      duration: PROMPT_LAUNCH_DURATION_MS,
      easing: MOTION_EASE_OUT_EXPO,
    });

    // Materializing draft-1 -> real-1 must NOT replay the launch animation for u-1
    animateSpy.mockClear();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:thread-materialized', { detail: { draftId: 'draft-1', realId: 'real-1' } }),
      );
    });
    view.rerender(
      <TransitionHarness
        threadId="real-1"
        isDraft={false}
        userIds={['u-1']}
        composerMainRect={{ top: 595, bottom: 702, height: 107 }}
        bubbleRects={{ 'u-1': { top: 85, height: 42 } }}
      />,
    );
    expect(animateSpy).not.toHaveBeenCalled();
  });

  it('launches follow-up user bubbles inside an active conversation from the composer top lip without replaying on thread switches', () => {
    const view = render(
      <TransitionHarness
        threadId="real-1"
        isDraft={false}
        userIds={['u-1']}
        composerMainRect={{ top: 595, bottom: 702, height: 107 }}
        bubbleRects={{ 'u-1': { top: 85, height: 42 } }}
      />,
    );

    // Initial hydration of an existing thread must NOT animate existing bubbles
    expect(animateSpy).not.toHaveBeenCalled();

    // User sends follow-up turn u-2 in active conversation
    act(() => {
      view.getByTestId('capture').click();
    });
    view.rerender(
      <TransitionHarness
        threadId="real-1"
        isDraft={false}
        userIds={['u-1', 'u-2']}
        composerMainRect={{ top: 595, bottom: 702, height: 107 }}
        bubbleRects={{ 'u-1': { top: 85, height: 42 }, 'u-2': { top: 481, height: 42 } }}
      />,
    );

    // Composer stays docked (no dock animation), only u-2 bubble launches upward from composer lip!
    expect(animateSpy).toHaveBeenCalledTimes(1);
    const [followupCall] = animateSpy.mock.calls;
    expect(followupCall[0][0].opacity).toBe(1);
    expect(followupCall[0][0].transform).toMatch(/translate3d\(0,\s*\d+px,\s*0\)\s*scale\(0\.985\)/);
    expect(followupCall[1]).toMatchObject({ easing: MOTION_EASE_OUT_EXPO });

    // Column clips vertical overflow only during flight to prevent scrollHeight bounce, then restores
    const columnEl = view.getByTestId('transcript-column');
    expect(columnEl.style.overflowY).toBe('clip');
    const createdAnim = animateSpy.mock.results[0]?.value as { onfinish?: (() => void) | null };
    act(() => {
      createdAnim?.onfinish?.();
    });
    expect(columnEl.style.overflowY).toBe('');

    // Switching to another historical thread must NOT animate its existing user bubbles
    animateSpy.mockClear();
    view.rerender(
      <TransitionHarness
        threadId="real-other"
        isDraft={false}
        userIds={['u-hist-1', 'u-hist-2']}
        composerMainRect={{ top: 595, bottom: 702, height: 107 }}
        bubbleRects={{ 'u-hist-1': { top: 85, height: 42 }, 'u-hist-2': { top: 300, height: 42 } }}
      />,
    );
    expect(animateSpy).not.toHaveBeenCalled();
  });

  it('skips WAAPI animations completely under reducedMotion', () => {
    const view = render(
      <TransitionHarness
        threadId="draft-rm"
        isDraft={true}
        userIds={[]}
        reducedMotion={true}
        composerMainRect={{ top: 417, bottom: 562, height: 145 }}
      />,
    );
    act(() => {
      view.getByTestId('capture').click();
    });
    view.rerender(
      <TransitionHarness
        threadId="draft-rm"
        isDraft={false}
        userIds={['u-rm-1']}
        reducedMotion={true}
        composerMainRect={{ top: 595, bottom: 702, height: 107 }}
        bubbleRects={{ 'u-rm-1': { top: 85, height: 42 } }}
      />,
    );
    expect(animateSpy).not.toHaveBeenCalled();
  });
});
