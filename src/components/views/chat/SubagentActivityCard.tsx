import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight, FileDiff, GitBranch, Square } from 'lucide-react';
import type { ChatItem, SubagentRun } from '../../../types';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../ui/BrandLogo';
import { SubagentRoleIcon } from '../../ui/SubagentRoleIcon';
import { ActivityGlyph } from './activityGlyph';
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

function subscribeInspectionStore(sub: InspectionSubscriber): () => void {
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
  childThreadId: string | null
): boolean {
  return Boolean(
    isInspectable &&
      activeInspection &&
      activeInspection.mode !== 'swarm' &&
      activeInspection.threadId === threadId &&
      ((activeInspection.subagentId && activeInspection.subagentId === subagentId) ||
        (childThreadId && activeInspection.childThreadId === childThreadId))
  );
}

function useIsSubagentInspected(
  isInspectable: boolean,
  threadId: string | undefined,
  subagentId: string,
  childThreadId: string | null
): boolean {
  const [isInspected, setIsInspected] = useState<boolean>(() =>
    computeIsInspected(
      getActiveSubagentInspection(),
      isInspectable,
      threadId,
      subagentId,
      childThreadId
    )
  );
  useEffect(() => {
    setIsInspected(
      computeIsInspected(
        getActiveSubagentInspection(),
        isInspectable,
        threadId,
        subagentId,
        childThreadId
      )
    );
    return subscribeInspectionStore((detail) => {
      const next = computeIsInspected(detail, isInspectable, threadId, subagentId, childThreadId);
      setIsInspected((prev) => (prev === next ? prev : next));
    });
  }, [isInspectable, threadId, subagentId, childThreadId]);
  return isInspected;
}

