import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bot,
  CheckCircle2,
  Coffee,
  Cpu,
  GitBranch,
  GitCompareArrows,
  GraduationCap,
  MessageSquare,
  Monitor,
  PanelBottom,
  Radar,
  Search,
  Server,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { useExtensionSharedState } from '../../../lib/extensions/extensionSharedBus';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRegion, ModWidgetAction } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { useCharacterPackRegistryVersion } from '../../../lib/pack/characterPackRegistry';
import { isStudio3DCharacterPack } from '../../../lib/pack/studio3dCharacterPacks';
import { mapKiteArchetypeToPixel } from '../../../lib/pack/packPixelPack';
import { resolvePackCharacter } from '../../../lib/packCharacters';
import { toPixelFxSpriteBudgetMode, usePixelFxBudget } from '../../../lib/pixelfx/pixelFxPrefs';
import type { KiteCharacterV2State } from '../../../lib/pixelfx/kiteCharactersManifest.generated';
import type { ModRuntimeDataContext } from '../DeclarativeModRenderer';
import {
  PixelCharacterV2Sprite,
  isBakedPixelCharacterPreset,
  type BakedCharacterPreset,
} from '../../pixelfx/PixelFxCharacterStage';
import { usePackPixelPreset } from '../../ui/PackCharacterAvatar';
import { Studio3DPackActor } from '../../ui/Studio3DPackActor';
import { PanelCard, PanelShell } from '../../ui/PanelPrimitives';
import { KiteVerseAmbientStrip } from './KiteVerseAmbientStrip';
import {
  AMBIENT_STRIP_BUS_KEY,
  ESCALATION_META,
  ESCALATION_ORDER,
  buildKiteVerseStudioModel,
  buildKiteVerseZones,
  type KiteVerseEscalationState,
  type StudioCoordinatorDesk,
  type StudioInternStool,
  type StudioPod,
  type StudioZoneId,
} from './kiteVerseStudioModel';
import './kite-verse-mod.css';

export interface InteractiveModProps {
  region: ModRegion;
  data: ModRuntimeDataContext;
  onAction: (action: ModWidgetAction) => void;
  onOpenInDock?: () => void;
  workspaceId?: string | null;
}

const ICON_PROPS = { size: 14, strokeWidth: 1.5, 'aria-hidden': true as const };

function mapPodToPixelState(pod: StudioPod): KiteCharacterV2State {
  if (pod.escalation) return ESCALATION_META[pod.escalation].pixelState;
  if (pod.agentStatus === 'error') return 'issue';
  if (pod.tone === 'running' || pod.tone === 'command') return 'working';
  if (pod.tone === 'attention') return 'needs_you';
  return 'waiting';
}

const StudioCharacterSprite: React.FC<{
  label: string;
  isCoordinator: boolean;
  pixelState: KiteCharacterV2State;
  toneClass: string;
  size?: number;
  preset: string;
  budgetMode: ReturnType<typeof toPixelFxSpriteBudgetMode>;
  casting?: boolean;
  castKey?: number;
}> = ({
  label,
  isCoordinator,
  pixelState,
  toneClass,
  size = 40,
  preset,
  budgetMode,
  casting = false,
  castKey = 0,
}) => {
  const meta = resolvePackCharacter({ name: label, isCoordinator });
  const archetype = mapKiteArchetypeToPixel(meta.id, isCoordinator);
  const isStudio3D = isStudio3DCharacterPack(preset);
  const pixelPreset: BakedCharacterPreset = isBakedPixelCharacterPreset(preset) ? preset : 'pack';
  return (
    <span className={`kv-pod__pad ${toneClass}`} aria-hidden="true">
      {isStudio3D ? (
        <Studio3DPackActor
          presetId={preset}
          archetype={archetype}
          pixelState={pixelState}
          size={size}
          mode="snapshot"
          triggerKey={castKey}
        />
      ) : (
        <PixelCharacterV2Sprite
          archetype={archetype}
          state={pixelState}
          preset={pixelPreset}
          size={size}
          budgetMode={budgetMode}
          casting={casting}
          castKey={castKey}
        />
      )}
    </span>
  );
};

