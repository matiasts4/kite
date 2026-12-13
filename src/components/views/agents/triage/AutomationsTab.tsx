import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  GitBranch,
  Pause,
  Play,
  RotateCcw,
  Server,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentControlPanelMessages } from '../../../../lib/i18n/messages/agentControlPanel';
import type { AutomationEntry, AutopilotUndoEntry } from './types';

export interface AutomationsTabProps {
  automations: AutomationEntry[];
  quietArchivedCount: number;
  undoLog: AutopilotUndoEntry[];
  onToggleRoutine: (routineId: string, nextEnabled: boolean) => Promise<void>;
  onRunRoutineNow: (routineId: string) => Promise<void>;
  onUndoAction: (entry: AutopilotUndoEntry) => Promise<void>;
}

export const AutomationsTab: React.FC<AutomationsTabProps> = ({
  automations,
  quietArchivedCount,
  undoLog,
  onToggleRoutine,
  onRunRoutineNow,
  onUndoAction,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const [undoExpanded, setUndoExpanded] = useState(false);
  const [busyRoutineId, setBusyRoutineId] = useState<string | null>(null);
  const [busyUndoId, setBusyUndoId] = useState<string | null>(null);

  const handleToggle = async (entry: AutomationEntry) => {
    if (busyRoutineId) return;
    setBusyRoutineId(`toggle:${entry.routine.id}`);
    try {
      await onToggleRoutine(entry.routine.id, !entry.routine.enabled);
    } finally {
      setBusyRoutineId(null);
    }
  };

  const handleRunNow = async (entry: AutomationEntry) => {
    if (busyRoutineId) return;
    setBusyRoutineId(`run:${entry.routine.id}`);
    try {
      await onRunRoutineNow(entry.routine.id);
    } finally {
      setBusyRoutineId(null);
    }
  };

  const handleUndo = async (entry: AutopilotUndoEntry) => {
    if (busyUndoId) return;
    setBusyUndoId(entry.action.entryId);
    try {
      await onUndoAction(entry);
    } finally {
      setBusyUndoId(null);
    }
  };

  return (
    <div className="agent-triage__automations" data-testid="triage-automations-tab">
      <div className="agent-triage__policy-strip">
        <div className="agent-triage__policy-left">
          <ShieldCheck size={15} aria-hidden="true" />
          <span className="agent-triage__policy-title">
            {t('triageAutoSummaryPolicyTitle')}:
          </span>
          <span>{t('triageAutoPolicySummary')}</span>
        </div>

        <span className="agent-triage__badge" data-testid="triage-quiet-archived-count">
          <Clock size={12} aria-hidden="true" />
          <span>
            {t(
              quietArchivedCount === 1
                ? 'triageAutoQuietArchivedOne'
                : 'triageAutoQuietArchivedMany',
              { count: quietArchivedCount },
            )}
          </span>
        </span>
      </div>

      {automations.length === 0 ? (
        <div className="agent-triage__empty" data-testid="triage-automations-empty">
          <Zap size={22} aria-hidden="true" />
          <h2 className="agent-triage__empty-title">{t('triageAutoEmptyTitle')}</h2>
          <p className="agent-triage__empty-desc">{t('triageAutoEmptyDesc')}</p>
        </div>
      ) : (
        <div className="agent-triage__routine-list">
          {automations.map((entry) => {
            const { routine } = entry;
            const isToggling = busyRoutineId === `toggle:${routine.id}`;
            const isRunning = busyRoutineId === `run:${routine.id}`;
            return (
              <div
                key={routine.id}
                className="agent-triage__routine-row"
                data-testid={`triage-routine-${routine.id}`}
              >
                <div className="agent-triage__routine-info">
                  <span className="agent-triage__routine-name">{routine.name}</span>
                  <div className="agent-triage__meta-strip">
                    <span className="agent-triage__badge agent-triage__badge--accent">
                      {entry.agentName}
                    </span>
                    <span className="agent-triage__badge">
                      <Server size={12} aria-hidden="true" />
                      <span>{entry.hostLabel}</span>
                    </span>
                    <span className="agent-triage__badge">
                      <GitBranch size={12} aria-hidden="true" />
                      <span>
                        {entry.isWorktree
                          ? t('triageAutoModeWorktree')
                          : t('triageAutoModeAudit')}
                      </span>
                    </span>
                    <span
                      className={`agent-triage__badge${
                        routine.enabled ? ' agent-triage__badge--success' : ''
                      }`}
                    >
                      {routine.enabled ? t('triageAutoEnabled') : t('triageAutoPaused')}
                    </span>
                  </div>
                </div>

                <div className="agent-triage__routine-controls">
                  <button
                    type="button"
                    className="agent-triage__btn agent-triage__btn--compact"
                    onClick={() => handleRunNow(entry)}
                    disabled={busyRoutineId !== null}
                  >
                    <Play size={12} aria-hidden="true" />
                    <span>{isRunning ? t('triageAutoRunning') : t('triageAutoRunNow')}</span>
                  </button>
                  <button
                    type="button"
                    className="agent-triage__btn agent-triage__btn--compact"
                    onClick={() => handleToggle(entry)}
                    disabled={busyRoutineId !== null || isToggling}
                  >
                    {routine.enabled ? (
                      <>
                        <Pause size={12} aria-hidden="true" />
                        <span>{t('triageAutoPause')}</span>
                      </>
                    ) : (
                      <>
                        <Play size={12} aria-hidden="true" />
                        <span>{t('triageAutoResume')}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="agent-triage__card">
        <button
          type="button"
          className="agent-triage__collapse-btn"
          aria-expanded={undoExpanded}
          onClick={() => setUndoExpanded((prev) => !prev)}
        >
          <span>
            {t('triageAutoUndoTitle')} ({undoLog.length})
          </span>
          {undoExpanded ? (
            <ChevronDown size={14} aria-hidden="true" />
          ) : (
            <ChevronRight size={14} aria-hidden="true" />
          )}
        </button>

        {undoExpanded ? (
          undoLog.length === 0 ? (
            <p className="agent-triage__subtitle">{t('triageAutoUndoEmpty')}</p>
          ) : (
            <div className="agent-triage__undo-list">
              {undoLog.map((item) => {
                const isBusy = busyUndoId === item.action.entryId;
                return (
                  <div key={item.action.entryId} className="agent-triage__undo-row">
                    <div className="agent-triage__routine-info">
                      <span className="agent-triage__routine-name">
                        {item.action.actionSummary}
                      </span>
                      <div className="agent-triage__queue-meta">
                        <span>{item.agentName}</span>
                        <span>·</span>
                        <span>{item.action.toolName}</span>
                        {item.action.targetPath ? (
                          <>
                            <span>·</span>
                            <span>{item.action.targetPath}</span>
                          </>
                        ) : null}
                      </div>
                    </div>

                    <button
                      type="button"
                      className="agent-triage__btn agent-triage__btn--compact"
                      disabled={!item.action.undoable || item.action.undone || busyUndoId !== null}
                      onClick={() => handleUndo(item)}
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                      <span>
                        {item.action.undone
                          ? t('triageAutoUndoUndone')
                          : isBusy
                            ? t('triageAutoUndoUndoing')
                            : t('triageAutoUndoAction')}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )
        ) : null}
      </div>
    </div>
  );
};