export function areSubagentRunCardsEqual(
  a?: SubagentRun | null,
  b?: SubagentRun | null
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
    (a.workspaceMode ?? null) === (b.workspaceMode ?? null) &&
    (a.branchName ?? null) === (b.branchName ?? null) &&
    (a.typeName ?? null) === (b.typeName ?? null) &&
    (a.prompt ?? null) === (b.prompt ?? null) &&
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
    ma.model === mb.model &&
    ma.provider === mb.provider &&
    ma.workspaceMode === mb.workspaceMode &&
    ma.typeName === mb.typeName &&
    ma.prompt === mb.prompt
  );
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
  const role = run?.role || meta?.role || item.title || t('subagentFallback');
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

  const startedAt = run?.startedAtUnixMs || item.createdAtUnixMs || 0;
  const meaningfulRunSteps = (run?.items ?? []).filter(
    (it) => it.kind === 'tool' || it.kind === 'command' || it.kind === 'reasoning',
  ).length;
  const stepCount = Math.max(run?.stepCount ?? 0, meta?.stepCount ?? 0, meaningfulRunSteps);
  const promptExcerpt = (run?.prompt || meta?.prompt || '').trim();
  const safeDetail = isRawDispatchCommand(item.detail) ? '' : item.detail || '';
  const safeActivity = isRawDispatchCommand(run?.latestActivity || meta?.latestActivity)
    ? ''
    : humanizeActivityText(run?.latestActivity || meta?.latestActivity, locale);
  const secondaryRaw = isFailed
    ? safeActivity ||
      extractFailureSummary(item.text) ||
      safeDetail ||
      promptExcerpt ||
      ''
    : safeActivity || safeDetail || promptExcerpt || '';
  const secondaryLine = plainPreviewLine(humanizeActivityText(secondaryRaw, locale));

  const peekSteps = useMemo(() => {
    if (!isRunning) return [];
    if (run?.recentSteps && run.recentSteps.length > 0) {
      return run.recentSteps
        .slice(-3)
        .map((step) => {
          const title = plainPreviewLine(humanizeActivityText(step.title || t('stepFallback'), locale));
          const rawTarget = isRawDispatchCommand(step.target) ? '' : step.target || '';
          const target = plainPreviewLine(humanizeActivityText(rawTarget, locale));
          return {
            id: step.id,
            title,
            target: target && target !== title && !title.includes(target) ? target : '',
            activityItem: {
              kind: step.kind,
              title: step.title,
              detail: step.target ?? null,
              toolKind: step.toolKind ?? null,
              status: step.status ?? null,
              streaming: step.streaming,
            },
          };
        })
        .filter((s) => s.title.length > 0 || s.target.length > 0);
    }
    const itemSteps = (run?.items ?? []).filter(
      (it) => it.kind === 'tool' || it.kind === 'command' || it.kind === 'reasoning',
    );
    return itemSteps
      .slice(-3)
      .map((it) => {
        const title =
          it.kind === 'reasoning'
            ? plainPreviewLine(it.text) || t('thinking')
            : plainPreviewLine(humanizeActivityText(it.title || it.toolName || it.command || t('stepFallback'), locale));
        const rawTarget =
          it.filePath || it.command || (isRawDispatchCommand(it.detail) ? '' : it.detail) || '';
        const target = plainPreviewLine(humanizeActivityText(rawTarget, locale));
        return {
          id: it.id,
          title,
          target: target && target !== title && !title.includes(target) ? target : '',
          activityItem: it,
        };
      })
      .filter((s) => s.title.length > 0 || s.target.length > 0);
  }, [isRunning, run?.recentSteps, run?.items, locale, t]);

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

  const statusClass = isBlocked
    ? 'chat-subagent-card--waiting'
    : isRunning
      ? 'chat-subagent-card--running'
      : isFailed
        ? 'chat-subagent-card--failed'
        : 'chat-subagent-card--completed';

  const handleOpen = () => {
    if (!isInspectable || !threadId) return;
    openSubagentInRightDock({
      threadId,
      subagentId,
      childThreadId,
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

  const hasMiniStream = isRunning && peekSteps.length > 0;
  const hasBody = hasMiniStream || Boolean(secondaryLine && secondaryLine !== role);

  const content = (
    <>
      <div className="chat-subagent-card__header">
        <span aria-hidden="true" className="chat-subagent-card__icon">
          <SubagentRoleIcon
            typeName={run?.typeName ?? meta?.typeName}
            role={role}
            variant="badge"
            status={
              isBlocked
                ? 'waiting'
                : isRunning
                  ? 'running'
                  : isFailed
                    ? 'failed'
                    : 'completed'
            }
            size={20}
          />
        </span>
        <span className="chat-subagent-card__title" title={role}>
          {role}
        </span>
        {modelLabel ? (
          <span
            className="chat-subagent-card__pill chat-subagent-card__pill--model"
            title={model && model !== modelLabel ? `${modelLabel} (${model})` : modelLabel}
          >
            {provider ? <BrandLogo engine={provider} size={11} /> : null}
            <span className="chat-subagent-card__pill-text">{modelLabel}</span>
          </span>
        ) : null}
        {workspaceLabel ? (
          <span
            className={`chat-subagent-card__pill chat-subagent-card__pill--ws-${workspaceMode || 'branch'}`}
            title={workspaceLabel}
          >
            <GitBranch size={10} strokeWidth={1.75} aria-hidden="true" />
            <span className="chat-subagent-card__pill-text">{workspaceLabel}</span>
          </span>
        ) : null}
        <span className="chat-subagent-card__spacer" />
        <span className="chat-subagent-card__telemetry">
          {isBlocked ? (
            <span className="chat-subagent-card__state chat-subagent-card__state--waiting">
              <AgentStatusIndicator status="waiting" size={12} />
              <span>{t('waiting')}</span>
            </span>
          ) : isRunning ? (
            <>
              <AgentStatusIndicator status="running" size={13} />
              <LiveElapsedClock
                className="chat-subagent-card__clock"
                running={true}
                startedAtUnixMs={startedAt}
                format="clock"
                idleLabel=""
              />
            </>
          ) : isFailed ? (
            <span className="chat-subagent-card__state chat-subagent-card__state--failed">
              <AgentStatusIndicator
                status={rawStatus === 'cancelled' || rawStatus === 'killed' ? 'killed' : 'failed'}
                size={12}
              />
              <span>{rawStatus === 'cancelled' || rawStatus === 'killed' ? t('stopped') : t('failed')}</span>
            </span>
          ) : (
            <span className="chat-subagent-card__state chat-subagent-card__state--done">
              <LiveElapsedClock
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
            </span>
          )}
          {stepCount > 0 ? (
            <span className="chat-subagent-card__steps">
              {stepCount === 1 ? t('stepOne') : t('stepsMany', { count: stepCount })}
            </span>
          ) : null}
          {isInspectable ? (
            <span className="chat-subagent-card__chevron" aria-hidden="true">
              <ChevronRight size={12} strokeWidth={1.75} aria-hidden="true" />
            </span>
          ) : null}
        </span>
      </div>

      {hasBody ? (
        <div className="chat-subagent-card__body">
          {hasMiniStream ? (
            <div className="chat-subagent-card__mini-stream">
              {peekSteps.map((step, index) => {
                const isLatest = index === peekSteps.length - 1;
                return (
                  <div
                    key={step.id}
                    className={`chat-subagent-card__mini-step ${isLatest ? 'chat-subagent-card__mini-step--latest' : ''}`}
                  >
                    <span className="chat-subagent-card__mini-glyph" aria-hidden="true">
                      <ActivityGlyph item={step.activityItem} size={12} />
                    </span>
                    <span className={`chat-subagent-card__mini-text ${isLatest ? 'live-tool-shine' : ''}`}>
                      <span className="chat-subagent-card__mini-title">{step.title}</span>
                      {step.target ? (
                        <span className="chat-subagent-card__mini-target">{step.target}</span>
                      ) : null}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : secondaryLine && secondaryLine !== role ? (
            <p className={`chat-subagent-card__preview ${isRunning ? 'live-tool-shine' : ''}`}>
              {secondaryLine}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );

  const cardClass = [
    'chat-subagent-card',
    statusClass,
    isInspected ? 'chat-subagent-card--active' : '',
    !isInspectable ? 'chat-subagent-card--static' : '',
    changedFilesInfo ? 'chat-subagent-card--has-diffs' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const shellClass = [
    'chat-subagent-card-shell',
    changedFilesInfo ? 'chat-subagent-card-shell--has-diffs' : '',
    canStop ? 'chat-subagent-card-shell--stoppable' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const shouldAnimateEnter = enter && !prefersReducedMotion();

  return (
    <div
      className={
        shouldAnimateEnter
          ? 'chat-subagent-card-wrap chat-subagent-card-wrap--enter'
          : 'chat-subagent-card-wrap'
      }
    >
      <div className={shellClass}>
        {isInspectable ? (
          <button
            type="button"
            className={cardClass}
            data-subagent-id={subagentId}
            onClick={handleOpen}
            aria-label={t('inspectSubagentAria', { role })}
          >
            {content}
          </button>
        ) : (
          <div className={cardClass} data-subagent-id={subagentId}>
            {content}
          </div>
        )}

        {changedFilesInfo || canStop ? (
          <div className="chat-subagent-card__quick-actions">
            {changedFilesInfo ? (
              <button
                type="button"
                className="chat-subagent-card__diff-btn"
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
                {changedFilesInfo.addedLines > 0 || changedFilesInfo.removedLines > 0 ? (
                  <span className="chat-subagent-card__diff-stats">
                    <span className="chat-subagent-card__diff-add">+{changedFilesInfo.addedLines}</span>
                    <span className="chat-subagent-card__diff-del">-{changedFilesInfo.removedLines}</span>
                  </span>
                ) : null}
                <span className="chat-subagent-card__diff-files">
                  {changedFilesInfo.filesCount === 1
                    ? t('fileOne')
                    : t('filesMany', { count: changedFilesInfo.filesCount })}
                </span>
              </button>
            ) : null}
            {canStop ? (
              <button
                type="button"
                className="chat-subagent-card__stop-btn"
                aria-label={t('stopRole', { role })}
                title={t('stopRole', { role })}
                disabled={stopping}
                onClick={handleStop}
              >
                <Square size={10} strokeWidth={2} fill="currentColor" aria-hidden="true" />
                <span className="chat-subagent-card__stop-label">{t('stop')}</span>
              </button>
            ) : null}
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
    areSubagentRunCardsEqual(prev.run, next.run)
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
  next: SubagentGroupRowProps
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

/**
 * Option 1 discreet non-red disclosure for genuine subagent failures in the main
 * timeline. Starts collapsed with muted neutral chrome and expands on click to reveal
 * calm neutral cards with click-to-inspect diagnostics when backed.
 */
export const SubagentFailureDisclosure: React.FC<SubagentFailureDisclosureProps> = React.memo(
  ({ items, runs = [], threadId, workspaceId = null, enterFor, enter = false }) => {
    const { t } = useMessages(chatComposerToolsMessages);
    const [expanded, setExpanded] = useState(false);
    if (items.length === 0) return null;

    const first = items[0]!;
    const firstRun = runs[0] ?? null;
    const firstRole = firstRun?.role || first.subagentMeta?.role || first.title || t('subagentFallback');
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
            <AgentStatusIndicator status={isStopped ? 'killed' : 'failed'} size={12} />
          </span>
          <span className="chat-subagent-failed-disclosure__label">{label}</span>
          <span className="chat-subagent-card__spacer" />
          {totalSteps > 0 ? (
            <span className="chat-subagent-failed-disclosure__meta">
              {totalSteps === 1 ? t('stepOne') : t('stepsMany', { count: totalSteps })}
            </span>
          ) : null}
          <span className="chat-subagent-failed-disclosure__meta">
            {expanded ? t('hide') : t('details')}
          </span>
          <span
            aria-hidden="true"
            className={`chat-work-entry__chevron ${expanded ? 'chat-work-entry__chevron--open' : ''}`}
          >
            <ChevronRight size={12} strokeWidth={1.75} aria-hidden="true" />
          </span>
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
  const anyActiveOrBlocked = runningCount > 0 || blockedCount > 0;
  const anyRunning = runningCount > 0;
  const [expanded, setExpanded] = useState(anyActiveOrBlocked);

  useEffect(() => {
    if (anyActiveOrBlocked) {
      setExpanded(true);
    }
  }, [anyActiveOrBlocked]);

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

  const title = anyRunning
    ? runningCount === 1
      ? t('subagentRunningOne')
      : t('subagentsRunningMany', { count: runningCount })
    : t('startedSubagents', { count: visibleItems.length });

  const segmentStates = visibleItems.map((item, idx) => {
    const r = resolvedRuns[idx];
    if (isItemBlocked(item, r)) return 'waiting';
    if (isItemRunning(item, r)) return 'running';
    if (isItemFailed(item, r)) return 'failed';
    return 'completed';
  });

  return (
    <div
      className={`chat-subagent-group ${expanded ? 'chat-subagent-group--expanded' : ''}`}
      data-testid="subagent-disclosure-group"
    >
      <button
        type="button"
        className="chat-subagent-group__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span aria-hidden="true" className="chat-subagent-card__icon">
          <SubagentRoleIcon
            typeName="orchestrator"
            role={title}
            variant="badge"
            status={
              anyRunning
                ? 'running'
                : blockedCount > 0
                  ? 'waiting'
                  : failedCount > 0
                    ? 'failed'
                    : 'completed'
            }
            size={20}
          />
        </span>
        <span className={`chat-subagent-group__label ${anyRunning ? 'live-tool-shine' : ''}`}>
          {title}
        </span>
        {!expanded ? (
          <span aria-hidden="true" className="chat-subagent-group__role-strip">
            {visibleItems.slice(0, 6).map((item, idx) => {
              const r = resolvedRuns[idx];
              const itemRole = r?.role || item.subagentMeta?.role || item.title || t('subagentFallback');
              return (
                <SubagentRoleIcon
                  key={item.id}
                  typeName={r?.typeName ?? item.subagentMeta?.typeName}
                  role={itemRole}
                  status={segmentStates[idx]}
                  variant="badge"
                  size={17}
                  className="chat-subagent-group__role-badge"
                />
              );
            })}
          </span>
        ) : null}
        {failedCount > 0 ? (
          <span className="chat-subagent-card__state chat-subagent-card__state--failed">
            {t('countDidNotFinish', { count: failedCount })}
          </span>
        ) : null}
        <span className="chat-subagent-card__spacer" />
        <span className="chat-subagent-card__steps">{t('countTotal', { count: visibleItems.length })}</span>
        {anyRunning ? (
          <AgentStatusIndicator status="running" size={13} />
        ) : blockedCount > 0 ? (
          <AgentStatusIndicator status="waiting" size={13} />
        ) : null}
        <span
          aria-hidden="true"
          className={`chat-work-entry__chevron ${expanded ? 'chat-work-entry__chevron--open' : ''}`}
        >
          <ChevronRight size={12} strokeWidth={1.75} aria-hidden="true" />
        </span>
      </button>

      <div className="chat-subagent-fleet-bar" aria-hidden="true">
        {visibleItems.map((item, idx) => (
          <span
            key={item.id}
            className={`chat-subagent-fleet-bar__segment chat-subagent-fleet-bar__segment--${segmentStates[idx]}`}
          />
        ))}
      </div>

      {expanded && (
        <div
          className={`chat-subagent-group__items ${visibleItems.length >= 2 ? 'chat-subagent-group__items--grid' : ''}`}
        >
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
}, areSubagentGroupRowPropsEqual);
