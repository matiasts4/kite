import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { eases, tweens } from '../../../../motion/standard/tokens';
import type { ApprovalRequest, ChatMode } from '../types';
import type { ApprovalPlacement } from '../approvalPlacement';
import {
  ChatApprovalCard,
  ChatApprovalSlimBar,
  type ApprovalDecision,
} from '../ChatApprovalCard';
import { ChangedFilesCard, type ChangedFile } from '../ChangedFilesCard';

export interface ComposerTopDockProps {
  threadId: string;
  threadMode: ChatMode;
  pendingApproval?: ApprovalRequest | null;
  approvalDisplay: 'docked' | 'slim' | 'none';
  approvalPlacement?: ApprovalPlacement;
  onChangeApprovalPlacement?: (next: ApprovalPlacement) => void;
  onJumpToApproval?: () => void;
  onApprovalDecision?: (decision: ApprovalDecision, requestId: string) => void;
  compactNoticeUnsupported: boolean;
  compactUnsupportedLabel: string;
  commandNoticeModel: string | null;
  modelSwitchedLabel: string;
  newSessionArmed: boolean;
  newSessionArmedLabel: string;
  dismissLabel: string;
  onDismissNewSession: () => void;
  changedFiles: ChangedFile[];
  changedFilesWorkspaceName?: string | null;
  onOpenTurnDiff?: () => void;
  onOpenChangedFile?: (path: string) => void;
  queuedRunsSlot?: React.ReactNode;
  reduceMotion: boolean;
}

export const ComposerTopDock: React.FC<ComposerTopDockProps> = ({
  threadId,
  threadMode,
  pendingApproval,
  approvalDisplay,
  approvalPlacement,
  onChangeApprovalPlacement,
  onJumpToApproval,
  onApprovalDecision,
  compactNoticeUnsupported,
  compactUnsupportedLabel,
  commandNoticeModel,
  modelSwitchedLabel,
  newSessionArmed,
  newSessionArmedLabel,
  dismissLabel,
  onDismissNewSession,
  changedFiles,
  changedFilesWorkspaceName,
  onOpenTurnDiff,
  onOpenChangedFile,
  queuedRunsSlot,
  reduceMotion,
}) => {
  const hasQueuedStrip = Boolean(queuedRunsSlot);
  const approvalFlushTop = changedFiles.length === 0 && !hasQueuedStrip;

  return (
    <>
      {pendingApproval && onApprovalDecision && approvalDisplay === 'docked' && (
        <div className="kite-composer-top-strip-wrap">
          <ChatApprovalCard
            approval={pendingApproval}
            threadMode={threadMode}
            variant="docked"
            flushTop={approvalFlushTop}
            placement={approvalPlacement}
            onChangePlacement={onChangeApprovalPlacement}
            onDecision={onApprovalDecision}
          />
        </div>
      )}
      {pendingApproval && onApprovalDecision && approvalDisplay === 'slim' && (
        <div className="kite-composer-top-strip-wrap">
          <ChatApprovalSlimBar
            approval={pendingApproval}
            flushTop={approvalFlushTop}
            onDecision={onApprovalDecision}
            onJumpToCard={onJumpToApproval}
          />
        </div>
      )}

      {compactNoticeUnsupported ? (
        <p className="chat-note-row" role="status">
          {compactUnsupportedLabel}
        </p>
      ) : null}
      {commandNoticeModel ? (
        <p className="chat-note-row" role="status">
          {modelSwitchedLabel}
        </p>
      ) : null}
      {newSessionArmed ? (
        <div className="chat-note-row" role="status">
          <span>{newSessionArmedLabel}</span>
          <button type="button" onClick={onDismissNewSession}>
            {dismissLabel}
          </button>
        </div>
      ) : null}

      <AnimatePresence initial={false}>
        {changedFiles.length > 0 && (
          <motion.div
            key="composer-changed-files-strip"
            className="kite-composer-top-strip-wrap"
            initial={reduceMotion ? false : { opacity: 0, height: 0, y: 6 }}
            animate={{
              opacity: 1,
              height: 'auto',
              y: 0,
              transition: reduceMotion ? tweens.instant : tweens.disclosure,
            }}
            exit={
              reduceMotion
                ? { opacity: 0, height: 0, transition: tweens.instant }
                : {
                    opacity: 0,
                    height: 0,
                    y: 8,
                    transition: {
                      height: { duration: 0.24, ease: eases.out },
                      y: { duration: 0.2, ease: eases.out },
                      opacity: { duration: 0.14, ease: eases.leave },
                    },
                  }
            }
            style={{ overflow: 'hidden' }}
          >
            <ChangedFilesCard
              key={threadId}
              variant="composer-top"
              files={changedFiles}
              workspaceName={changedFilesWorkspaceName}
              onOpenTurnDiff={onOpenTurnDiff}
              onOpenFile={onOpenChangedFile}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {hasQueuedStrip ? (
        <div
          className="kite-composer-top-strip-wrap kite-composer-top-strip-wrap--queued"
          data-stacked={changedFiles.length > 0 ? 'true' : undefined}
        >
          {queuedRunsSlot}
        </div>
      ) : null}
    </>
  );
};
