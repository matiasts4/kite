import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BookOpen,
  Brain,
  ChevronRight,
  Clock,
  Compass,
  FlaskConical,
  FolderGit2,
  GitBranch,
  Hand,
  ListChecks,
  MessagesSquare,
  Package,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { invokeCommand } from '../../../lib/ipc/core';
import { updateAgentProfile } from '../../../lib/ipc/agents';
import { listAgentCampaigns, listCampaignSlices } from '../../../lib/ipc/agentCampaigns';
import { loadAgentSoul } from '../../../lib/ipc/agentHome';
import {
  getAgentLearningSummary,
  type AgentLearningSummary,
} from '../../../lib/ipc/agentLearning';
import type { AgentItemsRailSummary } from '../../../lib/ipc/agentItems';
import type { AgentSuggestion } from '../../../lib/ipc/agentSuggestions';
import type { AgentProfile, ProactivePosture, Workspace } from '../../../types';
import { AgentItemsPanel, type ItemsFilterTab } from './AgentItemsPanel';
import { ChatApprovalCard } from '../chat/ChatApprovalCard';
import {
  AGENT_LIVE_APPROVAL_EVENT,
  dispatchAgentLiveApprovalDecision,
  getAgentLiveApproval,
  type AgentLiveApprovalState,
} from './agentLiveApprovalBridge';
import { formatLearningSourceLabel } from './AgentLearningPanel';
import {
  AgentProposalDetailView,
  type InspectedAgentEntry,
} from './AgentProposalDetailView';
import { AgentSuggestionsPanel } from './AgentSuggestionsPanel';
import { AgentEvolutionPanel, type AgentEvolutionSummary } from './AgentEvolutionPanel';
import { PendingWritesQueuePanel } from './sections/PendingWritesQueuePanel';
import { getEngineDisplayName } from './engineMetadata';
import {
  parseMemoryEntries,
  type AgentHomeSnapshot,
  type AgentMindSnapshot,
  type FullAgentProfile,
  type KnowledgePackSnapshot,
} from './types';
import { translate, useMessages } from '../../../lib/i18n';
import { agentControlPanelMessages } from '../../../lib/i18n/messages/agentControlPanel';
import './agent-hub.css';
import './agent-home.css';

export type AgentControlPanelTab = 'items' | 'suggestions' | 'evolution' | 'overview';

export type { InspectedAgentEntry } from './AgentProposalDetailView';

export const PANEL_WIDTH_STORAGE_KEY = 'kite:agent-inspector-width';
export const MIN_PANEL_WIDTH = 280;
export const DEFAULT_PANEL_WIDTH = 360;

type AgentControlPanelMessageKey = keyof typeof agentControlPanelMessages.en;

const PROACTIVE_POSTURE_OPTIONS: ReadonlyArray<{
  id: ProactivePosture;
  labelKey: AgentControlPanelMessageKey;
  descriptionKey: AgentControlPanelMessageKey;
  Icon: typeof Hand;
}> = [
  {
    id: 'on_demand',
    labelKey: 'postureOnDemandLabel',
    descriptionKey: 'postureOnDemandDescription',
    Icon: Hand,
  },
  {
    id: 'proactive',
    labelKey: 'postureProactiveLabel',
    descriptionKey: 'postureProactiveDescription',
    Icon: Compass,
  },
  {
    id: 'autonomous',
    labelKey: 'postureAutonomousLabel',
    descriptionKey: 'postureAutonomousDescription',
    Icon: ShieldCheck,
  },
];

export function getMaxPanelWidth(viewportWidth: number): number {
  return Math.max(320, Math.min(680, Math.floor(viewportWidth * 0.56)));
}

function clampPanelWidth(width: number, viewportWidth: number): number {
  return Math.min(getMaxPanelWidth(viewportWidth), Math.max(MIN_PANEL_WIDTH, Math.round(width)));
}

function readStoredPanelWidth(viewportWidth: number): number {
  if (typeof window === 'undefined') return DEFAULT_PANEL_WIDTH;
  try {
    const raw = window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        return clampPanelWidth(parsed, viewportWidth);
      }
    }
  } catch (err) {
    console.warn('[AgentControlPanel] Failed to read panel width from localStorage:', err);
  }
  return clampPanelWidth(DEFAULT_PANEL_WIDTH, viewportWidth);
}

function persistPanelWidth(width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch (err) {
    console.warn('[AgentControlPanel] Failed to persist panel width to localStorage:', err);
  }
}

export type AgentControlPanelModule =
  | 'settings'
  | 'skills'
  | 'memory'
  | 'playbooks'
  | 'audit'
  | 'items'
  | 'suggestions'
  | 'groups';

export interface AgentControlPanelProps {
  agent: AgentProfile;
  profile?: FullAgentProfile | null;
  mind?: AgentMindSnapshot | null;
  workspaces?: Workspace[];
  activeWorkspaceId?: string | null;
  activeTab: AgentControlPanelTab;
  onTabChange: (tab: AgentControlPanelTab) => void;
  needsYouCount?: number;
  sensitiveApprovalCount?: number;
  sensitiveModules?: string[];
  pendingSuggestionsCount?: number;
  itemsFilterRequest?: { filter: ItemsFilterTab; seq: number } | null;
  isDrawer?: boolean;
  onClose: () => void;
  onOpenThread?: (threadId: string) => void;
  onItemsSummaryChange?: (summary: AgentItemsRailSummary) => void;
  onStartSuggestionInChat?: (suggestion: AgentSuggestion) => void | Promise<void>;
  onOpenModule: (module: AgentControlPanelModule) => void;
  onInspectLearnings?: () => void;
  onOpenRoutines?: () => void;
  onOpenDryRunEval: () => void;
  onOpenBundleModal: () => void;
  onAgentUpdated?: (agent: AgentProfile) => void;
  inspectedEntry?: InspectedAgentEntry | null;
  onSelectEntry?: (entry: InspectedAgentEntry | null) => void;
}

