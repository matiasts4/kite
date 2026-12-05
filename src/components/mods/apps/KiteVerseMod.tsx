import React, { useMemo, useState } from 'react';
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
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRegion, ModWidgetAction } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import type { ModRuntimeDataContext } from '../DeclarativeModRenderer';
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

const AgentPodGlyph: React.FC<{ tone: PodTone }> = ({ tone }) => (
  <svg className={`kv-pod__svg kv-pod__svg--${tone}`} viewBox="0 0 28 28" aria-hidden="true">
    <ellipse cx="14" cy="23.5" rx="9" ry="2.5" className="kv-pod-svg__shadow" />
    <rect x="6" y="7" width="16" height="14" rx="5" className="kv-pod-svg__chassis" />
    <rect x="8.5" y="10" width="11" height="6" rx="2.5" className="kv-pod-svg__visor" />
    <circle cx="11.5" cy="13" r="1.1" className="kv-pod-svg__eye" />
    <circle cx="16.5" cy="13" r="1.1" className="kv-pod-svg__eye" />
    <line x1="14" y1="4" x2="14" y2="7" className="kv-pod-svg__mast" />
    <circle cx="14" cy="3.5" r="1.6" className="kv-pod-svg__beacon" />
  </svg>
);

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
  const liveAgents = useModHostSlice('agents');
  const liveAsks = useModHostSlice('asks');
  const liveThreads = useModHostSlice('threads');
  const [selectedZoneId, setSelectedZoneId] = useState<StudioZoneId>('lab');
  const [selectedPodId, setSelectedPodId] = useState<string | null>(null);

  const hasLiveRecords = liveAgents.length > 0 || liveAsks.length > 0;
  const workspaceLabel = data.workspaceName || 'Workspace';
  const threadLabel = data.threadsActiveTitle || 'Sin hilo activo';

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
        detail: [agent.model, agent.tool].filter(Boolean).join(' · ') || `Ejecutando en ${workspaceLabel}`,
        agentId: agent.id,
        threadId: agent.threadId ?? null,
      }));

      const askAgentIds = new Set(liveAsks.map((ask) => ask.agentId).filter(Boolean));
      const reviewAll: StudioPod[] = [
        ...liveAsks.map<StudioPod>((ask) => ({
          id: `ask-${ask.id}`,
          label: ask.title,
          tone: 'attention',
          detail: ask.threadTitle || ask.summary || 'Esperando aprobación del operador',
          agentId: ask.agentId ?? undefined,
          threadId: ask.threadId,
        })),
        ...attentionAgents
          .filter((agent) => !askAgentIds.has(agent.id))
          .map<StudioPod>((agent) => ({
            id: `agent-${agent.id}`,
            label: agent.name,
            tone: 'attention',
            detail: agent.tool || agent.model || 'Requiere atención',
            agentId: agent.id,
            threadId: agent.threadId ?? null,
          })),
      ];

      const loungeAll: StudioPod[] = idleAgents.map((agent) => ({
        id: `agent-${agent.id}`,
        label: agent.name,
        tone: 'idle',
        detail: agent.model || 'Listo para recibir tareas',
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
              detail: `${tCount} hilos · ${agent.model || threadLabel}`,
              agentId: agent.id,
              threadId: agent.threadId ?? null,
            }))
          : tCount > 0
            ? [{ id: 'command-core', label: 'Coordinador', tone: 'command', detail: `${tCount} hilos · ${threadLabel}` }]
            : [];

      const commandCount = coordinators.length > 0 ? coordinators.length : commandPods.length;
      const builtZones: StudioZoneModel[] = [
        {
          id: 'command',
          title: 'Centro de mando',
          count: commandCount,
          overflow: Math.max(0, coordinators.length - MAX_VISIBLE_PODS),
          tone: 'command',
          pods: commandPods,
          metricSummary: `Centro de mando · ${tCount} hilos coordinados`,
        },
        {
          id: 'lab',
          title: 'Laboratorio',
          count: labAll.length,
          overflow: Math.max(0, labAll.length - MAX_VISIBLE_PODS),
          tone: 'running',
          pods: labAll.slice(0, MAX_VISIBLE_PODS),
          metricSummary: `Laboratorio · ${labAll.length} ${labAll.length === 1 ? 'agente ejecutando' : 'agentes ejecutando'}`,
        },
        {
          id: 'review',
          title: 'Revisión',
          count: reviewAll.length,
          overflow: Math.max(0, reviewAll.length - MAX_VISIBLE_PODS),
          tone: 'attention',
          pods: reviewAll.slice(0, MAX_VISIBLE_PODS),
          metricSummary: `Revisión · ${reviewAll.length} ${reviewAll.length === 1 ? 'alerta pendiente' : 'alertas pendientes'}`,
        },
        {
          id: 'lounge',
          title: 'Descanso',
          count: loungeAll.length,
          overflow: Math.max(0, loungeAll.length - MAX_VISIBLE_PODS),
          tone: 'idle',
          pods: loungeAll.slice(0, MAX_VISIBLE_PODS),
          metricSummary: `Descanso · ${loungeAll.length} ${loungeAll.length === 1 ? 'agente en espera' : 'agentes en espera'}`,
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
    const labPods = buildFallbackPods('lab', rCount, 'running', 'Agente activo', `Ejecutando en ${workspaceLabel}`);
    const reviewPods = buildFallbackPods('review', nCount, 'attention', 'En revisión', 'Esperando aprobación o entrada del operador');
    const loungePods = buildFallbackPods('lounge', wCount, 'idle', 'En espera', 'Listo para recibir tareas en el estudio');
    const commandPods: StudioPod[] =
      data.threadsTotalCount > 0
        ? [{ id: 'command-core', label: 'Coordinador', tone: 'command', detail: `${data.threadsTotalCount} hilos · ${threadLabel}` }]
        : [];

    const builtZones: StudioZoneModel[] = [
      {
        id: 'command',
        title: 'Centro de mando',
        count: commandPods.length,
        overflow: 0,
        tone: 'command',
        pods: commandPods,
        metricSummary: `Centro de mando · ${data.threadsTotalCount} hilos coordinados`,
      },
      {
        id: 'lab',
        title: 'Laboratorio',
        count: rCount,
        overflow: labPods.overflow,
        tone: 'running',
        pods: labPods.pods,
        metricSummary: `Laboratorio · ${rCount} ${rCount === 1 ? 'agente ejecutando' : 'agentes ejecutando'}`,
      },
      {
        id: 'review',
        title: 'Revisión',
        count: nCount,
        overflow: reviewPods.overflow,
        tone: 'attention',
        pods: reviewPods.pods,
        metricSummary: `Revisión · ${nCount} ${nCount === 1 ? 'agente requiere atención' : 'agentes requieren atención'}`,
      },
      {
        id: 'lounge',
        title: 'Descanso',
        count: wCount,
        overflow: loungePods.overflow,
        tone: 'idle',
        pods: loungePods.pods,
        metricSummary: `Descanso · ${wCount} ${wCount === 1 ? 'agente en espera' : 'agentes en espera'}`,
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
        title={`Abrir KiteVerse (${runningCount} activos, ${needsYouCount} requieren atención)`}
      >
        <Sparkles size={12} className="kv-statusbar-pill__icon" aria-hidden="true" />
        <span className="kv-statusbar-pill__text">KiteVerse · {runningCount} activos</span>
        {needsYouCount > 0 && (
          <span className="kv-statusbar-pill__alert" aria-label={`${needsYouCount} requieren atención`}>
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
        title="Abrir observatorio KiteVerse en el panel"
      >
        <div className="kv-sidebar-card__top">
          <span className="kv-sidebar-card__title">
            <Sparkles size={12} className="kv-sidebar-card__icon" aria-hidden="true" />
            <span>KiteVerse</span>
          </span>
          <span className={`kv-sidebar-card__badge ${isStandby ? 'kv-sidebar-card__badge--idle' : ''}`}>
            {isStandby ? 'En espera' : `${runningCount} activos`}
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
        subtitle={`Observatorio Showcase · ${workspaceLabel}`}
        actions={
          <span className="kv-workspace-pill" title={`${data.workspaceChangedCount} archivos modificados`}>
            <GitBranch size={11} aria-hidden="true" />
            <span>{data.workspaceChangedCount} cambios</span>
          </span>
        }
      />

      <div className="kv-mod__body">
        <section className="kv-kpi-grid" aria-label="Telemetría de agentes">
          <div className="kv-kpi-card">
            <span className="kv-kpi-card__label">Activos</span>
            <span className={`kv-kpi-card__value ${runningCount > 0 ? 'kv-kpi-card__value--ok' : ''}`} data-testid="kv-kpi-running">
              {runningCount}
            </span>
          </div>
          <div className="kv-kpi-card">
            <span className="kv-kpi-card__label">Requieren atención</span>
            <span className={`kv-kpi-card__value ${needsYouCount > 0 ? 'kv-kpi-card__value--warn' : ''}`} data-testid="kv-kpi-attention">
              {needsYouCount}
            </span>
          </div>
          <div className="kv-kpi-card">
            <span className="kv-kpi-card__label">Hilos</span>
            <span className="kv-kpi-card__value kv-kpi-card__value--accent" data-testid="kv-kpi-threads">
              {threadsCount}
            </span>
          </div>
        </section>

        <section className="kv-observatory" aria-label="Observatorio arquitectónico del estudio">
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
                      <span className="kv-zone__empty">Sin pods</span>
                    ) : (
                      <div className="kv-zone__pods">
                        {zone.pods.map((pod) => (
                          <button
                            key={pod.id}
                            type="button"
                            className={`kv-pod ${selectedPodId === pod.id ? 'kv-pod--selected' : ''}`}
                            data-testid={`kv-pod-${pod.id}`}
                            title={`${pod.label}: ${pod.detail}`}
                            aria-label={`${pod.label} en ${zone.title}`}
                            onClick={() => {
                              setSelectedZoneId(zone.id);
                              setSelectedPodId(pod.id);
                              focusPodTarget(pod);
                            }}
                          >
                            <AgentPodGlyph tone={pod.tone} />
                          </button>
                        ))}
                        {zone.overflow > 0 && (
                          <span className="kv-pod-overflow" title={`${zone.overflow} agentes adicionales`}>+{zone.overflow}</span>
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
                  <strong className="kv-standby-banner__title">Estudio en espera</strong>
                  <span className="kv-standby-banner__desc">Sin agentes activos en {workspaceLabel}</span>
                </div>
              </div>
              <button type="button" className="kv-action-btn kv-action-btn--accent" onClick={() => onAction('panel.open:agents')} data-testid="kv-standby-open-agents">
                <span>Abrir Agentes</span>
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
                <span>{needsYouCount} atención</span>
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
              <span>{workspaceLabel} · {data.workspaceChangedCount} cambios</span>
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
                <span>{activePod.agentId ? 'Enfocar agente' : 'Ir al hilo'}</span>
              </button>
            )}
            <button type="button" className="kv-action-btn kv-action-btn--accent" onClick={() => onAction('panel.open:agents')} data-testid="kv-open-agents-btn">
              <Bot size={12} aria-hidden="true" />
              <span>Abrir Agentes</span>
            </button>
            <button type="button" className="kv-action-btn" onClick={() => onAction('panel.open:diffs')} data-testid="kv-open-diffs-btn">
              <GitCompareArrows size={12} aria-hidden="true" />
              <span>Ver Diffs</span>
            </button>
          </div>
        </PanelCard>
      </div>
    </PanelShell>
  );
};

export default KiteVerseMod;
