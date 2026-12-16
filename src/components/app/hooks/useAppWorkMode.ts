import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WorkMode } from '../../Sidebar';
import { isTauriEnvironment, windowApi } from '../../../lib/ipc';
import { normalizeWorkMode, readSavedWorkMode, writeSavedWorkMode } from '../../../lib/kitePrefs';
import { pulseZedOrb } from '../../../motion/contract';

/**
 * Manages the shell's active work mode (`code` vs `chat`), thread surface (`thread` vs `agent`),
 * first-chat mount flag, and window-ready / mode-persistence side effects.
 */
export function useAppWorkMode() {
  const hadSavedWorkModeRef = useRef<boolean>(readSavedWorkMode() !== null);
  const initialModeState = useMemo(() => normalizeWorkMode(readSavedWorkMode()), []);
  const [workMode, setWorkModeState] = useState<WorkMode>(() => initialModeState.workMode);
  const [threadSurface, setThreadSurfaceState] = useState<'thread' | 'agent'>(
    () => initialModeState.threadSurface,
  );

  const workModeRef = useRef<WorkMode>(workMode);
  workModeRef.current = workMode;
  const threadSurfaceRef = useRef<'thread' | 'agent'>(threadSurface);
  threadSurfaceRef.current = threadSurface;

  const setThreadSurface = useCallback((surface: 'thread' | 'agent') => {
    threadSurfaceRef.current = surface;
    setThreadSurfaceState(surface);
  }, []);

  const setWorkMode = useCallback<React.Dispatch<React.SetStateAction<WorkMode>>>((next) => {
    const resolved = typeof next === 'function' ? next(workModeRef.current) : next;
    let nextWorkMode: 'code' | 'chat';
    if (resolved === 'agent') {
      threadSurfaceRef.current = 'agent';
      setThreadSurfaceState('agent');
      nextWorkMode = 'chat';
    } else {
      nextWorkMode = resolved;
    }
    workModeRef.current = nextWorkMode;
    hadSavedWorkModeRef.current = true;
    writeSavedWorkMode(nextWorkMode);
    setWorkModeState(nextWorkMode);
  }, []);

  const isViewingAgent = workMode === 'chat' && threadSurface === 'agent';

  const [hasOpenedChat, setHasOpenedChat] = useState<boolean>(
    () => workMode === 'chat' && threadSurface === 'thread',
  );

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        void windowApi.ready().catch((err) => {
          console.warn('[App] app_window_ready failed:', err);
        });
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, []);

  useEffect(() => {
    if (workMode === 'chat' && threadSurface === 'thread') {
      setHasOpenedChat(true);
    }
  }, [workMode, threadSurface]);

  useEffect(() => {
    writeSavedWorkMode(workMode === 'code' ? 'code' : 'chat');
  }, [workMode]);

  const skipModeAckRef = useRef(true);
  useLayoutEffect(() => {
    if (skipModeAckRef.current) {
      skipModeAckRef.current = false;
      return;
    }
    pulseZedOrb();
  }, [workMode]);

  return {
    hadSavedWorkModeRef,
    workMode,
    workModeRef,
    setWorkMode,
    threadSurface,
    threadSurfaceRef,
    setThreadSurface,
    isViewingAgent,
    hasOpenedChat,
    setHasOpenedChat,
  };
}
