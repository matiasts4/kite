import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bot,
  Coffee,
  Cpu,
  GitBranch,
  GitCompareArrows,
  MessageSquare,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRegion, ModWidgetAction } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { useCharacterPackRegistryVersion } from '../../../lib/pack/characterPackRegistry';
import { mapKiteArchetypeToPixel } from '../../../lib/pack/packPixelPack';
import { resolvePackCharacter } from '../../../lib/packCharacters';
import { toPixelFxSpriteBudgetMode, usePixelFxBudget } from '../../../lib/pixelfx/pixelFxPrefs';
import type { ModRuntimeDataContext } from '../DeclarativeModRenderer';
import type { KiteCharacterV2State } from '../../../lib/pixelfx/kiteCharactersManifest.generated';
import {
  PixelCharacterV2Sprite,
  isBakedPixelCharacterPreset,
  type BakedCharacterPreset,
} from '../../pixelfx/PixelFxCharacterStage';
import { usePackPixelPreset } from '../../ui/PackCharacterAvatar';
import { PanelCard, PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './kite-verse-mod.css';

export interface InteractiveModProps {
  region: ModRegion;
  data: ModRuntimeDataContext;
  onAction: (action: ModWidgetAction) => void;
  onOpenInDock?: () => void;
  workspaceId?: string | null;
}

type StudioZoneId = 'command' | 'lab' | 'review' | 'lounge';
type PodTone = 'running' | 'attention' | 'idle' | 'command';

interface StudioPod {
  id: string;
  label: string;
  tone: PodTone;
  detail: string;
  agentId?: string;
  threadId?: string | null;
  agentStatus?: string;
}

interface StudioZoneModel {
  id: StudioZoneId;
  title: string;
  count: number;
  overflow: number;
  tone: PodTone;
  pods: StudioPod[];
  metricSummary: string;
}

const MAX_VISIBLE_PODS = 6;

function buildFallbackPods(
  prefix: string,
  count: number,
  tone: PodTone,
  roleLabel: string,
  detail: string
) {
  const safeCount = Math.max(0, count);
  const visible = Math.min(MAX_VISIBLE_PODS, safeCount);
  const pods: StudioPod[] = Array.from({ length: visible }, (_, idx) => ({
    id: `${prefix}-${idx + 1}`,
    label: `${roleLabel} #${idx + 1}`,
    tone,
    detail,
  }));
  return { pods, overflow: Math.max(0, safeCount - visible) };
}

function mapPodToPixelState(pod: StudioPod): KiteCharacterV2State {
  if (pod.agentStatus === 'error') return 'issue';
  if (pod.tone === 'running' || pod.tone === 'command') return 'working';
  if (pod.tone === 'attention') return 'needs_you';
  return 'waiting';
}

const StudioCharacterSprite: React.FC<{
  pod: StudioPod;
  preset: BakedCharacterPreset;
  budgetMode: ReturnType<typeof toPixelFxSpriteBudgetMode>;
  casting?: boolean;
  castKey?: number;
}> = ({ pod, preset, budgetMode, casting = false, castKey = 0 }) => {
  const isCoordinator = pod.tone === 'command';
  const meta = resolvePackCharacter({ name: pod.label, isCoordinator });
  const archetype = mapKiteArchetypeToPixel(meta.id, isCoordinator);
  const pixelState = mapPodToPixelState(pod);
  return (
    <span className={`kv-pod__pad kv-pod__pad--${pod.tone}`} aria-hidden="true">
      <PixelCharacterV2Sprite
        archetype={archetype}
        state={pixelState}
        preset={preset}
        size={40}
        budgetMode={budgetMode}
        casting={casting}
        castKey={castKey}
      />
    </span>
  );
};

const StudioBlueprintBackdrop: React.FC = () => (
  <svg className="kv-observatory__backdrop" viewBox="0 0 360 220" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <pattern id="kv-blueprint-grid" width="24" height="24" patternUnits="userSpaceOnUse">
        <path d="M 24 0 L 0 0 0 24" className="kv-blueprint-grid-line" />
      </pattern>
    </defs>
    <rect width="360" height="220" fill="url(#kv-blueprint-grid)" />
    <path d="M 90 55 L 180 110 L 270 55" className="kv-blueprint-trace" />
    <path d="M 90 165 L 180 110 L 270 165" className="kv-blueprint-trace" />
    <circle cx="180" cy="110" r="18" className="kv-blueprint-core-ring" />
    <circle cx="180" cy="110" r="5" className="kv-blueprint-core-dot" />
  </svg>
);

function renderZoneIcon(zoneId: StudioZoneId): React.ReactNode {
  if (zoneId === 'command') return <Cpu size={13} aria-hidden="true" />;
  if (zoneId === 'lab') return <Activity size={13} aria-hidden="true" />;
  if (zoneId === 'review') return <ShieldAlert size={13} aria-hidden="true" />;
  return <Coffee size={13} aria-hidden="true" />;
}

function focusPodTarget(pod: StudioPod): void {
  if (pod.agentId) {
    dispatchModIntent(
      {
        type: 'agent.focus',
        agentId: pod.agentId,
        ...(pod.threadId ? { threadId: pod.threadId } : {}),
      },
      { explicitUserGesture: true, sourceModId: 'kite-verse' }
    );
    return;
  }
  if (pod.threadId) {
    dispatchModIntent(
      { type: 'thread.focus', threadId: pod.threadId },
      { explicitUserGesture: true, sourceModId: 'kite-verse' }
    );
  }
}

export const KiteVerseMod: React.FC<InteractiveModProps> = ({
  region,
  data,
  onAction,
  onOpenInDock,
  workspaceId,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const liveAgents = useModHostSlice('agents');
  const liveAsks = useModHostSlice('asks');
  const liveThreads = useModHostSlice('threads');
  const [storedPreset] = usePackPixelPreset();
  useCharacterPackRegistryVersion();
  const [budget] = usePixelFxBudget();
  const budgetMode = toPixelFxSpriteBudgetMode(budget);
  const activePreset: BakedCharacterPreset = isBakedPixelCharacterPreset(storedPreset)
    ? storedPreset
    : 'pack';
  const [selectedZoneId, setSelectedZoneId] = useState<StudioZoneId>('lab');
  const [selectedPodId, setSelectedPodId] = useState<string | null>(null);
  const [castingPodId, setCastingPodId] = useState<string | null>(null);
  const [castSeq, setCastSeq] = useState<number>(0);
  const castTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (castTimerRef.current !== null) {
        window.clearTimeout(castTimerRef.current);
      }
    };
  }, []);

  const triggerPodCast = (podId: string) => {
    setCastingPodId(podId);
    setCastSeq((seq) => seq + 1);
    if (castTimerRef.current !== null) {
      window.clearTimeout(castTimerRef.current);
    }
    castTimerRef.current = window.setTimeout(() => {
      setCastingPodId((current) => (current === podId ? null : current));
    }, 1000);
  };

  const hasLiveRecords = liveAgents.length > 0 || liveAsks.length > 0;
  const workspaceLabel = data.workspaceName || t('workspaceFallback');
  const threadLabel = data.threadsActiveTitle || t('kvNoActiveThread');

  const { runningCount, needsYouCount, waitingCount, threadsCount, isStandby, zones } = useMemo(() => {
    if (hasLiveRecords) {
      const runningAgents = liveAgents.filter((agent) => agent.status === 'running');
      const attentionAgents = liveAgents.filter(
        (agent) => agent.status === 'needs-you' || agent.status === 'error'
      );
      const idleAgents = liveAgents.filter(
        (agent) => agent.status === 'idle' || agent.status === 'completed'
      );

      const labAll: StudioPod[] = runningAgents.map((agent) => ({
        id: `agent-${agent.id}`,
        label: agent.name,
        tone: 'running',
        detail: [agent.model, agent.tool].filter(Boolean).join(' · ') || t('kvRunningInWorkspace', { workspace: workspaceLabel }),
        agentId: agent.id,
        threadId: agent.threadId ?? null,
      }));

      const askAgentIds = new Set(liveAsks.map((ask) => ask.agentId).filter(Boolean));
      const reviewAll: StudioPod[] = [
        ...liveAsks.map<StudioPod>((ask) => ({
          id: `ask-${ask.id}`,
          label: ask.title,
          tone: 'attention',
          detail: ask.threadTitle || ask.summary || t('kvAwaitingApproval'),
          agentId: ask.agentId ?? undefined,
          threadId: ask.threadId,
        })),
        ...attentionAgents
          .filter((agent) => !askAgentIds.has(agent.id))
          .map<StudioPod>((agent) => ({
            id: `agent-${agent.id}`,
            label: agent.name,
            tone: 'attention',
            detail: agent.tool || agent.model || t('kvNeedsAttention'),
            agentId: agent.id,
            threadId: agent.threadId ?? null,
            agentStatus: agent.status,
          })),
      ];

      const loungeAll: StudioPod[] = idleAgents.map((agent) => ({
        id: `agent-${agent.id}`,
        label: agent.name,
        tone: 'idle',
        detail: agent.model || t('kvReadyForTasks'),
        agentId: agent.id,
        threadId: agent.threadId ?? null,
      }));

      const coordinators = liveAgents.filter((agent) => !agent.parentId);
      const tCount = Math.max(liveThreads.length, data.threadsTotalCount);
      const commandPods: StudioPod[] =
        coordinators.length > 0
          ? coordinators.slice(0, MAX_VISIBLE_PODS).map((agent) => ({
              id: `coord-${agent.id}`,
              label: agent.name,
              tone: 'command',
              detail: t('kvThreadsDetail', { count: tCount, target: agent.model || threadLabel }),
              agentId: agent.id,
              threadId: agent.threadId ?? null,
            }))
          : tCount > 0
            ? [{ id: 'command-core', label: t('kvCoordinator'), tone: 'command', detail: t('kvThreadsDetail', { count: tCount, target: threadLabel }) }]
            : [];

      const commandCount = coordinators.length > 0 ? coordinators.length : commandPods.length;
      const builtZones: StudioZoneModel[] = [
        {
          id: 'command',
          title: t('kvZoneCommand'),
          count: commandCount,
          overflow: Math.max(0, coordinators.length - MAX_VISIBLE_PODS),
          tone: 'command',
          pods: commandPods,
          metricSummary: t('kvMetricCommand', { count: tCount }),
        },
        {
          id: 'lab',
          title: t('kvZoneLab'),
          count: labAll.length,
          overflow: Math.max(0, labAll.length - MAX_VISIBLE_PODS),
          tone: 'running',
          pods: labAll.slice(0, MAX_VISIBLE_PODS),
          metricSummary: t(labAll.length === 1 ? 'kvMetricLabOne' : 'kvMetricLabMany', { count: labAll.length }),
        },
        {
          id: 'review',
          title: t('kvZoneReview'),
          count: reviewAll.length,
          overflow: Math.max(0, reviewAll.length - MAX_VISIBLE_PODS),
          tone: 'attention',
          pods: reviewAll.slice(0, MAX_VISIBLE_PODS),
          metricSummary: t(reviewAll.length === 1 ? 'kvMetricReviewAlertOne' : 'kvMetricReviewAlertMany', { count: reviewAll.length }),
        },
        {
          id: 'lounge',
          title: t('kvZoneLounge'),
          count: loungeAll.length,
          overflow: Math.max(0, loungeAll.length - MAX_VISIBLE_PODS),
          tone: 'idle',
          pods: loungeAll.slice(0, MAX_VISIBLE_PODS),
          metricSummary: t(loungeAll.length === 1 ? 'kvMetricLoungeOne' : 'kvMetricLoungeMany', { count: loungeAll.length }),
        },
      ];

      return {
        runningCount: labAll.length,
        needsYouCount: reviewAll.length,
        waitingCount: loungeAll.length,
        threadsCount: tCount,
        isStandby: false,
        zones: builtZones,
      };
    }

    const rCount = Math.max(0, data.agentsRunningCount);
    const nCount = Math.max(0, data.agentsNeedsYouCount);
    const wCount = Math.max(0, data.agentsTotalCount - rCount - nCount);
    const labPods = buildFallbackPods('lab', rCount, 'running', t('kvFallbackActiveAgent'), t('kvRunningInWorkspace', { workspace: workspaceLabel }));
    const reviewPods = buildFallbackPods('review', nCount, 'attention', t('kvFallbackInReview'), t('kvFallbackReviewDetail'));
    const loungePods = buildFallbackPods('lounge', wCount, 'idle', t('kvFallbackIdle'), t('kvFallbackLoungeDetail'));
    const commandPods: StudioPod[] =
      data.threadsTotalCount > 0
        ? [{ id: 'command-core', label: t('kvCoordinator'), tone: 'command', detail: t('kvThreadsDetail', { count: data.threadsTotalCount, target: threadLabel }) }]
        : [];

    const builtZones: StudioZoneModel[] = [
      {
        id: 'command',
        title: t('kvZoneCommand'),
        count: commandPods.length,
        overflow: 0,
        tone: 'command',
        pods: commandPods,
        metricSummary: t('kvMetricCommand', { count: data.threadsTotalCount }),
      },
      {
        id: 'lab',
        title: t('kvZoneLab'),
        count: rCount,
        overflow: labPods.overflow,
        tone: 'running',
        pods: labPods.pods,
        metricSummary: t(rCount === 1 ? 'kvMetricLabOne' : 'kvMetricLabMany', { count: rCount }),
      },
      {
        id: 'review',
        title: t('kvZoneReview'),
        count: nCount,
        overflow: reviewPods.overflow,
        tone: 'attention',
        pods: reviewPods.pods,
        metricSummary: t(nCount === 1 ? 'kvMetricReviewAgentOne' : 'kvMetricReviewAgentMany', { count: nCount }),
      },
      {
        id: 'lounge',
        title: t('kvZoneLounge'),
        count: wCount,
        overflow: loungePods.overflow,
        tone: 'idle',
        pods: loungePods.pods,
        metricSummary: t(wCount === 1 ? 'kvMetricLoungeOne' : 'kvMetricLoungeMany', { count: wCount }),
      },
    ];

    return {
      runningCount: rCount,
      needsYouCount: nCount,
      waitingCount: wCount,
      threadsCount: data.threadsTotalCount,
      isStandby: data.agentsTotalCount === 0,
      zones: builtZones,
    };
  }, [
    data.agentsNeedsYouCount,
    data.agentsRunningCount,
    data.agentsTotalCount,
    data.threadsTotalCount,
    hasLiveRecords,
    liveAgents,
    liveAsks,
    liveThreads.length,
    t,
    threadLabel,
    workspaceLabel,
  ]);

  const activeZone = zones.find((z) => z.id === selectedZoneId) ?? zones[1];
  const activePod = selectedPodId ? zones.flatMap((z) => z.pods).find((p) => p.id === selectedPodId) ?? null : null;

  if (region === 'status-bar') {
    return (
      <button
        type="button"
        className="kv-statusbar-pill"
        data-testid="mod-kite-verse-statusbar"
        data-attention={needsYouCount > 0 ? 'true' : 'false'}
        onClick={() => onOpenInDock?.()}
        title={t('kvStatusBarTitle', { running: runningCount, attention: needsYouCount })}
      >
        <Sparkles size={12} className="kv-statusbar-pill__icon" aria-hidden="true" />
        <span className="kv-statusbar-pill__text">{t('kvStatusBarText', { count: runningCount })}</span>
        {needsYouCount > 0 && (
          <span className="kv-statusbar-pill__alert" aria-label={t('kvNeedsAttentionCount', { count: needsYouCount })}>
            {needsYouCount}
          </span>
        )}
      </button>
    );
  }

  if (region === 'sidebar') {
    return (
      <button
        type="button"
        className="kv-sidebar-card"
        data-testid="mod-kite-verse-sidebar"
        onClick={() => onOpenInDock?.()}
        title={t('kvOpenInPanelTitle')}
      >
        <div className="kv-sidebar-card__top">
          <span className="kv-sidebar-card__title">
            <Sparkles size={12} className="kv-sidebar-card__icon" aria-hidden="true" />
            <span>KiteVerse</span>
          </span>
          <span className={`kv-sidebar-card__badge ${isStandby ? 'kv-sidebar-card__badge--idle' : ''}`}>
            {isStandby ? t('kvStandbyBadge') : t('kvActiveCount', { count: runningCount })}
          </span>
        </div>
        <div className="kv-sidebar-card__pods" aria-hidden="true">
          <span className="kv-dot kv-dot--running" /><span>{runningCount}</span>
          <span className="kv-dot kv-dot--attention" /><span>{needsYouCount}</span>
          <span className="kv-dot kv-dot--idle" /><span>{waitingCount}</span>
          <span className="kv-sidebar-card__ws">{workspaceLabel}</span>
        </div>
      </button>
    );
  }

  return (
    <PanelShell surface="nested" padded className="kv-mod" data-testid="mod-kite-verse" data-workspace-id={workspaceId ?? undefined}>
      <PanelHeader
        compact
        className="kv-mod__header"
        icon={<span className="kv-mod__brand-icon" aria-hidden="true"><Sparkles size={14} /></span>}
        title="KiteVerse"
        subtitle={t('kvHeaderSubtitle', { workspace: workspaceLabel })}
        actions={
          <span className="kv-workspace-pill" title={t('kvChangedFilesTitle', { count: data.workspaceChangedCount })}>
            <GitBranch size={11} aria-hidden="true" />
            <span>{t('kvChangedCount', { count: data.workspaceChangedCount })}</span>
          </span>
        }
      />

      <div className="kv-mod__body">
        <section className="kv-kpi-grid" aria-label={t('kvTelemetryAria')}>
          <div className="kv-kpi-card">
            <span className="kv-kpi-card__label">{t('kvKpiActive')}</span>
            <span className={`kv-kpi-card__value ${runningCount > 0 ? 'kv-kpi-card__value--ok' : ''}`} data-testid="kv-kpi-running">
              {runningCount}
            </span>
          </div>
          <div className="kv-kpi-card">
            <span className="kv-kpi-card__label">{t('kvKpiAttention')}</span>
            <span className={`kv-kpi-card__value ${needsYouCount > 0 ? 'kv-kpi-card__value--warn' : ''}`} data-testid="kv-kpi-attention">
              {needsYouCount}
            </span>
          </div>
          <div className="kv-kpi-card">
            <span className="kv-kpi-card__label">{t('kvKpiThreads')}</span>
            <span className="kv-kpi-card__value kv-kpi-card__value--accent" data-testid="kv-kpi-threads">
              {threadsCount}
            </span>
          </div>
        </section>

        <section className="kv-observatory" aria-label={t('kvObservatoryAria')}>
          <StudioBlueprintBackdrop />
          <div className="kv-zones-grid">
            {zones.map((zone) => {
              const isSelected = zone.id === activeZone.id;
              return (
                <div key={zone.id} className={`kv-zone kv-zone--${zone.tone} ${isSelected ? 'kv-zone--selected' : ''}`} data-testid={`kv-zone-${zone.id}`}>
                  <button
                    type="button"
                    className="kv-zone__header"
                    aria-pressed={isSelected}
                    onClick={() => { setSelectedZoneId(zone.id); setSelectedPodId(null); }}
                  >
                    <span className="kv-zone__title-row">
                      <span className="kv-zone__icon">{renderZoneIcon(zone.id)}</span>
                      <span className="kv-zone__title">{zone.title}</span>
                    </span>
                    <span className="kv-zone__count">{zone.count}</span>
                  </button>

                  <div className="kv-zone__floor">
                    {zone.pods.length === 0 ? (
                      <span className="kv-zone__empty">{t('kvNoPods')}</span>
                    ) : (
                      <div className="kv-zone__pods">
                        {zone.pods.map((pod) => (
                          <button
                            key={pod.id}
                            type="button"
                            className={`kv-pod ${selectedPodId === pod.id ? 'kv-pod--selected' : ''} ${castingPodId === pod.id ? 'kv-pod--casting' : ''}`}
                            data-testid={`kv-pod-${pod.id}`}
                            data-casting={castingPodId === pod.id ? 'true' : 'false'}
                            title={`${pod.label}: ${pod.detail}`}
                            aria-label={t('kvPodInZoneAria', { label: pod.label, zone: zone.title })}
                            onClick={() => {
                              setSelectedZoneId(zone.id);
                              setSelectedPodId(pod.id);
                              triggerPodCast(pod.id);
                              focusPodTarget(pod);
                            }}
                          >
                            <StudioCharacterSprite
                              pod={pod}
                              preset={activePreset}
                              budgetMode={budgetMode}
                              casting={castingPodId === pod.id}
                              castKey={castSeq}
                            />
                          </button>
                        ))}
                        {zone.overflow > 0 && (
                          <span className="kv-pod-overflow" title={t('kvMoreAgentsTitle', { count: zone.overflow })}>+{zone.overflow}</span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {isStandby && (
            <div className="kv-standby-banner" data-testid="kv-standby-banner">
              <div className="kv-standby-banner__info">
                <Bot size={15} className="kv-standby-banner__icon" aria-hidden="true" />
                <div className="kv-standby-banner__copy">
                  <strong className="kv-standby-banner__title">{t('kvStandbyTitle')}</strong>
                  <span className="kv-standby-banner__desc">{t('kvStandbyDesc', { workspace: workspaceLabel })}</span>
                </div>
              </div>
              <button type="button" className="kv-action-btn kv-action-btn--accent" onClick={() => onAction('panel.open:agents')} data-testid="kv-standby-open-agents">
                <span>{t('kvOpenAgents')}</span>
              </button>
            </div>
          )}
        </section>

        <PanelCard surface="elevated" padding="sm" className="kv-inspector" data-testid="kv-inspector">
          <div className="kv-inspector__top">
            <div className="kv-inspector__title-group">
              <span className={`kv-dot kv-dot--${activePod ? activePod.tone : activeZone.tone}`} aria-hidden="true" />
              <strong className="kv-inspector__title">
                {activePod ? `${activeZone.title} · ${activePod.label}` : activeZone.metricSummary}
              </strong>
            </div>
            {needsYouCount > 0 && (
              <span className="kv-attention-chip">
                <AlertCircle size={11} aria-hidden="true" />
                <span>{t('kvAttentionChip', { count: needsYouCount })}</span>
              </span>
            )}
          </div>

          <div className="kv-inspector__meta">
            <span className="kv-inspector__meta-item" title={threadLabel}>
              <MessageSquare size={11} aria-hidden="true" />
              <span className="kv-inspector__truncate">{threadLabel}</span>
            </span>
            <span className="kv-inspector__meta-item">
              <GitBranch size={11} aria-hidden="true" />
              <span>{workspaceLabel} · {t('kvChangedCount', { count: data.workspaceChangedCount })}</span>
            </span>
          </div>

          {activePod && <p className="kv-inspector__detail">{activePod.detail}</p>}

          <div className="kv-inspector__actions">
            {activePod && (activePod.agentId || activePod.threadId) && (
              <button
                type="button"
                className="kv-action-btn kv-action-btn--accent"
                onClick={() => focusPodTarget(activePod)}
                data-testid="kv-focus-pod-btn"
              >
                <Bot size={12} aria-hidden="true" />
                <span>{activePod.agentId ? t('kvFocusAgent') : t('kvGoToThread')}</span>
              </button>
            )}
            <button type="button" className="kv-action-btn kv-action-btn--accent" onClick={() => onAction('panel.open:agents')} data-testid="kv-open-agents-btn">
              <Bot size={12} aria-hidden="true" />
              <span>{t('kvOpenAgents')}</span>
            </button>
            <button type="button" className="kv-action-btn" onClick={() => onAction('panel.open:diffs')} data-testid="kv-open-diffs-btn">
              <GitCompareArrows size={12} aria-hidden="true" />
              <span>{t('kvViewDiffs')}</span>
            </button>
          </div>
        </PanelCard>
      </div>
    </PanelShell>
  );
};

export default KiteVerseMod;
