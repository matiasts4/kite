import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { isTauriEnvironment } from '../../lib/ipc';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import type { WorkMode } from '../Sidebar';
import type { AgentViewMode } from '../views/AgentsView';
import type { AgentsHubTab } from '../views/agents/AgentsEnvironmentHub';
import { readLastSelectedAgentThread } from '../views/chat/hooks/useChatGridPersistence';
import type { Workspace, AgentProfile } from '../../types';
import type { ChatThreadSummary, WorkspaceSessionTab } from '../sidebar/types';
import type { WorkspaceStageId } from '../../lib/stages/stageRegistry';
import {
  resolveRemoteWorkspaceMode,
  type OpenRemoteWorkspaceDetail,
} from '../../lib/remoteNodeNav';
import { useEffectiveLayoutStructure } from '../../lib/templates/useSurfaceSlot';
import { requestThreadSplit } from '../../lib/threadSplitNav';
import { readCachedSavedGrid } from '../views/chat/hooks/useChatGridPersistence';
import { WORKSPACE_STAGE_SYNCED_EVENT } from '../sidebar/SidebarFooter';
import { isViewportCollapsedOrHidden, readStableViewportWidth } from '../../lib/viewportGuard';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import '../sidebar/sidebar-layout-modes.css';

export const STAGE_ARRANGEMENT_CHANGED_EVENT = 'kite:stage-arrangement-changed';
export const MODE_LAYER_CHANGED_EVENT = 'kite:mode-layer-changed';
const COMPACT_SPLIT_FOLD_WIDTH_PX = 960;

const loadAgentsView = () =>
  import('../views/AgentsView').then((m) => ({ default: m.AgentsView }));
const loadCodeWorkspace = () =>
  import('../code/CodeWorkspace').then((m) => ({ default: m.CodeWorkspace }));
const loadChatView = () =>
  import('../views/ChatView').then((m) => ({ default: m.ChatView }));
const loadRoutinesView = () =>
  import('../views/RoutinesView').then((m) => ({ default: m.RoutinesView }));
const loadCampaignsView = () =>
  import('../views/CampaignsView').then((m) => ({ default: m.CampaignsView }));
const loadCommandCenterStage = () =>
  import('../views/stages/CommandCenterStage').then((m) => ({
    default: m.CommandCenterStage,
  }));
const loadPlansBoardStage = () =>
  import('../views/stages/PlansBoardStage').then((m) => ({
    default: m.PlansBoardStage,
  }));
const loadMarketplaceView = () =>
  import('../views/marketplace/MarketplaceView').then((m) => ({
    default: m.MarketplaceView,
  }));
const loadAgentBoardStage = () =>
  import('../views/stages/AgentBoardStage').then((m) => ({
    default: m.AgentBoardStage,
  }));
const loadReviewStudioStage = () =>
  import('../views/stages/ReviewStudioStage').then((m) => ({
    default: m.ReviewStudioStage,
  }));
const loadRemoteNodeWorkspaceView = () =>
  import('../views/remote/RemoteNodeWorkspaceView').then((m) => ({
    default: m.RemoteNodeWorkspaceView,
  }));
const loadInlineRemoteThreadView = () =>
  import('../views/remote/InlineRemoteThreadView').then((m) => ({
    default: m.InlineRemoteThreadView,
  }));

const AgentsView = lazy(loadAgentsView);
const CodeWorkspace = lazy(loadCodeWorkspace);
const ChatView = lazy(loadChatView);
const RoutinesView = lazy(loadRoutinesView);
const CampaignsView = lazy(loadCampaignsView);
const CommandCenterStage = lazy(loadCommandCenterStage);
const PlansBoardStage = lazy(loadPlansBoardStage);
const MarketplaceView = lazy(loadMarketplaceView);
const AgentBoardStage = lazy(loadAgentBoardStage);
const ReviewStudioStage = lazy(loadReviewStudioStage);
const RemoteNodeWorkspaceView = lazy(loadRemoteNodeWorkspaceView);
const InlineRemoteThreadView = lazy(loadInlineRemoteThreadView);

const StageLoadingFallback: React.FC = () => (
  <div
    style={{
      flex: 1,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'var(--glass-island-bg, var(--pane))',
      height: '100%',
    }}
  >
    <div className="loading-spinner" style={{ width: '24px', height: '24px', borderWidth: '2px' }} />
  </div>
);

