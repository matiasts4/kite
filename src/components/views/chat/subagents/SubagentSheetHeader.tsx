import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, Square, X } from 'lucide-react';
import type { SubagentRun } from '../../../../types';
import { getAppLocale } from '../../../../lib/i18n/core';
import {
  resolveSubagentPrimaryTitle,
  resolveSubagentRoleChip,
} from '../../../../lib/subagentIdentity/subagentRoleLabels';
import { AgentStatusIndicator } from '../../../ui/AgentStatusIndicator';
import { LiveElapsedClock } from '../LiveElapsedClock';
import {
  classifySubagentRunState,
  extractSpawnChain,
  formatSheetTokens,
  stateHeadingLabel,
  type SubagentSwitcherItem,
} from './subagentSheetHelpers';

export interface SubagentSheetHeaderProps {
  titleId: string;
  activeRun: SubagentRun;
  switcherItems: SubagentSwitcherItem[];
  hasPendingApproval: boolean;
  stopping: boolean;
  onSelectRun: (subagentId: string | null) => void;
  onStop: () => void;
  onClose: () => void;
}

export const SubagentSheetHeader: React.FC<SubagentSheetHeaderProps> = ({
  titleId,
  activeRun,
  switcherItems,
  hasPendingApproval,
  stopping,
  onSelectRun,
  onStop,
  onClose,
}) => {
  const isEs = getAppLocale() === 'es';
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointerDown = (e: MouseEvent) => {
      if (!menuWrapRef.current?.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen]);

  const chain = extractSpawnChain(activeRun.subagentId, switcherItems);
  const activeItem = chain[chain.length - 1];
  const parentItem = chain.length > 1 ? chain[chain.length - 2] : null;
  const stateKind = hasPendingApproval ? 'waiting' : classifySubagentRunState(activeRun.status);
  const isWorking = stateKind === 'working';
  const tokensLabel = formatSheetTokens(activeRun);
  const activeTitle =
    activeItem?.label ||
    resolveSubagentPrimaryTitle(
      {
        title: activeRun.title,
        role: activeRun.role,
        swarmMemberName: activeRun.swarmMemberName,
        typeName: activeRun.typeName,
        provider: activeRun.provider,
        prompt: activeRun.prompt,
        fallbackActivity: activeRun.latestActivity,
      },
      isEs ? 'Subagente' : 'Subagent',
    );
  const roleLabel = resolveSubagentRoleChip(
    activeRun.role,
    activeTitle,
    activeRun.typeName,
    activeRun.provider,
  );
  const dotStatus =
    stateKind === 'working'
      ? 'running'
      : stateKind === 'waiting'
        ? 'waiting'
        : stateKind === 'stopped'
          ? 'killed'
          : stateKind === 'failed'
            ? 'failed'
            : 'completed';

  return (
    <header className="subagent-sheet__header">
      <div className="subagent-sheet__header-main">
        <div className="subagent-sheet__title-line">
          {parentItem ? (
            <button
              type="button"
              className="subagent-sheet__back-btn"
              aria-label={isEs ? `Volver a ${parentItem.label}` : `Back to ${parentItem.label}`}
              onClick={() => onSelectRun(parentItem.id)}
            >
              <ChevronLeft size={13} aria-hidden="true" />
              <span className="subagent-sheet__back-label">{parentItem.label}</span>
            </button>
          ) : null}

          <AgentStatusIndicator status={dotStatus} size={11} />

          <div ref={menuWrapRef} className="subagent-sheet__switcher-wrap">
            <button
              type="button"
              className="subagent-sheet__switcher-trigger"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              data-testid="subagent-sheet-switcher"
              onClick={() => setMenuOpen((v) => !v)}
            >
              <span id={titleId} className="subagent-sheet__title-text">
                {activeTitle}
              </span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>

            {menuOpen ? (
              <div className="subagent-sheet__menu" role="menu" data-testid="subagent-sheet-menu">
                <button
                  type="button"
                  role="menuitem"
                  className="subagent-sheet__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onSelectRun(null);
                  }}
                >
                  <span className="subagent-sheet__menu-label">
                    {isEs ? 'Agente principal' : 'Main agent'}
                  </span>
                </button>
                <div className="subagent-sheet__menu-sep" role="separator" />
                {switcherItems.map((item) => {
                  const selected = item.id === activeRun.subagentId;
                  const itemDot =
                    item.stateKind === 'working'
                      ? 'running'
                      : item.stateKind === 'waiting'
                        ? 'waiting'
                        : item.stateKind === 'stopped'
                          ? 'killed'
                          : item.stateKind === 'failed'
                            ? 'failed'
                            : 'completed';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      aria-current={selected ? 'true' : undefined}
                      className={`subagent-sheet__menu-item${selected ? ' subagent-sheet__menu-item--active' : ''}`}
                      style={{ paddingInlineStart: `${8 + item.depth * 14}px` }}
                      onClick={() => {
                        setMenuOpen(false);
                        onSelectRun(item.id);
                      }}
                    >
                      <AgentStatusIndicator status={itemDot} size={10} />
                      <span className="subagent-sheet__menu-label">{item.label}</span>
                      <span className="subagent-sheet__menu-state">
                        {stateHeadingLabel(item.stateKind, isEs)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          {roleLabel && roleLabel.toLowerCase() !== activeTitle.toLowerCase() ? (
            <span className="subagent-sheet__role-chip">{roleLabel}</span>
          ) : null}

          {hasPendingApproval ? (
            <span className="subagent-sheet__needs-pill">
              {isEs ? 'Te necesita' : 'Needs you'}
            </span>
          ) : null}
        </div>

        <div className="subagent-sheet__subtitle" aria-live="polite">
          <span>{stateHeadingLabel(stateKind, isEs)}</span>
          {activeRun.startedAtUnixMs > 0 ? (
            <>
              <span aria-hidden="true">·</span>
              <LiveElapsedClock
                running={isWorking}
                startedAtUnixMs={activeRun.startedAtUnixMs}
                completedAtUnixMs={activeRun.completedAtUnixMs ?? activeRun.updatedAtUnixMs ?? null}
                format={isWorking ? 'clock' : 'duration'}
                idleLabel=""
              />
            </>
          ) : null}
          {activeItem?.modelLabel ? (
            <span className="subagent-sheet__meta-model">· {activeItem.modelLabel}</span>
          ) : null}
          {tokensLabel ? (
            <span className="subagent-sheet__meta-tokens">· {tokensLabel}</span>
          ) : null}
        </div>
      </div>

      <div className="subagent-sheet__header-actions">
        {isWorking ? (
          <button
            type="button"
            className="subagent-sheet__action-btn subagent-sheet__action-btn--bordered"
            data-testid="subagent-sheet-stop"
            disabled={stopping}
            onClick={onStop}
          >
            <Square size={10} aria-hidden="true" fill="currentColor" />
            <span>{stopping ? (isEs ? 'Deteniendo…' : 'Stopping…') : (isEs ? 'Detener' : 'Stop')}</span>
          </button>
        ) : null}
        <button
          type="button"
          className="subagent-sheet__icon-btn"
          data-testid="subagent-sheet-close"
          aria-label={isEs ? 'Cerrar vista de subagente' : 'Close subagent view'}
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
};
