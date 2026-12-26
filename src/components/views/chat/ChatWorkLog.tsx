import React, { useId, useState } from 'react';
import { motion } from 'motion/react';
import { tweens } from '../../../motion/standard/tokens';
import { prefersReducedMotion } from '../../../motion/contract';
import { CheckIcon, ChevronRightIcon, CloseIcon } from './ChatIcons';
import type { ChatItem } from '../../../types';
import { ActivityGlyph } from './activityGlyph';
import {
  activityIconKind,
  activityTraceLabel,
  burstDurationSeconds,
  commandStatusWord,
  formatDurationLabel,
  interruptedTurnLine,
  liveWorkGroupHeadline,
  opensInFilesSidebar,
  outputStatLabel,
  splitTraceLabel,
  summarizeWorkBurst,
  toolExpandedBody,
  traceFilePath,
  traceLineRangeLabel,
  workedForLine,
} from './activityPresentation';
import { UnifiedDiffView } from './UnifiedDiffView';
import { DiffStatBadge } from '../../diffs/DiffStatBadge';
import { isLikelyFolderPath } from './MarkdownMessage';
import { openFileInRightDock } from '../../../lib/filePreviewNav';
import { openDiffsInRightDock } from '../../../lib/diffPreviewNav';
import { useWorkspaceEntries } from '../../../lib/workspaceEntriesCache';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';

interface ParsedToolMeta {
  titleText: string;
  detailText: string | null;
  serverName: string | null;
  toolKind: string;
  addedLines: number | null;
  removedLines: number | null;
  copyTarget: string | null;
}

function textLooksLikeDiff(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trimStart();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('diff --git ') ||
    (trimmed.startsWith('--- ') && trimmed.includes('\n+++ ')) ||
    trimmed.startsWith('@@ -') ||
    trimmed.includes('\n@@ -')
  );
}

function pathBasename(rawPath: string | null | undefined): string | null {
  if (!rawPath) return null;
  const parts = rawPath.trim().replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : null;
}

function parseToolDisplayMeta(item: ChatItem, locale: AppLocale): ParsedToolMeta {
  const isCommand = item.kind === 'command';
  const rawTitle = item.title || item.toolName || '';
  let serverName = item.serverName || null;
  let cleanTitle = rawTitle;

  if (!serverName) {
    const doubleMatch = /^mcp__([^_]+)__(.+)$/i.exec(rawTitle);
    if (doubleMatch) {
      serverName = doubleMatch[1];
      cleanTitle = doubleMatch[2];
    } else {
      const dotMatch = /^([a-z0-9_-]+)\s*·\s*(.+)$/i.exec(rawTitle);
      if (dotMatch && dotMatch[1].toLowerCase() !== 'plan') {
        serverName = dotMatch[1];
        cleanTitle = dotMatch[2];
      }
    }
  }

  let formattedTitle = translate(chatViewCoreMessages, 'toolExecution', undefined, locale);
  if (isCommand) {
    formattedTitle = translate(chatViewCoreMessages, 'runVerb', undefined, locale);
  } else if (cleanTitle) {
    const humanized = cleanTitle.replace(/^(mcp__|tool__|cmd__)/, '').replace(/_/g, ' ').trim();
    formattedTitle = humanized.charAt(0).toUpperCase() + humanized.slice(1);
  }

  const detailText = isCommand ? item.title : item.detail;
  const toolKind =
    item.toolKind ||
    (isCommand
      ? 'commandExecution'
      : serverName
        ? 'mcpToolCall'
        : 'dynamicToolCall');

  let addedLines = typeof item.addedLines === 'number' ? item.addedLines : null;
  let removedLines = typeof item.removedLines === 'number' ? item.removedLines : null;

  if (addedLines === null && removedLines === null && textLooksLikeDiff(item.text)) {
    let add = 0;
    let rem = 0;
    for (const line of item.text.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) add += 1;
      else if (line.startsWith('-') && !line.startsWith('---')) rem += 1;
    }
    if (add > 0 || rem > 0) {
      addedLines = add;
      removedLines = rem;
    }
  }

  const copyTarget = item.command || (isCommand ? item.title : null) || (item.text ? item.text : null);

  return {
    titleText: formattedTitle,
    detailText: detailText || null,
    serverName,
    toolKind,
    addedLines,
    removedLines,
    copyTarget,
  };
}