function renderZoneIcon(zoneId: StudioZoneId): React.ReactNode {
  if (zoneId === 'command') return <Cpu {...ICON_PROPS} />;
  if (zoneId === 'lab') return <Activity {...ICON_PROPS} />;
  if (zoneId === 'review') return <ShieldAlert {...ICON_PROPS} />;
  return <Coffee {...ICON_PROPS} />;
}

function focusTarget(target: { agentId?: string; threadId?: string | null }): void {
  if (target.agentId) {
    dispatchModIntent(
      {
        type: 'agent.focus',
        agentId: target.agentId,
        ...(target.threadId ? { threadId: target.threadId } : {}),
      },
      { explicitUserGesture: true, sourceModId: 'kite-verse' }
    );
    return;
  }
  if (target.threadId) {
    dispatchModIntent(
      { type: 'thread.focus', threadId: target.threadId },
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
  const liveMcp = useModHostSlice('mcp');
  const [ambientStripOpen, setAmbientStripOpen] = useExtensionSharedState<boolean>(
    AMBIENT_STRIP_BUS_KEY,
    false
  );
  const [storedPreset] = usePackPixelPreset();
  useCharacterPackRegistryVersion();
  const [budget] = usePixelFxBudget();
  const budgetMode = toPixelFxSpriteBudgetMode(budget);
  const activePreset: string =
    isStudio3DCharacterPack(storedPreset) || isBakedPixelCharacterPreset(storedPreset)
      ? storedPreset
      : 'studio3d';

  const [searchQuery, setSearchQuery] = useState('');
  const [stateFilter, setStateFilter] = useState<KiteVerseEscalationState | 'all'>('all');
  const [selectedZoneId, setSelectedZoneId] = useState<StudioZoneId>('lab');
  const [selectedPodId, setSelectedPodId] = useState<string | null>(null);
  const [selectedSeat, setSelectedSeat] = useState<{
    kind: 'desk' | 'intern';
    desk?: StudioCoordinatorDesk;
    intern?: StudioInternStool;
  } | null>(null);
  const [castingPodId, setCastingPodId] = useState<string | null>(null);
  const [castSeq, setCastSeq] = useState<number>(0);
  const castTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (castTimerRef.current !== null) window.clearTimeout(castTimerRef.current);
    };
  }, []);

  const triggerPodCast = (podId: string) => {
    setCastingPodId(podId);
    setCastSeq((seq) => seq + 1);
    if (castTimerRef.current !== null) window.clearTimeout(castTimerRef.current);
    castTimerRef.current = window.setTimeout(() => {
      setCastingPodId((current) => (current === podId ? null : current));
    }, 1000);
  };

  const workspaceLabel = data.workspaceName || t('workspaceFallback');
  const threadLabel = data.threadsActiveTitle || t('kvNoActiveThread');
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const studioModel = useMemo(
    () =>
      buildKiteVerseStudioModel({
        agents: liveAgents,
        threads: liveThreads,
        asks: liveAsks,
        mcp: liveMcp,
        workspaceName: workspaceLabel,
        searchQuery,
        stateFilter,
      }),
    [liveAgents, liveAsks, liveMcp, liveThreads, searchQuery, stateFilter, workspaceLabel]
  );

  const { runningCount, needsYouCount, waitingCount, threadsCount, isStandby, zones } = useMemo(
    () =>
      buildKiteVerseZones({
        liveAgents,
        liveAsks,
        liveThreadsCount: liveThreads.length,
        agentsRunningCount: data.agentsRunningCount,
        agentsNeedsYouCount: data.agentsNeedsYouCount,
        agentsTotalCount: data.agentsTotalCount,
        threadsTotalCount: data.threadsTotalCount,
        workspaceLabel,
        threadLabel,
        normalizedQuery,
        t: t as (key: never, vars?: Record<string, string | number>) => string,
      }),
    [
      data.agentsNeedsYouCount,
      data.agentsRunningCount,
      data.agentsTotalCount,
      data.threadsTotalCount,
      liveAgents,
      liveAsks,
      liveThreads.length,
      normalizedQuery,
      t,
      threadLabel,
      workspaceLabel,
    ]
  );

  const activeZone = zones.find((z) => z.id === selectedZoneId) ?? zones[1];
  const activePod = selectedPodId
    ? zones.flatMap((z) => z.pods).find((p) => p.id === selectedPodId) ?? null
    : null;

  if (region === 'status-bar') {
    const statusDotTone =
      needsYouCount > 0 ? 'attention' : runningCount > 0 ? 'running' : 'idle';
    return (
      <button
        type="button"
        className="kv-statusbar-pill"
        data-testid="mod-kite-verse-statusbar"
        data-attention={needsYouCount > 0 ? 'true' : 'false'}
        onClick={() => onOpenInDock?.()}
        title={t('kvStatusBarTitle', { running: runningCount, attention: needsYouCount })}
      >
        <span className={`kv-dot kv-dot--${statusDotTone}`} aria-hidden="true" />
        <Radar {...ICON_PROPS} className="kv-statusbar-pill__icon" />
        <span className="kv-statusbar-pill__text">
          {t('kvStatusBarText', { count: runningCount })}
        </span>
        {needsYouCount > 0 && (
          <span
            className="kv-statusbar-pill__alert"
            aria-label={t('kvNeedsAttentionCount', { count: needsYouCount })}
          >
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
            <Radar {...ICON_PROPS} className="kv-sidebar-card__icon" />
            <span>KiteVerse</span>
          </span>
          <span
            className={`kv-sidebar-card__badge ${isStandby ? 'kv-sidebar-card__badge--idle' : ''}`}
          >
            {isStandby ? t('kvStandbyBadge') : t('kvActiveCount', { count: runningCount })}
          </span>
        </div>
        <div className="kv-sidebar-card__metrics">
          <span className="kv-sidebar-card__metric">
            <span className="kv-dot kv-dot--running" aria-hidden="true" />
            <span>{runningCount}</span>
          </span>
          <span className="kv-sidebar-card__metric">
            <span className="kv-dot kv-dot--attention" aria-hidden="true" />
            <span>{needsYouCount}</span>
          </span>
          <span className="kv-sidebar-card__metric">
            <span className="kv-dot kv-dot--idle" aria-hidden="true" />
            <span>{waitingCount}</span>
          </span>
          <span className="kv-sidebar-card__ws">{workspaceLabel}</span>
        </div>
      </button>
    );
  }

  const activeSeatTitle = selectedSeat?.intern
    ? `${selectedSeat.intern.name} · ${selectedSeat.intern.role}`
    : selectedSeat?.desk
      ? `Desk #${selectedSeat.desk.deskIndex} · ${selectedSeat.desk.name}`
      : activePod
        ? `${activeZone.title} · ${activePod.label}`
        : activeZone.metricSummary;

  const activeSeatDetail = selectedSeat?.intern
    ? selectedSeat.intern.detail
    : selectedSeat?.desk
      ? selectedSeat.desk.detail
      : activePod?.detail ?? null;

  const activeSeatAskId = selectedSeat?.desk?.askId ?? activePod?.askId ?? null;
  const activeSeatFocusTarget = selectedSeat?.intern
    ? { agentId: selectedSeat.intern.agentId, threadId: selectedSeat.intern.threadId }
    : selectedSeat?.desk
      ? { agentId: selectedSeat.desk.agentId, threadId: selectedSeat.desk.threadId }
      : activePod
        ? { agentId: activePod.agentId, threadId: activePod.threadId }
        : null;

  return (
    <PanelShell
      surface="nested"
      padded
      className="kv-mod"
      data-testid="mod-kite-verse"
      data-workspace-id={workspaceId ?? undefined}
    >
      <header className="kv-top-bar">
        <div className="kv-top-bar__identity">
          <div className="kv-top-bar__title-row">
            <span className="kv-mod__brand-icon" aria-hidden="true">
              <Cpu {...ICON_PROPS} />
            </span>
            <h2 className="kv-top-bar__title">KiteVerse Studio</h2>
          </div>

          <section className="kv-telemetry-inline" aria-label={t('kvTelemetryAria')}>
            <span className="kv-telemetry-item">
              <span className="kv-dot kv-dot--running" aria-hidden="true" />
              <span
                className={`kv-telemetry-item__value ${runningCount > 0 ? 'kv-telemetry-item__value--ok' : ''}`}
                data-testid="kv-kpi-running"
              >
                {runningCount}
              </span>
              <span className="kv-telemetry-item__label">{t('kvKpiActive')}</span>
            </span>
            <span className="kv-telemetry-sep" aria-hidden="true">·</span>
            <span className="kv-telemetry-item">
              <span className="kv-dot kv-dot--attention" aria-hidden="true" />
              <span
                className={`kv-telemetry-item__value ${needsYouCount > 0 ? 'kv-telemetry-item__value--warn' : ''}`}
                data-testid="kv-kpi-attention"
              >
                {needsYouCount}
              </span>
              <span className="kv-telemetry-item__label">{t('kvKpiAttention')}</span>
            </span>
            <span className="kv-telemetry-sep" aria-hidden="true">·</span>
            <span className="kv-telemetry-item">
              <span className="kv-dot kv-dot--command" aria-hidden="true" />
              <span
                className="kv-telemetry-item__value kv-telemetry-item__value--accent"
                data-testid="kv-kpi-threads"
              >
                {threadsCount}
              </span>
              <span className="kv-telemetry-item__label">{t('kvKpiThreads')}</span>
            </span>
          </section>
        </div>

        <div className="kv-top-bar__controls">
          <label className="kv-search-box" aria-label="Filter studio seats">
            <Search {...ICON_PROPS} className="kv-search-box__icon" />
            <input
              type="text"
              className="kv-search-box__input"
              data-testid="kv-studio-search"
              placeholder="Filter agents..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery ? (
              <button
                type="button"
                className="kv-search-box__clear"
                aria-label="Clear filter"
                onClick={() => setSearchQuery('')}
              >
                <X {...ICON_PROPS} />
              </button>
            ) : null}
          </label>

          <button
            type="button"
            className={`kv-strip-toggle ${ambientStripOpen ? 'kv-strip-toggle--active' : ''}`}
            data-testid="kv-ambient-strip-toggle"
            aria-pressed={ambientStripOpen}
            title="Toggle 72px ambient companion strip"
            onClick={() => setAmbientStripOpen(!ambientStripOpen)}
          >
            <span className="kv-strip-switch" aria-hidden="true">
              <span className="kv-strip-switch__thumb" />
            </span>
            <PanelBottom {...ICON_PROPS} />
            <span>Ambient strip</span>
          </button>
        </div>
      </header>

      <div className="kv-mod__body">
        <section className="kv-observatory kv-studio-canvas" aria-label={t('kvObservatoryAria')}>
          <div className="kv-floor-toolbar">
            <div className="kv-rack-bar" data-testid="kv-server-rack">
              <span className="kv-rack-bar__label">
                <Server {...ICON_PROPS} />
                <span>Studio rack</span>
              </span>
              <span className="kv-rack-bar__meta">
                MCP {studioModel.serverRack.readyServers}/{studioModel.serverRack.totalServers} ·{' '}
                {runningCount} active
              </span>
              <div className="kv-rack-leds" aria-label="Server rack status indicators">
                {studioModel.serverRack.leds.map((led) => (
                  <span
                    key={led.id}
                    className={`kv-rack-led kv-rack-led--${led.tone} ${led.active ? 'kv-rack-led--pulse' : ''}`}
                    title={led.label}
                  />
                ))}
              </div>
            </div>

            <div className="kv-legend-pills" role="group" aria-label="Escalation states">
              {ESCALATION_ORDER.map((stateKey) => {
                const meta = ESCALATION_META[stateKey];
                const count = studioModel.stateCounts[stateKey];
                const active = stateFilter === stateKey;
                return (
                  <button
                    key={stateKey}
                    type="button"
                    className={`kv-legend-pill kv-legend-pill--${stateKey} ${active ? 'kv-legend-pill--active' : ''}`}
                    data-testid={`kv-state-pill-${stateKey}`}
                    aria-pressed={active}
                    title={`${meta.label}: ${count}`}
                    onClick={() => setStateFilter((curr) => (curr === stateKey ? 'all' : stateKey))}
                  >
                    <span className={`kv-state-dot kv-state-dot--${stateKey}`} aria-hidden="true" />
                    <span>{meta.shortLabel}</span>
                    <span className="kv-legend-pill__count">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {studioModel.desks.length > 0 ? (
            <div className="kv-desks-grid" data-testid="kv-desks-grid">
              {studioModel.desks.map((desk) => {
                const deskMeta = ESCALATION_META[desk.state];
                const isDeskSelected =
                  selectedSeat?.kind === 'desk' && selectedSeat.desk?.id === desk.id;
                return (
                  <div
                    key={desk.id}
                    className={`kv-desk-cluster ${desk.dimmed && !desk.hasMatchingIntern ? 'kv-seat--dimmed' : ''}`}
                    data-testid={`kv-desk-cluster-${desk.id}`}
                    data-dimmed={desk.dimmed ? 'true' : 'false'}
                  >
                    <button
                      type="button"
                      className={`kv-desk kv-desk--${desk.state} ${isDeskSelected ? 'kv-desk--selected' : ''} ${desk.dimmed ? 'kv-seat--dimmed' : ''}`}
                      data-testid={`kv-desk-${desk.id}`}
                      data-state={desk.state}
                      data-dimmed={desk.dimmed ? 'true' : 'false'}
                      onClick={() => {
                        setSelectedSeat({ kind: 'desk', desk });
                        setSelectedPodId(null);
                        triggerPodCast(desk.podId);
                        focusTarget({ agentId: desk.agentId, threadId: desk.threadId });
                      }}
                    >
                      <div className="kv-desk__header">
                        <span className="kv-nameplate">
                          <span
                            className={`kv-state-dot kv-state-dot--${desk.state}`}
                            aria-hidden="true"
                          />
                          <span className="kv-nameplate__text">{desk.name}</span>
                        </span>
                        <span className="kv-desk__state-tag">{deskMeta.shortLabel}</span>
                      </div>

                      <div className="kv-desk__monitors" aria-hidden="true">
                        <span className={`kv-monitor kv-monitor--${desk.monitorGlow}`}>
                          <Monitor {...ICON_PROPS} />
                          <span className="kv-monitor__code">
                            {desk.activeFile || desk.activeTool || deskMeta.shortLabel}
                          </span>
                        </span>
                        <span
                          className={`kv-monitor kv-monitor--secondary kv-monitor--${desk.monitorGlow}`}
                        />
                      </div>

                      <div className="kv-desk__surface">
                        <StudioCharacterSprite
                          label={desk.name}
                          isCoordinator
                          pixelState={deskMeta.pixelState}
                          toneClass={`kv-pod__pad--${desk.state}`}
                          size={40}
                          preset={activePreset}
                          budgetMode={budgetMode}
                          casting={castingPodId === desk.podId}
                          castKey={castSeq}
                        />
                        <div className="kv-desk__info">
                          <span className="kv-desk__sub">
                            {desk.activeTool || desk.threadTitle || deskMeta.label}
                          </span>
                        </div>
                      </div>
                    </button>

                    {desk.interns.length > 0 ? (
                      <div className="kv-intern-row" data-testid={`kv-interns-${desk.id}`}>
                        {desk.interns.map((intern) => {
                          const internMeta = ESCALATION_META[intern.state];
                          const isInternSelected =
                            selectedSeat?.kind === 'intern' && selectedSeat.intern?.id === intern.id;
                          return (
                            <button
                              key={intern.id}
                              type="button"
                              className={`kv-intern-stool kv-intern-stool--${intern.state} ${isInternSelected ? 'kv-intern-stool--selected' : ''} ${intern.dimmed ? 'kv-seat--dimmed' : ''}`}
                              data-testid={`kv-intern-${intern.id}`}
                              data-state={intern.state}
                              data-graduating={intern.graduating ? 'true' : 'false'}
                              data-dimmed={intern.dimmed ? 'true' : 'false'}
                              title={`${intern.name} (${intern.role}) · ${internMeta.label}`}
                              onClick={() => {
                                setSelectedSeat({ kind: 'intern', intern, desk });
                                setSelectedPodId(null);
                                triggerPodCast(intern.podId);
                                focusTarget({ agentId: intern.agentId, threadId: intern.threadId });
                              }}
                            >
                              <StudioCharacterSprite
                                label={intern.name}
                                isCoordinator={false}
                                pixelState={internMeta.pixelState}
                                toneClass={`kv-pod__pad--${intern.state}`}
                                size={28}
                                preset={activePreset}
                                budgetMode={budgetMode}
                              />
                              <span className="kv-intern-stool__meta">
                                <span className="kv-intern-stool__name">{intern.name}</span>
                                <span className="kv-intern-stool__role">{intern.role}</span>
                              </span>
                              {intern.graduating ? (
                                <span
                                  className="kv-graduation-badge"
                                  data-testid={`kv-grad-badge-${intern.id}`}
                                  title="Graduated subagent"
                                >
                                  <GraduationCap {...ICON_PROPS} />
                                  <Sparkles {...ICON_PROPS} />
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          <div className="kv-zones-grid">
            {zones.map((zone) => {
              const isSelected = zone.id === activeZone.id;
              return (
                <div
                  key={zone.id}
                  className={`kv-zone kv-zone--${zone.tone} ${isSelected ? 'kv-zone--selected' : ''}`}
                  data-testid={`kv-zone-${zone.id}`}
                >
                  <button
                    type="button"
                    className="kv-zone__header"
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedZoneId(zone.id);
                      setSelectedPodId(null);
                      setSelectedSeat(null);
                    }}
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
                            className={`kv-pod ${selectedPodId === pod.id ? 'kv-pod--selected' : ''} ${castingPodId === pod.id ? 'kv-pod--casting' : ''} ${pod.dimmed ? 'kv-seat--dimmed' : ''}`}
                            data-testid={`kv-pod-${pod.id}`}
                            data-casting={castingPodId === pod.id ? 'true' : 'false'}
                            data-dimmed={pod.dimmed ? 'true' : 'false'}
                            title={`${pod.label}: ${pod.detail}`}
                            aria-label={t('kvPodInZoneAria', { label: pod.label, zone: zone.title })}
                            onClick={() => {
                              setSelectedZoneId(zone.id);
                              setSelectedPodId(pod.id);
                              setSelectedSeat(null);
                              triggerPodCast(pod.id);
                              focusTarget({ agentId: pod.agentId, threadId: pod.threadId });
                            }}
                          >
                            <span className="kv-nameplate kv-nameplate--pod">
                              <span
                                className={`kv-dot kv-dot--${pod.tone}`}
                                aria-hidden="true"
                              />
                              <span className="kv-nameplate__text">{pod.label}</span>
                            </span>
                            <StudioCharacterSprite
                              label={pod.label}
                              isCoordinator={pod.tone === 'command'}
                              pixelState={mapPodToPixelState(pod)}
                              toneClass={`kv-pod__pad--${pod.tone}`}
                              size={38}
                              preset={activePreset}
                              budgetMode={budgetMode}
                              casting={castingPodId === pod.id}
                              castKey={castSeq}
                            />
                          </button>
                        ))}
                        {zone.overflow > 0 && (
                          <span
                            className="kv-pod-overflow"
                            title={t('kvMoreAgentsTitle', { count: zone.overflow })}
                          >
                            +{zone.overflow}
                          </span>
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
                <Bot {...ICON_PROPS} className="kv-standby-banner__icon" />
                <div className="kv-standby-banner__copy">
                  <strong className="kv-standby-banner__title">{t('kvStandbyTitle')}</strong>
                  <span className="kv-standby-banner__desc">
                    {t('kvStandbyDesc', { workspace: workspaceLabel })}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="kv-action-btn kv-action-btn--accent"
                onClick={() => onAction('panel.open:agents')}
                data-testid="kv-standby-open-agents"
              >
                <span>{t('kvOpenAgents')}</span>
              </button>
            </div>
          )}
        </section>

        <PanelCard surface="elevated" padding="sm" className="kv-inspector" data-testid="kv-inspector">
          <div className="kv-inspector__top">
            <div className="kv-inspector__title-group">
              <span
                className={`kv-dot kv-dot--${activePod ? activePod.tone : activeZone.tone}`}
                aria-hidden="true"
              />
              <strong className="kv-inspector__title">{activeSeatTitle}</strong>
            </div>
            {needsYouCount > 0 && (
              <span className="kv-attention-chip">
                <AlertCircle {...ICON_PROPS} />
                <span>{t('kvAttentionChip', { count: needsYouCount })}</span>
              </span>
            )}
          </div>

          <div className="kv-inspector__meta">
            <span className="kv-inspector__meta-item" title={threadLabel}>
              <MessageSquare {...ICON_PROPS} />
              <span className="kv-inspector__truncate">{threadLabel}</span>
            </span>
            <span
              className="kv-inspector__meta-item"
              title={t('kvChangedFilesTitle', { count: data.workspaceChangedCount })}
            >
              <GitBranch {...ICON_PROPS} />
              <span>
                {workspaceLabel} · {t('kvChangedCount', { count: data.workspaceChangedCount })}
              </span>
            </span>
          </div>

          {activeSeatDetail && <p className="kv-inspector__detail">{activeSeatDetail}</p>}

          <div className="kv-inspector__actions">
            {activeSeatAskId ? (
              <button
                type="button"
                className="kv-action-btn kv-action-btn--accent"
                data-testid="kv-resolve-ask-btn"
                onClick={() =>
                  dispatchModIntent(
                    {
                      type: 'approval.resolve',
                      approvalId: activeSeatAskId,
                      decision: 'approve',
                      ...(activeSeatFocusTarget?.threadId
                        ? { threadId: activeSeatFocusTarget.threadId }
                        : {}),
                    },
                    { explicitUserGesture: true, sourceModId: 'kite-verse' }
                  )
                }
              >
                <CheckCircle2 {...ICON_PROPS} />
                <span>Approve</span>
              </button>
            ) : null}
            {activeSeatFocusTarget &&
              (activeSeatFocusTarget.agentId || activeSeatFocusTarget.threadId) && (
                <button
                  type="button"
                  className="kv-action-btn kv-action-btn--accent"
                  onClick={() => focusTarget(activeSeatFocusTarget)}
                  data-testid="kv-focus-pod-btn"
                >
                  <Bot {...ICON_PROPS} />
                  <span>
                    {activeSeatFocusTarget.agentId ? t('kvFocusAgent') : t('kvGoToThread')}
                  </span>
                </button>
              )}
            <button
              type="button"
              className={`kv-action-btn${activeSeatFocusTarget && (activeSeatFocusTarget.agentId || activeSeatFocusTarget.threadId) ? '' : ' kv-action-btn--accent'}`}
              onClick={() => onAction('panel.open:agents')}
              data-testid="kv-open-agents-btn"
            >
              <Bot {...ICON_PROPS} />
              <span>{t('kvOpenAgents')}</span>
            </button>
            <button
              type="button"
              className="kv-action-btn"
              onClick={() => onAction('panel.open:diffs')}
              data-testid="kv-open-diffs-btn"
            >
              <GitCompareArrows {...ICON_PROPS} />
              <span>{t('kvViewDiffs')}</span>
            </button>
          </div>
        </PanelCard>

        {ambientStripOpen ? <KiteVerseAmbientStrip actors={studioModel.ambientActors} /> : null}
      </div>
    </PanelShell>
  );
};

export default KiteVerseMod;
