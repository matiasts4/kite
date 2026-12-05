import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Circle, FileText, Play, Sparkles } from 'lucide-react';
import {
  REGION_MODS_CHANGED_EVENT,
  getModConfig,
} from '../../../lib/mods/modRuntime';
import {
  buildOddContinuePrompt,
  filterOddSpecs,
  useOddTrackerData,
  type OddSpecFilterMode,
} from '../../../lib/panels/oddTrackerData';
import type { OddSpecItemDto, OddSpecStatus, OddSpecTaskItemDto } from '../../../lib/ipc/oddTracker';
import { Icon } from '../../ui/Icon';
import { PanelCard, PanelHeader, PanelShell, PanelToolbar } from '../../ui/PanelPrimitives';
import './odd-tracker-panel.css';

export interface OddTrackerPanelProps {
  workspaceId?: string | null;
  onOpenFile?: (relativePath: string) => void;
  onInsertPrompt?: (promptText: string) => void;
}

const FILTER_OPTIONS: ReadonlyArray<{ id: OddSpecFilterMode; label: string }> = [
  { id: 'open', label: 'Abiertos' },
  { id: 'completed', label: 'Completados' },
  { id: 'all', label: 'Todos' },
];

const STATUS_LABELS: Record<OddSpecStatus, string> = {
  'in-progress': 'En curso',
  pending: 'Pendiente',
  completed: 'Completo',
};

const FEEDBACK_MS = 1800;

async function copyPromptWithWarn(text: string): Promise<void> {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (!clipboard || typeof clipboard.writeText !== 'function') return;
  try {
    await clipboard.writeText(text);
  } catch (err) {
    console.warn('[OddTrackerPanel] Failed to copy prompt to clipboard:', err);
  }
}

