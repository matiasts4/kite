import React from 'react';
import { useMessages } from '../../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../../lib/i18n/messages/chatComposerTools';
import type { ShowViewSpec } from '../../../../lib/show/types';
import type { TranscriptSurfaceHome } from '../../../../lib/surfaces/surfaceStore';
import type { ExtendedChatThread } from '../types';
import {
  ChatItemRow,
  ChatWorkGroup,
  groupTranscriptRows,
} from '../ChatItemRow';
import { isThreadCompacting, liveActivityRowIndex } from '../chatItemHelpers';
import { dedupeSubagentRuns, SubagentGroupRow } from '../SubagentActivityCard';
import { matchSubagentRun } from '../subagentRunHelpers';
import { TurnActivityStatus } from '../TurnActivityStatus';
import { HtmlRenderFrame } from '../HtmlRenderFrame';
import { ChatApprovalCard, type ApprovalDecision } from '../ChatApprovalCard';
import type { ApprovalPlacement } from '../approvalPlacement';
import { QuotaHandoffBanner } from '../../../chat/QuotaHandoffBanner';
import { AgentReflectionCard } from '../AgentReflectionCard';
import { ThreadTurnRail } from '../ThreadTurnRail';
import type { TaskListTimelineEntry } from '../taskList/taskListModel';
import { prefersReducedMotion } from '../../../../motion/contract';
import {
  getTranscriptRowKey,
  useTranscriptVirtualizer,
} from './useTranscriptVirtualizer';

const HTML_DOC_RE = /<html[\s\S]*<\/html>/i;
const htmlDocCache = new WeakMap<object, string | null>();

function extractHtmlDocument(item: ExtendedChatThread['items'][number]): string | null {
  if (item.kind !== 'assistant' || !item.text) return null;
  const cached = htmlDocCache.get(item);
  if (cached !== undefined) return cached;
  const lower = item.text.toLowerCase();
  const match =
    lower.includes('<html') && lower.includes('</html>')
      ? (item.text.match(HTML_DOC_RE)?.[0] ?? null)
      : null;
  htmlDocCache.set(item, match);
  return match;
}

export interface SingleThreadTranscriptProps {
  threadId: string;
  threadMode?: ExtendedChatThread['mode'];
  activeWsId: string | null;
  timelineItems: ExtendedChatThread['items'];
  displayedRows: ReturnType<typeof groupTranscriptRows>;
  totalRows: number;
  hasEarlierItems?: boolean;
  earlierTurnIndex?: ExtendedChatThread['earlierTurnIndex'];
  totalItemsCount?: number;
  loadingEarlier?: boolean;
  lastTurnAtUnixMs?: number | null;
  isHydratingTail?: boolean;
  liveWorkIdx: number;
  running: boolean;
  isCompacting?: boolean;
  pendingApproval: ExtendedChatThread['pendingApproval'];
  inlineApproval?: ExtendedChatThread['pendingApproval'];
  inlineChildApprovals?: Array<{
    threadId: string;
    title: string;
    approval: NonNullable<ExtendedChatThread['pendingApproval']>;
  }>;
  approvalPlacement?: ApprovalPlacement;
  onChangeApprovalPlacement?: (next: ApprovalPlacement) => void;
  onApprovalDecision?: (decision: ApprovalDecision, reqId: string) => void;
  onChildApprovalDecision?: (
    childThreadId: string,
    decision: ApprovalDecision,
    reqId: string
  ) => void;
  quotaHandoffOffer: ExtendedChatThread['quotaHandoffOffer'];
  reflectionCandidate: ExtendedChatThread['reflectionCandidate'];
  dismissedReflectionNote: string | null;
  stoppedByBuilder: boolean;
  durationSeconds?: number | null;
  subagentRuns: ExtendedChatThread['subagentRuns'];
  swarmState: ExtendedChatThread['swarmState'];
  isFileRestoreAllowed: boolean;
  transcriptRef: React.RefObject<HTMLDivElement>;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
  pinnedItemId?: string | null;
  scrollToItemRef?: React.MutableRefObject<((itemId: string, align?: 'start' | 'center') => boolean) | null>;
  onEnsureAllVisible: () => void;
  onBeforeTurnNavigate: () => void;
  onShowEarlier: () => void;
  enterFor: (id: string) => boolean;
  onRewindTranscript: (messageId: string) => Promise<void>;
  onRestoreFiles: (messageId: string) => Promise<void>;
  onEditUserMessage: (text: string) => void;
  onDismissReflection: (note: string | null) => void;
  voiceTranscriptCard?: React.ReactNode;
  workspacePath?: string | null;
  surfaceHomes?: ReadonlyMap<number, TranscriptSurfaceHome>;
  liveShowViews?: readonly ShowViewSpec[];
  onShowViewUpdated?: (view: ShowViewSpec) => void;
  taskListEntries?: ReadonlyMap<string, TaskListTimelineEntry>;
}

