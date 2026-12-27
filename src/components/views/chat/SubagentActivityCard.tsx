import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronRight, FileDiff, Square } from 'lucide-react';
import type { ChatItem, SubagentRun } from '../../../types';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { SubagentRoleIcon } from '../../ui/SubagentRoleIcon';
import { computeParentOrchestrationRollup } from '../../../lib/subagentIdentity/subagentOrchestrationState';
import {
  resolveSubagentPrimaryTitle,
  resolveSubagentRoleChip,
} from '../../../lib/subagentIdentity/subagentRoleLabels';
import { LiveElapsedClock } from './LiveElapsedClock';
import { prefersReducedMotion } from '../../../motion/contract';
import { openDiffsInRightDock } from '../../../lib/diffPreviewNav';
import { stopSubagentRun } from '../../../lib/ipc/chat';
import { changedFilesForTurn } from './pane/threadTurnHelpers';
import { useMessages } from '../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';
import {
  formatCompactModelLabel,
  getActiveSubagentInspection,
  openSubagentInRightDock,
  SUBAGENT_INSPECTION_CHANGE_EVENT,
  type OpenRightDockSubagentDetail,
} from '../../../lib/subagentNav';
import {
  dedupeSubagentItems,
  dedupeSubagentRuns,
  extractFailureSummary,
  extractStartedRemoteSubagentAddress,
  humanizeActivityText,
  isItemBlocked,
  isItemFailed,
  isItemRunning,
  isRawDispatchCommand,
  isSuppressedSubagentNoiseItem,
  matchSubagentRun,
  plainPreviewLine,
} from './subagentRunHelpers';

export { dedupeSubagentItems, dedupeSubagentRuns, plainPreviewLine };

export interface SubagentActivityCardProps {
  item: ChatItem;
  threadId?: string;
  workspaceId?: string | null;
  run?: SubagentRun | null;
  enter?: boolean;
}

type InspectionSubscriber = (detail: OpenRightDockSubagentDetail | null) => void;
const inspectionSubscribers = new Set<InspectionSubscriber>();
let globalInspectionListenerAttached = false;

function handleGlobalInspectionChange(ev: Event) {
  const detail = (ev as CustomEvent<OpenRightDockSubagentDetail | null>).detail ?? null;
  for (const sub of inspectionSubscribers) {
    sub(detail);
  }
}

export function subscribeInspectionStore(sub: InspectionSubscriber): () => void {
  inspectionSubscribers.add(sub);
  if (!globalInspectionListenerAttached && typeof window !== 'undefined') {
    window.addEventListener(SUBAGENT_INSPECTION_CHANGE_EVENT, handleGlobalInspectionChange);
    globalInspectionListenerAttached = true;
  }
  return () => {
    inspectionSubscribers.delete(sub);
    if (
      inspectionSubscribers.size === 0 &&
      globalInspectionListenerAttached &&
      typeof window !== 'undefined'
    ) {
      window.removeEventListener(SUBAGENT_INSPECTION_CHANGE_EVENT, handleGlobalInspectionChange);
      globalInspectionListenerAttached = false;
    }
  };
}

function computeIsInspected(
  activeInspection: OpenRightDockSubagentDetail | null,
  isInspectable: boolean,
  threadId: string | undefined,
  subagentId: string,
  childThreadId: string | null,
): boolean {
  return Boolean(
    isInspectable &&
      activeInspection &&
      activeInspection.mode !== 'swarm' &&
      activeInspection.threadId === threadId &&
      ((activeInspection.subagentId && activeInspection.subagentId === subagentId) ||
        (childThreadId && activeInspection.childThreadId === childThreadId)),
  );
}

function useIsSubagentInspected(
  isInspectable: boolean,
  threadId: string | undefined,
  subagentId: string,
  childThreadId: string | null,
): boolean {
  const [isInspected, setIsInspected] = useState<boolean>(() =>
    computeIsInspected(getActiveSubagentInspection(), isInspectable, threadId, subagentId, childThreadId),
  );
  useEffect(() => {
    setIsInspected(
      computeIsInspected(getActiveSubagentInspection(), isInspectable, threadId, subagentId, childThreadId),
    );
    return subscribeInspectionStore((detail) => {
      const next = computeIsInspected(detail, isInspectable, threadId, subagentId, childThreadId);
      setIsInspected((prev) => (prev === next ? prev : next));
    });
  }, [isInspectable, threadId, subagentId, childThreadId]);
  return isInspected;
}

