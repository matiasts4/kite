import React from 'react';
import { useMessages } from '../../../../lib/i18n';
import { agentShellHubMessages } from '../../../../lib/i18n/messages/agentShellHub';
import { QuotaHandoffBanner } from '../../../chat/QuotaHandoffBanner';
import { ChatApprovalCard, type ApprovalDecision } from '../../chat/ChatApprovalCard';
import type { ApprovalPlacement } from '../../chat/approvalPlacement';
import { isWorkItemAnswerItem, liveActivityRowIndex } from '../../chat/chatItemHelpers';
import { ChatItemRow, ChatWorkGroup, type groupTranscriptRows } from '../../chat/ChatItemRow';
import { getTranscriptRowKey } from '../../chat/pane/useTranscriptVirtualizer';
import type { TaskListTimelineEntry } from '../../chat/taskList/taskListModel';
import { AgentReflectionCard } from '../../chat/AgentReflectionCard';
import { SubagentGroupRow } from '../../chat/SubagentActivityCard';
import { TurnActivityStatus } from '../../chat/TurnActivityStatus';
import type { ExtendedChatThread } from '../../chat/types';
import { AgentOfferCard, parseAgentOfferBlocks } from '../AgentOfferCard';

export interface AgentChatTranscriptContentProps {
  threadId: string;
  threadMode?: ExtendedChatThread['mode'];
  effectiveWsId: string | null;
  workspacePath?: string | null;
  taskListEntries?: ReadonlyMap<string, TaskListTimelineEntry>;
  activeItems: ExtendedChatThread['items'];
  transcriptRows: ReturnType<typeof groupTranscriptRows>;
  totalRows: number;
  hasEarlierItems?: boolean;
  totalItemsCount?: number;
  loadingEarlier?: boolean;
  onShowEarlier: () => void;
  liveAt: number;
  running: boolean;
  pendingApproval: ExtendedChatThread['pendingApproval'];
  inlineApproval?: ExtendedChatThread['pendingApproval'];
  approvalPlacement?: ApprovalPlacement;
  onChangeApprovalPlacement?: (next: ApprovalPlacement) => void;
  onApprovalDecision?: (decision: ApprovalDecision, reqId: string) => void;
  swarmState: ExtendedChatThread['swarmState'];
  stoppedByBuilder: boolean;
  durationSeconds?: number | null;
  subagentRuns: ExtendedChatThread['subagentRuns'];
  quotaHandoffOffer: ExtendedChatThread['quotaHandoffOffer'];
  reflectionCandidate?: ExtendedChatThread['reflectionCandidate'];
  dismissedReflectionNote: string | null;
  onDismissReflection: (note: string | null) => void;
  enterFor: (id: string) => boolean;
  isFileRestoreAllowed: boolean;
  onRewindTranscript: (messageId: string) => Promise<void>;
  onRestoreFiles: (messageId: string) => Promise<void>;
  onEditUserMessage: (text: string) => void;
  dismissedOfferKeys: Set<string>;
  onDismissOffer: (offerKey: string) => void;
  onOfferCustomize: () => void;
  voiceTranscriptCard?: React.ReactNode;
}

