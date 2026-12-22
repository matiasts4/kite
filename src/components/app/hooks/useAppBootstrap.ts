import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WorkMode } from '../../Sidebar';
import type { ChatThreadSummary } from '../../sidebar/types';
import type { AgentProfile, BootstrapResponse, Workspace } from '../../../types';
import type { KiteThemeCustomizations } from '../../../lib/themeCustomizations';
import { sanitizeThemeCustomizations, THEME_CUSTOMIZATIONS_STORAGE_KEY } from '../../../lib/themeCustomizations';
import { isValidWorkMode, normalizeWorkMode, readKitePref } from '../../../lib/kitePrefs';
import {
  getAuthBootstrap,
  getBootstrap,
  getCreditsBalance,
  isTauriEnvironment,
  listArchivedChats,
  listChatSummaries,
} from '../../../lib/ipc';
import { resolveHeldThreadSelection } from '../../../lib/newThreadRequest';
import { isBrowserTestLane } from '../../../lib/browserTestLane';
import { loadOperatorConfig, saveOperatorConfig } from '../../../lib/operator/operatorConfig';
import { APP_INTRO_MIN_MS } from '../../../motion/contract';
import { releaseBootCover } from '../../../motion/AppIntro';
import { translate } from '../../../lib/i18n';
import { appShellMessages } from '../../../lib/i18n/messages/appShell';

export interface UseAppBootstrapOptions {
  workModeRef: React.MutableRefObject<WorkMode>;
  threadSurfaceRef: React.MutableRefObject<'thread' | 'agent'>;
  hadSavedWorkModeRef: React.MutableRefObject<boolean>;
  selectedAgentId: string | null;
  selectedAgentIdRef: React.MutableRefObject<string | null>;
  isViewingAgent: boolean;
  agents: AgentProfile[];
  setWorkspaces: React.Dispatch<React.SetStateAction<Workspace[]>>;
  setAgents: React.Dispatch<React.SetStateAction<AgentProfile[]>>;
  setThreads: React.Dispatch<React.SetStateAction<ChatThreadSummary[]>>;
  setSelectedThreadId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedWorkspaceId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedAgentId: React.Dispatch<React.SetStateAction<string | null>>;
  setThreadSurface: (surface: 'thread' | 'agent') => void;
  setWorkMode: React.Dispatch<React.SetStateAction<WorkMode>>;
  setSidebarVisible: React.Dispatch<React.SetStateAction<boolean>>;
  setOperatorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  applyTheme: (app: 'light' | 'dark', palette: string) => void;
  updateCustomizations: (next: KiteThemeCustomizations) => void;
}

/**
 * Orchestrates initial app bootstrap, parallel post-bootstrap identity/credits/threads
 * hydration, archived chat count loading, and boot intro dismissal.
 */
