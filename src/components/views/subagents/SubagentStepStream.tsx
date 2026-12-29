import React from 'react';
import {
  ArrowDown,
  Check,
  ChevronDown,
  Copy,
  CornerUpLeft,
  FileDiff,
  FileText,
} from 'lucide-react';
import { openDiffsInRightDock } from '../../../lib/diffPreviewNav';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import {
  buildTranscriptScrollKeys,
  useTranscriptLiveEdge,
} from '../../../motion/useTranscriptMotion';
import type { ChatItem, SubagentRun } from '../../../types';
import { ChangedFilesCard } from '../chat/ChangedFilesCard';
import { ChatApprovalCard } from '../chat/ChatApprovalCard';
import {
  ChatItemRow,
  ChatWorkGroup,
  liveActivityRowIndex,
  type TranscriptRow,
} from '../chat/ChatItemRow';
import { getTranscriptRowKey } from '../chat/pane/useTranscriptVirtualizer';
import { projectThreadTaskLists } from '../chat/taskList/taskListModel';
import { changedFilesForTurn } from '../chat/pane/threadTurnHelpers';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import { SubagentGroupRow } from '../chat/SubagentActivityCard';
import { extractSubagentEnding } from '../chat/subagents/subagentSheetHelpers';
import { humanizeActivityText } from '../chat/subagentRunHelpers';
import { TurnActivityStatus } from '../chat/TurnActivityStatus';
import type { ApprovalRequest } from '../chat/types';
import { isRunActive } from './subagentInspectorHelpers';

interface SubagentStepStreamProps {
  workspaceId: string | null;
  parentThreadId: string;
  activeRun: SubagentRun;
  activeRunRunning: boolean;
  visibleSteps: ChatItem[];
  groupedRows: TranscriptRow[];
  briefExpanded: boolean;
  onToggleBrief: () => void;
  reduceMotion: boolean | null;
  streamRef: React.RefObject<HTMLDivElement>;
  atBottomRef: React.MutableRefObject<boolean>;
  seenStepIdsRef: React.MutableRefObject<Set<string>>;
  autoScrollPaused: boolean;
  onSetAutoScrollPaused: (paused: boolean) => void;
  childApproval: ApprovalRequest | null;
  resolvingApproval: boolean;
  onChildApprovalDecision: (
    decision:
      | 'allowOnce'
      | 'allowForSession'
      | 'allowRiskyCommandsForSession'
      | 'alwaysAllow'
      | 'deny'
      | 'denyAndStop',
    requestId: string,
  ) => void;
  actionError: string | null;
  onJumpToParent?: () => void;
}