export const AgentChatTranscriptContent = React.memo(function AgentChatTranscriptContent({
  threadId,
  threadMode,
  effectiveWsId,
  workspacePath = null,
  taskListEntries,
  activeItems,
  transcriptRows,
  totalRows,
  hasEarlierItems = false,
  totalItemsCount,
  loadingEarlier = false,
  onShowEarlier,
  liveAt,
  running,
  pendingApproval,
  inlineApproval,
  approvalPlacement,
  onChangeApprovalPlacement,
  onApprovalDecision,
  swarmState,
  stoppedByBuilder,
  durationSeconds,
  subagentRuns,
  quotaHandoffOffer,
  reflectionCandidate,
  dismissedReflectionNote,
  onDismissReflection,
  enterFor,
  isFileRestoreAllowed,
  onRewindTranscript,
  onRestoreFiles,
  onEditUserMessage,
  dismissedOfferKeys,
  onDismissOffer,
  onOfferCustomize,
  voiceTranscriptCard,
}: AgentChatTranscriptContentProps) {
  const { t } = useMessages(agentShellHubMessages);
  const interruptedWorkIdx = React.useMemo(
    () => (stoppedByBuilder ? liveActivityRowIndex(transcriptRows) : -1),
    [stoppedByBuilder, transcriptRows],
  );
  return (
    <div className="chat-transcript__column">
      {(transcriptRows.length < totalRows || hasEarlierItems) && (
        <div
          className="chat-transcript__earlier"
          style={{
            display: 'flex',
            justifyContent: 'center',
            paddingBlock: 'var(--space-3)',
          }}
        >
          <button
            type="button"
            className="secondary-button chat-transcript__earlier-btn rounded-control"
            disabled={loadingEarlier}
            onClick={onShowEarlier}
            style={{
              height: 'var(--control-row)',
              minHeight: 'var(--control-row)',
              borderRadius: 'var(--control-radius)',
              paddingInline: 'var(--space-3)',
              fontSize: 'var(--text-row)',
            }}
          >
            {t('showEarlierMessages', {
              shown: transcriptRows.length,
              total: hasEarlierItems ? (totalItemsCount ?? totalRows) : totalRows,
            })}
          </button>
        </div>
      )}
      {transcriptRows.map((row, index) => {
        const rowKey = getTranscriptRowKey(row);
        return (
          <React.Fragment key={rowKey}>
            {index === liveAt ? (
              <TurnActivityStatus
                running={running}
                pendingApproval={pendingApproval}
                items={activeItems}
                swarmState={swarmState}
                interrupted={false}
                durationSeconds={durationSeconds}
              />
            ) : null}
            {row.kind === 'work' ? (
              <ChatWorkGroup
                items={row.items}
                workspaceId={effectiveWsId}
                workspacePath={workspacePath}
                running={running && index === liveAt}
                enterFor={enterFor}
                interrupted={stoppedByBuilder && index === interruptedWorkIdx}
              />
            ) : row.kind === 'subagentGroup' ? (
              <SubagentGroupRow
                items={row.items}
                threadId={threadId}
                workspaceId={effectiveWsId}
                subagentRuns={subagentRuns}
                enterFor={enterFor}
              />
            ) : (
              <>
                <ChatItemRow
                  item={row.item}
                  threadId={threadId}
                  workspaceId={effectiveWsId}
                  workspacePath={workspacePath}
                  subagentRuns={subagentRuns}
                  swarmState={swarmState}
                  taskListEntry={taskListEntries?.get(row.item.id) ?? null}
                  enter={enterFor(row.item.id)}
                  fileRestoreEnabled={isFileRestoreAllowed}
                  onRewindTranscript={
                    isWorkItemAnswerItem(row.item) ? undefined : onRewindTranscript
                  }
                  onRestoreFiles={isWorkItemAnswerItem(row.item) ? undefined : onRestoreFiles}
                  onEditUserMessage={isWorkItemAnswerItem(row.item) ? undefined : onEditUserMessage}
                />
                {row.item.kind === 'assistant' && !row.item.streaming && row.item.text
                  ? parseAgentOfferBlocks(row.item.text).map((block, offerIdx) => {
                      const offerKey = `${row.item.id}:${offerIdx}:${block.offer.templateId ?? block.offer.name}`;
                      if (dismissedOfferKeys.has(offerKey)) return null;
                      return (
                        <AgentOfferCard
                          key={offerKey}
                          offer={block.offer}
                          workspacePath={effectiveWsId}
                          onCreated={(createdAgent) => {
                            window.dispatchEvent(
                              new CustomEvent('studio-agent-created', { detail: createdAgent }),
                            );
                            window.dispatchEvent(new CustomEvent('kite:agents-changed'));
                          }}
                          onCustomize={() => onOfferCustomize()}
                          onDismiss={() => onDismissOffer(offerKey)}
                        />
                      );
                    })
                  : null}
              </>
            )}
          </React.Fragment>
        );
      })}

      {voiceTranscriptCard}

      {liveAt < 0 || !running ? (
        <TurnActivityStatus
          running={running}
          pendingApproval={pendingApproval}
          items={activeItems}
          swarmState={swarmState}
          interrupted={stoppedByBuilder && !running}
          durationSeconds={durationSeconds}
        />
      ) : null}

      {inlineApproval && onApprovalDecision ? (
        <div className="chat-inline-approval-slot" data-testid="agent-inline-approval-slot">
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

      {quotaHandoffOffer && (
        <QuotaHandoffBanner
          offer={quotaHandoffOffer}
          threadId={threadId}
        />
      )}

      {reflectionCandidate && dismissedReflectionNote !== reflectionCandidate.note && (
        <AgentReflectionCard
          candidate={reflectionCandidate}
          onDismiss={() => onDismissReflection(reflectionCandidate?.note ?? null)}
        />
      )}
    </div>
  );
});
