import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';

export interface UseTranscriptFullHistoryOptions {
  threadId: string;
  displayedRowsLength: number;
  hasEarlierItems: boolean;
  transcriptRef: RefObject<HTMLDivElement>;
  pauseLiveEdge: () => void;
  setVisibleLimit: Dispatch<SetStateAction<number>>;
  onEnsureFullHydrated?: () => void | Promise<void>;
  onFallbackLoadEarlier?: () => void | Promise<void>;
}

/**
 * Coordinates one-click full conversation loading across both frontend row windowing
 * and backend tail-sliced hydration while anchoring scroll position before paint.
 */
export function useTranscriptFullHistory({
  threadId,
  displayedRowsLength,
  hasEarlierItems,
  transcriptRef,
  pauseLiveEdge,
  setVisibleLimit,
  onEnsureFullHydrated,
  onFallbackLoadEarlier,
}: UseTranscriptFullHistoryOptions) {
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadingEarlierRef = useRef(false);
  const scrollAnchorHeightRef = useRef<number | null>(null);
  const activeThreadIdRef = useRef(threadId);
  activeThreadIdRef.current = threadId;

  useEffect(() => {
    loadingEarlierRef.current = false;
    setLoadingEarlier(false);
    scrollAnchorHeightRef.current = null;
  }, [threadId]);

  useLayoutEffect(() => {
    const prevHeight = scrollAnchorHeightRef.current;
    const el = transcriptRef.current;
    if (prevHeight === null || !el) return;
    const diff = el.scrollHeight - prevHeight;
    if (diff > 0) {
      el.scrollTop += diff;
      scrollAnchorHeightRef.current = el.scrollHeight;
    }
    if (!hasEarlierItems && !loadingEarlier) {
      scrollAnchorHeightRef.current = null;
    }
  }, [displayedRowsLength, hasEarlierItems, loadingEarlier, threadId, transcriptRef]);

  const showAllMessages = useCallback(() => {
    pauseLiveEdge();
    const el = transcriptRef.current;
    if (el && el.scrollHeight > 0 && scrollAnchorHeightRef.current === null) {
      scrollAnchorHeightRef.current = el.scrollHeight;
    }
    setVisibleLimit(Number.POSITIVE_INFINITY);
    const hydrate = onEnsureFullHydrated ?? onFallbackLoadEarlier;
    if (!hasEarlierItems || !hydrate || loadingEarlierRef.current) {
      return;
    }
    const targetThreadId = threadId;
    loadingEarlierRef.current = true;
    setLoadingEarlier(true);
    void Promise.resolve(hydrate()).finally(() => {
      if (activeThreadIdRef.current === targetThreadId) {
        loadingEarlierRef.current = false;
        setLoadingEarlier(false);
      }
    });
  }, [
    pauseLiveEdge,
    transcriptRef,
    setVisibleLimit,
    hasEarlierItems,
    onEnsureFullHydrated,
    onFallbackLoadEarlier,
    threadId,
  ]);

  const ensureAllVisible = useCallback(() => {
    scrollAnchorHeightRef.current = null;
    setVisibleLimit(Number.POSITIVE_INFINITY);
    const hydrate = onEnsureFullHydrated ?? onFallbackLoadEarlier;
    if (!hasEarlierItems || !hydrate || loadingEarlierRef.current) {
      return;
    }
    const targetThreadId = threadId;
    loadingEarlierRef.current = true;
    setLoadingEarlier(true);
    void Promise.resolve(hydrate()).finally(() => {
      if (activeThreadIdRef.current === targetThreadId) {
        loadingEarlierRef.current = false;
        setLoadingEarlier(false);
      }
    });
  }, [setVisibleLimit, hasEarlierItems, onEnsureFullHydrated, onFallbackLoadEarlier, threadId]);

  return {
    loadingEarlier,
    showAllMessages,
    ensureAllVisible,
  };
}