export function useAppBootstrap({
  workModeRef,
  threadSurfaceRef,
  hadSavedWorkModeRef,
  selectedAgentId,
  selectedAgentIdRef,
  isViewingAgent,
  agents,
  setWorkspaces,
  setAgents,
  setThreads,
  setSelectedThreadId,
  setSelectedWorkspaceId,
  setSelectedAgentId,
  setThreadSurface,
  setWorkMode,
  setSidebarVisible,
  setOperatorOpen,
  applyTheme,
  updateCustomizations,
}: UseAppBootstrapOptions) {
  const [accountName, setAccountName] = useState<string>('');
  const [accountEmail, setAccountEmail] = useState<string>('');
  const [accountTier, setAccountTier] = useState<string>('');
  const [accountTierPaid, setAccountTierPaid] = useState<boolean>(false);
  const [creditsLabel, setCreditsLabel] = useState<string>('');
  const [archivedCount, setArchivedCount] = useState<number>(0);

  const [loading, setLoading] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('kite.cached_workspaces');
      return !saved;
    } catch {
      return true;
    }
  });
  const [bootstrapDone, setBootstrapDone] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const introStartRef = useRef(Date.now());
  const [introDismissed, setIntroDismissed] = useState(() => isBrowserTestLane());
  const bootReady = (bootstrapDone && !loading) || error != null;
  const bootstrappedRef = useRef(false);

  useEffect(() => {
    if (isBrowserTestLane()) return;
    if (introDismissed || !bootReady) return;
    const elapsed = Date.now() - introStartRef.current;
    const wait = Math.max(0, APP_INTRO_MIN_MS - elapsed);
    const timer = window.setTimeout(() => setIntroDismissed(true), wait);
    return () => window.clearTimeout(timer);
  }, [bootReady, introDismissed]);

  useLayoutEffect(() => {
    if (!introDismissed) return;
    releaseBootCover();
  }, [introDismissed]);

  const loadThreads = useCallback(async () => {
    if (!isTauriEnvironment()) return;
    try {
      const list = await listChatSummaries();
      setThreads(list);
      if (list.length > 0) {
        setSelectedThreadId((prev) => resolveHeldThreadSelection(prev, list.map((t) => t.id)));
      }
      try {
        const currentIsAgent =
          workModeRef.current === 'chat' && threadSurfaceRef.current === 'agent';
        const currentAgentId = selectedAgentIdRef.current;
        const archived = await listArchivedChats(currentIsAgent ? currentAgentId : null);
        setArchivedCount(Array.isArray(archived) ? archived.length : 0);
      } catch {
        setArchivedCount(0);
      }
    } catch (err) {
      console.warn('Failed to load chat summaries:', err);
    }
  }, [selectedAgentIdRef, setSelectedThreadId, setThreads, threadSurfaceRef, workModeRef]);

  useEffect(() => {
    if (!isBrowserTestLane()) return;
    setWorkMode('agent');
    setOperatorOpen(true);
    const antigravity = agents.find((a) => a.engine === 'antigravity');
    if (antigravity) {
      setSelectedAgentId(antigravity.id);
    }
    const opCfg = loadOperatorConfig();
    if (opCfg.activeProvider !== 'local') {
      saveOperatorConfig({ ...opCfg, activeProvider: 'local' });
    }
  }, [agents, setOperatorOpen, setSelectedAgentId, setWorkMode]);

  const loadBootstrap = useCallback(async () => {
    if (!isTauriEnvironment()) {
      setLoading(false);
      setBootstrapDone(true);
      return;
    }

    // Kick off cached/SQLite thread summaries concurrently with bootstrap so the sidebar
    // paints immediately instead of stalling behind bootstrap completion.
    const threadsPromise = loadThreads();

    try {
      const data: BootstrapResponse = await getBootstrap();
      setWorkspaces(data.workspaces || []);
      setAgents(data.agents || []);
      try {
        localStorage.setItem('kite.cached_workspaces', JSON.stringify(data.workspaces || []));
        localStorage.setItem('kite.cached_agents', JSON.stringify(data.agents || []));
      } catch {}

      if (data.preferences) {
        if (
          !bootstrappedRef.current &&
          !hadSavedWorkModeRef.current &&
          isValidWorkMode(data.preferences.workMode) &&
          data.preferences.workMode !== 'code'
        ) {
          const normalizedPref = normalizeWorkMode(data.preferences.workMode);
          setThreadSurface(normalizedPref.threadSurface);
          setWorkMode(normalizedPref.workMode);
        }
        if (typeof data.preferences.sidebarVisible === 'boolean') {
          setSidebarVisible(data.preferences.sidebarVisible);
        }
        if (data.preferences.themeCustomizations) {
          const hasLocalCustomizations = Boolean(
            localStorage.getItem(THEME_CUSTOMIZATIONS_STORAGE_KEY),
          );
          if (!hasLocalCustomizations) {
            updateCustomizations(sanitizeThemeCustomizations(data.preferences.themeCustomizations));
          }
        } else if (data.preferences.appearance) {
          const hasLocalTheme = Boolean(readKitePref('theme'));
          if (!hasLocalTheme) {
            const app = data.preferences.appearance === 'light' ? 'light' : 'dark';
            const pal =
              app === 'light'
                ? data.preferences.lightTheme || 'kite-light'
                : data.preferences.darkTheme || 'kite-dark';
            applyTheme(app, pal);
          }
        }
      }

      if (data.workspaces && data.workspaces.length > 0) {
        setSelectedWorkspaceId((prev) => {
          if (prev && data.workspaces.some((w) => w.id === prev)) {
            return prev;
          }
          const saved = localStorage.getItem('kite.selectedWorkspaceId');
          if (saved && data.workspaces.some((w) => w.id === saved)) {
            return saved;
          }
          return data.preferences?.selectedWorkspaceId &&
            data.workspaces.some((w) => w.id === data.preferences.selectedWorkspaceId)
            ? data.preferences.selectedWorkspaceId
            : data.workspaces[0].id;
        });
      }
      if (data.agents && data.agents.length > 0) {
        setSelectedAgentId(
          (prev) => prev || data.preferences?.selectedAgentId || data.agents[0].id,
        );
      }

      // Reveal UI immediately with 0 latency
      setLoading(false);
      bootstrappedRef.current = true;
      setBootstrapDone(true);
      setError(null);

      // Load identity, credits and threads concurrently in background
      void Promise.allSettled([
        getAuthBootstrap().then((auth) => {
          if (auth?.user?.name) {
            setAccountName(auth.user.name);
          }
          if (auth?.user?.email) {
            setAccountEmail(auth.user.email);
          }
          if (auth?.subscriptionTier) {
            setAccountTier(auth.subscriptionTier.toUpperCase());
            setAccountTierPaid(auth.subscriptionTier !== 'free');
          }
        }),
        getCreditsBalance().then((creds) => {
          if (creds && typeof creds.balance === 'number') {
            setCreditsLabel(creds.balance.toLocaleString());
          }
        }),
        threadsPromise,
      ]);
    } catch (err: any) {
      console.error('Failed to bootstrap Studio:', err);
      setError(err?.message || translate(appShellMessages, 'backendConnectError'));
      setLoading(false);
      setBootstrapDone(true);
    }
  }, [
    applyTheme,
    hadSavedWorkModeRef,
    loadThreads,
    setAgents,
    setSelectedAgentId,
    setSelectedWorkspaceId,
    setSidebarVisible,
    setThreadSurface,
    setWorkMode,
    setWorkspaces,
    updateCustomizations,
  ]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const archivedOwnerId = isViewingAgent ? selectedAgentId : null;
  useEffect(() => {
    if (!bootstrappedRef.current || !isTauriEnvironment()) return;
    let cancelled = false;
    void listArchivedChats(archivedOwnerId)
      .then((archived) => {
        if (!cancelled) {
          setArchivedCount(Array.isArray(archived) ? archived.length : 0);
        }
      })
      .catch(() => {
        if (!cancelled) setArchivedCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [archivedOwnerId]);

  return {
    accountName,
    accountEmail,
    accountTier,
    accountTierPaid,
    creditsLabel,
    archivedCount,
    loading,
    error,
    introDismissed,
    loadThreads,
    loadBootstrap,
  };
}