function formatDefaultMode(
  mode: string | null | undefined,
  t: (key: AgentControlPanelMessageKey) => string,
): string {
  if (!mode || mode === 'default') return t('modeAutomatic');
  if (mode === 'readOnly') return t('modeReadOnly');
  if (mode === 'acceptEdits') return t('modeAcceptEdits');
  if (mode === 'fullAccess') return t('modeFullAccess');
  return mode;
}

function formatLinkedSkillLabel(refKey: string): string {
  const colonIdx = refKey.indexOf(':');
  const rawSlug = colonIdx >= 0 ? refKey.slice(colonIdx + 1) : refKey;
  const cleaned = rawSlug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return cleaned || refKey;
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)([^\n]+?)\1/g, '$2')
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=$|[\s).,!?:;])/g, '$1$2')
    .replace(/(^|[\s(])_([^_\n]+?)_(?=$|[\s).,!?:;])/g, '$1$2')
    .replace(/^\s{0,3}[-*+]\s+/gm, '')
    .replace(/^\s{0,3}\d+\.\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const OVERVIEW_CONTRACT_HEADING_RE =
  /^#+\s*(?:Role\s*&\s*Charter|Role|Charter|Job|Sources|Never-List|Deliverable|First\s*Task|Autonomy|Brief|Summary|Operating\s*Contract|Execution\s*Standards|Standards|Context|Propósito|Rol|Misión)\s*:?\s*$/gim;

function formatOverviewBrief(rawBrief: string, fallback: string): string {
  const normalized = rawBrief.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return fallback;
  const sections = normalized
    .split(/\n(?=#{1,6}\s+)/)
    .map((sec) =>
      stripInlineMarkdown(
        sec.replace(OVERVIEW_CONTRACT_HEADING_RE, '').replace(/^#+\s*/gm, ''),
      ),
    )
    .filter(Boolean);
  return sections[0] || stripInlineMarkdown(normalized) || fallback;
}

function formatSoulPreview(rawSoul?: string | null): string {
  if (!rawSoul) return '';
  const lines = rawSoul
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  const joined = stripInlineMarkdown(lines.join(' '));
  if (!joined) return '';
  return joined.length > 160 ? `${joined.slice(0, 160)}…` : joined;
}

export const AgentControlPanel: React.FC<AgentControlPanelProps> = ({
  agent,
  profile,
  mind,
  workspaces,
  activeWorkspaceId = null,
  activeTab,
  onTabChange,
  needsYouCount = 0,
  sensitiveApprovalCount = 0,
  sensitiveModules = [],
  pendingSuggestionsCount = 0,
  itemsFilterRequest = null,
  isDrawer = false,
  onClose,
  onOpenThread,
  onItemsSummaryChange,
  onStartSuggestionInChat,
  onOpenModule,
  onInspectLearnings,
  onOpenRoutines,
  onOpenDryRunEval,
  onOpenBundleModal,
  onAgentUpdated,
  inspectedEntry,
  onSelectEntry,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const [soulSnapshot, setSoulSnapshot] = useState<AgentHomeSnapshot | null>(null);
  const [knowledgeSnapshot, setKnowledgeSnapshot] = useState<KnowledgePackSnapshot | null>(null);
  const [learningSummary, setLearningSummary] = useState<AgentLearningSummary | null>(null);
  const [internalInspectedEntry, setInternalInspectedEntry] = useState<InspectedAgentEntry | null>(null);
  const [liveApprovalState, setLiveApprovalState] = useState<AgentLiveApprovalState | null>(() =>
    getAgentLiveApproval(agent.id),
  );
  const [activeItemApprovalIds, setActiveItemApprovalIds] = useState<string[]>([]);
  const propPosture: ProactivePosture =
    ((profile?.id === agent.id ? profile.proactivePosture : undefined) ??
      agent.proactivePosture ??
      'on_demand') as ProactivePosture;
  const [postureState, setPostureState] = useState<ProactivePosture>(propPosture);
  const [savingPosture, setSavingPosture] = useState(false);
  const [postureError, setPostureError] = useState<string | null>(null);
  const [evolutionSummary, setEvolutionSummary] = useState<AgentEvolutionSummary>({
    readyCount: 0,
    isRunning: false,
    campaignsCount: 0,
  });
  const [evolutionEnabledOverride, setEvolutionEnabledOverride] = useState<boolean | null>(null);
  const [enablingEvolution, setEnablingEvolution] = useState(false);
  const [evolutionEnableError, setEvolutionEnableError] = useState<string | null>(null);
  const postureRadioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [localFilterRequest, setLocalFilterRequest] = useState<{
    filter: ItemsFilterTab;
    seq: number;
  } | null>(null);
  const effectiveFilterRequest = itemsFilterRequest ?? localFilterRequest;

  useEffect(() => {
    setPostureState(propPosture);
    setPostureError(null);
  }, [agent.id, propPosture]);

  useEffect(() => {
    setEvolutionEnabledOverride(null);
    setEvolutionEnableError(null);
  }, [agent.id]);

  useEffect(() => {
    if (!agent.id) return;
    let active = true;
    const refreshEvolutionSummary = async () => {
      try {
        const res = await listAgentCampaigns(agent.id);
        const campaigns = res?.campaigns ?? [];
        const isRunning = campaigns.some((c) => c.status === 'running');
        const target = campaigns.find((c) => c.status === 'running') ?? campaigns[0];
        let readyCount = 0;
        if (target?.id) {
          const sliceRes = await listCampaignSlices(target.id);
          readyCount = (sliceRes?.slices ?? []).filter(
            (s) => s.status === 'ready_for_review',
          ).length;
        }
        if (active) {
          setEvolutionSummary({
            readyCount,
            isRunning,
            campaignsCount: campaigns.length,
          });
        }
      } catch (err) {
        console.warn('[AgentControlPanel] Failed to load evolution summary:', err);
      }
    };
    void refreshEvolutionSummary();
    if (typeof window === 'undefined') {
      return () => {
        active = false;
      };
    }
    const onChanged = () => {
      void refreshEvolutionSummary();
    };
    window.addEventListener('kite:agent-campaigns-changed', onChanged);
    return () => {
      active = false;
      window.removeEventListener('kite:agent-campaigns-changed', onChanged);
    };
  }, [agent.id]);

  const explicitEvolutionFlag =
    evolutionEnabledOverride ??
    (profile?.id === agent.id
      ? profile.continuousEvolutionEnabled
      : agent.continuousEvolutionEnabled);
  const isEvolutionEnabled = Boolean(
    (explicitEvolutionFlag ??
      (agent.templateId === 'evolution-architect' ||
        agent.templateId === 'product-owner' ||
        agent.templateId === 'workspace-chief-of-staff' ||
        agent.id === 'evolution-architect')) ||
      evolutionSummary.campaignsCount > 0,
  );

  const handleEnableEvolution = useCallback(async () => {
    if (enablingEvolution) return;
    setEnablingEvolution(true);
    setEvolutionEnableError(null);
    try {
      const updatedProfile = await updateAgentProfile({
        agentId: agent.id,
        continuousEvolutionEnabled: true,
      });
      setEvolutionEnabledOverride(true);
      if (updatedProfile) {
        onAgentUpdated?.(updatedProfile);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('kite:agents-changed'));
      }
      onTabChange('evolution');
    } catch (err: unknown) {
      console.warn('[AgentControlPanel] Failed to enable continuous evolution:', err);
      setEvolutionEnableError(
        err instanceof Error
          ? err.message
          : translate(agentControlPanelMessages, 'overviewEvolutionEnableError'),
      );
    } finally {
      setEnablingEvolution(false);
    }
  }, [agent.id, enablingEvolution, onAgentUpdated, onTabChange]);

  const handleSelectPosture = useCallback(
    async (nextPosture: ProactivePosture) => {
      if (savingPosture || nextPosture === postureState) return;
      const previous = postureState;
      setPostureState(nextPosture);
      setPostureError(null);
      setSavingPosture(true);
      try {
        const updatedProfile = await updateAgentProfile({
          agentId: agent.id,
          proactivePosture: nextPosture,
          syncStarterRoutines: true,
        });
        if (updatedProfile) {
          onAgentUpdated?.(updatedProfile);
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('kite:agents-changed'));
          window.dispatchEvent(new CustomEvent('kite:routines-changed'));
        }
      } catch (err: unknown) {
        console.warn('[AgentControlPanel] Failed to update proactive posture:', err);
        setPostureState(previous);
        setPostureError(
          err instanceof Error
            ? err.message
            : translate(agentControlPanelMessages, 'postureUpdateError'),
        );
      } finally {
        setSavingPosture(false);
      }
    },
    [agent.id, onAgentUpdated, postureState, savingPosture],
  );

  const handlePostureKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
      if (
        e.key !== 'ArrowLeft' &&
        e.key !== 'ArrowRight' &&
        e.key !== 'ArrowUp' &&
        e.key !== 'ArrowDown'
      ) {
        return;
      }
      e.preventDefault();
      const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      const nextIndex =
        (index + delta + PROACTIVE_POSTURE_OPTIONS.length) %
        PROACTIVE_POSTURE_OPTIONS.length;
      const nextOption = PROACTIVE_POSTURE_OPTIONS[nextIndex];
      if (!nextOption) return;
      postureRadioRefs.current[nextIndex]?.focus();
      void handleSelectPosture(nextOption.id);
    },
    [handleSelectPosture],
  );

  useEffect(() => {
    setActiveItemApprovalIds([]);
    setLiveApprovalState(getAgentLiveApproval(agent.id));
    if (typeof window === 'undefined') return;
    const onLiveApproval = (ev: Event) => {
      const detail = (ev as CustomEvent<AgentLiveApprovalState>).detail;
      if (!detail || detail.agentId !== agent.id) return;
      setLiveApprovalState(detail.approval ? detail : null);
    };
    window.addEventListener(AGENT_LIVE_APPROVAL_EVENT, onLiveApproval);
    return () => {
      window.removeEventListener(AGENT_LIVE_APPROVAL_EVENT, onLiveApproval);
    };
  }, [agent.id]);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1366,
  );
  const [panelWidth, setPanelWidth] = useState<number>(() =>
    readStoredPanelWidth(typeof window !== 'undefined' ? window.innerWidth : 1366),
  );
  const [isResizing, setIsResizing] = useState(false);
  const panelWidthRef = useRef(panelWidth);
  panelWidthRef.current = panelWidth;

  const isControlledEntry = inspectedEntry !== undefined;
  const activeEntry = isControlledEntry ? inspectedEntry : internalInspectedEntry;

  const selectEntry = useCallback(
    (next: InspectedAgentEntry | null) => {
      if (!isControlledEntry) {
        setInternalInspectedEntry(next);
      }
      onSelectEntry?.(next);
    },
    [isControlledEntry, onSelectEntry],
  );

  const prevAgentIdRef = useRef<string>(agent.id);
  useEffect(() => {
    if (prevAgentIdRef.current !== agent.id) {
      prevAgentIdRef.current = agent.id;
      selectEntry(null);
    }
  }, [agent.id, selectEntry]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      const nextViewport = window.innerWidth;
      setViewportWidth(nextViewport);
      setPanelWidth((prev) => clampPanelWidth(prev, nextViewport));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const maxWidth = getMaxPanelWidth(viewportWidth);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  const handleResizePointerDown = useCallback(
    (ev: React.PointerEvent<HTMLDivElement>) => {
      ev.preventDefault();
      resizeCleanupRef.current?.();
      const startX = ev.clientX;
      const startWidth = panelWidthRef.current;
      let latestWidth = startWidth;
      setIsResizing(true);

      const onPointerMove = (moveEv: PointerEvent) => {
        const currentViewport = typeof window !== 'undefined' ? window.innerWidth : viewportWidth;
        latestWidth = clampPanelWidth(startWidth + (startX - moveEv.clientX), currentViewport);
        setPanelWidth(latestWidth);
      };

      const cleanupListeners = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', finishResize);
        window.removeEventListener('pointercancel', finishResize);
        if (resizeCleanupRef.current === cleanupListeners) {
          resizeCleanupRef.current = null;
        }
      };

      const finishResize = () => {
        setIsResizing(false);
        persistPanelWidth(latestWidth);
        cleanupListeners();
      };

      resizeCleanupRef.current = cleanupListeners;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', finishResize);
      window.addEventListener('pointercancel', finishResize);
    },
    [viewportWidth],
  );

  const handleResizeKeyDown = useCallback(
    (ev: React.KeyboardEvent<HTMLDivElement>) => {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      ev.preventDefault();
      const delta = ev.key === 'ArrowLeft' ? 24 : -24;
      const nextWidth = clampPanelWidth(panelWidthRef.current + delta, viewportWidth);
      setPanelWidth(nextWidth);
      persistPanelWidth(nextWidth);
    },
    [viewportWidth],
  );

  const handleResizeDoubleClick = useCallback(() => {
    const nextWidth = clampPanelWidth(DEFAULT_PANEL_WIDTH, viewportWidth);
    setPanelWidth(nextWidth);
    persistPanelWidth(nextWidth);
  }, [viewportWidth]);

  const handleTabClick = useCallback(
    (tab: AgentControlPanelTab) => {
      selectEntry(null);
      onTabChange(tab);
    },
    [onTabChange, selectEntry],
  );

  const loadLearningSummary = useCallback(async () => {
    if (!agent.id) return null;
    try {
      return await getAgentLearningSummary(agent.id);
    } catch (err) {
      console.warn('[AgentControlPanel] Failed to load learning summary:', err);
      return null;
    }
  }, [agent.id]);

  useEffect(() => {
    if (activeTab !== 'overview' || !agent.id) return;
    let active = true;
    Promise.all([
      loadAgentSoul(agent.id).catch((err) => {
        console.warn('[AgentControlPanel] Failed to load SOUL.md:', err);
        return null;
      }),
      invokeCommand<KnowledgePackSnapshot>('list_agent_knowledge_packs', {
        agentId: agent.id,
      }).catch((err) => {
        console.warn('[AgentControlPanel] Failed to load knowledge packs:', err);
        return null;
      }),
      loadLearningSummary(),
    ])
      .then(([soul, packs, learnings]) => {
        if (!active) return;
        setSoulSnapshot(soul);
        setKnowledgeSnapshot(packs);
        setLearningSummary(learnings);
      })
      .catch((err) => {
        console.warn('[AgentControlPanel] Overview context refresh failed:', err);
      });
    return () => {
      active = false;
    };
  }, [activeTab, agent.id, loadLearningSummary]);

  useEffect(() => {
    if (activeTab !== 'overview' || !agent.id) return;
    let active = true;
    const refreshLearnings = (targetId?: string) => {
      if (targetId && targetId !== agent.id) return;
      void loadLearningSummary().then((summary) => {
        if (active && summary) {
          setLearningSummary(summary);
        }
      });
    };
    const onLearningUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string }>).detail;
      refreshLearnings(detail?.agentId);
    };
    const onTurnSettled = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; profileId?: string }>).detail;
      refreshLearnings(detail?.agentId || detail?.profileId);
    };
    window.addEventListener('kite:agent-learning-updated', onLearningUpdated);
    window.addEventListener('kite:agent-turn-settled', onTurnSettled);
    return () => {
      active = false;
      window.removeEventListener('kite:agent-learning-updated', onLearningUpdated);
      window.removeEventListener('kite:agent-turn-settled', onTurnSettled);
    };
  }, [activeTab, agent.id, loadLearningSummary]);

  const displayName = (profile?.id === agent.id && profile.name) || agent.name;
  const rawBrief =
    (profile?.id === agent.id ? profile.brief || profile.purpose : undefined) ||
    agent.purpose ||
    '';
  const brief = formatOverviewBrief(rawBrief, t('overviewBriefEmpty'));
  const engineLabel = getEngineDisplayName(agent.engine);
  const defaultModel =
    (profile?.id === agent.id ? profile.defaultModel : undefined) ||
    agent.defaultModel ||
    t('overviewModelAutomatic');
  const defaultMode = formatDefaultMode(
    (profile?.id === agent.id ? profile.defaultMode : undefined) ?? agent.defaultMode,
    t,
  );
  const places =
    (profile?.id === agent.id ? profile.placeDisplayNames : undefined) ??
    agent.placeDisplayNames ??
    [];

  const memoryCount = mind
    ? parseMemoryEntries(mind.memory).length + parseMemoryEntries(mind.user).length
    : null;
  const skills = mind?.skills ?? [];
  const linkedSkillRefs = Array.from(
    new Set(mind?.linkedSkillRefs ?? (profile?.id === agent.id ? profile.linkedSkillRefs : undefined) ?? []),
  );
  const visibleSkills = skills.slice(0, 6);
  const hiddenSkillsCount = Math.max(0, skills.length - visibleSkills.length);
  const visibleLinkedRefs = linkedSkillRefs.slice(0, 6);
  const hiddenLinkedCount = Math.max(0, linkedSkillRefs.length - visibleLinkedRefs.length);

  const packCount =
    knowledgeSnapshot?.entries?.length ??
    knowledgeSnapshot?.packs?.filter((p) => p.enabled).length ??
    (profile?.id === agent.id ? profile.knowledgePacks?.filter((p) => p.enabled).length : undefined) ??
    0;
  const soulPreview = formatSoulPreview(soulSnapshot?.soul);

  const workspaceFallbackNote =
    workspaces && workspaces.length > 0
      ? t(
          workspaces.length === 1
            ? 'overviewNoPinnedPlacesOne'
            : 'overviewNoPinnedPlacesMany',
          { count: workspaces.length },
        )
      : t('overviewNoPinnedPlacesContext');

  return (
    <aside
      className={`agent-control-panel${isResizing ? ' agent-control-panel--resizing' : ''}${
        isDrawer ? ' agent-control-panel--drawer' : ''
      }`}
      data-testid="agent-control-panel"
      aria-label={t('panelAriaLabel')}
      style={{ flexBasis: `${panelWidth}px`, width: `${panelWidth}px` }}
    >
      <div
        className="agent-control-panel__resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('panelResizeAriaLabel')}
        aria-valuemin={MIN_PANEL_WIDTH}
        aria-valuemax={maxWidth}
        aria-valuenow={panelWidth}
        tabIndex={0}
        onPointerDown={handleResizePointerDown}
        onKeyDown={handleResizeKeyDown}
        onDoubleClick={handleResizeDoubleClick}
      />
      <header className="agent-control-panel__header">
        <div className="agent-control-panel__title-group">
          <SlidersHorizontal size={13} className="agent-control-panel__title-icon" aria-hidden="true" />
          <h2 className="agent-control-panel__title">{t('panelTitle')}</h2>
        </div>
        <div className="agent-control-panel__header-actions">
          <button
            type="button"
            className="agent-control-panel__icon-btn"
            aria-label={t('openRoutinesLabel')}
            title={t('openRoutinesLabel')}
            onClick={() => onOpenRoutines?.()}
          >
            <Clock size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="agent-control-panel__icon-btn"
            aria-label={t('closeInspectorAriaLabel')}
            title={t('closeControlPanelTitle')}
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div
        className="agent-control-panel__tabs"
        role="tablist"
        aria-label={t('tabsAriaLabel')}
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'items'}
          className={`agent-control-panel__tab${activeTab === 'items' ? ' agent-control-panel__tab--active' : ''}`}
          onClick={() => handleTabClick('items')}
        >
          <ListChecks size={13} aria-hidden="true" />
          <span className="agent-control-panel__tab-label">{t('tabItems')}</span>
          {(needsYouCount > 0 || Boolean(liveApprovalState?.approval)) && (
            <span
              className={`agent-control-panel__badge ${
                sensitiveApprovalCount > 0 ||
                Boolean(liveApprovalState?.approval?.sensitiveGate?.matchedModules?.length)
                  ? 'agent-control-panel__badge--sensitive'
                  : 'agent-control-panel__badge--amber'
              }`}
              data-testid="control-panel-needs-you-badge"
            >
              {Math.max(needsYouCount, liveApprovalState?.approval ? 1 : 0)}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'suggestions'}
          className={`agent-control-panel__tab${activeTab === 'suggestions' ? ' agent-control-panel__tab--active' : ''}`}
          onClick={() => handleTabClick('suggestions')}
        >
          <Sparkles size={13} aria-hidden="true" />
          <span className="agent-control-panel__tab-label">{t('tabSuggestions')}</span>
          {pendingSuggestionsCount > 0 && (
            <span
              className="agent-control-panel__badge agent-control-panel__badge--accent"
              data-testid="control-panel-suggestions-badge"
            >
              {pendingSuggestionsCount}
            </span>
          )}
        </button>

        {isEvolutionEnabled && (
          <button
            type="button"
            role="tab"
            data-testid="control-panel-tab-evolution"
            aria-selected={activeTab === 'evolution'}
            className={`agent-control-panel__tab${activeTab === 'evolution' ? ' agent-control-panel__tab--active' : ''}`}
            onClick={() => handleTabClick('evolution')}
          >
            <GitBranch size={13} aria-hidden="true" />
            <span className="agent-control-panel__tab-label">{t('tabEvolution')}</span>
            {evolutionSummary.readyCount > 0 ? (
              <span
                className="agent-control-panel__badge agent-control-panel__badge--accent"
                data-testid="control-panel-evolution-badge"
              >
                {evolutionSummary.readyCount}
              </span>
            ) : evolutionSummary.isRunning ? (
              <span
                className="agent-control-panel__live-dot"
                data-testid="control-panel-evolution-running-dot"
                aria-hidden="true"
              />
            ) : null}
          </button>
        )}

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'overview'}
          className={`agent-control-panel__tab${activeTab === 'overview' ? ' agent-control-panel__tab--active' : ''}`}
          onClick={() => handleTabClick('overview')}
        >
          <Activity size={13} aria-hidden="true" />
          <span className="agent-control-panel__tab-label">{t('tabOverview')}</span>
        </button>
      </div>

      <div className="agent-control-panel__body">
        {liveApprovalState?.approval &&
        !(
          activeEntry?.kind === 'item' &&
          activeEntry.item.approvalRequestId &&
          activeEntry.item.approvalRequestId === liveApprovalState.approval.id
        ) &&
        !(
          !activeEntry &&
          activeTab === 'items' &&
          activeItemApprovalIds.includes(liveApprovalState.approval.id)
        ) ? (
          <div
            className="agent-control-panel__live-approval"
            data-testid="control-panel-live-approval"
          >
            <div className="agent-control-panel__live-approval-head">
              <span
                className={`agent-control-panel__live-dot${
                  liveApprovalState.approval.sensitiveGate?.matchedModules?.length
                    ? ' agent-control-panel__live-dot--sensitive'
                    : ''
                }`}
                aria-hidden="true"
              />
              <span className="agent-control-panel__live-approval-eyebrow">
                {t('liveThreadApprovalEyebrow')}
              </span>
            </div>
            <ChatApprovalCard
              approval={liveApprovalState.approval}
              variant="panel"
              onDecision={(decision, reqId) =>
                dispatchAgentLiveApprovalDecision({
                  agentId: agent.id,
                  threadId: liveApprovalState.threadId,
                  decision,
                  requestId: reqId,
                })
              }
            />
          </div>
        ) : null}

        {activeEntry ? (
          <AgentProposalDetailView
            agentId={agent.id}
            entry={activeEntry}
            onBack={() => selectEntry(null)}
            onStartSuggestionInChat={onStartSuggestionInChat}
            onOpenThread={onOpenThread}
            onItemUpdated={(updatedItem, summary) => {
              selectEntry({ kind: 'item', item: updatedItem });
              if (summary && onItemsSummaryChange) {
                onItemsSummaryChange(summary);
              }
            }}
          />
        ) : (
          <>
            {activeTab === 'items' && (
              <>
                <PendingWritesQueuePanel
                  agentId={agent.id}
                  compact
                  onMutated={() => {
                    void loadLearningSummary().then((summary) => {
                      if (summary) setLearningSummary(summary);
                    });
                    if (typeof window !== 'undefined') {
                      window.dispatchEvent(
                        new CustomEvent('kite:agent-learning-updated', {
                          detail: { agentId: agent.id },
                        }),
                      );
                    }
                  }}
                />
                <AgentItemsPanel
                  agentId={agent.id}
                  embedded
                  filterRequest={effectiveFilterRequest}
                  onOpenThread={onOpenThread}
                  onSummaryChange={onItemsSummaryChange}
                  onActiveApprovalRequestIdsChange={setActiveItemApprovalIds}
                  onSelectItem={(item) => selectEntry({ kind: 'item', item })}
                />
              </>
            )}

            {activeTab === 'suggestions' && (
              <AgentSuggestionsPanel
                agentId={agent.id}
                activeWorkspaceId={activeWorkspaceId}
                embedded
                onStartInChat={onStartSuggestionInChat}
                onOpenRoutines={onOpenRoutines}
                onSelectSuggestion={(suggestion) => selectEntry({ kind: 'suggestion', suggestion })}
              />
            )}

            {activeTab === 'evolution' && isEvolutionEnabled && (
              <AgentEvolutionPanel
                agent={agent}
                workspaces={workspaces}
                activeWorkspaceId={activeWorkspaceId}
                onSummaryChange={setEvolutionSummary}
              />
            )}

        {activeTab === 'overview' && (
          <div className="agent-control-panel__overview">
            {(needsYouCount > 0 || sensitiveApprovalCount > 0) && (
              <section
                className={`agent-overview-approvals-banner${
                  sensitiveApprovalCount > 0 ? ' agent-overview-approvals-banner--sensitive' : ''
                }`}
                data-testid="control-panel-overview-approvals-banner"
                aria-label={t('overviewApprovalsAriaLabel')}
              >
                <div className="agent-overview-approvals-banner__info">
                  {sensitiveApprovalCount > 0 ? (
                    <ShieldAlert size={14} aria-hidden="true" />
                  ) : (
                    <AlertCircle size={14} aria-hidden="true" />
                  )}
                  <div className="agent-overview-approvals-banner__copy">
                    <strong>
                      {sensitiveApprovalCount > 0
                        ? t(
                            sensitiveApprovalCount === 1
                              ? 'overviewSensitiveWaitingOne'
                              : 'overviewSensitiveWaitingMany',
                            { count: sensitiveApprovalCount },
                          )
                        : t(
                            needsYouCount === 1
                              ? 'overviewDecisionsWaitingOne'
                              : 'overviewDecisionsWaitingMany',
                            { count: needsYouCount },
                          )}
                    </strong>
                    {sensitiveApprovalCount > 0 && sensitiveModules.length > 0 ? (
                      <span>
                        {t('overviewProtectedModules', {
                          modules: sensitiveModules.join(', '),
                        })}
                      </span>
                    ) : null}
                  </div>
                </div>
                <button
                  type="button"
                  className="agent-overview-approvals-banner__btn"
                  onClick={() => {
                    setLocalFilterRequest({ filter: 'needs_you', seq: Date.now() });
                    onTabChange('items');
                  }}
                >
                  {t('overviewReviewAction')}
                </button>
              </section>
            )}
            <section className="agent-overview-card agent-overview-card--identity" aria-label={t('overviewIdentityAriaLabel')}>
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">
                  {t('overviewIdentityHeading')}
                </span>
                <span className="agent-overview-card__engine-pill">{engineLabel}</span>
              </div>
              <h3 className="agent-overview-card__name">{displayName}</h3>
              <p className="agent-overview-card__purpose">{brief}</p>
              <div className="agent-overview-card__meta-grid">
                <div className="agent-overview-card__meta-item">
                  <span>{t('overviewModelLabel')}</span>
                  <strong title={defaultModel}>{defaultModel}</strong>
                </div>
                <div className="agent-overview-card__meta-item">
                  <span>{t('overviewModeLabel')}</span>
                  <strong title={defaultMode}>{defaultMode}</strong>
                </div>
              </div>
            </section>

            <section className="agent-overview-card agent-overview-card--posture" aria-label={t('overviewPostureAriaLabel')}>
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">
                  {t('overviewPostureHeading')}
                </span>
                {savingPosture ? (
                  <span className="agent-overview-card__saving-status">
                    {t('overviewPostureSaving')}
                  </span>
                ) : null}
              </div>
              <div
                className="agent-posture-selector"
                role="radiogroup"
                aria-label={t('overviewPostureRadiogroupAriaLabel')}
                data-testid="control-panel-proactive-posture"
              >
                {PROACTIVE_POSTURE_OPTIONS.map((opt, idx) => {
                  const active = postureState === opt.id;
                  const label = t(opt.labelKey);
                  const description = t(opt.descriptionKey);
                  const OptionIcon = opt.Icon;
                  return (
                    <button
                      key={opt.id}
                      ref={(el) => {
                        postureRadioRefs.current[idx] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      tabIndex={active ? 0 : -1}
                      disabled={savingPosture}
                      data-testid={`proactive-posture-${opt.id}`}
                      data-posture={opt.id}
                      className={`agent-posture-card${active ? ' agent-posture-card--active' : ''}`}
                      title={description}
                      onClick={() => void handleSelectPosture(opt.id)}
                      onKeyDown={(e) => handlePostureKeyDown(e, idx)}
                    >
                      <span className="agent-posture-card__dot" aria-hidden="true" />
                      <span className="agent-posture-card__icon" aria-hidden="true">
                        <OptionIcon size={15} strokeWidth={1.75} />
                      </span>
                      <span className="agent-posture-card__label">{label}</span>
                    </button>
                  );
                })}
              </div>
              <div
                className="agent-posture-detail"
                data-testid="agent-posture-detail"
                data-posture={postureState}
              >
                <p className="agent-posture-detail__copy">
                  {(() => {
                    const activeOpt = PROACTIVE_POSTURE_OPTIONS.find(
                      (opt) => opt.id === postureState,
                    );
                    return activeOpt ? t(activeOpt.descriptionKey) : null;
                  })()}
                </p>
              </div>
              {postureError ? (
                <p className="agent-feedback agent-feedback--error" role="alert">
                  {postureError}
                </p>
              ) : null}
            </section>

            {!isEvolutionEnabled && (
              <section
                className="agent-overview-card"
                data-testid="control-panel-enable-evolution-card"
                aria-label={t('overviewEvolutionAriaLabel')}
              >
                <div className="agent-overview-card__head">
                  <span className="agent-overview-card__eyebrow">
                    {t('overviewEvolutionHeading')}
                  </span>
                  <button
                    type="button"
                    className="primary-button agent-evolution-btn-sm"
                    data-testid="control-panel-enable-evolution"
                    disabled={enablingEvolution}
                    onClick={() => void handleEnableEvolution()}
                  >
                    {enablingEvolution
                      ? t('overviewEnablingEvolutionBtn')
                      : t('overviewEnableEvolutionBtn')}
                  </button>
                </div>
                <p className="agent-overview-fallback">
                  {t('overviewEvolutionDescription')}
                </p>
                {evolutionEnableError ? (
                  <p className="agent-feedback agent-feedback--error" role="alert">
                    {evolutionEnableError}
                  </p>
                ) : null}
              </section>
            )}

            <section className="agent-overview-card" aria-label={t('overviewKnowledgeAriaLabel')}>
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">
                  {t('overviewKnowledgeHeading')}
                </span>
              </div>
              <div className="agent-overview-stats">
                <button
                  type="button"
                  className="agent-overview-stat"
                  onClick={() => onOpenModule('memory')}
                >
                  <Brain size={13} aria-hidden="true" />
                  <span>
                    {memoryCount === null
                      ? t('overviewOpenMemory')
                      : t(
                          memoryCount === 1
                            ? 'overviewMemoryNoteOne'
                            : 'overviewMemoryNoteMany',
                          { count: memoryCount },
                        )}
                  </span>
                </button>

                <button
                  type="button"
                  className="agent-overview-stat"
                  title={
                    knowledgeSnapshot?.totalChunks
                      ? t('overviewKnowledgeChunksTitle', {
                          count: knowledgeSnapshot.totalChunks,
                        })
                      : t('overviewKnowledgeManageTitle')
                  }
                  onClick={() => onOpenModule('memory')}
                >
                  <BookOpen size={13} aria-hidden="true" />
                  <span>
                    {packCount > 0
                      ? t(
                          packCount === 1
                            ? 'overviewKnowledgePackOne'
                            : 'overviewKnowledgePackMany',
                          { count: packCount },
                        )
                      : t('overviewKnowledgePacksEmpty')}
                  </span>
                </button>
              </div>

              <div className="agent-overview-chips">
                {visibleSkills.map((skill) => (
                  <button
                    key={skill.id}
                    type="button"
                    className="agent-overview-chip"
                    title={skill.description || skill.name}
                    onClick={() => onOpenModule('skills')}
                  >
                    <Wand2 size={12} aria-hidden="true" />
                    <span>{skill.name}</span>
                  </button>
                ))}
                {hiddenSkillsCount > 0 && (
                  <button
                    type="button"
                    className="agent-overview-chip"
                    onClick={() => onOpenModule('skills')}
                  >
                    <span>{t('overviewMoreSkills', { count: hiddenSkillsCount })}</span>
                  </button>
                )}

                {visibleLinkedRefs.map((refKey) => (
                  <button
                    key={`linked:${refKey}`}
                    type="button"
                    className="agent-overview-chip"
                    title={refKey}
                    onClick={() => onOpenModule('skills')}
                  >
                    <Wand2 size={12} aria-hidden="true" />
                    <span>{formatLinkedSkillLabel(refKey)}</span>
                    <span className="agent-overview-chip__tag">{t('overviewSkillLinkedTag')}</span>
                  </button>
                ))}
                {hiddenLinkedCount > 0 && (
                  <button
                    type="button"
                    className="agent-overview-chip"
                    onClick={() => onOpenModule('skills')}
                  >
                    <span>{t('overviewMoreLinkedSkills', { count: hiddenLinkedCount })}</span>
                  </button>
                )}

                {skills.length === 0 && linkedSkillRefs.length === 0 && (
                  <button
                    type="button"
                    className="agent-overview-chip"
                    onClick={() => onOpenModule('skills')}
                  >
                    <Wand2 size={12} aria-hidden="true" />
                    <span>
                      {mind ? t('overviewZeroSkillsManage') : t('overviewOpenSkills')}
                    </span>
                  </button>
                )}
              </div>

              {soulPreview ? (
                <button
                  type="button"
                  className="agent-overview-soul"
                  onClick={() => onOpenModule('memory')}
                  title={t('overviewEditSoulTitle')}
                >
                  <span className="agent-overview-soul__label">SOUL.md</span>
                  <span className="agent-overview-soul__preview">{soulPreview}</span>
                </button>
              ) : null}
            </section>

            <section className="agent-overview-card" aria-label={t('overviewLearnedAriaLabel')}>
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">
                  {t('overviewLearnedHeading')}
                </span>
              </div>
              <p className="agent-overview-learnings__counts" data-testid="overview-learnings-counts">
                {t('overviewLearnedCounts', {
                  oddCount: learningSummary?.fromOddCount ?? 0,
                  promptCount: learningSummary?.fromPromptCount ?? 0,
                  pendingCount: learningSummary?.pendingReviewCount ?? 0,
                })}
              </p>
              {(() => {
                const topLearnings = (learningSummary?.recentEntries ?? [])
                  .filter((entry) => entry.status === 'active' || entry.pinned)
                  .sort((a, b) => Number(b.pinned) - Number(a.pinned))
                  .slice(0, 3);
                if (topLearnings.length === 0) {
                  return (
                    <p className="agent-overview-fallback">{t('overviewLearnedEmpty')}</p>
                  );
                }
                return (
                  <ul className="agent-overview-learnings__list">
                    {topLearnings.map((entry) => (
                      <li key={entry.id} className="agent-overview-learnings__item">
                        <div className="agent-overview-learnings__item-head">
                          <span
                            className={`agent-overview-learnings__source agent-overview-learnings__source--${entry.sourceKind}`}
                            title={entry.sourceRef}
                          >
                            {formatLearningSourceLabel(entry)}
                          </span>
                          {entry.pinned ? (
                            <span className="agent-overview-chip__tag">
                              {t('overviewLearnedPinnedTag')}
                            </span>
                          ) : null}
                        </div>
                        <span className="agent-overview-learnings__text">
                          {entry.summary || entry.text}
                        </span>
                      </li>
                    ))}
                  </ul>
                );
              })()}
              <button
                type="button"
                className="agent-overview-learnings__inspect-btn"
                onClick={() => (onInspectLearnings ? onInspectLearnings() : onOpenModule('memory'))}
              >
                <span>{t('overviewInspectLearnings')}</span>
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            </section>

            <section className="agent-overview-card" aria-label={t('overviewWorkspacesAriaLabel')}>
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">
                  {t('overviewWorkspacesHeading')}
                </span>
              </div>
              {places.length > 0 ? (
                <div className="agent-overview-chips">
                  {places.map((place) => (
                    <span key={place} className="agent-overview-place" title={place}>
                      <FolderGit2 size={12} aria-hidden="true" />
                      <span>{place}</span>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="agent-overview-fallback">{workspaceFallbackNote}</p>
              )}
            </section>

            <section className="agent-overview-card" aria-label={t('overviewQuickActionsAriaLabel')}>
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">
                  {t('overviewQuickActionsHeading')}
                </span>
              </div>
              <div className="agent-overview-actions">
                <button
                  type="button"
                  className="agent-overview-action-btn"
                  onClick={() => onOpenModule('groups')}
                >
                  <span className="agent-overview-action-btn__lead">
                    <MessagesSquare size={14} aria-hidden="true" />
                    <span>{t('overviewActionGroupRooms')}</span>
                  </span>
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="agent-overview-action-btn"
                  onClick={() => onOpenModule('settings')}
                >
                  <span className="agent-overview-action-btn__lead">
                    <Settings size={14} aria-hidden="true" />
                    <span>{t('overviewActionSettingsPolicies')}</span>
                  </span>
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="agent-overview-action-btn"
                  onClick={onOpenDryRunEval}
                >
                  <span className="agent-overview-action-btn__lead">
                    <FlaskConical size={14} aria-hidden="true" />
                    <span>{t('overviewActionDryRunEval')}</span>
                  </span>
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="agent-overview-action-btn"
                  onClick={onOpenBundleModal}
                >
                  <span className="agent-overview-action-btn__lead">
                    <Package size={14} aria-hidden="true" />
                    <span>{t('overviewActionAgentBundle')}</span>
                  </span>
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
              </div>
            </section>
          </div>
        )}
          </>
        )}
      </div>
    </aside>
  );
};

export default AgentControlPanel;
