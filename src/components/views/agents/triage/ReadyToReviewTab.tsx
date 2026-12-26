import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  GitBranch,
  MessagesSquare,
  Send,
  Server,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentControlPanelMessages } from '../../../../lib/i18n/messages/agentControlPanel';
import { DiffFileTree } from '../../diffs/DiffFileTree';
import { DiffCodeViewer } from '../../diffs/DiffCodeViewer';
import type { DiffData } from '../../chat/types';
import { useTriageWorktreeDiff } from './useTriageWorktreeDiff';
import type { CheckBadgeStatus, ReadyReviewSource, ReviewReadyItem } from './types';

export interface ReadyToReviewTabProps {
  items: ReviewReadyItem[];
  selectedId: string | null;
  refreshSeq?: number;
  onSelect: (id: string) => void;
  onApprove: (item: ReviewReadyItem) => Promise<void>;
  onDiscard: (item: ReviewReadyItem) => Promise<void>;
  onSteer: (item: ReviewReadyItem, prompt: string) => Promise<void>;
  onOpenThread: (agentId: string, threadId: string) => void;
}

type MessageKey = keyof typeof agentControlPanelMessages.en;

const SOURCE_LABEL_KEYS: Record<ReadyReviewSource, MessageKey> = {
  mandate: 'triageSourceMandate',
  slice: 'triageSourceSlice',
  work_item: 'triageSourceWorkItem',
  routine_run: 'triageSourceRoutine',
};

const CHECK_STATUS_META: Record<
  CheckBadgeStatus,
  { key: MessageKey; statusClass: string; Icon: typeof CheckCircle2 }
> = {
  passed: {
    key: 'triageReadyCheckPassed',
    statusClass: 'agent-triage__status-pill agent-triage__status-pill--success',
    Icon: CheckCircle2,
  },
  failed: {
    key: 'triageReadyCheckFailed',
    statusClass: 'agent-triage__status-pill agent-triage__status-pill--danger',
    Icon: XCircle,
  },
  pending: {
    key: 'triageReadyCheckPending',
    statusClass: 'agent-triage__status-pill',
    Icon: Clock,
  },
};

function toDiffData(raw: DiffData | string | null): DiffData | null {
  if (!raw || typeof raw === 'string') return null;
  return raw;
}

