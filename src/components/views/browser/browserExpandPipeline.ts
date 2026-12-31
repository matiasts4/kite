import {
  boundsExpandOutward,
  intersectBoundsInward,
  sameBounds,
  type BrowserBounds,
} from './browserGeometry';

export interface ExpandPipelineItem {
  target: { surfaceId: string };
  bounds: BrowserBounds;
  generation: number;
}

interface DeferredOutwardExpand<T extends ExpandPipelineItem> {
  request: T;
  enqueuedAtMs: number;
  framesRemaining: number;
}

// Wait 2 future rAFs (>=18ms) after DOM layout commits before outward HWND expansion so
// parent Chromium DWM paints the moved divider bar first with zero overshoot on 60Hz/120Hz.
export const OUTWARD_EXPAND_PAINT_FRAMES = 2;
export const OUTWARD_EXPAND_MIN_PAINT_MS = 18;
const SAME_FRAME_COALESCE_WINDOW_MS = 3;
const MAX_DEFERRED_EXPAND_QUEUE = 12;

export function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export class OutwardExpandPipeline<T extends ExpandPipelineItem> {
  private queue: DeferredOutwardExpand<T>[] = [];
  private rafId: number | null = null;

  constructor(
    private readonly now: () => number,
    private readonly getGeneration: () => number,
    private readonly isActive: () => boolean,
    private readonly onFlushReady: (request: T) => void
  ) {}

  clear(): void {
    this.queue = [];
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  clampInward(limitBounds: BrowserBounds, appliedBounds: BrowserBounds | null): void {
    if (this.queue.length === 0) return;
    const nextQueue: DeferredOutwardExpand<T>[] = [];
    for (const entry of this.queue) {
      const clamped = intersectBoundsInward(entry.request.bounds, limitBounds);
      if (clamped === null) continue;
      if (appliedBounds !== null && !boundsExpandOutward(appliedBounds, clamped)) continue;
      nextQueue.push({
        ...entry,
        request: { ...entry.request, bounds: clamped },
      });
    }
    this.queue = nextQueue;
    if (this.queue.length === 0) {
      this.clear();
    }
  }

  enqueue(request: T): void {
    const now = this.now();
    const tail = this.queue[this.queue.length - 1];
    if (
      tail !== undefined &&
      tail.request.generation === request.generation &&
      tail.request.target.surfaceId === request.target.surfaceId &&
      sameBounds(tail.request.bounds, request.bounds)
    ) {
      // Exact same target bounds already committed in an earlier frame; preserve its countdown.
      this.scheduleFrame();
      return;
    }

    if (tail !== undefined && now - tail.enqueuedAtMs < SAME_FRAME_COALESCE_WINDOW_MS) {
      // Coalesce multiple notifications (e.g. drag event + ResizeObserver) within the same frame.
      tail.request = request;
      tail.enqueuedAtMs = now;
      tail.framesRemaining = OUTWARD_EXPAND_PAINT_FRAMES;
    } else {
      this.queue.push({
        request,
        enqueuedAtMs: now,
        framesRemaining: OUTWARD_EXPAND_PAINT_FRAMES,
      });
      if (this.queue.length > MAX_DEFERRED_EXPAND_QUEUE) {
        this.queue.splice(0, this.queue.length - MAX_DEFERRED_EXPAND_QUEUE);
      }
    }
    this.scheduleFrame();
  }

  private scheduleFrame(): void {
    if (this.rafId !== null || this.queue.length === 0) return;
    if (typeof requestAnimationFrame !== 'function') return;
    this.rafId = requestAnimationFrame((frameTime) => {
      this.rafId = null;
      this.flushFrame(frameTime);
    });
  }

  private flushFrame(frameTime: number): void {
    if (!this.isActive() || this.queue.length === 0) {
      this.clear();
      return;
    }
    const now = this.now();
    const generation = this.getGeneration();
    const rafClockAligned =
      typeof frameTime === 'number' &&
      Number.isFinite(frameTime) &&
      Math.abs(now - frameTime) < 250;

    let ready: T | null = null;
    const remaining: DeferredOutwardExpand<T>[] = [];
    for (const entry of this.queue) {
      if (entry.request.generation !== generation) continue;
      // Guard against same-frame rAF ordering: when dragRaf runs earlier in the same vsync
      // frame as an already-scheduled expand rAF, frameTime <= enqueuedAtMs.
      if (rafClockAligned && frameTime <= entry.enqueuedAtMs) {
        remaining.push(entry);
        continue;
      }
      entry.framesRemaining -= 1;
      const effectiveNow = rafClockAligned ? Math.max(now, frameTime) : now;
      const elapsedMs = effectiveNow - entry.enqueuedAtMs;
      if (entry.framesRemaining <= 0 && elapsedMs >= OUTWARD_EXPAND_MIN_PAINT_MS) {
        ready = entry.request;
      } else {
        remaining.push(entry);
      }
    }
    this.queue = remaining;

    if (ready !== null) {
      this.onFlushReady(ready);
    }

    if (this.queue.length > 0) {
      this.scheduleFrame();
    }
  }
}