function formatCompactTokens(total: number): string {
  if (total >= 1_000_000) {
    return `${(total / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (total >= 1_000) {
    return `${(total / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(total);
}

export const SubagentStepStream: React.FC<SubagentStepStreamProps> = ({
  workspaceId,
  parentThreadId,
  activeRun,
  activeRunRunning,
  visibleSteps,
  groupedRows,
  briefExpanded,
  onToggleBrief,
  reduceMotion,
  streamRef,
  atBottomRef,
  seenStepIdsRef,
  autoScrollPaused,
  onSetAutoScrollPaused,
  childApproval,
  resolvingApproval,
  onChildApprovalDecision,
  actionError,
  onJumpToParent,
}) => {
  const { t } = useMessages(subagentsCampaignsMessages);
  const [copiedOutput, setCopiedOutput] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    setCopiedOutput(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [activeRun.subagentId]);

  const normalizedStatus = (activeRun.status ?? '').toLowerCase();
  const isInterrupted =
    normalizedStatus === 'interrupted' ||
    normalizedStatus === 'killed' ||
    normalizedStatus === 'cancelled' ||
    normalizedStatus === 'stopped';
  const finishedAt = activeRun.completedAtUnixMs ?? activeRun.updatedAtUnixMs;
  const durationSeconds =
    finishedAt && activeRun.startedAtUnixMs && finishedAt >= activeRun.startedAtUnixMs
      ? Math.max(0, Math.round((finishedAt - activeRun.startedAtUnixMs) / 1000))
      : null;
  const ending = React.useMemo(() => {
    const candidate = extractSubagentEnding(activeRun, visibleSteps);
    if (!candidate) return null;
    // Avoid repeating latestActivity already displayed by subagent-failure-card
    // when a failed run ended before producing any assistant message.
    const hasAssistantMessage = visibleSteps.some(
      (item) => item.kind === 'assistant' && item.text.trim() === candidate.text,
    );
    if (!hasAssistantMessage) return null;
    return candidate;
  }, [activeRun, visibleSteps]);
  const bodyRows = React.useMemo(() => {
    if (!ending) return groupedRows;
    const copy = [...groupedRows];
    for (let i = copy.length - 1; i >= 0; i -= 1) {
      const row = copy[i];
      if (
        row.kind === 'item' &&
        row.item.kind === 'assistant' &&
        row.item.text.trim() === ending.text
      ) {
        copy.splice(i, 1);
        break;
      }
    }
    return copy;
  }, [ending, groupedRows]);
  const liveWorkIdx = activeRunRunning ? liveActivityRowIndex(bodyRows) : -1;
  const taskListProjection = React.useMemo(
    () => projectThreadTaskLists(visibleSteps),
    [visibleSteps],
  );
  const enterFor = (id: string) => !reduceMotion && !seenStepIdsRef.current.has(id);
  const changedFiles = React.useMemo(() => changedFilesForTurn(visibleSteps), [visibleSteps]);
  const totalAdded = React.useMemo(
    () => changedFiles.reduce((sum, file) => sum + file.additions, 0),
    [changedFiles],
  );
  const totalRemoved = React.useMemo(
    () => changedFiles.reduce((sum, file) => sum + file.deletions, 0),
    [changedFiles],
  );
  const stepCount = Math.max(activeRun.stepCount ?? 0, visibleSteps.length);
  const inputTokens = activeRun.usage?.inputTokens ?? 0;
  const outputTokens = activeRun.usage?.outputTokens ?? 0;
  const totalTokens = inputTokens + outputTokens;
  const latestAssistantText = React.useMemo(() => {
    for (let i = visibleSteps.length - 1; i >= 0; i -= 1) {
      const item = visibleSteps[i];
      if (item?.kind === 'assistant' && item.text.trim()) {
        return item.text;
      }
    }
    return '';
  }, [visibleSteps]);

  const handleCopyOutput = () => {
    if (!latestAssistantText) return;
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clip?.writeText) return;
    void Promise.resolve(clip.writeText(latestAssistantText)).then(
      () => {
        setCopiedOutput(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedOutput(false);
          copyTimerRef.current = null;
        }, 1800);
      },
      (err) => {
        console.warn('Failed to copy subagent output', err);
      },
    );
  };
  const streamScrollKeys = React.useMemo(
    () =>
      buildTranscriptScrollKeys(
        visibleSteps,
        `${normalizedStatus}:${activeRunRunning ? 1 : 0}:${briefExpanded ? 1 : 0}:${changedFiles.length}:${childApproval?.id ?? ''}`,
      ),
    [
      visibleSteps,
      normalizedStatus,
      activeRunRunning,
      briefExpanded,
      changedFiles.length,
      childApproval?.id,
    ],
  );
  const { handleScroll: handleStreamScroll, scrollToBottom } = useTranscriptLiveEdge(
    streamRef,
    `${parentThreadId}:${activeRun.subagentId}`,
    atBottomRef,
    {
      contentKey: streamScrollKeys.contentKey,
      edgeThresholdPx: 28,
      overflowPauseMinPx: 32,
      onPauseChange: onSetAutoScrollPaused,
    },
  );
  const activityItems = React.useMemo<ChatItem[]>(() => {
    if (visibleSteps.some((item) => item.kind === 'user')) {
      return visibleSteps;
    }
    return [
      {
        id: `__subagent-start-${activeRun.subagentId}`,
        kind: 'user',
        text: activeRun.prompt ?? '',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: activeRun.startedAtUnixMs,
        attachments: [],
      },
      ...visibleSteps,
    ];
  }, [visibleSteps, activeRun.subagentId, activeRun.prompt, activeRun.startedAtUnixMs]);

  return (
    <>
      {normalizedStatus === 'failed' && (
        <div
          className="subagent-inspector__failure-card"
          data-testid="subagent-failure-card"
          role="status"
        >
          <strong>{t('subagentExecutionFailed')}</strong>
          <span>
            {humanizeActivityText(activeRun.latestActivity) || t('subagentFailedFallback')}
          </span>
        </div>
      )}

      <div className="subagent-inspector__stream-wrap">
        <div
          ref={streamRef}
          className="chat-transcript subagent-inspector__stream"
          onScroll={handleStreamScroll}
        >
          <div
            className="chat-transcript__column subagent-inspector__transcript-column"
            data-testid="subagent-transcript-column"
          >
            {activeRun.prompt ? (
              <article
                className="chat-turn chat-turn--user chat-user-row chat-user-row--bubble subagent-brief-card"
                data-testid="subagent-prompt-turn"
              >
                <button
                  type="button"
                  className="subagent-brief-card__toggle"
                  aria-expanded={briefExpanded}
                  onClick={onToggleBrief}
                >
                  <span className="subagent-brief-card__label">
                    <FileText size={12} aria-hidden="true" />
                    <span>{t('taskBriefLabel')}</span>
                  </span>
                  <span className="subagent-brief-card__chevron">
                    <ChevronDown
                      size={12}
                      aria-hidden="true"
                      className={`subagent-brief-card__chevron-icon${
                        briefExpanded ? ' subagent-brief-card__chevron-icon--open' : ''
                      }`}
                    />
                  </span>
                </button>
                <p
                  className={`subagent-brief-card__body${
                    briefExpanded ? ' is-expanded' : ' subagent-brief-card__body--clamped'
                  }`}
                >
                  {activeRun.prompt}
                </p>
              </article>
            ) : null}

            {visibleSteps.length === 0 ? (
              <div className="subagent-inspector__empty">
                {normalizedStatus === 'failed' ? (
                  <>
                    <strong>{t('noStepsBeforeFailure')}</strong>
                    <span>
                      {humanizeActivityText(activeRun.latestActivity) || t('failedBeforeTranscript')}
                    </span>
                  </>
                ) : !isRunActive(activeRun.status) ? (
                  <>
                    <strong>
                      {normalizedStatus === 'killed'
                        ? t('subagentStoppedTitle')
                        : t('subagentSettledTitle')}
                    </strong>
                    <span>
                      {humanizeActivityText(activeRun.latestActivity) || t('noStepItemsRecorded')}
                    </span>
                  </>
                ) : (
                  <>
                    <strong>{t('waitingForStepsTitle')}</strong>
                    <span>{humanizeActivityText(activeRun.latestActivity) || t('startingSubagentBody')}</span>
                  </>
                )}
              </div>
            ) : (
              <>
                {bodyRows.map((row, rowIdx) => {
                  const targetThreadId = activeRun.childThreadId ?? parentThreadId;
                  if (row.kind === 'work') {
                    return (
                      <ChatWorkGroup
                        key={row.id}
                        items={row.items}
                        workspaceId={workspaceId}
                        running={activeRunRunning && rowIdx === liveWorkIdx}
                        enterFor={enterFor}
                        interrupted={isInterrupted && rowIdx === bodyRows.length - 1}
                      />
                    );
                  }
                  if (row.kind === 'subagentGroup') {
                    return (
                      <SubagentGroupRow
                        key={row.id}
                        items={row.items}
                        threadId={targetThreadId}
                        workspaceId={workspaceId}
                        enterFor={enterFor}
                      />
                    );
                  }
                  return (
                    <ChatItemRow
                      key={getTranscriptRowKey(row)}
                      item={row.item}
                      threadId={targetThreadId}
                      workspaceId={workspaceId}
                      subagentRuns={null}
                      swarmState={null}
                      taskListEntry={taskListProjection.byItemId.get(row.item.id) ?? null}
                      enter={enterFor(row.item.id)}
                    />
                  );
                })}
                {ending && (
                  <section
                    className={`subagent-inspector__ending chat-assistant-row${
                      ending.kind === 'failed' ? ' subagent-inspector__ending--failed' : ''
                    }`}
                    data-testid={`subagent-inspector-${ending.kind}`}
                  >
                    <h3 className="subagent-inspector__ending-title">
                      {ending.kind === 'failed' ? t('statusFailed') : t('subagentResultLabel')}
                    </h3>
                    <MarkdownMessage text={ending.text} workspaceId={workspaceId} />
                  </section>
                )}
              </>
            )}

            {(visibleSteps.length > 0 || (isInterrupted && !activeRunRunning)) && (
              <TurnActivityStatus
                running={activeRunRunning}
                pendingApproval={childApproval}
                items={activityItems}
                swarmState={null}
                interrupted={isInterrupted && !activeRunRunning}
                durationSeconds={durationSeconds}
              />
            )}

            {changedFiles.length > 0 && (
              <ChangedFilesCard
                files={changedFiles}
                onOpenTurnDiff={() =>
                  openDiffsInRightDock({
                    workspaceId: workspaceId ?? null,
                    focusPaths: changedFiles.map((file) => file.path),
                  })
                }
                onOpenFile={(path) =>
                  openDiffsInRightDock({
                    workspaceId: workspaceId ?? null,
                    focusPaths: [path],
                    selectedPath: path,
                  })
                }
              />
            )}

            {childApproval && (
              <div className="subagent-inspector__approval-wrap" data-testid="subagent-child-approval">
                <ChatApprovalCard
                  approval={childApproval}
                  busy={resolvingApproval}
                  onDecision={onChildApprovalDecision}
                />
              </div>
            )}
          </div>
        </div>

        {autoScrollPaused && (
          <button
            type="button"
            className="subagent-inspector__jump-latest"
            onClick={scrollToBottom}
          >
            <ArrowDown size={12} aria-hidden="true" />
            <span>{t('jumpToLatest')}</span>
          </button>
        )}
      </div>

      {actionError && (
        <div className="subagent-inspector__error" role="alert">
          {actionError}
        </div>
      )}

      <div
        className="subagent-inspector__readonly-footer"
        data-testid="subagent-readonly-footer"
        role="status"
      >
        <div className="subagent-inspector__readonly-info">
          <span className="subagent-inspector__readonly-label">
            {t('readOnlySubagentThread')}
          </span>
          <span className="subagent-inspector__readonly-telemetry">
            <span className="subagent-inspector__telemetry-item">
              {stepCount} {stepCount === 1 ? t('stepSingular') : t('stepPlural')}
            </span>
            {changedFiles.length > 0 && (
              <span
                className="subagent-inspector__telemetry-item subagent-inspector__telemetry-diff"
                data-testid="subagent-footer-diff"
                title={t('changedFilesTitle', {
                  count: changedFiles.length,
                  unit:
                    changedFiles.length === 1
                      ? t('changedFileSingular')
                      : t('changedFilePlural'),
                })}
              >
                <span className="subagent-diff-add">+{totalAdded}</span>
                <span className="subagent-diff-del">-{totalRemoved}</span>
              </span>
            )}
            {totalTokens > 0 && (
              <span
                className="subagent-inspector__telemetry-item"
                data-testid="subagent-footer-tokens"
                title={t('tokensTooltip', {
                  input: inputTokens.toLocaleString(),
                  output: outputTokens.toLocaleString(),
                })}
              >
                {t('tokensShort', { tokens: formatCompactTokens(totalTokens) })}
              </span>
            )}
          </span>
        </div>
        <div className="subagent-inspector__readonly-actions">
          <button
            type="button"
            className="subagent-inspector__readonly-action"
            aria-label={copiedOutput ? t('copiedOutputAria') : t('copyOutputAria')}
            disabled={!latestAssistantText}
            onClick={handleCopyOutput}
            title={latestAssistantText ? t('copyOutputTitle') : t('noOutputYetTitle')}
          >
            {copiedOutput ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
            <span>{copiedOutput ? t('copiedLabel') : t('copyOutputLabel')}</span>
          </button>
          {changedFiles.length > 0 && (
            <button
              type="button"
              className="subagent-inspector__readonly-action"
              onClick={() =>
                openDiffsInRightDock({
                  workspaceId: workspaceId ?? null,
                  focusPaths: changedFiles.map((file) => file.path),
                })
              }
            >
              <FileDiff size={11} aria-hidden="true" />
              <span>{t('openDiffsLabel')}</span>
            </button>
          )}
          {onJumpToParent && (
            <button
              type="button"
              className="subagent-inspector__readonly-action"
              onClick={onJumpToParent}
            >
              <CornerUpLeft size={11} aria-hidden="true" />
              <span>{t('focusMainThreadLabel')}</span>
            </button>
          )}
        </div>
      </div>
    </>
  );
};