function formatCompactTokens(total: number): string | null {
  if (!Number.isFinite(total) || total <= 0) return null;
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1).replace(/\.0$/, '')}M tokens`;
  if (total >= 1_000) return `${(total / 1_000).toFixed(1).replace(/\.0$/, '')}k tokens`;
  return `${Math.round(total)} tokens`;
}

export function areSubagentRunCardsEqual(
  a?: SubagentRun | null,
  b?: SubagentRun | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  const aStepsLen = a.recentSteps?.length ?? 0;
  const bStepsLen = b.recentSteps?.length ?? 0;
  const aLast = aStepsLen > 0 ? a.recentSteps![aStepsLen - 1] : null;
  const bLast = bStepsLen > 0 ? b.recentSteps![bStepsLen - 1] : null;
  return (
    a.subagentId === b.subagentId &&
    a.status === b.status &&
    a.stepCount === b.stepCount &&
    a.latestActivity === b.latestActivity &&
    a.updatedAtUnixMs === b.updatedAtUnixMs &&
    a.completedAtUnixMs === b.completedAtUnixMs &&
    (a.childThreadId ?? null) === (b.childThreadId ?? null) &&
    (a.remoteHost ?? null) === (b.remoteHost ?? null) &&
    (a.remoteHostName ?? null) === (b.remoteHostName ?? null) &&
    (a.transcriptUri ?? null) === (b.transcriptUri ?? null) &&
    (a.model ?? null) === (b.model ?? null) &&
    (a.provider ?? null) === (b.provider ?? null) &&
    (a.role ?? null) === (b.role ?? null) &&
    (a.title ?? null) === (b.title ?? null) &&
    (a.workspaceMode ?? null) === (b.workspaceMode ?? null) &&
    (a.branchName ?? null) === (b.branchName ?? null) &&
    (a.typeName ?? null) === (b.typeName ?? null) &&
    (a.prompt ?? null) === (b.prompt ?? null) &&
    (a.usage?.inputTokens ?? 0) === (b.usage?.inputTokens ?? 0) &&
    (a.usage?.outputTokens ?? 0) === (b.usage?.outputTokens ?? 0) &&
    aStepsLen === bStepsLen &&
    (aLast?.id ?? null) === (bLast?.id ?? null) &&
    (aLast?.title ?? null) === (bLast?.title ?? null) &&
    (aLast?.target ?? null) === (bLast?.target ?? null) &&
    Boolean(aLast?.streaming) === Boolean(bLast?.streaming) &&
    (a.changedFilesSummary?.filesCount ?? 0) === (b.changedFilesSummary?.filesCount ?? 0) &&
    (a.changedFilesSummary?.addedLines ?? 0) === (b.changedFilesSummary?.addedLines ?? 0) &&
    (a.changedFilesSummary?.removedLines ?? 0) === (b.changedFilesSummary?.removedLines ?? 0) &&
    (a.changedFilesSummary?.files?.length ?? 0) === (b.changedFilesSummary?.files?.length ?? 0) &&
    (a.items?.length ?? 0) === (b.items?.length ?? 0)
  );
}

function areSubagentItemsEqual(a: ChatItem, b: ChatItem): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.title !== b.title ||
    a.detail !== b.detail ||
    a.text !== b.text ||
    a.status !== b.status ||
    Boolean(a.streaming) !== Boolean(b.streaming) ||
    a.createdAtUnixMs !== b.createdAtUnixMs
  ) {
    return false;
  }
  const ma = a.subagentMeta;
  const mb = b.subagentMeta;
  if (ma === mb) return true;
  if (!ma || !mb) return false;
  return (
    ma.subagentId === mb.subagentId &&
    ma.status === mb.status &&
    ma.stepCount === mb.stepCount &&
    ma.latestActivity === mb.latestActivity &&
    ma.childThreadId === mb.childThreadId &&
    ma.remoteHost === mb.remoteHost &&
    ma.transcriptUri === mb.transcriptUri &&
    ma.role === mb.role &&
    ma.title === mb.title &&
    ma.model === mb.model &&
    ma.provider === mb.provider &&
    ma.workspaceMode === mb.workspaceMode &&
    ma.typeName === mb.typeName &&
    ma.prompt === mb.prompt
  );
}

function resolveCanonicalStatus(rawStatus: string, isBlocked: boolean, isRunning: boolean, isFailed: boolean) {
  const hasPendingApproval =
    rawStatus === 'pendingapproval' ||
    rawStatus === 'pending_approval' ||
    rawStatus === 'waiting_approval' ||
    rawStatus === 'waitingapproval' ||
    rawStatus === 'awaiting_approval';
  const hasPendingUserInput =
    !hasPendingApproval &&
    (rawStatus === 'needsinput' ||
      rawStatus === 'needs_input' ||
      rawStatus === 'waiting_input' ||
      rawStatus === 'waitinginput' ||
      rawStatus === 'awaiting_input');
  const iconStatus = isBlocked
    ? hasPendingApproval
      ? 'waiting_approval'
      : hasPendingUserInput
        ? 'waiting_input'
        : 'waiting'
    : isRunning
      ? 'running'
      : isFailed
        ? rawStatus === 'cancelled' || rawStatus === 'killed'
          ? 'stopped'
          : 'failed'
        : 'completed';
  return { hasPendingApproval, hasPendingUserInput, iconStatus };
}

const SubagentActivityCardInner: React.FC<SubagentActivityCardProps> = ({
  item,
  threadId,
  workspaceId = null,
  run = null,
  enter = false,
}) => {
  const { locale, t } = useMessages(chatComposerToolsMessages);
  const meta = item.subagentMeta;
  const subagentId = run?.subagentId || meta?.subagentId || item.id;
  const childThreadId = run?.childThreadId ?? meta?.childThreadId ?? null;
  const remoteHost =
    run?.remoteHost ?? meta?.remoteHost ?? extractStartedRemoteSubagentAddress(item.text)?.host ?? null;
  const rawRole = run?.role || meta?.role || null;
  const provider = run?.provider ?? meta?.provider ?? null;
  const model = run?.model ?? meta?.model ?? null;
  const modelLabel = formatCompactModelLabel(model, provider);
  const workspaceMode = run?.workspaceMode ?? meta?.workspaceMode ?? null;
  const branchName = (run?.branchName ?? '').trim() || null;
  const workspaceLabel = branchName || (workspaceMode && workspaceMode !== 'inherit' ? workspaceMode : null);
  const rawStatus = (run?.status || meta?.status || item.status || 'running').toLowerCase();
  const isBlocked = isItemBlocked(item, run);
  const isRunning = !isBlocked && isItemRunning(item, run);
  const isFailed = isItemFailed(item, run);
  const { hasPendingApproval, hasPendingUserInput, iconStatus } = resolveCanonicalStatus(
    rawStatus,
    isBlocked,
    isRunning,
    isFailed,
  );
  const isBacked = Boolean(
    childThreadId ||
      remoteHost ||
      subagentId.startsWith('remote:') ||
      run?.transcriptUri ||
      meta?.transcriptUri ||
      (run?.items?.length ?? 0) > 0,
  );
  const isInspectable = Boolean(threadId) && isBacked;
  const isInspected = useIsSubagentInspected(isInspectable, threadId, subagentId, childThreadId);
  const [stopping, setStopping] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const startedAt = run?.startedAtUnixMs || item.createdAtUnixMs || 0;
  const meaningfulRunSteps = (run?.items ?? []).filter(
    (it) => it.kind === 'tool' || it.kind === 'command' || it.kind === 'reasoning',
  ).length;
  const stepCount = Math.max(run?.stepCount ?? 0, meta?.stepCount ?? 0, meaningfulRunSteps);
  const totalTokens = (run?.usage?.inputTokens ?? 0) + (run?.usage?.outputTokens ?? 0);
  const tokensLabel = formatCompactTokens(totalTokens);

  const promptExcerpt = (run?.prompt || meta?.prompt || '').trim();
  const safeDetail = isRawDispatchCommand(item.detail) ? '' : item.detail || '';
  const safeActivity = isRawDispatchCommand(run?.latestActivity || meta?.latestActivity)
    ? ''
    : humanizeActivityText(run?.latestActivity || meta?.latestActivity, locale);
  const explicitTitle =
    run?.title ??
    meta?.title ??
    (item.title && item.title.trim() !== (rawRole ?? '').trim() ? item.title : null);
  const role = resolveSubagentPrimaryTitle(
    {
      title: explicitTitle,
      role: rawRole ?? item.title,
      swarmMemberName: run?.swarmMemberName ?? meta?.swarmMemberName,
      typeName: run?.typeName ?? meta?.typeName,
      provider,
      prompt: isRawDispatchCommand(promptExcerpt) ? '' : promptExcerpt,
      fallbackActivity: safeActivity || safeDetail,
    },
    t('subagentFallback'),
  );
  const roleChip = resolveSubagentRoleChip(
    rawRole,
    role,
    run?.typeName ?? meta?.typeName,
    provider,
  );
  const resultText = useMemo(() => {
    if (isRunning) return '';
    const runItems = run?.items ?? [];
    for (let i = runItems.length - 1; i >= 0; i -= 1) {
      if (runItems[i]?.kind === 'assistant' && runItems[i].text.trim()) {
        return plainPreviewLine(runItems[i].text);
      }
    }
    return '';
  }, [isRunning, run?.items]);

  const detailLine = plainPreviewLine(
    humanizeActivityText(
      isFailed
        ? safeActivity || extractFailureSummary(item.text) || safeDetail || promptExcerpt
        : isRunning
          ? safeActivity || safeDetail || promptExcerpt
          : resultText || safeActivity || safeDetail || promptExcerpt,
      locale,
    ),
  );
  const factsText = [
    roleChip,
    modelLabel,
    workspaceLabel,
    tokensLabel,
  ]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(' · ');
  const hasDetails = Boolean((detailLine && detailLine !== role) || factsText);

  const changedFilesInfo = useMemo(() => {
    const summary = run?.changedFilesSummary;
    if (summary && summary.filesCount > 0) {
      return {
        filesCount: summary.filesCount,
        addedLines: summary.addedLines ?? 0,
        removedLines: summary.removedLines ?? 0,
        focusPaths: summary.files?.length
          ? summary.files.map((file) => file.path)
          : (summary.paths ?? []),
      };
    }
    const runItems = run?.items ?? [];
    if (runItems.length === 0) return null;
    const turnFiles = changedFilesForTurn(runItems);
    if (turnFiles.length === 0) return null;
    return {
      filesCount: turnFiles.length,
      addedLines: turnFiles.reduce((acc, f) => acc + f.additions, 0),
      removedLines: turnFiles.reduce((acc, f) => acc + f.deletions, 0),
      focusPaths: turnFiles.map((f) => f.path),
    };
  }, [run?.changedFilesSummary, run?.items]);

  const canStop = isRunning && Boolean(threadId);
  const stateClass = isBlocked
    ? 'chat-subagent-row--waiting'
    : isRunning
      ? 'chat-subagent-row--running'
      : isFailed
        ? 'chat-subagent-row--failed'
        : 'chat-subagent-row--completed';

  const handleOpen = () => {
    if (!isInspectable || !threadId) return;
    openSubagentInRightDock({
      threadId,
      subagentId,
      childThreadId,
      role,
      mode: 'subagent',
      workspaceId,
    });
  };

  const handleOpenDiffs = (ev: React.MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    if (!changedFilesInfo) return;
    openDiffsInRightDock({
      workspaceId,
      focusPaths: changedFilesInfo.focusPaths,
    });
  };

  const handleStop = async (ev: React.MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    if (!threadId || !canStop || stopping) return;
    setStopping(true);
    try {
      await stopSubagentRun(threadId, subagentId);
    } catch (error) {
      console.warn('[SubagentActivityCard] Failed to stop subagent run', {
        threadId,
        subagentId,
        error,
      });
    } finally {
      setStopping(false);
    }
  };

  const shouldAnimateEnter = enter && !prefersReducedMotion();
  const statusBadge = isBlocked ? (
    <span className="chat-subagent-row__state chat-subagent-row__state--waiting">{t('waiting')}</span>
  ) : isRunning ? (
    <LiveElapsedClock
      className="chat-subagent-row__clock"
      running={true}
      startedAtUnixMs={startedAt}
      format="clock"
      idleLabel=""
    />
  ) : isFailed ? (
    <span className="chat-subagent-row__state chat-subagent-row__state--failed">
      {rawStatus === 'cancelled' || rawStatus === 'killed' ? t('stopped') : t('failed')}
    </span>
  ) : (
    <LiveElapsedClock
      className="chat-subagent-row__meta"
      running={false}
      startedAtUnixMs={startedAt}
      completedAtUnixMs={run?.completedAtUnixMs}
      durationSeconds={
        typeof run?.completedAtUnixMs === 'number' &&
        startedAt > 0 &&
        run.completedAtUnixMs >= startedAt
          ? undefined
          : item.durationSeconds
      }
      format="duration"
      idleLabel={t('done')}
    />
  );

  return (
    <div
      className={
        shouldAnimateEnter
          ? 'chat-subagent-card-wrap chat-subagent-card-wrap--enter'
          : 'chat-subagent-card-wrap'
      }
    >
      <div
        className={[
          'chat-subagent-row',
          stateClass,
          isInspected ? 'chat-subagent-row--active' : '',
          !isInspectable ? 'chat-subagent-row--static' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-subagent-id={subagentId}
        data-state={iconStatus}
      >
        <div className="chat-subagent-row__main">
          {isInspectable ? (
            <button
              type="button"
              className="chat-subagent-row__trigger"
              data-subagent-id={subagentId}
              onClick={handleOpen}
              aria-label={t('inspectSubagentAria', { role })}
              title={detailLine && detailLine !== role ? `${role} — ${detailLine}` : role}
            />
          ) : null}

          <span aria-hidden="true" className="chat-subagent-row__icon-slot">
            <SubagentRoleIcon
              scope="subagent"
              provider={provider}
              model={model}
              typeName={run?.typeName ?? meta?.typeName}
              role={rawRole ?? role}
              id={subagentId}
              variant="plain"
              status={iconStatus}
              hasPendingApproval={hasPendingApproval}
              hasPendingUserInput={hasPendingUserInput}
              size={15}
            />
            <span className={`chat-subagent-row__dot-anchor chat-subagent-row__dot-anchor--${iconStatus}`}>
              <AgentStatusIndicator
                status={isBlocked ? 'waiting' : isRunning ? 'running' : isFailed ? (rawStatus === 'cancelled' || rawStatus === 'killed' ? 'killed' : 'failed') : 'completed'}
                size={9}
              />
            </span>
          </span>

          <span className="chat-subagent-row__line">
            <span className="chat-subagent-row__title">{role}</span>
            {roleChip ? (
              <span className="chat-subagent-row__meta" data-testid="chat-subagent-role-chip">
                {roleChip}
              </span>
            ) : null}
            {modelLabel ? (
              <span
                className="chat-subagent-row__meta"
                title={model && model !== modelLabel ? `${modelLabel} (${model})` : modelLabel}
              >
                {modelLabel}
              </span>
            ) : null}
            {statusBadge}
            {stepCount > 0 ? (
              <span className="chat-subagent-row__meta">
                {stepCount === 1 ? t('stepOne') : t('stepsMany', { count: stepCount })}
              </span>
            ) : null}
          </span>

          {canStop || isInspectable ? (
            <div className="chat-subagent-row__actions">
              {canStop ? (
                <button
                  type="button"
                  className="chat-subagent-row__action-btn"
                  aria-label={t('stopRole', { role })}
                  title={t('stopRole', { role })}
                  disabled={stopping}
                  onClick={handleStop}
                >
                  <Square size={10} strokeWidth={2} fill="currentColor" aria-hidden="true" />
                  <span>{t('stop')}</span>
                </button>
              ) : null}
              {isInspectable ? (
                <button
                  type="button"
                  className="chat-subagent-row__action-btn chat-subagent-row__action-btn--icon"
                  aria-label={t('inspectSubagentAria', { role })}
                  title={t('inspectSubagentAria', { role })}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    handleOpen();
                  }}
                >
                  <ArrowUpRight size={12} strokeWidth={1.85} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ) : null}

          {changedFilesInfo ? (
            <button
              type="button"
              className="chat-subagent-row__diff-chip"
              onClick={handleOpenDiffs}
              aria-label={t('openChangedFilesAria', {
                countLabel:
                  changedFilesInfo.filesCount === 1
                    ? t('fileOne')
                    : t('filesMany', { count: changedFilesInfo.filesCount }),
              })}
              title={changedFilesInfo.focusPaths.join('\n') || t('openDiffsInRightDock')}
            >
              <FileDiff size={11} strokeWidth={1.75} aria-hidden="true" />
              <span className="chat-subagent-card__diff-add">+{changedFilesInfo.addedLines}</span>
              <span className="chat-subagent-card__diff-del">-{changedFilesInfo.removedLines}</span>
            </button>
          ) : null}

          {hasDetails ? (
            <button
              type="button"
              className="chat-subagent-row__disclosure-btn"
              aria-expanded={detailsOpen}
              aria-label={detailsOpen ? t('hide') : t('details')}
              title={detailsOpen ? t('hide') : t('details')}
              onClick={(ev) => {
                ev.stopPropagation();
                setDetailsOpen((v) => !v);
              }}
            >
              <ChevronRight
                size={12}
                strokeWidth={1.75}
                aria-hidden="true"
                className={`chat-subagent-row__chevron${detailsOpen ? ' chat-subagent-row__chevron--open' : ''}`}
              />
            </button>
          ) : null}
        </div>

        {detailsOpen && hasDetails ? (
          <div className="chat-subagent-row__details">
            {detailLine && detailLine !== role ? (
              <p className="chat-subagent-row__details-text">{detailLine}</p>
            ) : null}
            {factsText ? <p className="chat-subagent-row__details-facts">{factsText}</p> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
};

export const SubagentActivityCard = React.memo(
  SubagentActivityCardInner,
  (prev, next) =>
    prev.threadId === next.threadId &&
    prev.workspaceId === next.workspaceId &&
    prev.enter === next.enter &&
    areSubagentItemsEqual(prev.item, next.item) &&
    areSubagentRunCardsEqual(prev.run, next.run),
);
SubagentActivityCard.displayName = 'SubagentActivityCard';

interface SubagentGroupRowProps {
  items: ChatItem[];
  threadId?: string;
  workspaceId?: string | null;
  subagentRuns?: SubagentRun[] | null;
  enterFor?: (id: string) => boolean;
}

function areSubagentGroupRowPropsEqual(
  prev: SubagentGroupRowProps,
  next: SubagentGroupRowProps,
): boolean {
  if (
    prev.threadId !== next.threadId ||
    prev.workspaceId !== next.workspaceId ||
    prev.items.length !== next.items.length
  ) {
    return false;
  }
  for (let i = 0; i < next.items.length; i += 1) {
    if (!areSubagentItemsEqual(prev.items[i]!, next.items[i]!)) return false;
  }
  if (prev.subagentRuns === next.subagentRuns) return true;
  const prevDeduped = dedupeSubagentRuns(prev.subagentRuns);
  const nextDeduped = dedupeSubagentRuns(next.subagentRuns);
  const dedupedItems = dedupeSubagentItems(next.items);
  for (const item of dedupedItems) {
    const prevRun = matchSubagentRun(item, prevDeduped);
    const nextRun = matchSubagentRun(item, nextDeduped);
    if (!areSubagentRunCardsEqual(prevRun, nextRun)) return false;
  }
  return true;
}

export interface SubagentFailureDisclosureProps {
  items: ChatItem[];
  runs?: ReadonlyArray<SubagentRun | null>;
  threadId?: string;
  workspaceId?: string | null;
  enterFor?: (id: string) => boolean;
  enter?: boolean;
}

export const SubagentFailureDisclosure: React.FC<SubagentFailureDisclosureProps> = React.memo(
  ({ items, runs = [], threadId, workspaceId = null, enterFor, enter = false }) => {
    const { t } = useMessages(chatComposerToolsMessages);
    const [expanded, setExpanded] = useState(false);
    if (items.length === 0) return null;

    const first = items[0]!;
    const firstRun = runs[0] ?? null;
    const firstRole = resolveSubagentPrimaryTitle(
      {
        title: firstRun?.title ?? first.subagentMeta?.title,
        role: firstRun?.role || first.subagentMeta?.role || first.title,
        swarmMemberName: firstRun?.swarmMemberName ?? first.subagentMeta?.swarmMemberName,
        typeName: firstRun?.typeName ?? first.subagentMeta?.typeName,
        provider: firstRun?.provider ?? first.subagentMeta?.provider,
        prompt: firstRun?.prompt ?? first.subagentMeta?.prompt,
      },
      t('subagentFallback'),
    );
    const firstStatus = (
      firstRun?.status ||
      first.subagentMeta?.status ||
      first.status ||
      'failed'
    ).toLowerCase();
    const isStopped = firstStatus === 'killed' || firstStatus === 'cancelled';

    const label =
      items.length === 1
        ? t('subagentSingleOutcome', {
            role: firstRole,
            outcome: isStopped ? t('stopped') : t('didNotFinish'),
          })
        : t('subagentsDidNotFinish', { count: items.length });

    const totalSteps = items.reduce((acc, it, idx) => {
      const r = runs[idx];
      const steps = Math.max(r?.stepCount ?? 0, it.subagentMeta?.stepCount ?? 0);
      return acc + steps;
    }, 0);

    return (
      <div
        className={`chat-subagent-failed-disclosure ${expanded ? 'chat-subagent-failed-disclosure--expanded' : ''}`}
        data-testid="subagent-failed-disclosure"
      >
        <button
          type="button"
          className="chat-subagent-failed-disclosure__toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span aria-hidden="true" className="chat-subagent-failed-disclosure__icon">
            <AgentStatusIndicator status={isStopped ? 'killed' : 'failed'} size={10} />
          </span>
          <span className="chat-subagent-failed-disclosure__label">{label}</span>
          {totalSteps > 0 ? (
            <span className="chat-subagent-failed-disclosure__meta">
              {totalSteps === 1 ? t('stepOne') : t('stepsMany', { count: totalSteps })}
            </span>
          ) : null}
          <ChevronRight
            size={12}
            strokeWidth={1.75}
            aria-hidden="true"
            className={`chat-subagent-row__chevron${expanded ? ' chat-subagent-row__chevron--open' : ''}`}
          />
        </button>

        {expanded && (
          <div className="chat-subagent-failed-disclosure__items">
            {items.map((item, idx) => (
              <SubagentActivityCard
                key={item.id}
                item={item}
                threadId={threadId}
                workspaceId={workspaceId}
                run={runs[idx] ?? null}
                enter={enterFor ? enterFor(item.id) : enter}
              />
            ))}
          </div>
        )}
      </div>
    );
  },
);
SubagentFailureDisclosure.displayName = 'SubagentFailureDisclosure';

export const SubagentGroupRow: React.FC<SubagentGroupRowProps> = React.memo(
  ({ items, threadId, workspaceId = null, subagentRuns = null, enterFor }) => {
    const { t } = useMessages(chatComposerToolsMessages);
    const dedupedRuns = dedupeSubagentRuns(subagentRuns);
    const dedupedItems = dedupeSubagentItems(items);
    const allResolvedRuns = dedupedItems.map((it) => matchSubagentRun(it, dedupedRuns));
    const visibleEntries = dedupedItems
      .map((it, idx) => ({ item: it, run: allResolvedRuns[idx] ?? null }))
      .filter(
        ({ item, run }) =>
          !isSuppressedSubagentNoiseItem(item, dedupedItems, run, allResolvedRuns),
      );
    const visibleItems = visibleEntries.map((e) => e.item);
    const resolvedRuns = visibleEntries.map((e) => e.run);
    const runningCount = visibleItems.filter((it, idx) => isItemRunning(it, resolvedRuns[idx])).length;
    const blockedCount = visibleItems.filter((it, idx) => isItemBlocked(it, resolvedRuns[idx])).length;
    const failedCount = visibleItems.filter((it, idx) => isItemFailed(it, resolvedRuns[idx])).length;
    const anyActive = runningCount > 0;
    const anyBlocked = blockedCount > 0;
    const [expanded, setExpanded] = useState(false);

    if (visibleItems.length === 0) {
      return null;
    }

    if (failedCount === visibleItems.length) {
      return (
        <SubagentFailureDisclosure
          items={visibleItems}
          runs={resolvedRuns}
          threadId={threadId}
          workspaceId={workspaceId}
          enterFor={enterFor}
        />
      );
    }

    if (visibleItems.length === 1) {
      const single = visibleItems[0]!;
      return (
        <SubagentActivityCard
          item={single}
          threadId={threadId}
          workspaceId={workspaceId}
          run={resolvedRuns[0]}
          enter={enterFor?.(single.id) ?? false}
        />
      );
    }

    const totalTokens = visibleEntries.reduce(
      (sum, { run }) => sum + (run?.usage?.inputTokens ?? 0) + (run?.usage?.outputTokens ?? 0),
      0,
    );
    const totalSteps = visibleEntries.reduce(
      (sum, { item, run }) => sum + Math.max(run?.stepCount ?? 0, item.subagentMeta?.stepCount ?? 0),
      0,
    );
    const startedCandidates = visibleEntries
      .map(({ item, run }) => run?.startedAtUnixMs || item.createdAtUnixMs || 0)
      .filter((n) => n > 0);
    const groupStartedAt = startedCandidates.length > 0 ? Math.min(...startedCandidates) : 0;
    const completedCandidates = visibleEntries
      .map(({ run }) => run?.completedAtUnixMs ?? run?.updatedAtUnixMs ?? 0)
      .filter((n) => n > 0);
    const groupCompletedAt = !anyActive && !anyBlocked && completedCandidates.length === visibleItems.length
      ? Math.max(...completedCandidates)
      : undefined;
    const tokensLabel = formatCompactTokens(totalTokens);

    const headline = anyActive
      ? runningCount === 1
        ? t('subagentRunningOne')
        : t('subagentsRunningMany', { count: runningCount })
      : t('startedSubagents', { count: visibleItems.length });

    const rollup = computeParentOrchestrationRollup(
      visibleEntries.map(({ item, run }) => {
        const s = (run?.status || item.subagentMeta?.status || item.status || 'running').toLowerCase();
        const pendingApproval =
          s === 'pendingapproval' ||
          s === 'pending_approval' ||
          s === 'waiting_approval' ||
          s === 'waitingapproval';
        const pendingInput =
          !pendingApproval &&
          (s === 'needsinput' ||
            s === 'needs_input' ||
            s === 'waiting_input' ||
            s === 'waitinginput');
        const blocked = isItemBlocked(item, run);
        const running = !blocked && isItemRunning(item, run);
        const failed = isItemFailed(item, run);
        return {
          status: blocked
            ? pendingApproval
              ? 'waiting_approval'
              : 'waiting_input'
            : running
              ? 'running'
              : failed
                ? s === 'cancelled' || s === 'killed'
                  ? 'stopped'
                  : 'failed'
                : 'completed',
          hasPendingApproval: pendingApproval,
          hasPendingUserInput: pendingInput,
        };
      }),
    );

    const groupIconStatus =
      rollup.state === 'waiting'
        ? rollup.waitingApprovalCount > 0
          ? 'waiting_approval'
          : 'waiting_input'
        : rollup.state === 'idle'
          ? 'completed'
          : rollup.state;

    return (
      <div
        className={`chat-subagent-group chat-subagent-group--calm${expanded ? ' chat-subagent-group--expanded' : ''}`}
        data-testid="subagent-disclosure-group"
        data-rollup-state={rollup.state}
      >
        <button
          type="button"
          className="chat-subagent-group__toggle chat-subagent-group__toggle--calm"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span aria-hidden="true" className="chat-subagent-row__icon-slot">
            <SubagentRoleIcon
              scope="subagent"
              typeName="orchestrator"
              role={headline}
              variant="plain"
              status={groupIconStatus}
              hasPendingApproval={rollup.waitingApprovalCount > 0}
              hasPendingUserInput={rollup.waitingApprovalCount === 0 && rollup.waitingInputCount > 0}
              size={15}
            />
            {anyActive || anyBlocked || failedCount > 0 ? (
              <span className={`chat-subagent-row__dot-anchor chat-subagent-row__dot-anchor--${anyBlocked ? 'waiting' : anyActive ? 'running' : 'failed'}`}>
                <AgentStatusIndicator
                  status={anyBlocked ? 'waiting' : anyActive ? 'running' : 'failed'}
                  size={9}
                />
              </span>
            ) : null}
          </span>

          <span className="chat-subagent-group__summary-line">
            <span className="chat-subagent-group__label">{headline}</span>
            {rollup.summaryLabel ? (
              <span
                className="chat-subagent-row__meta"
                data-testid="subagent-group-rollup"
                data-rollup-state={rollup.state}
              >
                {rollup.summaryLabel}
              </span>
            ) : null}
            {failedCount > 0 ? (
              <span className="chat-subagent-row__state chat-subagent-row__state--failed">
                {t('countDidNotFinish', { count: failedCount })}
              </span>
            ) : null}
            {groupStartedAt > 0 && (anyActive || groupCompletedAt) ? (
              <LiveElapsedClock
                className="chat-subagent-row__meta"
                running={anyActive}
                startedAtUnixMs={groupStartedAt}
                completedAtUnixMs={groupCompletedAt}
                format={anyActive ? 'clock' : 'duration'}
                idleLabel=""
              />
            ) : null}
            {totalSteps > 0 ? (
              <span className="chat-subagent-row__meta">
                {totalSteps === 1 ? t('stepOne') : t('stepsMany', { count: totalSteps })}
              </span>
            ) : null}
            {tokensLabel ? <span className="chat-subagent-row__meta">{tokensLabel}</span> : null}
          </span>

          <ChevronRight
            size={12}
            strokeWidth={1.75}
            aria-hidden="true"
            className={`chat-subagent-row__chevron${expanded ? ' chat-subagent-row__chevron--open' : ''}`}
          />
        </button>

        {expanded && (
          <div className="chat-subagent-group__items chat-subagent-group__items--calm">
            {visibleItems.map((item, idx) => (
              <SubagentActivityCard
                key={item.id}
                item={item}
                threadId={threadId}
                workspaceId={workspaceId}
                run={resolvedRuns[idx]}
                enter={enterFor?.(item.id) ?? false}
              />
            ))}
          </div>
        )}
      </div>
    );
  },
  areSubagentGroupRowPropsEqual,
);
SubagentGroupRow.displayName = 'SubagentGroupRow';