export const OddTrackerPanel: React.FC<OddTrackerPanelProps> = ({
  workspaceId,
  onOpenFile,
  onInsertPrompt,
}) => {
  const readIncludeInternal = useCallback(
    () => Boolean(getModConfig('odd-tracker', undefined, workspaceId).includeInternal),
    [workspaceId]
  );
  const [includeInternal, setIncludeInternal] = useState<boolean>(readIncludeInternal);

  useEffect(() => {
    setIncludeInternal(readIncludeInternal());
    if (typeof window === 'undefined') return undefined;
    const onModConfigChanged = () => setIncludeInternal(readIncludeInternal());
    window.addEventListener(REGION_MODS_CHANGED_EVENT, onModConfigChanged);
    return () => window.removeEventListener(REGION_MODS_CHANGED_EVENT, onModConfigChanged);
  }, [readIncludeInternal]);

  const { snapshot, loading, error, refresh } = useOddTrackerData(workspaceId, includeInternal);
  const [filterMode, setFilterMode] = useState<OddSpecFilterMode>('open');
  const [query, setQuery] = useState('');
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [insertedKey, setInsertedKey] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);

  const filteredSpecs = useMemo(
    () => filterOddSpecs(snapshot.specs, { mode: filterMode, query }),
    [snapshot.specs, filterMode, query]
  );

  const firstOpenSlug = useMemo(
    () => filteredSpecs.find((spec) => spec.status !== 'completed')?.slug ?? null,
    [filteredSpecs]
  );

  const overallPct = useMemo(() => {
    if (snapshot.totalTasks > 0) {
      return Math.round((snapshot.totalCompletedTasks / snapshot.totalTasks) * 100);
    }
    return snapshot.totalOddCount > 0 && snapshot.openCount === 0 ? 100 : 0;
  }, [snapshot.openCount, snapshot.totalCompletedTasks, snapshot.totalOddCount, snapshot.totalTasks]);

  const tabCounts: Record<OddSpecFilterMode, number> = {
    open: snapshot.openCount,
    completed: snapshot.completedCount,
    all: snapshot.totalOddCount,
  };

  const handleToggleCard = useCallback((slug: string, currentExpanded: boolean) => {
    setExpandedOverrides((prev) => ({ ...prev, [slug]: !currentExpanded }));
  }, []);

  const handleContinueTask = useCallback(
    (spec: OddSpecItemDto, task: OddSpecTaskItemDto) => {
      const promptText = buildOddContinuePrompt(spec, task);
      if (onInsertPrompt) {
        onInsertPrompt(promptText);
      } else {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('kite:insert-prompt', {
              detail: { text: promptText, specPath: spec.relativePath, taskId: task.id },
            })
          );
        }
        void copyPromptWithWarn(promptText);
      }

      const nextKey = `${spec.slug}:${task.id}`;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      setInsertedKey(nextKey);
      timerRef.current = setTimeout(() => {
        setInsertedKey((curr) => (curr === nextKey ? null : curr));
        timerRef.current = null;
      }, FEEDBACK_MS);
    },
    [onInsertPrompt]
  );

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      setFilterMode(FILTER_OPTIONS[(index + 1) % FILTER_OPTIONS.length].id);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setFilterMode(FILTER_OPTIONS[(index - 1 + FILTER_OPTIONS.length) % FILTER_OPTIONS.length].id);
    }
  };

  const progressStyle = { '--odd-progress-pct': `${overallPct}%` } as React.CSSProperties;
  const showAllDone =
    !loading && filterMode === 'open' && !query.trim() && snapshot.totalOddCount > 0 && snapshot.openCount === 0;
  const showEmpty = !loading && !showAllDone && filteredSpecs.length === 0;

  return (
    <PanelShell surface="nested" padded className="odd-panel" data-testid="odd-tracker-panel" data-workspace-id={workspaceId ?? undefined}>
      <PanelHeader
        compact
        className="odd-panel__header"
        icon={<span className="odd-panel__brand-icon" aria-hidden="true"><Icon name="tasks" size="sm" /></span>}
        title="ODD Tracker"
        subtitle={loading ? 'Escaneando especificaciones…' : `${snapshot.totalOddCount} specs · ${snapshot.totalCompletedTasks}/${snapshot.totalTasks} T`}
      />

      <section className="odd-summary" data-testid="odd-tracker-summary" aria-label="Resumen ODD">
        <div className="odd-summary__grid">
          <div className="odd-summary__stat">
            <span className="odd-summary__label">ODDs abiertos</span>
            <div className="odd-summary__value-row">
              <span className={`odd-summary__value ${snapshot.openCount > 0 ? 'odd-summary__value--accent' : 'odd-summary__value--ok'}`}>
                {snapshot.openCount}
              </span>
            </div>
          </div>
          <div className="odd-summary__stat">
            <span className="odd-summary__label">T pendientes</span>
            <div className="odd-summary__value-row">
              <span className={`odd-summary__value ${snapshot.totalPendingTasks > 0 ? 'odd-summary__value--warn' : 'odd-summary__value--ok'}`}>
                {snapshot.totalPendingTasks}
              </span>
            </div>
          </div>
          <div className="odd-summary__stat">
            <span className="odd-summary__label">Avance</span>
            <div className="odd-summary__value-row">
              <span className="odd-summary__value">{snapshot.totalCompletedTasks}/{snapshot.totalTasks} T</span>
              <span className="odd-summary__pct-pill">{overallPct}%</span>
            </div>
          </div>
        </div>
        <div className="odd-progress-track" role="progressbar" aria-label="Avance global de ODDs" aria-valuemin={0} aria-valuemax={100} aria-valuenow={overallPct}>
          <div className="odd-progress-fill" style={progressStyle} />
        </div>
      </section>

      <div className="odd-panel__controls">
        <PanelToolbar align="between" size="sm" wrap={false} className="odd-panel__toolbar">
          <div className="odd-panel__tabs" role="tablist" aria-label="Estado de ODDs">
            {FILTER_OPTIONS.map((opt, idx) => {
              const selected = filterMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  className="odd-panel__tab"
                  onClick={() => setFilterMode(opt.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                >
                  <span>{opt.label}</span>
                  <span className="odd-panel__tab-badge">{tabCounts[opt.id]}</span>
                </button>
              );
            })}
          </div>
        </PanelToolbar>

        <div className="odd-panel__search-row">
          <div className="odd-search-field">
            <Icon name="search" size="xs" className="odd-search-field__icon" />
            <input
              ref={searchRef}
              type="search"
              className="odd-search-field__input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); } }}
              placeholder="Buscar ODD, T# o S#…"
              aria-label="Buscar ODDs o tareas"
              spellCheck={false}
            />
            {query.length > 0 && (
              <button type="button" className="kite-field__clear" onClick={() => { setQuery(''); searchRef.current?.focus(); }} aria-label="Limpiar búsqueda">
                <Icon name="close" size="xs" />
              </button>
            )}
          </div>
          <button
            type="button"
            className="odd-panel__icon-btn"
            onClick={() => void refresh()}
            disabled={loading}
            aria-label="Actualizar ODDs"
            title="Actualizar ODDs"
            data-testid="odd-tracker-refresh-btn"
          >
            <Icon name="refresh" size="xs" className={loading ? 'odd-spin' : undefined} />
          </button>
        </div>
      </div>

      <div className="odd-panel__body">
        {error && (
          <div className="odd-error" role="alert" data-testid="odd-tracker-error">
            <span>{error}</span>
            <button type="button" className="odd-action-btn" onClick={() => void refresh()} disabled={loading}>
              Reintentar
            </button>
          </div>
        )}

        {loading && snapshot.specs.length === 0 && (
          <div className="odd-loading" aria-busy="true" data-testid="odd-tracker-loading">
            <div className="odd-skeleton" />
            <div className="odd-skeleton" />
          </div>
        )}

        {showAllDone && (
          <div className="odd-empty" data-testid="odd-tracker-all-done">
            <Icon icon={Sparkles} size="md" className="odd-empty__icon" />
            <h3 className="odd-empty__title">Todos los ODDs al día</h3>
            <p className="odd-empty__desc">
              {snapshot.completedCount} completados · {snapshot.totalCompletedTasks} T verificadas.
            </p>
            <button type="button" className="odd-action-btn" onClick={() => setFilterMode('completed')}>
              Ver completados
            </button>
          </div>
        )}

        {showEmpty && (
          <div className="odd-empty" data-testid="odd-tracker-empty">
            <h3 className="odd-empty__title">Sin coincidencias</h3>
            <p className="odd-empty__desc">
              {query.trim()
                ? `No hay ODDs que coincidan con "${query.trim()}".`
                : 'No se encontraron archivos ODD en este filtro.'}
            </p>
            {(query.trim() || filterMode !== 'open') && (
              <button
                type="button"
                className="odd-action-btn"
                onClick={() => { setQuery(''); setFilterMode('open'); }}
              >
                Restablecer filtro
              </button>
            )}
          </div>
        )}

        {filteredSpecs.map((spec) => {
          const defaultExpanded =
            filteredSpecs.length <= 3 && snapshot.openCount <= 3 && spec.slug === firstOpenSlug;
          const isExpanded = expandedOverrides[spec.slug] ?? defaultExpanded;

          return (
            <PanelCard key={spec.slug} surface="elevated" padding="sm" className="odd-card" data-testid={`odd-card-${spec.slug}`}>
              <div className="odd-card__header">
                <h3 className="odd-card__title" title={spec.title}>{spec.title}</h3>
                <div className="odd-card__badges">
                  <span className={`odd-status-pill odd-status-pill--${spec.status}`}>{STATUS_LABELS[spec.status]}</span>
                  <span className="odd-ratio-badge">{spec.completedTasks} / {spec.totalTasks} T</span>
                </div>
              </div>

              {spec.tasks.length > 0 && (
                <div className="odd-strip" data-testid={`odd-card-strip-${spec.slug}`} role="group" aria-label={`Matriz de tareas ${spec.title}`}>
                  {spec.tasks.map((task) => {
                    const tone = task.completed ? 'done' : task.highRisk ? 'risk' : 'pending';
                    const cellTitle = `${task.id} — ${task.completed ? 'Completada' : 'Pendiente'}`;
                    return <span key={task.id} className={`odd-strip__cell odd-strip__cell--${tone}`} title={cellTitle} aria-label={cellTitle} />;
                  })}
                </div>
              )}

              <div className="odd-card__footer">
                <span className="odd-card__meta">
                  {spec.pendingTasks} {spec.pendingTasks === 1 ? 'pendiente' : 'pendientes'} · {spec.specsCount} specs
                </span>
                <div className="odd-card__actions">
                  <button type="button" className="odd-action-btn" onClick={() => onOpenFile?.(spec.relativePath)}>
                    <Icon icon={FileText} size="xs" />
                    <span>Abrir .md</span>
                  </button>
                  <button type="button" className="odd-action-btn" aria-expanded={isExpanded} onClick={() => handleToggleCard(spec.slug, isExpanded)}>
                    <Icon name={isExpanded ? 'chevron-down' : 'chevron-right'} size="xs" />
                    <span>{isExpanded ? 'Ocultar' : 'Ver tareas'}</span>
                  </button>
                </div>
              </div>

              {isExpanded && spec.tasks.length > 0 && (
                <div className="odd-tasks" role="list" aria-label={`Tareas de ${spec.title}`}>
                  {spec.tasks.map((task) => {
                    const isInserted = insertedKey === `${spec.slug}:${task.id}`;
                    return (
                      <div key={task.id} className="odd-task-row" role="listitem">
                        <div className="odd-task-row__top">
                          <div className="odd-task-row__main">
                            <Icon
                              icon={task.completed ? CheckCircle2 : Circle}
                              size="xs"
                              className={`odd-task-row__icon ${task.completed ? 'odd-task-row__icon--done' : 'odd-task-row__icon--pending'}`}
                            />
                            <span className="odd-task-row__id">{task.id}</span>
                            <span className={`odd-task-row__desc ${task.completed ? 'odd-task-row__desc--done' : ''}`}>
                              {task.description}
                            </span>
                          </div>
                          {!task.completed && (
                            <button
                              type="button"
                              className={`odd-action-btn odd-action-btn--pill ${isInserted ? 'odd-action-btn--done' : ''}`}
                              onClick={() => handleContinueTask(spec, task)}
                            >
                              {isInserted ? <Icon name="check" size="xs" /> : <Icon icon={Play} size="xs" />}
                              <span>{isInserted ? 'Insertado' : 'Continuar'}</span>
                            </button>
                          )}
                        </div>

                        {(task.specs.length > 0 || task.highRisk) && (
                          <div className="odd-task-row__chips">
                            {task.specs.map((specId) => (
                              <span key={specId} className="odd-micro-chip">{specId}</span>
                            ))}
                            {task.highRisk && <span className="odd-micro-chip odd-micro-chip--risk">Risk</span>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </PanelCard>
          );
        })}
      </div>
    </PanelShell>
  );
};

export default OddTrackerPanel;
