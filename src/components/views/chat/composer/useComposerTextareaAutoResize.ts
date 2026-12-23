import { useLayoutEffect, useRef, type RefObject } from 'react';

export interface UseComposerTextareaAutoResizeParams {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  threadId: string;
  draftProse: string;
  composerValue: string;
  showLiveSpeech: boolean;
  onHeightChange?: () => void;
}

const DEFAULT_MIN_HEIGHT = 52;
const DEFAULT_MAX_HEIGHT = 220;

/**
 * Dynamically resizes the composer textarea while locking its parent container during
 * measurement so collapsing to 'auto' never expands the sibling flex transcript or clamps
 * scrollTop. Tracks thread changes inside useLayoutEffect (never a passive useEffect) and
 * checks inline style.height directly so an empty textarea cannot stay stuck tall after
 * mounting or switching into a multi-line draft.
 */
export function useComposerTextareaAutoResize({
  textareaRef,
  threadId,
  draftProse,
  composerValue,
  showLiveSpeech,
  onHeightChange,
}: UseComposerTextareaAutoResizeParams): void {
  const onHeightChangeRef = useRef(onHeightChange);
  onHeightChangeRef.current = onHeightChange;
  const prevHeightRef = useRef<number | null>(null);
  const prevThreadIdRef = useRef<string>(threadId);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const sameThread = prevThreadIdRef.current === threadId;
    if (!composerValue && el.value.length === 0) {
      const prevH = prevHeightRef.current;
      const inlineHeight = el.style.height;
      const inlinePx = inlineHeight ? Number.parseFloat(inlineHeight) : Number.NaN;
      const collapsedFromTall =
        (sameThread && prevH !== null && prevH !== DEFAULT_MIN_HEIGHT) ||
        (Number.isFinite(inlinePx) && inlinePx > DEFAULT_MIN_HEIGHT);
      if (inlineHeight !== '') {
        el.style.height = '';
      }
      if (sameThread && collapsedFromTall) {
        onHeightChangeRef.current?.();
      }
      prevThreadIdRef.current = threadId;
      prevHeightRef.current = DEFAULT_MIN_HEIGHT;
      return;
    }
    const prevScrollTop = el.scrollTop;
    const computed = typeof window !== 'undefined' ? window.getComputedStyle(el) : null;
    const minH = Math.max(
      DEFAULT_MIN_HEIGHT,
      Number.parseFloat(computed?.minHeight ?? '') || DEFAULT_MIN_HEIGHT,
    );
    const parsedMaxH = Number.parseFloat(computed?.maxHeight ?? '');
    const maxH = Number.isFinite(parsedMaxH) && parsedMaxH > minH ? parsedMaxH : DEFAULT_MAX_HEIGHT;

    const host = el.parentElement;
    const hostComputedHeight =
      host && typeof window !== 'undefined'
        ? Number.parseFloat(window.getComputedStyle(host).height)
        : Number.NaN;
    const lockedHostHeight =
      Number.isFinite(hostComputedHeight) && hostComputedHeight > 0
        ? hostComputedHeight
        : (host?.offsetHeight ?? 0);
    const prevHostMinHeight = host ? host.style.minHeight : '';

    let measuredHeight = minH;
    let nextHeight = minH;
    if (host && lockedHostHeight > 0) {
      host.style.minHeight = `${lockedHostHeight}px`;
    }
    try {
      el.style.height = 'auto';
      measuredHeight = el.scrollHeight;
      nextHeight = Math.min(maxH, Math.max(minH, measuredHeight));
      el.style.height = `${nextHeight}px`;
      if (measuredHeight > nextHeight) {
        const atLiveEdge =
          document.activeElement !== el ||
          (el.selectionStart ?? el.value.length) >= Math.max(0, el.value.length - 1);
        if (showLiveSpeech && atLiveEdge) {
          el.scrollTop = el.scrollHeight;
        } else if (prevScrollTop > 0) {
          el.scrollTop = prevScrollTop;
        }
      }
    } finally {
      if (host && lockedHostHeight > 0) {
        host.style.minHeight = prevHostMinHeight;
      }
    }

    if (sameThread && prevHeightRef.current !== null && prevHeightRef.current !== nextHeight) {
      onHeightChangeRef.current?.();
    }
    prevThreadIdRef.current = threadId;
    prevHeightRef.current = nextHeight;
  }, [textareaRef, draftProse, composerValue, showLiveSpeech, threadId]);
}
