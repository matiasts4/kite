import { useState, useRef, useCallback, useEffect } from 'react';
import { invokeCommand } from '../../../../lib/ipc';
import { collectFindHitsDetailed, type GridFindHit } from './terminalGridText';
import type { CellSnapshot } from './terminalCanvasTypes';

export interface UseTerminalFindControllerOptions {
  sessionId?: string;
  matrixRef: React.MutableRefObject<CellSnapshot[][]>;
  rowWrappedRef: React.MutableRefObject<boolean[]>;
  pullViewport: (args: { deltaLines?: number; absoluteOffset?: number }) => Promise<void>;
  scheduleRender: () => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  findHitsRef: React.MutableRefObject<GridFindHit[]>;
  findIndexRef: React.MutableRefObject<number>;
  findOpenRef: React.MutableRefObject<boolean>;
  caseSensitive?: boolean;
  useRegex?: boolean;
}

export function useTerminalFindController({
  sessionId,
  matrixRef,
  rowWrappedRef,
  pullViewport,
  scheduleRender,
  inputRef,
  findHitsRef,
  findIndexRef,
  findOpenRef,
  caseSensitive = false,
  useRegex = false,
}: UseTerminalFindControllerOptions) {
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findIndex, setFindIndex] = useState(0);
  const [findCount, setFindCount] = useState(0);
  const [regexError, setRegexError] = useState<string | null>(null);

  const findQueryRef = useRef('');
  const findInputRef = useRef<HTMLInputElement>(null);
  const caseSensitiveRef = useRef(caseSensitive);
  const useRegexRef = useRef(useRegex);
  const prevFindOptsRef = useRef({ caseSensitive, useRegex });

  caseSensitiveRef.current = caseSensitive;
  useRegexRef.current = useRegex;

  useEffect(() => {
    if (findOpen) findInputRef.current?.focus();
  }, [findOpen]);

  useEffect(() => {
    findHitsRef.current = [];
    findQueryRef.current = '';
    findOpenRef.current = false;
    findIndexRef.current = 0;
    setFindOpen(false);
    setFindQuery('');
    setFindIndex(0);
    setFindCount(0);
    setRegexError(null);
  }, [sessionId]);

  const applyFindQuery = useCallback(
    (query: string) => {
      findQueryRef.current = query;
      setFindQuery(query);
      if (!query.trim()) {
        findHitsRef.current = [];
        findIndexRef.current = 0;
        setFindCount(0);
        setFindIndex(0);
        setRegexError(null);
        scheduleRender();
        return;
      }
      const opts = { caseSensitive, useRegex };
      const localResult = collectFindHitsDetailed(
        matrixRef.current,
        rowWrappedRef.current,
        query,
        opts,
      );
      if (localResult.error) {
        findHitsRef.current = [];
        findIndexRef.current = 0;
        setFindCount(0);
        setFindIndex(0);
        setRegexError(localResult.error);
        scheduleRender();
        return;
      }
      setRegexError(null);
      if (localResult.hits.length > 0) {
        findHitsRef.current = localResult.hits;
        setFindCount(localResult.hits.length);
        setFindIndex(0);
        findIndexRef.current = 0;
        scheduleRender();
        return;
      }
      void invokeCommand<{ hits: Array<{ scrollbackOffset: number; row: number; col: number }> }>(
        'find_terminal_text',
        { sessionId, query, limit: 40 },
      )
        .then(async (res) => {
          const isStale = () =>
            findQueryRef.current !== query ||
            caseSensitiveRef.current !== caseSensitive ||
            useRegexRef.current !== useRegex;
          const hit = res?.hits?.[0];
          if (!hit || isStale()) {
            if (!isStale()) {
              findHitsRef.current = [];
              setFindCount(0);
              scheduleRender();
            }
            return;
          }
          await pullViewport({ absoluteOffset: hit.scrollbackOffset });
          if (isStale()) return;
          const nextResult = collectFindHitsDetailed(
            matrixRef.current,
            rowWrappedRef.current,
            query,
            { caseSensitive, useRegex },
          );
          findHitsRef.current = nextResult.hits;
          setRegexError(nextResult.error);
          setFindCount(nextResult.hits.length);
          setFindIndex(0);
          findIndexRef.current = 0;
          scheduleRender();
        })
        .catch(() => {});
    },
    [pullViewport, scheduleRender, sessionId, matrixRef, rowWrappedRef, caseSensitive, useRegex]
  );

  useEffect(() => {
    const changed =
      prevFindOptsRef.current.caseSensitive !== caseSensitive ||
      prevFindOptsRef.current.useRegex !== useRegex;
    prevFindOptsRef.current = { caseSensitive, useRegex };
    if (!changed) return;
    if (!findOpenRef.current || !findQueryRef.current.trim()) {
      setRegexError(null);
      return;
    }
    applyFindQuery(findQueryRef.current);
  }, [caseSensitive, useRegex, applyFindQuery, findOpenRef]);

  const stepFind = useCallback(
    (direction: 1 | -1) => {
      const count = findHitsRef.current.length;
      if (count === 0) return;
      const next = (findIndexRef.current + direction + count) % count;
      findIndexRef.current = next;
      setFindIndex(next);
      scheduleRender();
    },
    [scheduleRender]
  );

  const closeFind = useCallback(() => {
    findOpenRef.current = false;
    findHitsRef.current = [];
    setFindOpen(false);
    setFindCount(0);
    setRegexError(null);
    scheduleRender();
    inputRef.current?.focus();
  }, [scheduleRender, inputRef]);

  const onViewportMetricsFind = useCallback((_depth: number) => {
    if (findOpenRef.current && findQueryRef.current.trim()) {
      const result = collectFindHitsDetailed(
        matrixRef.current,
        rowWrappedRef.current,
        findQueryRef.current,
        { caseSensitive: caseSensitiveRef.current, useRegex: useRegexRef.current },
      );
      findHitsRef.current = result.hits;
      setRegexError((prev) => (prev === result.error ? prev : result.error));
      const count = result.hits.length;
      setFindCount((prev) => (prev === count ? prev : count));
      setFindIndex((prev) => {
        const next = count === 0 ? 0 : Math.min(prev, count - 1);
        findIndexRef.current = next;
        return next;
      });
    }
  }, [matrixRef, rowWrappedRef]);

  return {
    findOpen,
    setFindOpen,
    findQuery,
    findIndex,
    findCount,
    regexError,
    findHitsRef,
    findIndexRef,
    findQueryRef,
    findOpenRef,
    findInputRef,
    applyFindQuery,
    stepFind,
    closeFind,
    onViewportMetricsFind,
  };
}