/** Memoized transcript and turn-rail subtree so composer typing never re-renders message rows. */
export const SingleThreadTranscript = React.memo(function SingleThreadTranscript({
  threadId,
  threadMode,
  activeWsId,
  timelineItems,
  displayedRows,
  totalRows,
  hasEarlierItems = false,
  earlierTurnIndex,
  totalItemsCount,
  loadingEarlier = false,
  lastTurnAtUnixMs = null,
  isHydratingTail = false,
  liveWorkIdx,
  running,
  isCompacting,
  pendingApproval,
  inlineApproval,
  inlineChildApprovals,
  approvalPlacement,
  onChangeApprovalPlacement,
  onApprovalDecision,
  onChildApprovalDecision,
  quotaHandoffOffer,
  reflectionCandidate,
  dismissedReflectionNote,
  stoppedByBuilder,
  durationSeconds,
  subagentRuns,
  swarmState,
  isFileRestoreAllowed,
  transcriptRef,
  onScroll,
  pinnedItemId = null,
  scrollToItemRef,
  onEnsureAllVisible,
  onBeforeTurnNavigate,
  onShowEarlier,
  enterFor,
  onRewindTranscript,
  onRestoreFiles,
  onEditUserMessage,
  onDismissReflection,
  voiceTranscriptCard,
  workspacePath = null,
  surfaceHomes,
  liveShowViews,
  onShowViewUpdated,
  taskListEntries,
}: SingleThreadTranscriptProps) {
  const { t } = useMessages(chatComposerToolsMessages);
  const dedupedSubagentRuns = React.useMemo(
    () => dedupeSubagentRuns(subagentRuns),
    [subagentRuns]
  );
  const timelineIndexById = React.useMemo(() => {
    const map = new Map<string, number>();
    timelineItems.forEach((it, idx) => map.set(it.id, idx));
    return map;
  }, [timelineItems]);
  const columnRef = React.useRef<HTMLDivElement | null>(null);
  const prevThreadIdRef = React.useRef(threadId);
  React.useLayoutEffect(() => {
    if (prevThreadIdRef.current === threadId) return;
    prevThreadIdRef.current = threadId;
    const columnEl = columnRef.current;
    if (!columnEl || prefersReducedMotion() || typeof columnEl.animate !== 'function') {
      return;
    }
    const anim = columnEl.animate(
      [
        { opacity: 0.72, transform: 'translate3d(0, 3px, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' },
      ],
      { duration: 120, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    return () => {
      anim.cancel();
    };
  }, [threadId]);
  const virtualizer = useTranscriptVirtualizer({
    threadId,
    rows: displayedRows,
    transcriptRef,
    running,
    pinnedItemId,
  });

  if (scrollToItemRef) {
    scrollToItemRef.current = virtualizer.scrollToItemId;
  }

  const handleScrollToVirtualTurn = React.useCallback(
    (userItemId: string) => virtualizer.scrollToItemId(userItemId, 'start'),
    [virtualizer.scrollToItemId],
  );

  const interruptedWorkIdx = React.useMemo(
    () => (stoppedByBuilder ? liveActivityRowIndex(displayedRows) : -1),
    [stoppedByBuilder, displayedRows],
  );

  const visibleRows = virtualizer.virtualized
    ? displayedRows.slice(virtualizer.startIndex, virtualizer.endIndex + 1)
    : displayedRows;

  const renderRowBody = (
    row: ReturnType<typeof groupTranscriptRows>[number],
    rowIdx: number,
  ) => {
    const htmlDoc = row.kind === 'item' ? extractHtmlDocument(row.item) : null;
    return (
      <>
        {htmlDoc ? <HtmlRenderFrame html={htmlDoc} /> : null}
        {row.kind === 'work' ? (
          <ChatWorkGroup
            items={row.items}
            workspaceId={activeWsId}
            workspacePath={workspacePath}
            running={running && rowIdx === liveWorkIdx}
            enterFor={enterFor}
            interrupted={stoppedByBuilder && rowIdx === interruptedWorkIdx}
          />
        ) : row.kind === 'subagentGroup' ? (
          <SubagentGroupRow
            items={row.items}
            threadId={threadId}
            workspaceId={activeWsId}
            subagentRuns={dedupedSubagentRuns}
            enterFor={enterFor}
          />
        ) : (
          <ChatItemRow
            item={row.item}
            threadId={threadId}
            workspaceId={activeWsId}
            workspacePath={workspacePath}
            surfaceHomeMeta={
              surfaceHomes && timelineIndexById.has(row.item.id)
                ? surfaceHomes.get(timelineIndexById.get(row.item.id)!) ?? null
                : null
            }
            liveShowViews={liveShowViews}
            onShowViewUpdated={onShowViewUpdated}
            matchedSubagentRun={
              (row.item.kind === 'tool' || row.item.kind === 'command') &&
              (row.item.toolKind === 'subagent' || Boolean(row.item.subagentMeta))
                ? matchSubagentRun(row.item, dedupedSubagentRuns)
                : null
            }
            swarmState={swarmState ?? null}
            taskListEntry={taskListEntries?.get(row.item.id) ?? null}
            enter={enterFor(row.item.id)}
            fileRestoreEnabled={isFileRestoreAllowed}
            onRewindTranscript={onRewindTranscript}
            onRestoreFiles={onRestoreFiles}
            onEditUserMessage={onEditUserMessage}
          />
        )}
      </>
    );
  };

  return (
    <>
      <ThreadTurnRail
        items={timelineItems}
        earlierTurnIndex={earlierTurnIndex}
        hasEarlierItems={hasEarlierItems}
        displayedRowCount={displayedRows.length}
        threadId={threadId}
        running={running}
        transcriptRef={transcriptRef}
        virtualTurnOffsets={virtualizer.virtualTurnOffsets}
        onScrollToVirtualTurn={virtualizer.virtualized ? handleScrollToVirtualTurn : undefined}
        onEnsureAllVisible={onEnsureAllVisible}
        onBeforeNavigate={onBeforeTurnNavigate}
      />
      <div
        className="chat-transcript"
        data-virtualized={virtualizer.virtualized ? 'true' : undefined}
        ref={transcriptRef}
        onScroll={onScroll}
      >
        <div className="chat-transcript__column" ref={columnRef}>
          {(displayedRows.length < totalRows || hasEarlierItems) && (
            <div className="chat-transcript__earlier">
              <button
                type="button"
                className="secondary-button chat-transcript__earlier-btn"
                disabled={loadingEarlier}
                onClick={onShowEarlier}
              >
                {t('showEarlierMessages', {
                  shown: displayedRows.length,
                  total: hasEarlierItems ? (totalItemsCount ?? totalRows) : totalRows,
                })}
              </button>
            </div>
          )}
          {isHydratingTail && displayedRows.length === 0 ? (
            <div
              className="chat-transcript__skeleton"
              data-testid="thread-tail-skeleton"
              role="status"
              aria-busy="true"
              aria-label="Loading conversation"
            >
              <div className="chat-transcript__skeleton-line chat-transcript__skeleton-line--short" />
              <div className="chat-transcript__skeleton-line chat-transcript__skeleton-line--card" />
              <div className="chat-transcript__skeleton-line chat-transcript__skeleton-line--mid" />
            </div>
          ) : null}

          {virtualizer.virtualized && virtualizer.topSpacerPx > 0 ? (
            <div
              className="chat-transcript__vspacer"
              data-testid="transcript-vspacer-top"
              style={{ height: virtualizer.topSpacerPx }}
              aria-hidden="true"
            />
          ) : null}

          {visibleRows.map((row, sliceIdx) => {
            const rowIdx = virtualizer.virtualized ? virtualizer.startIndex + sliceIdx : sliceIdx;
            const rowKey = getTranscriptRowKey(row);
            if (virtualizer.virtualized) {
              return (
                <div
                  key={rowKey}
                  className="chat-transcript__vrow"
                  data-row-key={rowKey}
                  ref={virtualizer.measureRowRef(rowKey)}
                >
                  {renderRowBody(row, rowIdx)}
                </div>
              );
            }
            return <React.Fragment key={rowKey}>{renderRowBody(row, rowIdx)}</React.Fragment>;
          })}

          {virtualizer.virtualized && virtualizer.bottomSpacerPx > 0 ? (
            <div
              className="chat-transcript__vspacer"
              data-testid="transcript-vspacer-bottom"
              style={{ height: virtualizer.bottomSpacerPx }}
              aria-hidden="true"
            />
          ) : null}

          {voiceTranscriptCard}

          <TurnActivityStatus
            running={running && !(isCompacting ?? isThreadCompacting(timelineItems))}
            pendingApproval={pendingApproval}
            items={timelineItems}
            fallbackStartUnixMs={lastTurnAtUnixMs}
            swarmState={swarmState ?? null}
            interrupted={stoppedByBuilder && !running}
            durationSeconds={durationSeconds}
          />

          {/* Inline Approval Card(s) in Thread Scroll (Option B — zero thread obstruction) */}
          {inlineApproval && onApprovalDecision ? (
            <div className="chat-inline-approval-slot" data-testid="thread-inline-approval-slot">
              <ChatApprovalCard
                approval={inlineApproval}
                threadMode={threadMode}
                variant="inline"
                placement={approvalPlacement}
                onChangePlacement={onChangeApprovalPlacement}
                onDecision={onApprovalDecision}
              />
            </div>
          ) : null}

          {inlineChildApprovals && inlineChildApprovals.length > 0 && onApprovalDecision ? (
            <div className="chat-inline-approval-slot" data-testid="thread-inline-child-approvals">
              {inlineChildApprovals.map((child) => (
                <div
                  key={child.threadId}
                  className="child-thread-approval"
                  aria-label={child.title}
                >
                  <span className="child-thread-approval__label">{child.title}</span>
                  <ChatApprovalCard
                    approval={child.approval}
                    variant="inline"
                    placement={approvalPlacement}
                    onChangePlacement={onChangeApprovalPlacement}
                    onDecision={(decision, reqId) =>
                      onChildApprovalDecision
                        ? onChildApprovalDecision(child.threadId, decision, reqId)
                        : onApprovalDecision(decision, reqId)
                    }
                  />
                </div>
              ))}
            </div>
          ) : null}

          {/* Quota Handoff Banner */}
          {quotaHandoffOffer && (
            <QuotaHandoffBanner
              offer={quotaHandoffOffer}
              threadId={threadId}
            />
          )}

          {/* Memory Reflection Confirmation Card */}
          {reflectionCandidate && dismissedReflectionNote !== reflectionCandidate.note && (
            <AgentReflectionCard
              candidate={reflectionCandidate}
              onDismiss={() => onDismissReflection(reflectionCandidate?.note ?? null)}
            />
          )}
        </div>
      </div>
    </>
  );
});