export interface AppMainStageProps {
  workMode: WorkMode;
  setWorkMode: (mode: WorkMode) => void;
  threadSurface?: 'thread' | 'agent';
  loading: boolean;
  error: string | null;
  workspaces: Workspace[];
  agents: AgentProfile[];
  setAgents: React.Dispatch<React.SetStateAction<AgentProfile[]>>;
  selectedWorkspaceId: string | null;
  setSelectedWorkspaceId: (id: string | null) => void;
  selectedAgentId: string | null;
  setSelectedAgentId: (id: string | null) => void;
  selectedAgentThreadId?: string | null;
  setSelectedAgentThreadId?: React.Dispatch<React.SetStateAction<string | null>>;
  selectedThreadId: string | null;
  setSelectedThreadId?: (id: string | null) => void;
  agentEditorOpen: boolean;
  setAgentEditorOpen: (open: boolean) => void;
  agentViewMode: AgentViewMode;
  setAgentViewMode: (mode: AgentViewMode) => void;
  agentHubTab?: AgentsHubTab;
  setAgentHubTab?: (tab: AgentsHubTab) => void;
  onTogglePinAgent?: (id: string, pinned: boolean) => void | Promise<void>;
  onDeleteAgent?: (id: string) => void | Promise<void>;
  routinesOpen: boolean;
  setRoutinesOpen: (open: boolean) => void;
  campaignsOpen?: boolean;
  setCampaignsOpen?: (open: boolean) => void;
  initialCampaignId?: string | null;
  marketplaceOpen?: boolean;
  setMarketplaceOpen?: (open: boolean) => void;
  remoteWorkspaceTarget?: OpenRemoteWorkspaceDetail | null;
  onSelectRemoteWorkspaceNode?: (nodeId: string) => void;
  onCloseRemoteWorkspace?: () => void;
  onCampaignDigestCountChange?: (readyCount: number) => void;
  setSettingsOpen: (open: boolean) => void;
  hasOpenedChat: boolean;
  loadBootstrap: () => Promise<void>;
  loadThreads: () => Promise<void>;
  handleAddWorkspace: () => Promise<void>;
  handleCodeSessions: (workspaceId: string, sessions: WorkspaceSessionTab[]) => void;
  requestedCodeTabId: string | null;
  setRequestedCodeTabId: (id: string | null) => void;
  newSessionRequest: number;
  activeWorkspaceStage?: WorkspaceStageId;
  threads?: ChatThreadSummary[];
  onOpenWorkspaceStage?: (stage: WorkspaceStageId) => void;
  onCloseWorkspaceStage?: () => void;
  onMarkThreadRead?: (threadId: string) => void;
}

