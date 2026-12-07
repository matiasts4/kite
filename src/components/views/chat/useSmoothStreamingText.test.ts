import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SMOOTH_STREAM_BYPASS_CHARS,
  SMOOTH_STREAM_MIN_FRAME_MS,
  useSmoothStreamingText,
} from './useSmoothStreamingText';

describe('useSmoothStreamingText', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses ~30fps frame interval (33ms) and 2,500-char bypass threshold', () => {
    expect(SMOOTH_STREAM_MIN_FRAME_MS).toBe(33);
    expect(SMOOTH_STREAM_BYPASS_CHARS).toBe(2_500);
  });

  it('defers commits before SMOOTH_STREAM_MIN_FRAME_MS and advances once >= 33ms elapses', () => {
    let nextId = 1;
    let fakeNow = 100;
    const frames = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id);
    });

    const stepFrame = (deltaMs: number) => {
      const first = frames.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      frames.delete(id);
      fakeNow += deltaMs;
      act(() => {
        cb(fakeNow);
      });
      return true;
    };

    const fullText = 'Streaming smooth text output across animation frames.';
    const { result } = renderHook(() =>
      useSmoothStreamingText(fullText, true, { animateInitial: true })
    );

    const initialLen = result.current.length;
    expect(initialLen).toBeGreaterThan(0);
    expect(initialLen).toBeLessThan(fullText.length);

    // First frame commits immediately (no prior commit timestamp)
    expect(stepFrame(16)).toBe(true);
    const afterFirstLen = result.current.length;
    expect(afterFirstLen).toBeGreaterThan(initialLen);

    // 16ms later (< 33ms) -> deferred, no state update
    expect(stepFrame(16)).toBe(true);
    expect(result.current.length).toBe(afterFirstLen);

    // Another 20ms later (total 36ms >= 33ms) -> advances
    expect(stepFrame(20)).toBe(true);
    expect(result.current.length).toBeGreaterThan(afterFirstLen);
  });

  it('bypasses smooth reveal synchronously once targetText exceeds SMOOTH_STREAM_BYPASS_CHARS', () => {
    const hugeText = 'X'.repeat(SMOOTH_STREAM_BYPASS_CHARS + 1);
    const { result } = renderHook(() =>
      useSmoothStreamingText(hugeText, true, { animateInitial: true })
    );
    expect(result.current).toBe(hugeText);
  });
});
