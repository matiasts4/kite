import React, { useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpRight, Check, CheckCircle2, MessageSquare, ShieldAlert, X } from 'lucide-react';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModAskItem, ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';

type AskFilter = 'all' | ModAskItem['kind'];
const KIND_LABELS: Record<ModAskItem['kind'], string> = { approval: 'Aprobación', 'show-question': 'Pregunta Show', error: 'Error' };
const FILTER_OPTIONS: ReadonlyArray<{ id: AskFilter; label: string }> = [
  { id: 'all', label: 'Todas' },
  { id: 'approval', label: 'Aprobaciones' },
  { id: 'show-question', label: 'Show' },
  { id: 'error', label: 'Errores' },
];
const askTone = (ask: ModAskItem): ModTone => (ask.kind === 'error' || ask.urgent ? 'danger' : ask.kind === 'approval' ? 'warn' : 'accent');
const askPriority = (ask: ModAskItem): number => (ask.kind === 'error' || ask.urgent ? 0 : ask.kind === 'approval' ? 1 : 2);
function formatAgeLabel(createdAtMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - createdAtMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h`;
}

export const ApprovalsTriageMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenInDock,
}) => {
  const asks = useModHostSlice('asks');
  const agents = useModHostSlice('agents');
  const threads = useModHostSlice('threads');
  const [filter, setFilter] = useState<AskFilter>('all');

  const showShowQuestions = config?.showShowQuestions !== false;
  const autoJumpOnResolve = config?.autoJumpOnResolve === true;

  const threadTitleById = useMemo(() => new Map(threads.map((t) => [t.id, t.title])), [threads]);
  const agentNameById = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents]);
  const visibleAsks = useMemo(() => {
    const allowed = showShowQuestions ? asks : asks.filter((item) => item.kind !== 'show-question');
    return [...allowed].sort((a, b) => askPriority(a) - askPriority(b) || b.createdAtMs - a.createdAtMs);
  }, [asks, showShowQuestions]);
  const filteredAsks = useMemo(
    () => (filter === 'all' ? visibleAsks : visibleAsks.filter((item) => item.kind === filter)),
    [filter, visibleAsks]
  );
  const aggregateTone: ModTone =
    visibleAsks.some((a) => a.kind === 'error' || a.urgent) || visibleAsks.length >= 3 ? 'danger' : 'warn';
  const intentOpts = { explicitUserGesture: true, sourceModId: 'approvals-triage', onLegacyAction: onAction } as const;

  const openDockView = () => {
    if (onOpenInDock) { onOpenInDock(); return; }
    dispatchModIntent({ type: 'mod.openDock', modId: 'approvals-triage' }, intentOpts);
  };
  const handleFocusThread = (threadId: string) => dispatchModIntent({ type: 'thread.focus', threadId }, intentOpts);
  const handleResolveApproval = (ask: ModAskItem, decision: 'approve' | 'deny') => {
    const result = dispatchModIntent(
      { type: 'approval.resolve', approvalId: ask.id, decision, threadId: ask.threadId },
      intentOpts
    );
    if (result.ok && autoJumpOnResolve && ask.threadId) handleFocusThread(ask.threadId);
  };
  const handleOpenShow = () => dispatchModIntent('panel.open:show', intentOpts);

  if (slot === 'sidebar.top-bar') {
    if (visibleAsks.length === 0) return null;
    return (
      <button
        type="button"
        className={`hum-topbar-strip hum-tone--${aggregateTone}`}
        data-testid="approvals-triage-topbar"
        onClick={openDockView}
        title={`Revisar ${visibleAsks.length} solicitudes pendientes`}
      >
        <span className="hum-topbar-strip__lead">
          <span className="hum-dot" aria-hidden="true" />
          <ShieldAlert size={12} aria-hidden="true" />
          <span className="hum-topbar-strip__label">Aprobaciones pendientes</span>
        </span>
        <span className="hum-badge">{visibleAsks.length}</span>
      </button>
    );
  }

  if (region === 'status-bar') {
    if (visibleAsks.length === 0) return null;
    return (
      <button
        type="button"
        className={`hum-status-chip hum-tone--${aggregateTone}`}
        data-testid="approvals-triage-statusbar"
        onClick={openDockView}
        title="Abrir Cola de Aprobaciones"
      >
        <span className="hum-dot" aria-hidden="true" />
        <span>
          {visibleAsks.length === 1
            ? '1 aprobación'
            : `${visibleAsks.length} aprobaciones`}
        </span>
      </button>
    );
  }

  if (region === 'sidebar') {
    if (visibleAsks.length === 0) return null;
    const preview = visibleAsks.slice(0, 3);
    return (
      <section
        className={`hum-sidebar-card hum-tone--${aggregateTone}`}
        data-testid="approvals-triage-sidebar"
        aria-label="Cola de Aprobaciones"
      >
        <div className="hum-sidebar-head">
          <button
            type="button"
            className="hum-sidebar-title-btn"
            onClick={openDockView}
            title="Abrir Cola de Aprobaciones en Dock"
          >
            <ShieldAlert size={13} aria-hidden="true" />
            <span className="hum-sidebar-title-text">Cola de Aprobaciones</span>
          </button>
          <span className={`hum-badge hum-tone--${aggregateTone}`}>{visibleAsks.length}</span>
        </div>

        <ul className="hum-list">
          {preview.map((ask) => {
            const tone = askTone(ask);
            const threadLabel = ask.threadTitle || threadTitleById.get(ask.threadId) || ask.threadId;
            return (
              <li key={ask.id} className={`hum-item hum-tone--${tone}`}>
                <div className="hum-item__top">
                  <div className="hum-item__titles">
                    <span className="hum-item__title">{ask.title}</span>
                    <span className="hum-item__meta">{threadLabel}</span>
                  </div>
                  <span className={`hum-badge hum-tone--${tone}`}>{KIND_LABELS[ask.kind]}</span>
                </div>
                <div className="hum-item__actions">
                  {ask.kind === 'approval' && (
                    <>
                      <button
                        type="button"
                        className="hum-btn hum-btn--approve"
                        data-testid={`approvals-approve-${ask.id}`}
                        onClick={() => handleResolveApproval(ask, 'approve')}
                      >
                        <Check size={11} aria-hidden="true" />
                        <span>Aprobar</span>
                      </button>
                      <button
                        type="button"
                        className="hum-btn hum-btn--deny"
                        data-testid={`approvals-deny-${ask.id}`}
                        onClick={() => handleResolveApproval(ask, 'deny')}
                      >
                        <X size={11} aria-hidden="true" />
                        <span>Rechazar</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="hum-btn hum-btn--ghost"
                    data-testid={`approvals-jump-${ask.id}`}
                    onClick={() => handleFocusThread(ask.threadId)}
                  >
                    <ArrowUpRight size={11} aria-hidden="true" />
                    <span>Ir al thread</span>
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    );
  }

  return (
    <PanelShell
      surface="nested"
      padded
      className="hum-panel"
      data-testid="approvals-triage-dock"
    >
      <PanelHeader
        compact
        icon={<ShieldAlert size={14} aria-hidden="true" />}
        title="Cola de Aprobaciones"
        subtitle={
          visibleAsks.length === 0
            ? 'Sin elementos pendientes'
            : `${visibleAsks.length} ${visibleAsks.length === 1 ? 'solicitud abierta' : 'solicitudes abiertas'}`
        }
      />

      <div className="hum-filter-row" role="tablist" aria-label="Filtrar solicitudes">
        {FILTER_OPTIONS.map((opt) => {
          const active = filter === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`hum-filter-chip${active ? ' hum-filter-chip--active' : ''}`}
              onClick={() => setFilter(opt.id)}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <div className="hum-body">
        {filteredAsks.length === 0 ? (
          <div className="hum-empty" data-testid="approvals-triage-empty">
            <CheckCircle2 size={18} aria-hidden="true" />
            <span>Sin aprobaciones pendientes</span>
          </div>
        ) : (
          <ul className="hum-list" data-testid="approvals-triage-list">
            {filteredAsks.map((ask) => {
              const tone = askTone(ask);
              const threadLabel = ask.threadTitle || threadTitleById.get(ask.threadId) || ask.threadId;
              const agentLabel = ask.agentId ? agentNameById.get(ask.agentId) : null;
              return (
                <li
                  key={ask.id}
                  className={`hum-item hum-tone--${tone}`}
                  data-testid={`approvals-item-${ask.id}`}
                >
                  <div className="hum-item__top">
                    <div className="hum-item__titles">
                      <span className="hum-item__title">{ask.title}</span>
                      <div className="hum-item__meta">
                        <span>{threadLabel}</span>
                        {agentLabel && agentLabel !== threadLabel && <span>· {agentLabel}</span>}
                        <span className="hum-clock">· {formatAgeLabel(ask.createdAtMs)}</span>
                      </div>
                    </div>
                    <span className={`hum-badge hum-tone--${tone}`}>
                      {ask.kind === 'error' && <AlertTriangle size={10} aria-hidden="true" />}
                      {ask.kind === 'show-question' && <MessageSquare size={10} aria-hidden="true" />}
                      <span>{KIND_LABELS[ask.kind]}</span>
                    </span>
                  </div>

                  {ask.summary && <p className="hum-item__summary">{ask.summary}</p>}

                  <div className="hum-item__actions">
                    {ask.kind === 'approval' && (
                      <>
                        <button
                          type="button"
                          className="hum-btn hum-btn--approve"
                          data-testid={`approvals-approve-${ask.id}`}
                          onClick={() => handleResolveApproval(ask, 'approve')}
                        >
                          <Check size={12} aria-hidden="true" />
                          <span>Aprobar</span>
                        </button>
                        <button
                          type="button"
                          className="hum-btn hum-btn--deny"
                          data-testid={`approvals-deny-${ask.id}`}
                          onClick={() => handleResolveApproval(ask, 'deny')}
                        >
                          <X size={12} aria-hidden="true" />
                          <span>Rechazar</span>
                        </button>
                      </>
                    )}
                    {ask.kind === 'show-question' && (
                      <button
                        type="button"
                        className="hum-btn hum-btn--accent"
                        data-testid={`approvals-open-show-${ask.id}`}
                        onClick={handleOpenShow}
                      >
                        <MessageSquare size={12} aria-hidden="true" />
                        <span>Abrir Show</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="hum-btn hum-btn--ghost"
                      data-testid={`approvals-jump-${ask.id}`}
                      onClick={() => handleFocusThread(ask.threadId)}
                    >
                      <ArrowUpRight size={12} aria-hidden="true" />
                      <span>Ir al thread</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </PanelShell>
  );
};

export default ApprovalsTriageMod;