const AppMainStageInner: React.FC<AppMainStageProps> = ({
  workMode,
  setWorkMode,
  threadSurface,
  loading,
  error,
  workspaces,
  agents,
  setAgents,
  selectedWorkspaceId,
  setSelectedWorkspaceId,
  selectedAgentId,
  setSelectedAgentId,
  selectedAgentThreadId = null,
  setSelectedAgentThreadId,
  selectedThreadId,
  setSelectedThreadId,
  agentEditorOpen,
  setAgentEditorOpen,
  agentViewMode,
  setAgentViewMode,
  agentHubTab = 'agents',
  setAgentHubTab,
  onTogglePinAgent,
  onDeleteAgent,
  routinesOpen,
  setRoutinesOpen,
  campaignsOpen = false,
  setCampaignsOpen,
  initialCampaignId = null,
  marketplaceOpen = false,
  setMarketplaceOpen,
  remoteWorkspaceTarget = null,
  onSelectRemoteWorkspaceNode,
  onCloseRemoteWorkspace,
  onCampaignDigestCountChange,
  setSettingsOpen,
  hasOpenedChat,
  loadBootstrap,
  loadThreads,
  handleAddWorkspace,
  handleCodeSessions,
  requestedCodeTabId,
  setRequestedCodeTabId,
  newSessionRequest,
  activeWorkspaceStage = 'default',
  threads = [],
  onOpenWorkspaceStage,
  onCloseWorkspaceStage,
  onMarkThreadRead,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const effectiveThreadSurface: 'thread' | 'agent' =
    threadSurface ?? (workMode === 'agent' ? 'agent' : 'thread');
  const isAgentSurfaceSelected =
    workMode === 'agent' || (workMode === 'chat' && effectiveThreadSurface === 'agent');
  const isChatSurfaceSelected = workMode === 'chat' && effectiveThreadSurface === 'thread';
  const isCodeSurfaceSelected = workMode === 'code';

  const [hasOpenedAgent, setHasOpenedAgent] = useState<boolean>(() => isAgentSurfaceSelected);
  const [hasOpenedCode, setHasOpenedCode] = useState<boolean>(() => isCodeSurfaceSelected);

  useEffect(() => {
    if (isAgentSurfaceSelected) {
      setHasOpenedAgent(true);
    } else if (isCodeSurfaceSelected) {
      setHasOpenedCode(true);
    }
  }, [isAgentSurfaceSelected, isCodeSurfaceSelected]);

  const hasWarmedPrimaryRef = useRef<boolean>(false);

  useEffect(() => {
    if (
      hasWarmedPrimaryRef.current ||
      !isTauriEnvironment() ||
      (loading && workspaces.length === 0 && agents.length === 0)
    ) {
      return;
    }
    let cancelled = false;
    const warmChunks = () => {
      if (cancelled || hasWarmedPrimaryRef.current) return;
      hasWarmedPrimaryRef.current = true;
      if (isCodeSurfaceSelected) {
        void loadChatView().catch(() => {});
      } else {
        void loadCodeWorkspace().catch(() => {});
      }
    };
    const w = typeof window !== 'undefined'
      ? (window as Window & {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          cancelIdleCallback?: (id: number) => void;
        })
      : null;
    if (w?.requestIdleCallback && w?.cancelIdleCallback) {
      const idleId = w.requestIdleCallback(warmChunks, { timeout: 300 });
      return () => {
        cancelled = true;
        w.cancelIdleCallback!(idleId);
      };
    }
    const timer = window.setTimeout(warmChunks, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [loading, workspaces.length, agents.length, isCodeSurfaceSelected]);

  const selectedAgentIdRef = useRef(selectedAgentId);
  selectedAgentIdRef.current = selectedAgentId;

  const handleAgentSelect = useCallback(
    (id: string) => {
      if (id !== selectedAgentIdRef.current) {
        setSelectedAgentThreadId?.(readLastSelectedAgentThread(id));
      }
      setSelectedAgentId(id);
      setAgentEditorOpen(false);
    },
    [setSelectedAgentThreadId, setSelectedAgentId, setAgentEditorOpen],
  );

  const handleCloseAgentEditor = useCallback(() => {
    setAgentEditorOpen(false);
  }, [setAgentEditorOpen]);

  const handleAgentCreated = useCallback(
    (agent: AgentProfile) => {
      setAgents((prev) => (prev.some((a) => a.id === agent.id) ? prev : [...prev, agent]));
      setSelectedAgentId(agent.id);
      setAgentEditorOpen(false);
    },
    [setAgents, setSelectedAgentId, setAgentEditorOpen],
  );

  const handleAgentUpdated = useCallback(
    (updated: AgentProfile) => {
      setAgents((prev) => prev.map((a) => (a.id === updated.id ? { ...a, ...updated } : a)));
    },
    [setAgents],
  );

  const handleAgentDeleted = useCallback(
    (agentId: string) => {
      setAgents((prev) => {
        const remaining = prev.filter((a) => a.id !== agentId);
        if (selectedAgentIdRef.current === agentId) {
          setSelectedAgentId(remaining[0]?.id ?? null);
        }
        return remaining;
      });
    },
    [setAgents, setSelectedAgentId],
  );

  const handleOpenRoutines = useCallback(() => {
    setRoutinesOpen(true);
    setSettingsOpen(false);
  }, [setRoutinesOpen, setSettingsOpen]);

  const handleTabRequestedHandled = useCallback(() => {
    setRequestedCodeTabId(null);
  }, [setRequestedCodeTabId]);

  const handleCloseRoutines = useCallback(() => {
    setRoutinesOpen(false);
  }, [setRoutinesOpen]);

  const handleCloseCampaigns = useCallback(() => {
    setCampaignsOpen?.(false);
  }, [setCampaignsOpen]);

  const handleOpenCampaignThread = useCallback(
    (threadId: string) => {
      setCampaignsOpen?.(false);
      setSelectedThreadId?.(threadId);
      setWorkMode('chat');
      onMarkThreadRead?.(threadId);
    },
    [setCampaignsOpen, setSelectedThreadId, setWorkMode, onMarkThreadRead]
  );

  const handleCloseMarketplace = useCallback(() => {
    setMarketplaceOpen?.(false);
  }, [setMarketplaceOpen]);

  const handleOpenRoutineThread = useCallback(
    (agentId: string | null | undefined, threadId: string | null | undefined) => {
      setRoutinesOpen(false);
      if (agentId) {
        setSelectedAgentId(agentId);
        setSelectedAgentThreadId?.(threadId ?? null);
        setWorkMode('agent');
        setAgentViewMode('chats');
        if (threadId) onMarkThreadRead?.(threadId);
      } else if (threadId) {
        setSelectedThreadId?.(threadId);
        setWorkMode('chat');
        onMarkThreadRead?.(threadId);
      }
    },
    [
      setRoutinesOpen,
      setSelectedAgentId,
      setSelectedAgentThreadId,
      setWorkMode,
      setAgentViewMode,
      setSelectedThreadId,
      onMarkThreadRead,
    ],
  );

  const remoteWorkspaceOpen = Boolean(remoteWorkspaceTarget?.nodeId);

  useEffect(() => {
    const rafId = window.requestAnimationFrame(() => {
      window.dispatchEvent(
        new CustomEvent(MODE_LAYER_CHANGED_EVENT, {
          detail: {
            workMode,
            effectiveThreadSurface,
            routinesOpen,
            campaignsOpen,
            marketplaceOpen,
            remoteWorkspaceOpen,
          },
        }),
      );
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    workMode,
    effectiveThreadSurface,
    routinesOpen,
    campaignsOpen,
    marketplaceOpen,
    remoteWorkspaceOpen,
  ]);

  const renderFallbackView = () => {
    if (!isTauriEnvironment()) {
      return (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--glass-island-bg, var(--pane))', padding: '32px', height: '100%' }}>
          <div style={{ maxWidth: '440px', width: '100%', background: 'var(--glass-elevated-bg, var(--block-fill))', border: '1px solid var(--glass-border, var(--block-stroke))', borderRadius: 'var(--radius-card)', padding: '24px', boxShadow: 'var(--glass-shadow, var(--shadow-sheet))', textAlign: 'center' }}>
            <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: 'var(--accent-tint)', border: '1px solid var(--accent-tint-strong)', color: 'var(--accent)', margin: '0 auto 16px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect width="20" height="14" x="2" y="3" rx="2" />
                <line x1="8" x2="16" y1="21" y2="21" />
                <line x1="12" x2="12" y1="17" y2="21" />
              </svg>
            </div>
            <h3 style={{ fontSize: 'var(--text-body)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)', marginBottom: '8px' }}>
              {t('desktopWindowTitle')}
            </h3>
            <p style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)', lineHeight: 'var(--leading-body)', marginBottom: '16px' }}>
              {t('desktopWindowDesc')}
            </p>
            <div style={{ background: 'var(--glass-code-bg, #0d1117)', border: '1px solid var(--glass-border, var(--separator))', borderRadius: 'var(--radius-chip)', padding: '12px', fontSize: 'var(--text-mono)', fontFamily: 'var(--font-mono)', color: 'var(--accent)', userSelect: 'all', marginBottom: '16px', textAlign: 'left' }}>
              npm run tauri dev
            </div>
            <p style={{ fontSize: 'var(--text-meta)', color: 'var(--text-faint)', margin: 0 }}>
              {t('desktopWindowNote')}
            </p>
          </div>
        </div>
      );
    }

    if (loading && workspaces.length === 0 && agents.length === 0) {
      return (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--glass-island-bg, var(--pane))', height: '100%' }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
            <div className="loading-spinner" style={{ width: '24px', height: '24px', borderWidth: '2px' }} />
            <span style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)' }}>{t('connectingToKite')}</span>
          </div>
        </div>
      );
    }

    if (error && workspaces.length === 0 && agents.length === 0) {
      return (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--glass-island-bg, var(--pane))', padding: '24px', height: '100%' }}>
          <div className="ui-status-notice ui-status-notice--warning">
            <h3 className="ui-status-notice__title">{t('backendConnectionIssue')}</h3>
            <p className="ui-status-notice__message">{error}</p>
            <button onClick={loadBootstrap} className="primary-button" style={{ marginTop: '16px' }}>
              {t('retryConnection')}
            </button>
          </div>
        </div>
      );
    }

    const fallbackKey = isAgentSurfaceSelected
      ? 'agent'
      : isCodeSurfaceSelected
        ? 'code'
        : 'chat';

    switch (fallbackKey) {
      case 'agent':
        return (
          <Suspense fallback={<StageLoadingFallback />}>
            <AgentsView
              agents={agents}
              workspaceId={selectedWorkspaceId}
              workspaces={workspaces}
              selectedAgentId={selectedAgentId}
              selectedThreadId={selectedAgentThreadId}
              onSelectAgent={(id) => {
                if (id !== selectedAgentId) {
                  setSelectedAgentThreadId?.(readLastSelectedAgentThread(id));
                }
                setSelectedAgentId(id);
                setAgentEditorOpen(false);
              }}
              onSelectAgentThread={setSelectedAgentThreadId}
              agentEditorOpen={agentEditorOpen}
              onCloseAgentEditor={() => setAgentEditorOpen(false)}
              onAgentCreated={(agent) => {
                setAgents((prev) => (prev.some((a) => a.id === agent.id) ? prev : [...prev, agent]));
                setSelectedAgentId(agent.id);
                setAgentEditorOpen(false);
              }}
              onAgentUpdated={(updated) => {
                setAgents((prev) => prev.map((a) => (a.id === updated.id ? { ...a, ...updated } : a)));
              }}
              onAgentDeleted={(agentId) => {
                setAgents((prev) => {
                  const remaining = prev.filter((a) => a.id !== agentId);
                  if (selectedAgentId === agentId) {
                    setSelectedAgentId(remaining[0]?.id ?? null);
                  }
                  return remaining;
                });
              }}
              onTogglePinAgent={onTogglePinAgent}
              onDeleteAgent={onDeleteAgent}
              viewMode={agentViewMode}
              onViewModeChange={setAgentViewMode}
              hubTab={agentHubTab}
              onHubTabChange={setAgentHubTab}
              onOpenRoutines={() => {
                setRoutinesOpen(true);
                setSettingsOpen(false);
              }}
            />
          </Suspense>
        );
      case 'code':
        return (
          <Suspense fallback={<StageLoadingFallback />}>
            <CodeWorkspace
              workspaces={workspaces}
              selectedWorkspaceId={selectedWorkspaceId}
              onSelectWorkspace={setSelectedWorkspaceId}
              onRefresh={loadBootstrap}
              onAddWorkspace={handleAddWorkspace}
              agents={agents}
              selectedAgentId={selectedAgentId}
              onSessionsChange={handleCodeSessions}
              requestedTabId={requestedCodeTabId}
              onTabRequestedHandled={() => setRequestedCodeTabId(null)}
            />
          </Suspense>
        );
      case 'chat':
        return (
          <Suspense fallback={<StageLoadingFallback />}>
            <ChatView
              ownsNewThreadRequests
              workspaceId={selectedWorkspaceId}
              threadId={selectedThreadId}
              agents={agents}
              workspaces={workspaces}
              onThreadsChanged={loadThreads}
            />
          </Suspense>
        );
      default:
        return (
          <Suspense fallback={<StageLoadingFallback />}>
            <AgentsView
              agents={agents}
              workspaceId={selectedWorkspaceId}
              workspaces={workspaces}
              selectedAgentId={selectedAgentId}
              selectedThreadId={selectedAgentThreadId}
              onSelectAgent={(id) => {
                if (id !== selectedAgentId) {
                  setSelectedAgentThreadId?.(readLastSelectedAgentThread(id));
                }
                setSelectedAgentId(id);
                setAgentEditorOpen(false);
              }}
              onSelectAgentThread={setSelectedAgentThreadId}
              agentEditorOpen={agentEditorOpen}
              onCloseAgentEditor={() => setAgentEditorOpen(false)}
              onAgentCreated={(agent) => {
                setAgents((prev) => (prev.some((a) => a.id === agent.id) ? prev : [...prev, agent]));
                setSelectedAgentId(agent.id);
                setAgentEditorOpen(false);
              }}
              onAgentUpdated={(updated) => {
                setAgents((prev) => prev.map((a) => (a.id === updated.id ? { ...a, ...updated } : a)));
              }}
              onAgentDeleted={(agentId) => {
                setAgents((prev) => {
                  const remaining = prev.filter((a) => a.id !== agentId);
                  if (selectedAgentId === agentId) {
                    setSelectedAgentId(remaining[0]?.id ?? null);
                  }
                  return remaining;
                });
              }}
              onTogglePinAgent={onTogglePinAgent}
              onDeleteAgent={onDeleteAgent}
              viewMode={agentViewMode}
              onViewModeChange={setAgentViewMode}
              hubTab={agentHubTab}
              onHubTabChange={setAgentHubTab}
              onOpenRoutines={() => {
                setRoutinesOpen(true);
                setSettingsOpen(false);
              }}
            />
          </Suspense>
        );
    }
  };

  const isCustomStageActive =
    !routinesOpen &&
    !campaignsOpen &&
    !marketplaceOpen &&
    !remoteWorkspaceOpen &&
    (activeWorkspaceStage === 'command-center' ||
      activeWorkspaceStage === 'plans-board' ||
      activeWorkspaceStage === 'agent-board' ||
      activeWorkspaceStage === 'review-studio');
  const isAgentLayerVisible =
    isAgentSurfaceSelected &&
    !routinesOpen &&
    !campaignsOpen &&
    !marketplaceOpen &&
    !remoteWorkspaceOpen &&
    !isCustomStageActive;
  const isCodeLayerVisible =
    isCodeSurfaceSelected &&
    !routinesOpen &&
    !campaignsOpen &&
    !marketplaceOpen &&
    !remoteWorkspaceOpen &&
    !isCustomStageActive;
  const isChatLayerVisible =
    isChatSurfaceSelected &&
    !routinesOpen &&
    !campaignsOpen &&
    !marketplaceOpen &&
    !remoteWorkspaceOpen &&
    !isCustomStageActive;

  const activeWorkspace = workspaces.find((ws) => ws.id === selectedWorkspaceId) ?? workspaces[0] ?? null;

  const handleOpenThreadFromStage = useCallback(
    (threadId: string) => {
      onCloseWorkspaceStage?.();
      setSelectedThreadId?.(threadId);
      setWorkMode('chat');
      onMarkThreadRead?.(threadId);
    },
    [onCloseWorkspaceStage, setSelectedThreadId, setWorkMode, onMarkThreadRead]
  );

  const { stageArrangement, readingMeasure } = useEffectiveLayoutStructure();
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    readStableViewportWidth(1366)
  );
  const lastSeededSplitPairRef = useRef<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => {
      if (isViewportCollapsedOrHidden()) return;
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener('resize', handleResize);
    document.addEventListener('visibilitychange', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', handleResize);
    };
  }, []);

  const isFocusedMeasure = readingMeasure === 'focused';
  const isSplitPair = stageArrangement === 'split-pair';
  const isSplitPairFolded = isSplitPair && viewportWidth <= COMPACT_SPLIT_FOLD_WIDTH_PX;

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-active-workspace-stage', activeWorkspaceStage);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(WORKSPACE_STAGE_SYNCED_EVENT, {
          detail: { stageId: activeWorkspaceStage },
        })
      );
    }
  }, [activeWorkspaceStage]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent(STAGE_ARRANGEMENT_CHANGED_EVENT, {
        detail: {
          arrangement: stageArrangement,
          readingMeasure,
          folded: isSplitPairFolded,
          workMode,
        },
      })
    );
  }, [stageArrangement, readingMeasure, isSplitPairFolded, workMode]);

  useEffect(() => {
    if (!isSplitPair || isSplitPairFolded) {
      lastSeededSplitPairRef.current = false;
      return;
    }
    if (lastSeededSplitPairRef.current || !isChatLayerVisible) return;
    const openCount = readCachedSavedGrid()?.threadIds?.length ?? 0;
    if (openCount >= 2) {
      lastSeededSplitPairRef.current = true;
      return;
    }
    const candidate = threads.find(
      (t) =>
        t.id !== selectedThreadId &&
        !t.sideChat &&
        !(t.parentThreadId && t.startedByAgent)
    );
    if (candidate) {
      lastSeededSplitPairRef.current = true;
      requestThreadSplit({
        action: 'open-in-split',
        threadId: candidate.id,
        axis: 'vertical',
      });
    }
  }, [isSplitPair, isSplitPairFolded, isChatLayerVisible, threads, selectedThreadId]);

  return (
    <main
      className={`main-pane main-pane--stacked${
        isFocusedMeasure ? ' main-pane--focused-measure' : ''
      }${isSplitPair ? ' main-pane--split-pair' : ''}${
        isSplitPairFolded ? ' main-pane--split-pair-folded' : ''
      }`}
      data-reading-measure={isFocusedMeasure ? 'focused' : undefined}
      data-stage-arrangement={isSplitPair ? 'split-pair' : undefined}
      data-stage-split-folded={isSplitPairFolded ? 'true' : undefined}
    >
      {isTauriEnvironment() &&
      !(loading && workspaces.length === 0 && agents.length === 0) &&
      !(error && workspaces.length === 0 && agents.length === 0) ? (
        <>
          <div
            className={`mode-layer${isAgentLayerVisible ? ' mode-layer--visible' : ''}`}
            aria-hidden={!isAgentLayerVisible}
          >
            {hasOpenedAgent && (
              <ErrorBoundary name="AgentsView">
                <Suspense fallback={<StageLoadingFallback />}>
                  <AgentsView
                    agents={agents}
                    workspaceId={selectedWorkspaceId}
                    workspaces={workspaces}
                    selectedAgentId={selectedAgentId}
                    selectedThreadId={selectedAgentThreadId}
                    onSelectAgent={handleAgentSelect}
                    onSelectAgentThread={setSelectedAgentThreadId}
                    agentEditorOpen={agentEditorOpen}
                    onCloseAgentEditor={handleCloseAgentEditor}
                    onAgentCreated={handleAgentCreated}
                    onAgentUpdated={handleAgentUpdated}
                    onAgentDeleted={handleAgentDeleted}
                    onTogglePinAgent={onTogglePinAgent}
                    onDeleteAgent={onDeleteAgent}
                    viewMode={agentViewMode}
                    onViewModeChange={setAgentViewMode}
                    hubTab={agentHubTab}
                    onHubTabChange={setAgentHubTab}
                    onOpenRoutines={handleOpenRoutines}
                  />
                </Suspense>
              </ErrorBoundary>
            )}
          </div>
          <div
            className={`mode-layer${isCodeLayerVisible ? ' mode-layer--visible' : ''}`}
            aria-hidden={!isCodeLayerVisible}
          >
            {hasOpenedCode && (
              <ErrorBoundary name="CodeWorkspace">
                <Suspense fallback={<StageLoadingFallback />}>
                  <CodeWorkspace
                    workspaces={workspaces}
                    selectedWorkspaceId={selectedWorkspaceId}
                    onSelectWorkspace={setSelectedWorkspaceId}
                    onRefresh={loadBootstrap}
                    onAddWorkspace={handleAddWorkspace}
                    agents={agents}
                    selectedAgentId={selectedAgentId}
                    onSessionsChange={handleCodeSessions}
                    requestedTabId={requestedCodeTabId}
                    onTabRequestedHandled={handleTabRequestedHandled}
                    newSessionRequest={newSessionRequest}
                  />
                </Suspense>
              </ErrorBoundary>
            )}
          </div>
          <div
            className={`mode-layer${isChatLayerVisible ? ' mode-layer--visible' : ''}`}
            aria-hidden={!isChatLayerVisible}
          >
            {hasOpenedChat && (
              <ErrorBoundary name="ChatView">
                <Suspense fallback={<StageLoadingFallback />}>
                  <ChatView
                    ownsNewThreadRequests
                    workspaceId={selectedWorkspaceId}
                    threadId={selectedThreadId}
                    agents={agents}
                    workspaces={workspaces}
                    onThreadsChanged={loadThreads}
                  />
                </Suspense>
              </ErrorBoundary>
            )}
          </div>
          {routinesOpen && (
            <div className="mode-layer mode-layer--visible">
              <div className="main-pane__surface">
                <ErrorBoundary name="RoutinesView">
                  <Suspense fallback={<StageLoadingFallback />}>
                    <RoutinesView
                      workspaceId={selectedWorkspaceId}
                      workspaces={workspaces}
                      onBack={handleCloseRoutines}
                      onOpenThread={handleOpenRoutineThread}
                    />
                  </Suspense>
                </ErrorBoundary>
              </div>
            </div>
          )}
          {campaignsOpen && (
            <div className="mode-layer mode-layer--visible">
              <div className="main-pane__surface">
                <ErrorBoundary name="CampaignsView">
                  <Suspense fallback={<StageLoadingFallback />}>
                    <CampaignsView
                      agents={agents}
                      workspaces={workspaces}
                      workspaceId={selectedWorkspaceId}
                      initialCampaignId={initialCampaignId}
                      onBack={handleCloseCampaigns}
                      onDigestCountChange={onCampaignDigestCountChange}
                      onOpenThread={handleOpenCampaignThread}
                    />
                  </Suspense>
                </ErrorBoundary>
              </div>
            </div>
          )}
          {marketplaceOpen && (
            <div className="mode-layer mode-layer--visible" data-testid="marketplace-stage-layer">
              <div className="main-pane__surface">
                <ErrorBoundary name="MarketplaceView">
                  <Suspense fallback={<StageLoadingFallback />}>
                    <MarketplaceView onClose={handleCloseMarketplace} />
                  </Suspense>
                </ErrorBoundary>
              </div>
            </div>
          )}
          {remoteWorkspaceTarget?.nodeId && (
            resolveRemoteWorkspaceMode(remoteWorkspaceTarget) === 'inline-thread' ? (
              <div
                className="mode-layer mode-layer--visible"
                data-testid="inline-remote-thread-stage-layer"
              >
                <div className="main-pane__surface">
                  <ErrorBoundary name="InlineRemoteThreadView">
                    <Suspense fallback={<StageLoadingFallback />}>
                      <InlineRemoteThreadView
                        nodeId={remoteWorkspaceTarget.nodeId}
                        workspaceId={remoteWorkspaceTarget.workspaceId}
                        threadId={remoteWorkspaceTarget.threadId}
                        initialTab={
                          remoteWorkspaceTarget.tab === 'changes' ||
                          remoteWorkspaceTarget.tab === 'terminal'
                            ? remoteWorkspaceTarget.tab
                            : 'thread'
                        }
                        onClose={() => onCloseRemoteWorkspace?.()}
                      />
                    </Suspense>
                  </ErrorBoundary>
                </div>
              </div>
            ) : (
              <div className="mode-layer mode-layer--visible" data-testid="remote-workspace-stage-layer">
                <div className="main-pane__surface">
                  <ErrorBoundary name="RemoteNodeWorkspaceView">
                    <Suspense fallback={<StageLoadingFallback />}>
                      <RemoteNodeWorkspaceView
                        nodeId={remoteWorkspaceTarget.nodeId}
                        initialWorkspaceId={remoteWorkspaceTarget.workspaceId}
                        initialThreadId={remoteWorkspaceTarget.threadId}
                        initialTab={remoteWorkspaceTarget.tab}
                        onSelectNode={onSelectRemoteWorkspaceNode}
                        onClose={() => onCloseRemoteWorkspace?.()}
                      />
                    </Suspense>
                  </ErrorBoundary>
                </div>
              </div>
            )
          )}
          {isCustomStageActive && (
            <div className="mode-layer mode-layer--visible" data-testid="workspace-stage-layer">
              <div className="main-pane__surface">
                <ErrorBoundary name="WorkspaceStage">
                  <Suspense fallback={<StageLoadingFallback />}>
                    {activeWorkspaceStage === 'command-center' ? (
                      <CommandCenterStage
                        workspaces={workspaces}
                        agents={agents}
                        threads={threads}
                        onSelectThread={handleOpenThreadFromStage}
                        onOpenPlansBoard={() => onOpenWorkspaceStage?.('plans-board')}
                        onCloseStage={() => onCloseWorkspaceStage?.()}
                      />
                    ) : activeWorkspaceStage === 'plans-board' ? (
                      <PlansBoardStage
                        workspacePath={activeWorkspace?.id ?? null}
                        workspaceName={activeWorkspace?.displayName || null}
                        onOpenThread={handleOpenThreadFromStage}
                        onOpenCommandCenter={() => onOpenWorkspaceStage?.('command-center')}
                        onCloseStage={() => onCloseWorkspaceStage?.()}
                      />
                    ) : activeWorkspaceStage === 'agent-board' ? (
                      <AgentBoardStage
                        workspaces={workspaces}
                        threads={threads ?? []}
                        agents={agents}
                        selectedWorkspaceId={selectedWorkspaceId}
                        onSelectThread={handleOpenThreadFromStage}
                        onOpenCommandCenter={() => onOpenWorkspaceStage?.('command-center')}
                        onCloseStage={() => onCloseWorkspaceStage?.()}
                      />
                    ) : (
                      <ReviewStudioStage
                        workspaceId={selectedWorkspaceId}
                        workspaceName={
                          workspaces.find((w) => w.id === selectedWorkspaceId)?.displayName ?? null
                        }
                        onCloseStage={() => onCloseWorkspaceStage?.()}
                      />
                    )}
                  </Suspense>
                </ErrorBoundary>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="mode-layer mode-layer--visible">
          <div className="main-pane__surface">{renderFallbackView()}</div>
        </div>
      )}
    </main>
  );
};

export const AppMainStage = React.memo(AppMainStageInner);