export const ChatWorkEntry: React.FC<{
  item: ChatItem;
  workspaceId?: string | null;
  workspacePath?: string | null;
  running?: boolean;
  stepIndex?: number;
  /** True when rendered directly in the thread timeline as a standalone action row. */
  standalone?: boolean;
  /** True when this row is new and should animate in. */
  enter?: boolean;
}> = ({
  item,
  workspaceId = null,
  workspacePath = null,
  running,
  standalone = false,
  enter = false,
}) => {
  const { locale, t } = useMessages(chatViewCoreMessages);
  const effectiveWorkspaceId =
    workspaceId || (item as { workspaceId?: string | null }).workspaceId || null;
  const workspaceEntries = useWorkspaceEntries(effectiveWorkspaceId);
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const isCommand = item.kind === 'command';
  const iconKind = activityIconKind(item);
  const isFileEdit = iconKind === 'edit';
  const isTerminalAction = isCommand || iconKind === 'shell';
  const isFailed =
    item.status === 'failed' || (item.exitCode !== null && item.exitCode !== undefined && item.exitCode !== 0);
  const isCompleted = item.status === 'completed';
  const isRunning = Boolean(running || item.streaming || item.status === 'running' || item.status === 'inProgress');
  const traceLabel = activityTraceLabel(item, locale);
  const traceParts = splitTraceLabel(traceLabel);
  const lineRangeLabel = traceLineRangeLabel(item);
  const statLabel = outputStatLabel(item.text, locale);
  const bodyText = toolExpandedBody(item);
  const openPath = traceFilePath(item);
  const delegatedThreadId = item.delegatedThreadId || null;
  const delegatedLabel = delegatedThreadId
    ? item.delegatedMode === 'agents'
      ? t('openAgent')
      : t('openThread')
    : null;
  const hasDiff = textLooksLikeDiff(item.text) || textLooksLikeDiff(bodyText);
  // Keep raw non-diff markdown/html writes opening rendered in Files, but allow real unified diffs to expand inline.
  const sidebarFile = !hasDiff && opensInFilesSidebar(item);
  const hasText = !sidebarFile && bodyText.length > 0;
  const meta = parseToolDisplayMeta(item, locale);
  const hasLineStats =
    isFileEdit && ((meta.addedLines ?? 0) > 0 || (meta.removedLines ?? 0) > 0);
  const commandWord = isTerminalAction ? commandStatusWord(item) : null;
  const failedMark =
    commandWord === 'Failed'
      ? t('cmdFailed')
      : commandWord === 'Declined'
        ? t('cmdDeclined')
        : commandWord === 'Stopped'
          ? t('cmdStopped')
          : isFailed
            ? t('cmdFailed')
            : null;
  const commandLine = (item.command || (isCommand ? item.title : '') || '').trim();
  const terminalOutputText = (() => {
    if (!isTerminalAction || !commandLine) return bodyText;
    const prefix = `$ ${commandLine}`;
    if (bodyText === prefix) return '';
    if (bodyText.startsWith(`${prefix}\n`)) {
      return bodyText.slice(prefix.length + 1).replace(/^\n+/, '');
    }
    return bodyText;
  })();
  const durationLabel =
    typeof item.durationSeconds === 'number' && Number.isFinite(item.durationSeconds) && item.durationSeconds > 0
      ? formatDurationLabel(item.durationSeconds)
      : null;

  const actionKind = isFileEdit ? 'edit' : isTerminalAction ? 'command' : 'work';
  const className = [
    'chat-work-entry',
    standalone ? 'chat-work-entry--standalone' : '',
    isFileEdit ? 'chat-work-entry--edit' : '',
    isTerminalAction ? 'chat-work-entry--command' : '',
    meta.serverName ? 'chat-work-entry--mcp' : '',
    isRunning ? 'chat-work-entry--running' : '',
    isCompleted ? 'chat-work-entry--completed' : '',
    isFailed ? 'chat-work-entry--failed' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const openFileName = pathBasename(openPath) ?? openPath ?? '';
  const showQuickOpenDiff = Boolean(isFileEdit && openPath && !delegatedThreadId);

  return (
    <motion.div
      className={className}
      data-action-kind={actionKind}
      data-standalone={standalone ? 'true' : 'false'}
      initial={enter && !prefersReducedMotion() ? { opacity: 0, y: 4 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={tweens.reveal}
    >
      <div className="chat-work-entry__header">
        <button
          type="button"
          className="chat-work-entry__trigger"
          aria-expanded={hasText ? expanded : undefined}
          aria-controls={hasText ? id : undefined}
          disabled={!hasText && !openPath && !delegatedThreadId}
          title={openPath ? openPath : commandLine || delegatedLabel || undefined}
          onClick={(e) => {
            if (e.button === 0 && delegatedThreadId) {
              e.preventDefault();
              try {
                window.dispatchEvent(
                  new CustomEvent('kite:select-thread', {
                    detail: { threadId: delegatedThreadId, mode: item.delegatedMode || 'chat' },
                  })
                );
              } catch {}
              return;
            }
            if (e.button !== 0 || !openPath) {
              if (!hasText) return;
              setExpanded((v) => !v);
              return;
            }
            const likelyFolder = isLikelyFolderPath(openPath, workspaceEntries);
            const openInSidebar =
              sidebarFile ||
              e.ctrlKey ||
              e.metaKey ||
              (!hasText && Boolean(openPath) && likelyFolder);
            if (openInSidebar) {
              e.preventDefault();
              openFileInRightDock({
                candidate: openPath,
                workspaceId: effectiveWorkspaceId,
                preferRendered: true,
                ...(likelyFolder ? { isDirectory: true } : {}),
              });
              return;
            }
            if (!hasText) {
              if (isFileEdit) {
                openDiffsInRightDock({
                  workspaceId: effectiveWorkspaceId,
                  workspaceName: pathBasename(workspacePath),
                  focusPaths: [openPath],
                  selectedPath: openPath,
                });
              }
              return;
            }
            setExpanded((v) => !v);
          }}
        >
          <span aria-hidden="true" className="chat-work-entry__glyph">
            <ActivityGlyph item={item} size={16} />
          </span>

          <strong
            className={isRunning ? 'live-tool-shine chat-activity-shine' : undefined}
            title={traceLabel}
          >
            {traceParts.verb ? (
              <>
                <span className="chat-work-entry__verb">{traceParts.verb}</span>{' '}
                <span className="chat-work-entry__target">{traceParts.target}</span>
              </>
            ) : (
              traceLabel
            )}
          </strong>
          {lineRangeLabel ? <span className="chat-work-entry__range">{lineRangeLabel}</span> : null}
          {hasLineStats ? (
            <DiffStatBadge
              additions={meta.addedLines ?? 0}
              deletions={meta.removedLines ?? 0}
              compact
            />
          ) : null}
          {!hasLineStats && statLabel ? <span className="chat-work-entry__meta">{statLabel}</span> : null}
          {standalone && isTerminalAction && durationLabel ? (
            <span className="chat-work-entry__meta">{durationLabel}</span>
          ) : null}
          {delegatedLabel ? <span className="chat-work-entry__meta">{delegatedLabel}</span> : null}

          {standalone && isTerminalAction ? (
            isRunning ? (
              <span className="chat-work-entry__exit-badge chat-work-entry__exit-badge--running">
                {t('cmdRunning')}
              </span>
            ) : failedMark ? (
              <span className="chat-work-entry__exit-badge chat-work-entry__exit-badge--failed">
                <CloseIcon aria-hidden="true" size={10} />
                <span>
                  {item.exitCode !== null && item.exitCode !== undefined && item.exitCode !== 0
                    ? t('exitCodeBadge', { code: item.exitCode })
                    : failedMark}
                </span>
              </span>
            ) : isCompleted ? (
              <span className="chat-work-entry__exit-badge chat-work-entry__exit-badge--ok">
                <CheckIcon aria-hidden="true" size={10} />
                <span className="sr-only">{t('cmdRan')}</span>
              </span>
            ) : null
          ) : failedMark ? (
            <span className="chat-work-entry__status chat-work-entry__status--failed">
              <CloseIcon aria-hidden="true" size={12} />
              <span className="sr-only">{failedMark}</span>
            </span>
          ) : null}

          {hasText ? (
            <span
              aria-hidden="true"
              className={`chat-work-entry__chevron ${expanded ? 'chat-work-entry__chevron--open' : ''}`}
            >
              <ChevronRightIcon size={12} />
            </span>
          ) : null}
        </button>

        {showQuickOpenDiff ? (
          <button
            type="button"
            className="chat-work-entry__open-diff"
            data-testid="chat-action-open-diff"
            title={t('openFileDiffTitle', { name: openFileName })}
            onClick={(e) => {
              e.stopPropagation();
              openDiffsInRightDock({
                workspaceId: effectiveWorkspaceId,
                workspaceName: pathBasename(workspacePath),
                focusPaths: [openPath!],
                selectedPath: openPath!,
              });
            }}
          >
            {t('openDiff')}
          </button>
        ) : null}
      </div>

      {hasText && expanded && (
        <div className="chat-collapsible chat-collapsible--open">
          <div className="chat-collapsible__inner">
            <section aria-label={t('operationDetailsAria')} id={id}>
              {hasDiff ? (
                <div className="chat-work-entry__diff">
                  <UnifiedDiffView diff={bodyText} filePath={openPath ?? undefined} />
                </div>
              ) : isTerminalAction ? (
                <div className="chat-work-entry__terminal">
                  {commandLine ? (
                    <div className="chat-work-entry__terminal-cmd">
                      <span aria-hidden="true">$</span> {commandLine}
                    </div>
                  ) : null}
                  {terminalOutputText ? (
                    <pre className="chat-work-entry__terminal-output">{terminalOutputText}</pre>
                  ) : null}
                </div>
              ) : (
                <pre>{bodyText}</pre>
              )}
            </section>
          </div>
        </div>
      )}
    </motion.div>
  );
};

export const ChatWorkGroup: React.FC<{
  items: ChatItem[];
  workspaceId?: string | null;
  running?: boolean;
  enterFor?: (id: string) => boolean;
  interrupted?: boolean;
  durationSeconds?: number | null;
  defaultExpanded?: boolean;
}> = React.memo(({
  items,
  workspaceId = null,
  running,
  enterFor,
  interrupted = false,
  durationSeconds = null,
  defaultExpanded = false,
}) => {
  const { locale, t } = useMessages(chatViewCoreMessages);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const groupId = useId();
  if (items.length === 0) return null;

  const groupLive = items.some(
    (item) =>
      item.streaming ||
      item.status === 'running' ||
      item.status === 'inProgress' ||
      item.status === 'pending',
  );
  const isLive = Boolean(groupLive || running);
  const settled = !isLive;
  const summary = summarizeWorkBurst(items, locale);
  const durationLine = interrupted
    ? interruptedTurnLine(durationSeconds ?? burstDurationSeconds(items), locale)
    : workedForLine(durationSeconds ?? burstDurationSeconds(items), locale);
  const liveHeadline = liveWorkGroupHeadline(items, locale);
  const actionsCountLabel =
    items.length === 1 ? t('actionsOne') : t('actionsMany', { count: items.length });
  const settledHeadline =
    summary || (items.length === 1 ? activityTraceLabel(items[0], locale) : actionsCountLabel);
  const fallbackLabel = isLive ? t('working') : actionsCountLabel;
  const headerLabel = (isLive ? liveHeadline : settledHeadline).trim() || fallbackLabel;
  const visibleItems = expanded ? items : [];

  return (
    <div
      className={`chat-work-group ${expanded ? 'chat-work-group--expanded' : 'chat-work-group--collapsed'} ${
        isLive ? 'chat-work-group--live' : ''
      }`}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={groupId}
        className="chat-work-group__toggle"
        onClick={() => setExpanded((v) => !v)}
      >
        <span
          className={`chat-work-group__label ${isLive ? 'live-tool-shine chat-activity-shine' : ''}`}
          title={headerLabel}
        >
          {headerLabel}
        </span>
        {settled && durationLine && !expanded ? (
          <span className="chat-work-group__duration">{durationLine}</span>
        ) : null}
        <span
          aria-hidden="true"
          className={`chat-work-entry__chevron ${expanded ? 'chat-work-entry__chevron--open' : ''}`}
        >
          <ChevronRightIcon size={12} />
        </span>
      </button>
      {expanded && (
        <div id={groupId} className="chat-work-group__items">
          {visibleItems.map((item, idx) => (
            <ChatWorkEntry
              key={item.id}
              item={item}
              workspaceId={workspaceId}
              running={(running && item.streaming) || item.streaming}
              stepIndex={idx}
              enter={enterFor?.(item.id) ?? false}
            />
          ))}
          {isLive ? (
            <div className="chat-work-group__working" role="status">
              <span className="live-tool-shine chat-activity-shine">{t('working')}</span>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
});