export const ReadyToReviewTab: React.FC<ReadyToReviewTabProps> = ({
  items,
  selectedId,
  refreshSeq = 0,
  onSelect,
  onApprove,
  onDiscard,
  onSteer,
  onOpenThread,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const [steerText, setSteerText] = useState('');
  const [busyAction, setBusyAction] = useState<'approve' | 'discard' | 'steer' | null>(null);
  const [steerNotice, setSteerNotice] = useState<string | null>(null);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);

  const selectedItem = useMemo(
    () => items.find((item) => item.id === selectedId) ?? items[0] ?? null,
    [items, selectedId],
  );

  const { loadedDiff, loadingDiff } = useTriageWorktreeDiff(
    selectedItem && !selectedItem.diffData && selectedItem.files.length === 0
      ? selectedItem.worktreePath
      : null,
    refreshSeq,
  );

  const resolvedFiles = useMemo(
    () => (selectedItem?.files.length ? selectedItem.files : loadedDiff?.files ?? []),
    [selectedItem, loadedDiff],
  );

  useEffect(() => {
    setSteerText('');
    setSteerNotice(null);
  }, [selectedItem?.id]);

  useEffect(() => {
    setActiveFilePath((prev) => {
      if (prev && resolvedFiles.some((file) => file.path === prev)) {
        return prev;
      }
      return resolvedFiles[0]?.path ?? selectedItem?.targetPaths[0] ?? null;
    });
  }, [selectedItem?.id, resolvedFiles, selectedItem?.targetPaths]);

  if (items.length === 0) {
    return (
      <div className="agent-triage__empty" data-testid="triage-ready-empty">
        <GitBranch size={16} strokeWidth={1.6} aria-hidden="true" />
        <h2 className="agent-triage__empty-title">{t('triageReadyEmptyTitle')}</h2>
        <p className="agent-triage__empty-desc">{t('triageReadyEmptyDesc')}</p>
      </div>
    );
  }

  const handleApprove = async () => {
    if (!selectedItem || busyAction) return;
    setBusyAction('approve');
    try {
      await onApprove(selectedItem);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiscard = async () => {
    if (!selectedItem || busyAction) return;
    setBusyAction('discard');
    try {
      await onDiscard(selectedItem);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSteerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = steerText.trim();
    if (!selectedItem || !trimmed || busyAction) return;
    setBusyAction('steer');
    try {
      await onSteer(selectedItem, trimmed);
      setSteerText('');
      setSteerNotice(t('triageReadySteerSent', { agent: selectedItem.agentName }));
    } finally {
      setBusyAction(null);
    }
  };

  const checkMeta = selectedItem ? CHECK_STATUS_META[selectedItem.checkStatus] : null;
  const CheckIcon = checkMeta?.Icon ?? Clock;
  const itemDiff = selectedItem ? toDiffData(selectedItem.diffData) : null;
  const parsedDiff =
    itemDiff ??
    (activeFilePath && loadedDiff?.fileDiffs[activeFilePath]
      ? loadedDiff.fileDiffs[activeFilePath]
      : loadedDiff?.fullDiff ?? null);
  const hasFilesTree = resolvedFiles.length > 0;

  return (
    <div className="agent-triage__split" data-testid="triage-ready-tab">
      <div
        className="agent-triage__rail"
        role="listbox"
        aria-label={t('triageReadyListAria')}
      >
        {items.map((item) => {
          const isSelected = selectedItem?.id === item.id;
          const itemCheck = CHECK_STATUS_META[item.checkStatus];
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={`agent-triage__queue-item${
                isSelected ? ' agent-triage__queue-item--selected' : ''
              }`}
              onClick={() => onSelect(item.id)}
            >
              <div className="agent-triage__queue-top">
                <span className="agent-triage__queue-title">{item.title}</span>
              </div>
              <div className="agent-triage__queue-meta">
                <span>{item.agentName}</span>
                <span>·</span>
                <span>{t(SOURCE_LABEL_KEYS[item.source])}</span>
                {item.branchName ? (
                  <>
                    <span>·</span>
                    <span className="agent-triage__mono">{item.branchName}</span>
                  </>
                ) : null}
                <span>·</span>
                <span>{t(itemCheck.key)}</span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="agent-triage__detail">
        {selectedItem ? (
          <div className="agent-triage__document">
            <div className="agent-triage__section">
              <div className="agent-triage__detail-header">
                <h2 className="agent-triage__detail-title">{selectedItem.title}</h2>
                {checkMeta ? (
                  <span className={checkMeta.statusClass}>
                    <CheckIcon size={12} aria-hidden="true" />
                    <span>{t(checkMeta.key)}</span>
                  </span>
                ) : null}
              </div>

              <div className="agent-triage__meta-line">
                <span className="agent-triage__meta-agent">{selectedItem.agentName}</span>
                <span className="agent-triage__meta-sep" aria-hidden="true">·</span>
                <span>{t(SOURCE_LABEL_KEYS[selectedItem.source])}</span>
                {selectedItem.branchName ? (
                  <>
                    <span className="agent-triage__meta-sep" aria-hidden="true">·</span>
                    <span className="agent-triage__meta-token">
                      <GitBranch size={11} aria-hidden="true" />
                      <span>{selectedItem.branchName}</span>
                    </span>
                  </>
                ) : null}
                <span className="agent-triage__meta-sep" aria-hidden="true">·</span>
                <span className="agent-triage__meta-token">
                  <Server size={11} aria-hidden="true" />
                  <span>{selectedItem.host}</span>
                </span>
                {selectedItem.diffStat ? (
                  <>
                    <span className="agent-triage__meta-sep" aria-hidden="true">·</span>
                    <span className="agent-triage__mono">{selectedItem.diffStat}</span>
                  </>
                ) : null}
              </div>
            </div>

            <div className="agent-triage__section">
              <p className="agent-triage__section-label">{t('triageReadySummaryHeading')}</p>
              <p className="agent-triage__summary-text">{selectedItem.summary}</p>
            </div>

            <div className="agent-triage__section">
              <p className="agent-triage__section-label">{t('triageReadyDiffHeading')}</p>
              {parsedDiff || hasFilesTree ? (
                <div
                  className={`agent-triage__diff-shell${
                    hasFilesTree ? '' : ' agent-triage__diff-shell--single'
                  }`}
                  data-testid="triage-diff-shell"
                >
                  {hasFilesTree ? (
                    <div className="agent-triage__diff-tree">
                      <DiffFileTree
                        files={resolvedFiles}
                        activePath={activeFilePath}
                        onSelectFile={setActiveFilePath}
                      />
                    </div>
                  ) : null}
                  <div className="agent-triage__diff-viewer">
                    <DiffCodeViewer
                      diff={parsedDiff}
                      layout="split"
                      wordWrap={true}
                      filePath={activeFilePath ?? selectedItem.targetPaths[0] ?? undefined}
                      cacheKey={`triage-${selectedItem.id}-${activeFilePath ?? 'all'}`}
                    />
                  </div>
                </div>
              ) : loadingDiff ? (
                <p className="agent-triage__subtitle" role="status">
                  {t('triageLoading')}
                </p>
              ) : (
                <div className="agent-triage__fallback-block">
                  {selectedItem.targetPaths.length > 0 ? (
                    <div className="agent-triage__meta-strip">
                      {selectedItem.targetPaths.map((p) => (
                        <span key={p} className="agent-triage__tag">
                          {p}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <p className="agent-triage__subtitle">{t('triageReadyNoDiffFallback')}</p>
                </div>
              )}
            </div>

            <div className="agent-triage__section agent-triage__section--footer">
              <form className="agent-triage__steer-row" onSubmit={handleSteerSubmit}>
                <input
                  type="text"
                  className="agent-triage__input"
                  value={steerText}
                  onChange={(e) => setSteerText(e.target.value)}
                  placeholder={t('triageReadySteerPlaceholder')}
                  aria-label={t('triageReadySteerLabel')}
                  disabled={busyAction !== null}
                />
                <button
                  type="submit"
                  className="agent-triage__btn"
                  disabled={!steerText.trim() || busyAction !== null}
                >
                  <Send size={13} aria-hidden="true" />
                  <span>{t('triageReadySteerSend')}</span>
                </button>
              </form>
              {steerNotice ? (
                <p className="agent-triage__subtitle" role="status">
                  {steerNotice}
                </p>
              ) : null}

              <div className="agent-triage__actions-row">
                {selectedItem.linkedThreadId ? (
                  <button
                    type="button"
                    className="agent-triage__btn"
                    onClick={() =>
                      onOpenThread(selectedItem.agentId, selectedItem.linkedThreadId!)
                    }
                    disabled={busyAction !== null}
                  >
                    <MessagesSquare size={13} aria-hidden="true" />
                    <span>{t('triageReadyOpenThread')}</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  className="agent-triage__btn agent-triage__btn--danger"
                  onClick={handleDiscard}
                  disabled={busyAction !== null}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>
                    {busyAction === 'discard' ? t('triageReadyDiscarding') : t('triageReadyDiscard')}
                  </span>
                </button>

                <button
                  type="button"
                  className="agent-triage__btn agent-triage__btn--primary"
                  onClick={handleApprove}
                  disabled={busyAction !== null}
                >
                  <Check size={13} aria-hidden="true" />
                  <span>
                    {busyAction === 'approve' ? t('triageReadyApproving') : t('triageReadyApprove')}
                  </span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="agent-triage__empty">
            <p className="agent-triage__empty-desc">{t('triageReadySelectPrompt')}</p>
          </div>
        )}
      </div>
    </div>
  );
};
