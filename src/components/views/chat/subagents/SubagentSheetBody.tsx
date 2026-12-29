import React, { useMemo, useState } from 'react';
import type { SubagentRun } from '../../../../types';
import { getAppLocale } from '../../../../lib/i18n/core';
import { ChatApprovalCard, type ApprovalDecision } from '../ChatApprovalCard';
import { ChatItemRow, ChatWorkGroup, groupTranscriptRows, liveActivityRowIndex } from '../ChatItemRow';
import { getTranscriptRowKey } from '../pane/useTranscriptVirtualizer';
import { projectThreadTaskLists } from '../taskList/taskListModel';
import { MarkdownMessage } from '../MarkdownMessage';
import { filterInspectorSteps } from '../../subagents/subagentInspectorHelpers';
import type { ApprovalRequest } from '../types';
import { classifySubagentRunState, extractSubagentEnding } from './subagentSheetHelpers';

export interface SubagentSheetBodyProps {
  workspaceId: string | null;
  parentThreadId: string;
  activeRun: SubagentRun;
  loadingDetail: boolean;
  childApproval: ApprovalRequest | null;
  resolvingApproval: boolean;
  otherWaitingLabel: string | null;
  onShowWaiting: () => void;
  onApprovalDecision: (decision: ApprovalDecision, requestId: string) => void;
}

export const SubagentSheetBody: React.FC<SubagentSheetBodyProps> = ({
  workspaceId,
  parentThreadId,
  activeRun,
  loadingDetail,
  childApproval,
  resolvingApproval,
  otherWaitingLabel,
  onShowWaiting,
  onApprovalDecision,
}) => {
  const isEs = getAppLocale() === 'es';
  const [promptExpanded, setPromptExpanded] = useState(false);

  const visibleSteps = useMemo(
    () => filterInspectorSteps(activeRun.items ?? [], activeRun.prompt),
    [activeRun.items, activeRun.prompt],
  );
  const taskListProjection = useMemo(
    () => projectThreadTaskLists(visibleSteps),
    [visibleSteps],
  );
  const groupedRows = useMemo(
    () => groupTranscriptRows(visibleSteps, undefined, taskListProjection),
    [visibleSteps, taskListProjection],
  );
  const stateKind = classifySubagentRunState(activeRun.status);
  const isWorking = stateKind === 'working';
  const liveWorkIdx = isWorking ? liveActivityRowIndex(groupedRows) : -1;
  const ending = useMemo(
    () => extractSubagentEnding(activeRun, visibleSteps),
    [activeRun, visibleSteps],
  );

  // Exclude the final assistant message from the middle step stream when surfaced in Result/Failed.
  const bodyRows = useMemo(() => {
    if (!ending) return groupedRows;
    const copy = [...groupedRows];
    for (let i = copy.length - 1; i >= 0; i -= 1) {
      const row = copy[i];
      if (row.kind === 'item' && row.item.kind === 'assistant' && row.item.text.trim() === ending.text) {
        copy.splice(i, 1);
        break;
      }
    }
    return copy;
  }, [ending, groupedRows]);

  const promptText = (activeRun.prompt ?? '').trim();
  const promptLong = promptText.length > 220 || promptText.split(/\r?\n/).length > 3;

  return (
    <>
      <div className="subagent-sheet__body" data-testid="subagent-sheet-body">
        {otherWaitingLabel !== null ? (
          <div className="subagent-sheet__needs-banner" role="status" data-testid="subagent-sheet-needs-banner">
            <span>
              {otherWaitingLabel === ''
                ? isEs
                  ? 'El agente principal te necesita'
                  : 'Main agent needs you'
                : isEs
                  ? `${otherWaitingLabel} te necesita`
                  : `${otherWaitingLabel} needs you`}
            </span>
            <button
              type="button"
              className="subagent-sheet__action-btn subagent-sheet__action-btn--bordered"
              onClick={onShowWaiting}
            >
              {isEs ? 'Mostrar' : 'Show'}
            </button>
          </div>
        ) : null}

        {promptText ? (
          <section className="subagent-sheet__prompt" data-testid="subagent-sheet-prompt">
            <h3 className="subagent-sheet__section-label">{isEs ? 'Tarea' : 'Prompt'}</h3>
            <p
              className={`subagent-sheet__prompt-text${
                promptLong && !promptExpanded ? ' subagent-sheet__prompt-text--clamped' : ''
              }`}
            >
              {promptText}
            </p>
            {promptLong ? (
              <button
                type="button"
                className="subagent-sheet__more-btn"
                aria-expanded={promptExpanded}
                onClick={() => setPromptExpanded((v) => !v)}
              >
                {promptExpanded ? (isEs ? 'Ver menos' : 'Show less') : (isEs ? 'Ver más' : 'Show more')}
              </button>
            ) : null}
          </section>
        ) : null}

        <div className="subagent-sheet__steps">
          {bodyRows.length > 0 ? (
            bodyRows.map((row, idx) => {
              const tid = activeRun.childThreadId ?? parentThreadId;
              if (row.kind === 'work') {
                return (
                  <ChatWorkGroup
                    key={row.id}
                    items={row.items}
                    workspaceId={workspaceId}
                    running={isWorking && idx === liveWorkIdx}
                  />
                );
              }
              if (row.kind === 'item') {
                return (
                  <ChatItemRow
                    key={getTranscriptRowKey(row)}
                    item={row.item}
                    threadId={tid}
                    workspaceId={workspaceId}
                    subagentRuns={null}
                    swarmState={null}
                    taskListEntry={taskListProjection.byItemId.get(row.item.id) ?? null}
                  />
                );
              }
              return null;
            })
          ) : loadingDetail ? (
            <div className="subagent-sheet__empty">
              {isEs ? 'Cargando actividad del subagente…' : 'Loading subagent activity…'}
            </div>
          ) : !ending ? (
            <div className="subagent-sheet__empty">
              {isWorking
                ? activeRun.latestActivity?.trim() ||
                  (isEs ? 'Esperando los primeros pasos…' : 'Waiting for first steps…')
                : activeRun.latestActivity?.trim() ||
                  (isEs ? 'Sin pasos registrados.' : 'No step items recorded.')}
            </div>
          ) : null}
        </div>

        {ending ? (
          <section
            className={`subagent-sheet__ending${ending.kind === 'failed' ? ' subagent-sheet__ending--failed' : ''}`}
            data-testid={`subagent-sheet-${ending.kind}`}
          >
            <h3 className="subagent-sheet__ending-title">
              {ending.kind === 'failed'
                ? isEs
                  ? 'Falló'
                  : 'Failed'
                : isEs
                  ? 'Resultado'
                  : 'Result'}
            </h3>
            <MarkdownMessage text={ending.text} workspaceId={workspaceId} />
          </section>
        ) : null}
      </div>

      {childApproval ? (
        <div className="subagent-sheet__approval-slot" data-testid="subagent-sheet-approval">
          <ChatApprovalCard
            approval={childApproval}
            busy={resolvingApproval}
            onDecision={onApprovalDecision}
          />
        </div>
      ) : null}
    </>
  );
};
