import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Clock, Pin, ShieldCheck, Sparkles, Waypoints } from 'lucide-react';
import { useReduceMotion } from '../../../motion/standard/context';
import { pinThreadItem } from '../../../lib/ipc/learningGovernance';
import { prefersReducedMotion } from '../../../motion/contract';
import {
  FileCodeIcon,
  FolderIcon,
  CheckIcon,
  CopyIcon,
  MicIcon,
  PencilIcon,
} from './ChatIcons';
import type { ChatItem, SubagentRun, SwarmState } from '../../../types';
import {
  areSubagentRunCardsEqual,
  dedupeSubagentRuns,
  SubagentActivityCard,
  SubagentFailureDisclosure,
} from './SubagentActivityCard';
import {
  isHookBlockedInvokeNoise,
  isItemFailed,
  matchSubagentRun,
} from './subagentRunHelpers';
import { SwarmActivityCard } from './SwarmActivityCard';
import { ActivityGlyph } from './activityGlyph';
import { AttachmentPreviewThumb } from './attachmentPreview';
import { formatBytes, type AutonomousActionLedgerEntry } from './types';
import { MarkdownMessage, renderInteractiveUserText } from './MarkdownMessage';
import { openFileInRightDock } from '../../../lib/filePreviewNav';
import { useWorkspaceEntries } from '../../../lib/workspaceEntriesCache';
import { QuotaHandoffBanner } from '../../chat/QuotaHandoffBanner';
import {
  citationTextFromNodes,
  draftHasCitation,
  expandCitations,
  splitDraft,
  writeCitationClipboard,
} from './citationChip';
import {
  expandBrowserContext,
  extractBrowserContextBlocks,
  reencodeBrowserContextBlocks,
} from './browserContextChip';
import { BrowserContextPills } from './composer/BrowserContextPills';
import {
  extractShowCanvasPayload,
  groupTranscriptRows,
  isFailedShowCanvasToolItem,
  isHeartbeatOkText,
  isHiddenNoteItem,
  isInternalDispatchItem,
  isStrictShowCanvasInvocation,
  isTimelineActionItem,
  liveActivityRowIndex,
  liveThoughtLine,
  reasoningPreviewRemainder,
  resolveSyntheticBackgroundPromptMeta,
  resolveWorkItemAnswerMeta,
  sanitizeAssistantProtocolText,
  userMessageFolds,
  visibleAssistantText,
  type TranscriptRow,
} from './chatItemHelpers';
import { ChatWorkEntry, ChatWorkGroup } from './ChatWorkLog';
import {
  isTaskListItem,
  projectThreadTaskLists,
  type TaskListTimelineEntry,
} from './taskList/taskListModel';
import { TaskListTimelineRow } from './taskList/TaskListTimelineRow';
import { CompactionDividerRow, type CompactionDividerRowProps } from './CompactionDividerRow';
import { ChatErrorCard } from './ChatErrorCard';
import { AssistantCitationChip } from './ChatCitationChip';
import { useSmoothStreamingText } from './useSmoothStreamingText';
import { McpAppFrame } from '../plugins/McpAppFrame';
import { InlineSurfaceEntry } from '../../surfaces/InlineSurfaceEntry';
import type { ShowViewSpec } from '../../../lib/show/types';
import type { TranscriptSurfaceHome } from '../../../lib/surfaces/surfaceStore';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';

export {
  groupTranscriptRows,
  liveActivityRowIndex,
  liveThoughtLine,
  reasoningPreviewRemainder,
  sanitizeAssistantProtocolText,
  userMessageFolds,
  type TranscriptRow,
  ChatWorkEntry,
  ChatWorkGroup,
  AssistantCitationChip,
};

export interface ChatItemMcpAppMeta {
  serverName: string;
  resourceUri: string;
  toolName?: string;
  input?: Record<string, unknown>;
  result?: Record<string, unknown>;
  title?: string;
}

export type ChatItemWithMcpApp = ChatItem & {
  mcpApp?: ChatItemMcpAppMeta | null;
  _meta?: Record<string, unknown> | null;
  meta?: Record<string, unknown> | null;
  pinned?: boolean;
  autonomousAction?: AutonomousActionLedgerEntry | null;
};

import {
  AutonomousActionEntryCard,
  type AutonomousActionEntryCardProps,
} from './AutonomousActionEntryCard';

export { AutonomousActionEntryCard, type AutonomousActionEntryCardProps };

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function firstNonEmptyString(...candidates: unknown[]): string | null {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function extractServerFromToolName(raw: string | null | undefined): string | null {
  const clean = (raw ?? '').trim();
  if (!clean) return null;
  const doubleMatch = /^mcp__(.+?)__(.+)$/i.exec(clean);
  if (doubleMatch && doubleMatch[1].trim()) {
    return doubleMatch[1].trim();
  }
  const dotMatch = /^([a-z0-9_-]+)\s*·\s*(.+)$/i.exec(clean);
  if (dotMatch && dotMatch[1].toLowerCase() !== 'plan') {
    return dotMatch[1].trim();
  }
  return null;
}

function tryParseJsonRecord(raw: string | null | undefined): Record<string, unknown> | undefined {
  const trimmed = (raw ?? '').trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return asRecord(parsed) ?? undefined;
  } catch {
    return undefined;
  }
}

function resolveInlineMcpApp(item: ChatItemWithMcpApp): ChatItemMcpAppMeta | null {
  if (item.kind !== 'tool' && item.kind !== 'command') return null;

  const explicit = item.mcpApp;
  if (explicit && typeof explicit === 'object') {
    const resourceUri = typeof explicit.resourceUri === 'string' ? explicit.resourceUri.trim() : '';
    const serverName =
      firstNonEmptyString(
        explicit.serverName,
        item.serverName,
        extractServerFromToolName(item.toolName || item.title),
      ) ?? '';
    if (resourceUri.toLowerCase().startsWith('ui://') && serverName.length > 0) {
      return {
        serverName,
        resourceUri,
        toolName: explicit.toolName ?? item.toolName ?? undefined,
        input: explicit.input,
        result: explicit.result,
        title: explicit.title,
      };
    }
  }

  const metaObj = asRecord(item._meta) ?? asRecord(item.meta);
  if (!metaObj) return null;
  const uiObj = asRecord(metaObj.ui);
  const rawUri = firstNonEmptyString(
    uiObj?.resourceUri,
    uiObj?.resource_uri,
    metaObj['ui/resourceUri'],
  );
  if (!rawUri || !rawUri.toLowerCase().startsWith('ui://')) return null;

  const serverName =
    firstNonEmptyString(item.serverName, extractServerFromToolName(item.toolName || item.title)) ??
    '';
  if (!serverName) return null;

  const derivedResult =
    !item.streaming && item.text.trim().length > 0
      ? {
          content: [{ type: 'text', text: item.text }],
          isError: item.status === 'failed',
        }
      : undefined;

  return {
    serverName,
    resourceUri: rawUri,
    toolName: item.toolName ?? undefined,
    input: tryParseJsonRecord(item.detail),
    result: derivedResult,
    title: firstNonEmptyString(uiObj?.title) ?? undefined,
  };
}

function restoreErrorText(error: unknown, locale: AppLocale): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error instanceof Error && error.message.trim()) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return translate(chatViewCoreMessages, 'fileRestoreDidNotRun', undefined, locale);
}

function restoreCommandMissing(text: string): boolean {
  return /not found|unavailable/i.test(text);
}

export interface ParsedSwarmUserCommand {
  command: '/kite-swarm' | '/swarm';
  goal: string;
}

/**
 * Extracts clean `/swarm` or `/kite-swarm` command & goal text for user bubbles,
 * including legacy already-persisted `[Kite Cross-Provider Swarm Mode]` messages.
 */
export function parseSwarmUserCommand(text: string): ParsedSwarmUserCommand | null {
  const normalized = (text ?? '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return null;

  if (normalized.startsWith('[Kite Cross-Provider Swarm Mode]')) {
    const goalMatch = /(?:^|\n)(?:User request|User goal):\s*([\s\S]*)$/i.exec(normalized);
    return {
      command: '/kite-swarm',
      goal: goalMatch ? goalMatch[1].trim() : '',
    };
  }

  const cmdMatch = /^(\/kite-swarm|\/swarm)(?:\s+([\s\S]*))?$/i.exec(normalized);
  if (!cmdMatch) return null;
  const rawCmd = cmdMatch[1].toLowerCase();
  const command: '/kite-swarm' | '/swarm' =
    rawCmd === '/kite-swarm' ? '/kite-swarm' : '/swarm';
  const goal = (cmdMatch[2] ?? '').trim();
  if (!goal) return null;
  return { command, goal };
}

export interface ChatItemRowProps {
  item: ChatItemWithMcpApp;
  threadId?: string;
  workspaceId?: string | null;
  workspacePath?: string | null;
  subagentRuns?: SubagentRun[] | null;
  matchedSubagentRun?: SubagentRun | null;
  swarmState?: SwarmState | null;
  taskListEntry?: TaskListTimelineEntry | null;
  surfaceHomeMeta?: TranscriptSurfaceHome | null;
  liveShowViews?: readonly ShowViewSpec[];
  onShowViewUpdated?: (view: ShowViewSpec) => void;
  /** True when this row is new and should animate in. */
  enter?: boolean;
  onEditUserMessage?: (text: string) => void;
  onRewindTranscript?: (messageId: string) => void | Promise<void>;
  onRestoreFiles?: (messageId: string) => void | Promise<void>;
  onUndoAutonomousAction?: (entryId: string, checkpointRef?: string | null) => void | Promise<void>;
  fileRestoreEnabled?: boolean;
  /** False when the restore command cannot be invoked. Defaults to available. */
  restoreCommandAvailable?: boolean;
}

const ChatItemRowInner: React.FC<ChatItemRowProps> = ({
  item,
  threadId,
  workspaceId = null,
  workspacePath = null,
  subagentRuns = null,
  matchedSubagentRun,
  swarmState = null,
  taskListEntry = null,
  surfaceHomeMeta = null,
  liveShowViews,
  onShowViewUpdated,
  enter = false,
  onEditUserMessage,
  onRewindTranscript,
  onRestoreFiles,
  onUndoAutonomousAction,
  fileRestoreEnabled = false,
  restoreCommandAvailable = true,
}) => {
  const { locale, t } = useMessages(chatViewCoreMessages);
  const effectiveWorkspaceId =
    workspaceId || (item as { workspaceId?: string | null }).workspaceId || null;
  const workspaceEntries = useWorkspaceEntries(
    item.kind === 'user' ? effectiveWorkspaceId : null,
  );
  const parsedSwarmCommand =
    item.kind === 'user' ? parseSwarmUserCommand(item.text) : null;
  const displayedUserText = parsedSwarmCommand
    ? parsedSwarmCommand.goal
    : item.text;
  const parsedBrowserContext =
    item.kind === 'user'
      ? extractBrowserContextBlocks(displayedUserText)
      : { items: [], prose: displayedUserText };
  const visibleUserProse =
    parsedBrowserContext.items.length > 0 ? parsedBrowserContext.prose : displayedUserText;
  const [folded, setFolded] = useState(
    () => item.kind === 'user' && userMessageFolds(visibleUserProse),
  );
  const [routinePromptExpanded, setRoutinePromptExpanded] = useState(false);
  const [expandedReasoning, setExpandedReasoning] = useState(false);
  const [copiedUser, setCopiedUser] = useState(false);
  const [rewindOpen, setRewindOpen] = useState(false);
  const [rewindPlacement, setRewindPlacement] = useState<'bottom' | 'top'>('bottom');
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreUnavailable, setRestoreUnavailable] = useState(false);
  const [copiedAssistant, setCopiedAssistant] = useState(false);
  const [citation, setCitation] = useState<string | null>(null);
  const [pinnedOverride, setPinnedOverride] = useState<boolean | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const assistantRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setPinnedOverride(null);
    setPinError(null);
    setRoutinePromptExpanded(false);
  }, [item.id, item.pinned]);

  const isPinned = pinnedOverride ?? Boolean(item.pinned);

  const handleTogglePin = async () => {
    if (!threadId || !item.id || pinBusy) return;
    const targetPinned = !isPinned;
    setPinBusy(true);
    setPinError(null);
    try {
      const res = await pinThreadItem(threadId, item.id, targetPinned);
      const nextPinned = typeof res?.pinned === 'boolean' ? res.pinned : targetPinned;
      setPinnedOverride(nextPinned);
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message
          : typeof err === 'string' && err.trim()
            ? err
            : t('pinStatusUpdateError');
      console.warn('[ChatItemRow] pinThreadItem failed:', err);
      setPinError(msg);
    } finally {
      setPinBusy(false);
    }
  };

  useEffect(() => {
    if (!rewindOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (actionsRef.current && event.target instanceof Node && !actionsRef.current.contains(event.target)) {
        setRewindOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setRewindOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [rewindOpen]);
  const reduceMotion = useReduceMotion() || prefersReducedMotion();
  const cleanAssistantText = item.kind === 'assistant' ? visibleAssistantText(item.text) : '';
  const displayedAssistantText = useSmoothStreamingText(
    cleanAssistantText,
    item.kind === 'assistant' && Boolean(item.streaming) && !reduceMotion,
    { animateInitial: Boolean(enter) },
  );

  const pinActionButton =
    threadId && item.id ? (
      <button
        type="button"
        className="chat-turn__action-btn chat-turn__action-btn--icon"
        aria-pressed={isPinned}
        aria-label={isPinned ? t('unpinMessageAria') : t('pinMessageAria')}
        title={isPinned ? t('pinnedMessageTitle') : t('pinMessageTitle')}
        disabled={pinBusy}
        onClick={() => void handleTogglePin()}
      >
        <Pin size={13} strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">{isPinned ? t('pinnedMessage') : t('pinMessage')}</span>
      </button>
    ) : null;

  const pinStatusFooter = (
    <>
      {isPinned ? (
        <span data-testid="chat-item-pinned-badge" className="chat-turn__pinned-badge">
          <Pin size={10} aria-hidden="true" />
          <span>{t('pinnedToContextBadge')}</span>
        </span>
      ) : null}
      {pinError ? (
        <p role="alert" className="chat-turn__pin-error">
          {pinError}
        </p>
      ) : null}
    </>
  );

  // User row: no "You" or timestamp header
  if (item.kind === 'user') {
    if (isInternalDispatchItem(item)) return null;
    const workItemAnswer = resolveWorkItemAnswerMeta(item);
    if (workItemAnswer) {
      return (
        <article
          className={`chat-turn chat-turn--work-item-answer${enter && !reduceMotion ? ' chat-row-enter' : ''}`}
          data-testid="chat-work-item-answer-chip"
          data-message-id={item.id}
          data-work-item-id={workItemAnswer.itemId || undefined}
        >
          <div className="chat-work-item-answer-chip">
            <span className="chat-work-item-answer-chip__icon" aria-hidden="true">
              <CheckIcon size={12} />
            </span>
            <span className="chat-work-item-answer-chip__eyebrow">
              {t('workItemDecisionRecorded')}
            </span>
            {workItemAnswer.title && (
              <span className="chat-work-item-answer-chip__title">
                {workItemAnswer.title}
              </span>
            )}
            {workItemAnswer.decisionLabel && (
              <span className="chat-work-item-answer-chip__decision">
                {workItemAnswer.decisionLabel}
              </span>
            )}
          </div>
        </article>
      );
    }
    const syntheticPrompt = resolveSyntheticBackgroundPromptMeta(item);
    if (syntheticPrompt) {
      const badgeLabel =
        syntheticPrompt.kind === 'learning-review'
          ? t('routinePromptLearningReviewLabel')
          : syntheticPrompt.kind === 'routine-safe-background'
            ? t('routinePromptSafeBackgroundLabel')
            : syntheticPrompt.kind === 'routine-look-around'
              ? t('routinePromptLookAroundLabel')
              : t('routinePromptStandardLabel');
      const summaryText =
        syntheticPrompt.summary ||
        (syntheticPrompt.kind === 'learning-review'
          ? t('routinePromptLearningReviewSummary')
          : badgeLabel);
      const PromptIcon =
        syntheticPrompt.kind === 'learning-review'
          ? Sparkles
          : syntheticPrompt.kind === 'routine-safe-background'
            ? ShieldCheck
            : Clock;
      return (
        <article
          className={`chat-turn chat-turn--routine-prompt${enter && !reduceMotion ? ' chat-row-enter' : ''}`}
          data-testid="chat-routine-prompt-chip"
          data-routine-prompt-kind={syntheticPrompt.kind}
          data-message-id={item.id}
          data-turn-user-id={item.id}
        >
          <div className="chat-routine-prompt-chip">
            <div className="chat-routine-prompt-chip__header">
              <span className="chat-routine-prompt-chip__icon" aria-hidden="true">
                <PromptIcon size={12} />
              </span>
              <span className="chat-routine-prompt-chip__eyebrow">{badgeLabel}</span>
              <span className="chat-routine-prompt-chip__summary" title={summaryText}>
                {summaryText}
              </span>
              <button
                type="button"
                className="chat-routine-prompt-chip__toggle"
                data-testid="chat-routine-prompt-toggle"
                aria-expanded={routinePromptExpanded}
                onClick={() => setRoutinePromptExpanded((open) => !open)}
              >
                <span>
                  {routinePromptExpanded
                    ? t('routinePromptHideDetails')
                    : t('routinePromptShowDetails')}
                </span>
                <ChevronDown
                  size={12}
                  aria-hidden="true"
                  className={`chat-routine-prompt-chip__chevron${
                    routinePromptExpanded ? ' chat-routine-prompt-chip__chevron--open' : ''
                  }`}
                />
              </button>
            </div>
            {routinePromptExpanded ? (
              <div
                className="chat-routine-prompt-chip__details"
                data-testid="chat-routine-prompt-details"
              >
                <div className="chat-routine-prompt-chip__details-bar">
                  {syntheticPrompt.detailTag ? (
                    <span className="chat-routine-prompt-chip__tag">
                      {syntheticPrompt.detailTag}
                    </span>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    className="chat-routine-prompt-chip__copy"
                    data-testid="chat-routine-prompt-copy"
                    aria-label={t('routinePromptCopyAria')}
                    title={copiedUser ? t('copiedExclaim') : t('copyMessage')}
                    onClick={() => {
                      navigator.clipboard?.writeText(syntheticPrompt.fullPrompt);
                      setCopiedUser(true);
                      setTimeout(() => setCopiedUser(false), 1500);
                    }}
                  >
                    {copiedUser ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
                    <span>{copiedUser ? t('copied') : t('copy')}</span>
                  </button>
                </div>
                <pre className="chat-routine-prompt-chip__raw">{syntheticPrompt.fullPrompt}</pre>
              </div>
            ) : null}
          </div>
        </article>
      );
    }
    const isLong = userMessageFolds(visibleUserProse);
    const cleanUserTextForActions = parsedSwarmCommand
      ? `${parsedSwarmCommand.command} ${reencodeBrowserContextBlocks(parsedSwarmCommand.goal)}`.trim()
      : reencodeBrowserContextBlocks(item.text);
    const cleanUserCopyText = parsedSwarmCommand
      ? `${parsedSwarmCommand.command} ${expandBrowserContext(expandCitations(parsedSwarmCommand.goal))}`.trim()
      : expandBrowserContext(expandCitations(item.text));
    return (
      <article
        className={`chat-turn chat-turn--user chat-user-row chat-user-row--bubble ${folded ? 'chat-user-row--folded' : ''}`}
        data-message-id={item.id}
        data-turn-user-id={item.id}
      >
        <div
          ref={actionsRef}
          className="chat-turn__actions"
          data-open={rewindOpen ? 'true' : undefined}
        >
          <button
            type="button"
            className={`chat-turn__action-btn chat-turn__action-btn--icon${
              copiedUser ? ' chat-turn__action-btn--copied' : ''
            }`}
            title={copiedUser ? t('copiedExclaim') : t('copyMessage')}
            aria-label={copiedUser ? t('copiedExclaim') : t('copyMessage')}
            onClick={() => {
              navigator.clipboard?.writeText(cleanUserCopyText);
              setCopiedUser(true);
              setTimeout(() => setCopiedUser(false), 1500);
            }}
          >
            {copiedUser ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            <span className="sr-only">{copiedUser ? t('copied') : t('copy')}</span>
          </button>
          {pinActionButton}
          {onEditUserMessage && (
            <button
              type="button"
              className="chat-turn__action-btn chat-turn__action-btn--icon"
              title={t('editFromHere')}
              aria-label={t('editFromHere')}
              aria-expanded={rewindOpen}
              onClick={(event) => {
                const trigger = event.currentTarget;
                setRewindOpen((open) => {
                  const next = !open;
                  if (next) {
                    const rect = trigger.getBoundingClientRect();
                    const scroller = trigger.closest('.chat-transcript');
                    const bottomLimit = scroller ? scroller.getBoundingClientRect().bottom : window.innerHeight;
                    setRewindPlacement(rect.bottom + 116 > bottomLimit ? 'top' : 'bottom');
                  }
                  return next;
                });
              }}
            >
              <PencilIcon size={13} />
              <span className="sr-only">{t('editFromHere')}</span>
            </button>
          )}
          {rewindOpen && onEditUserMessage ? (
            <div
              className="chat-rewind"
              role="dialog"
              aria-label={t('editFromHere')}
              data-placement={rewindPlacement}
            >
              <button
                type="button"
                onClick={() => {
                  setRestoreError(null);
                  onEditUserMessage(cleanUserTextForActions);
                  if (!onRewindTranscript) {
                    setRewindOpen(false);
                    return;
                  }
                  void Promise.resolve(onRewindTranscript(item.id))
                    .then(() => {
                      setRewindOpen(false);
                    })
                    .catch((error: unknown) => {
                      setRestoreError(restoreErrorText(error, locale));
                    });
                }}
              >
                <PencilIcon size={12} />
                <span>{t('rewindKeepFiles')}</span>
              </button>
              <button
                type="button"
                disabled={!fileRestoreEnabled || !restoreCommandAvailable || restoreUnavailable}
                title={
                  !restoreCommandAvailable || restoreUnavailable
                    ? t('fileRestoreUnavailable')
                    : fileRestoreEnabled
                      ? undefined
                      : t('fileRestoreNeedsIsolatedCheckout')
                }
                onClick={() => {
                  if (!fileRestoreEnabled || !restoreCommandAvailable || restoreUnavailable || !onRestoreFiles) return;
                  void Promise.resolve(onRestoreFiles(item.id))
                    .then(() => {
                      setRestoreError(null);
                      setRewindOpen(false);
                      onEditUserMessage(cleanUserTextForActions);
                    })
                    .catch((error: unknown) => {
                      const text = restoreErrorText(error, locale);
                      setRestoreError(text);
                      if (restoreCommandMissing(text)) setRestoreUnavailable(true);
                    });
                }}
              >
                <FileCodeIcon size={12} />
                <span>{t('restoreFilesToo')}</span>
              </button>
              {restoreError ? <p role="alert">{restoreError}</p> : null}
            </div>
          ) : null}
        </div>

        {/* User Attachments */}
        {item.attachments && item.attachments.length > 0 && (
          <ul className="chat-attachments">
            {(item.attachments as any[]).map((att, i) => {
              const isDir = Boolean(att.isDirectory);
              const targetCandidate =
                (typeof att.path === 'string' && att.path.trim()) ||
                (typeof att.displayName === 'string' && att.displayName.trim()) ||
                null;
              const fallbackIcon = isDir ? (
                <FolderIcon size={12} className="chat-attachment__icon chat-attachment__icon--folder" />
              ) : (
                <FileCodeIcon size={12} className="chat-attachment__icon" />
              );
              const content = (
                <>
                  <AttachmentPreviewThumb
                    attachment={att}
                    threadId={threadId}
                    alt={att.displayName || t('attachment')}
                    className="chat-attachment__thumb"
                    fallback={fallbackIcon}
                  />
                  <span>{att.displayName || t('attachment')}</span>
                  {att.byteSize && <small>{formatBytes(att.byteSize)}</small>}
                </>
              );
              return (
                <li
                  key={i}
                  className={isDir ? 'chat-attachment chat-attachment--folder' : 'chat-attachment'}
                >
                  {targetCandidate ? (
                    <button
                      type="button"
                      className="chat-attachment__btn"
                      data-path-kind={isDir ? 'folder' : 'file'}
                      title={isDir ? t('clickOpenFolder') : t('clickOpenFile')}
                      onClick={(e) => {
                        e.preventDefault();
                        openFileInRightDock({
                          candidate: targetCandidate,
                          workspaceId: effectiveWorkspaceId,
                          ...(isDir ? { isDirectory: true } : {}),
                        });
                      }}
                    >
                      {content}
                    </button>
                  ) : (
                    content
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {item.inputSource === 'voice' && (
          <span
            className="chat-user-row__voice-badge"
            title={t('sentByVoiceTitle')}
            aria-label={t('voiceMessageAria')}
          >
            <MicIcon size={11} />
            <span>{t('voiceBadge')}</span>
          </span>
        )}

        {parsedSwarmCommand && (
          <span
            className="chat-user-row__swarm-badge"
            data-testid="chat-user-swarm-badge"
            title={parsedSwarmCommand.command}
          >
            <Waypoints size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>Swarm</span>
          </span>
        )}

        {parsedBrowserContext.items.length > 0 && (
          <BrowserContextPills variant="bubble" items={parsedBrowserContext.items} />
        )}

        {visibleUserProse.length > 0 && (
          <p
            className={folded ? 'chat-user-row__text chat-user-row__text--folded' : 'chat-user-row__text'}
            onCopy={(event) => {
              if (!draftHasCitation(visibleUserProse)) return;
              const selection = window.getSelection();
              if (!selection || selection.rangeCount === 0) return;
              const holder = document.createElement('div');
              holder.appendChild(selection.getRangeAt(0).cloneContents());
              const selected = citationTextFromNodes(holder);
              if (!draftHasCitation(selected)) return;
              event.preventDefault();
              writeCitationClipboard(event.clipboardData, selected);
            }}
          >
            {draftHasCitation(visibleUserProse)
              ? splitDraft(visibleUserProse).map((part, index) =>
                  part.kind === 'text' ? (
                    <span key={`text-${index}`}>
                      {renderInteractiveUserText(
                        part.text,
                        `u-${index}`,
                        effectiveWorkspaceId,
                        locale,
                        workspaceEntries,
                      )}
                    </span>
                  ) : (
                    <AssistantCitationChip key={`cite-${index}`} citation={part.citation} token={part.token} />
                  ),
                )
              : renderInteractiveUserText(
                  visibleUserProse,
                  'u-prose',
                  effectiveWorkspaceId,
                  locale,
                  workspaceEntries,
                )}
          </p>
        )}
        {isLong && (
          <button
            type="button"
            className="chat-user-row__toggle"
            onClick={() => setFolded((v) => !v)}
          >
            {folded ? t('showMore') : t('showLess')}
          </button>
        )}
        {pinStatusFooter}
      </article>
    );
  }

  // Assistant row: no assistant label or timestamp header
  if (item.kind === 'assistant') {
    if (cleanAssistantText.trim().length === 0) return null;

    if (!item.streaming && isHeartbeatOkText(cleanAssistantText)) {
      return (
        <div
          className={`chat-turn chat-turn--heartbeat-ok${enter && !reduceMotion ? ' chat-row-enter' : ''}`}
          data-testid="chat-heartbeat-ok-chip"
          data-message-id={item.id}
        >
          <div
            className="chat-heartbeat-ok-chip"
            aria-label={`${t('heartbeatQuietLabel')} — ${t('heartbeatQuietDetail')}`}
          >
            <span className="chat-heartbeat-ok-chip__icon" aria-hidden="true">
              <CheckIcon size={12} />
            </span>
            <span className="chat-heartbeat-ok-chip__label">{t('heartbeatQuietLabel')}</span>
            <span className="chat-heartbeat-ok-chip__sep" aria-hidden="true">
              ·
            </span>
            <span className="chat-heartbeat-ok-chip__detail">{t('heartbeatQuietDetail')}</span>
          </div>
        </div>
      );
    }

    return (
      <div
        ref={(node) => {
          assistantRef.current = node;
          if (node) node.dataset.messageId = item.id;
        }}
        className={`chat-turn chat-turn--assistant chat-assistant-row ${item.streaming ? 'chat-turn--streaming' : ''}${enter && !reduceMotion ? ' chat-row-enter' : ''}`}
        onMouseUp={() => {
          const selection = window.getSelection();
          const root = assistantRef.current;
          const anchor = selection?.anchorNode;
          if (!selection || selection.isCollapsed || !root || !anchor || !root.contains(anchor)) {
            setCitation(null);
            return;
          }
          const passage = selection.toString().trim();
          setCitation(passage || null);
        }}
      >
        <div id={item.id} data-message-id={item.id}>
        {!item.streaming && cleanAssistantText.trim().length > 0 && (
          <div className="chat-turn__actions">
            {citation && (
              <button
                type="button"
                className="chat-turn__action-btn"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent('kite:cite', { detail: { messageId: item.id, quote: citation } }),
                  );
                  window.getSelection()?.removeAllRanges();
                  setCitation(null);
                }}
              >
                {t('quoteInComposer')}
              </button>
            )}
            <button
              type="button"
              className={`chat-turn__action-btn chat-turn__action-btn--icon${
                copiedAssistant ? ' chat-turn__action-btn--copied' : ''
              }`}
              title={copiedAssistant ? t('copiedExclaim') : t('copyResponse')}
              aria-label={copiedAssistant ? t('copiedExclaim') : t('copyResponse')}
              onClick={() => {
                navigator.clipboard?.writeText(cleanAssistantText);
                setCopiedAssistant(true);
                setTimeout(() => setCopiedAssistant(false), 1500);
              }}
            >
              {copiedAssistant ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              <span className="sr-only">{copiedAssistant ? t('copied') : t('copy')}</span>
            </button>
            {pinActionButton}
          </div>
        )}
        <MarkdownMessage text={displayedAssistantText} workspaceId={effectiveWorkspaceId} streaming={Boolean(item.streaming)} />
        {pinStatusFooter}
        </div>
      </div>
    );
  }

  // Reasoning Row
  if (item.kind === 'reasoning') {
    // A thought with no text yet is not rendered: the brain appears once the provider sends it.
    if (item.text.trim().length === 0) return null;
    const thoughtSummary = liveThoughtLine(item.text);
    const thoughtRemainder = reasoningPreviewRemainder(item.text, thoughtSummary);
    return (
      <div
        className={`chat-turn chat-turn--reasoning chat-reasoning-row ${item.streaming ? 'chat-reasoning-row--streaming' : ''}${enter && !reduceMotion ? ' chat-row-enter' : ''}`}
      >
        <button
          type="button"
          onClick={() => setExpandedReasoning((v) => !v)}
          className="chat-reasoning-row__trigger"
          aria-expanded={expandedReasoning}
          title={expandedReasoning ? t('collapseReasoningTitle') : t('expandReasoningTitle')}
        >
          <span className="chat-reasoning-row__icon-wrap">
            <ActivityGlyph item={item} size={16} />
          </span>
          <strong className={`chat-reasoning-row__label${item.streaming && !thoughtSummary ? ' chat-activity-shine' : ''}`}>
            {item.streaming ? (thoughtSummary || t('thinking')) : t('thought')}
          </strong>
          {item.streaming && !expandedReasoning && thoughtRemainder.length > 0 && (
            <span className="chat-reasoning-row__preview">{thoughtRemainder}</span>
          )}
          {!item.streaming && thoughtSummary && !expandedReasoning && (
            <span className="chat-reasoning-row__headline">{thoughtSummary}</span>
          )}
        </button>
        <div
          className={`chat-collapsible ${expandedReasoning ? 'chat-collapsible--open' : ''}`}
          aria-hidden={!expandedReasoning}
        >
          <div className="chat-collapsible__inner">
            <div className="chat-reasoning-row__content">
              <p>{item.text}</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Tool / Command Work Row (rendered individually if not grouped)
  if (item.kind === 'tool' || item.kind === 'command') {
    if (item.toolKind === 'subagent' || item.subagentMeta) {
      if (isHookBlockedInvokeNoise(item)) {
        return null;
      }
      const matchedRun =
        matchedSubagentRun !== undefined
          ? matchedSubagentRun
          : matchSubagentRun(item, dedupeSubagentRuns(subagentRuns));
      if (isItemFailed(item, matchedRun)) {
        return (
          <SubagentFailureDisclosure
            items={[item]}
            runs={[matchedRun]}
            threadId={threadId}
            workspaceId={workspaceId}
            enter={enter}
          />
        );
      }
      return (
        <SubagentActivityCard
          item={item}
          threadId={threadId}
          workspaceId={workspaceId}
          run={matchedRun}
          enter={enter}
        />
      );
    }
    if (item.toolKind === 'swarm' || item.swarmMeta) {
      return (
        <SwarmActivityCard
          item={item}
          threadId={threadId}
          workspaceId={workspaceId}
          swarmState={swarmState}
          enter={enter}
        />
      );
    }
    if (taskListEntry || isTaskListItem(item)) {
      const resolvedTaskEntry =
        taskListEntry ?? projectThreadTaskLists([item]).byItemId.get(item.id) ?? null;
      if (!resolvedTaskEntry) {
        if (item.taskList?.removed || item.streaming) {
          return null;
        }
      } else {
        if (
          resolvedTaskEntry.isHiddenControl ||
          resolvedTaskEntry.isDuplicateNoop ||
          resolvedTaskEntry.isSuperseded
        ) {
          return null;
        }
        return <TaskListTimelineRow key={resolvedTaskEntry.lifecycleId} entry={resolvedTaskEntry} />;
      }
    }
    const isSurfaceEntry =
      isStrictShowCanvasInvocation(item) &&
      (extractShowCanvasPayload(item) !== null ||
        isFailedShowCanvasToolItem(item) ||
        Boolean(item.streaming));
    if (isSurfaceEntry) {
      return (
        <div className="chat-work-entry-app">
          <ChatWorkEntry
            item={item}
            workspaceId={effectiveWorkspaceId}
            running={item.streaming}
            enter={enter}
          />
          <InlineSurfaceEntry
            item={item}
            threadId={threadId ?? null}
            workspaceId={effectiveWorkspaceId}
            workspacePath={workspacePath}
            homeMeta={surfaceHomeMeta}
            liveViews={liveShowViews}
            onViewUpdated={onShowViewUpdated}
          />
        </div>
      );
    }
    const inlineMcpApp = resolveInlineMcpApp(item);
    if (inlineMcpApp) {
      return (
        <div className="chat-work-entry-app">
          <ChatWorkEntry
            item={item}
            workspaceId={effectiveWorkspaceId}
            running={item.streaming}
            enter={enter}
          />
          <McpAppFrame
            key={`chat-${item.id}`}
            mode="inline"
            serverName={inlineMcpApp.serverName}
            resourceUri={inlineMcpApp.resourceUri}
            toolName={inlineMcpApp.toolName}
            title={inlineMcpApp.title ?? item.title ?? inlineMcpApp.toolName ?? t('extensionApp')}
            workspaceId={workspaceId}
            toolInput={inlineMcpApp.input ?? null}
            toolResult={inlineMcpApp.result ?? null}
            instanceId={`chat-${item.id}`}
          />
        </div>
      );
    }
    return (
      <ChatWorkEntry
        item={item}
        workspaceId={effectiveWorkspaceId}
        workspacePath={workspacePath}
        running={item.streaming}
        standalone={isTimelineActionItem(item)}
        enter={enter}
      />
    );
  }

  // Error Row
  if (item.kind === 'error') {
    return (
      <ChatErrorCard
        message={item.text}
        title={item.title}
      />
    );
  }

  // Compaction Divider Row
  if ((item as { kind: string }).kind === 'compaction') {
    const compaction = (item as { compaction?: CompactionDividerRowProps }).compaction;
    return <CompactionDividerRow {...compaction} />;
  }

  // Note Row
  if (item.kind === 'note') {
    if (item.autonomousAction) {
      return (
        <div className="chat-turn chat-turn--note" data-message-id={item.id}>
          <AutonomousActionEntryCard
            entry={item.autonomousAction}
            threadId={threadId}
            onUndo={onUndoAutonomousAction}
          />
        </div>
      );
    }
    if (isHiddenNoteItem(item)) {
      return null;
    }
    return <p className="chat-turn chat-turn--note chat-note-row">{item.text}</p>;
  }

  // Quota Handoff Row
  if (item.kind === 'quotaHandoff' && item.handoffOffer) {
    return (
      <QuotaHandoffBanner
        offer={item.handoffOffer}
        threadId={threadId || (item as any).threadId || ''}
      />
    );
  }

  return null;
};

function areChatItemsVisuallyEqual(prev: ChatItemWithMcpApp, next: ChatItemWithMcpApp): boolean {
  if (prev === next) return true;
  if (
    prev.id !== next.id ||
    prev.kind !== next.kind ||
    prev.text !== next.text ||
    prev.title !== next.title ||
    prev.detail !== next.detail ||
    prev.status !== next.status ||
    Boolean(prev.streaming) !== Boolean(next.streaming) ||
    prev.exitCode !== next.exitCode ||
    prev.durationSeconds !== next.durationSeconds ||
    prev.addedLines !== next.addedLines ||
    prev.removedLines !== next.removedLines ||
    prev.filePath !== next.filePath ||
    prev.command !== next.command ||
    prev.toolName !== next.toolName ||
    prev.toolKind !== next.toolKind ||
    prev.serverName !== next.serverName ||
    prev.createdAtUnixMs !== next.createdAtUnixMs ||
    Boolean(prev.internalDispatch) !== Boolean(next.internalDispatch) ||
    Boolean(prev.internalCompaction) !== Boolean(next.internalCompaction) ||
    Boolean(prev.pinned) !== Boolean(next.pinned) ||
    prev.delegatedThreadId !== next.delegatedThreadId ||
    prev.delegatedMode !== next.delegatedMode ||
    (prev as { workspaceId?: string | null }).workspaceId !==
      (next as { workspaceId?: string | null }).workspaceId ||
    prev.handoffOffer !== next.handoffOffer
  ) {
    return false;
  }
  if (prev.compaction !== next.compaction) {
    if (!prev.compaction || !next.compaction) return false;
    if (
      prev.compaction.state !== next.compaction.state ||
      prev.compaction.tokensBefore !== next.compaction.tokensBefore ||
      prev.compaction.tokensAfter !== next.compaction.tokensAfter ||
      Boolean(prev.compaction.idle) !== Boolean(next.compaction.idle) ||
      Boolean(prev.compaction.auto) !== Boolean(next.compaction.auto) ||
      prev.compaction.mode !== next.compaction.mode ||
      prev.compaction.detail !== next.compaction.detail ||
      prev.compaction.summary !== next.compaction.summary ||
      prev.compaction.maskedToolOutputs !== next.compaction.maskedToolOutputs ||
      prev.compaction.droppedReasoningBlocks !== next.compaction.droppedReasoningBlocks
    ) {
      return false;
    }
  }
  const prevAtts = prev.attachments ?? [];
  const nextAtts = next.attachments ?? [];
  if (prevAtts.length !== nextAtts.length) return false;
  for (let i = 0; i < prevAtts.length; i += 1) {
    if (prevAtts[i] !== nextAtts[i]) return false;
  }
  if (prev.subagentMeta !== next.subagentMeta) {
    if (!prev.subagentMeta || !next.subagentMeta) return false;
    if (
      prev.subagentMeta.subagentId !== next.subagentMeta.subagentId ||
      prev.subagentMeta.typeName !== next.subagentMeta.typeName ||
      prev.subagentMeta.provider !== next.subagentMeta.provider ||
      prev.subagentMeta.workspaceMode !== next.subagentMeta.workspaceMode ||
      prev.subagentMeta.prompt !== next.subagentMeta.prompt ||
      prev.subagentMeta.status !== next.subagentMeta.status ||
      prev.subagentMeta.stepCount !== next.subagentMeta.stepCount ||
      prev.subagentMeta.latestActivity !== next.subagentMeta.latestActivity ||
      prev.subagentMeta.childThreadId !== next.subagentMeta.childThreadId ||
      prev.subagentMeta.transcriptUri !== next.subagentMeta.transcriptUri ||
      prev.subagentMeta.role !== next.subagentMeta.role ||
      prev.subagentMeta.model !== next.subagentMeta.model
    ) {
      return false;
    }
  }
  if (prev.swarmMeta !== next.swarmMeta) {
    if (!prev.swarmMeta || !next.swarmMeta) return false;
    if (
      prev.swarmMeta.swarmId !== next.swarmMeta.swarmId ||
      prev.swarmMeta.engine !== next.swarmMeta.engine ||
      prev.swarmMeta.swarmTitle !== next.swarmMeta.swarmTitle ||
      prev.swarmMeta.channel !== next.swarmMeta.channel ||
      prev.swarmMeta.memberName !== next.swarmMeta.memberName ||
      prev.swarmMeta.model !== next.swarmMeta.model ||
      prev.swarmMeta.workspaceMode !== next.swarmMeta.workspaceMode ||
      prev.swarmMeta.brief !== next.swarmMeta.brief ||
      prev.swarmMeta.postText !== next.swarmMeta.postText ||
      prev.swarmMeta.seq !== next.swarmMeta.seq
    ) {
      return false;
    }
  }
  if (prev.taskList !== next.taskList) return false;
  if (prev.workItemAnswer !== next.workItemAnswer) {
    if (!prev.workItemAnswer || !next.workItemAnswer) return false;
    if (
      prev.workItemAnswer.itemId !== next.workItemAnswer.itemId ||
      prev.workItemAnswer.title !== next.workItemAnswer.title ||
      prev.workItemAnswer.decisionLabel !== next.workItemAnswer.decisionLabel
    ) {
      return false;
    }
  }
  if (prev.mcpApp !== next.mcpApp) {
    if (!prev.mcpApp || !next.mcpApp) return false;
    if (
      prev.mcpApp.serverName !== next.mcpApp.serverName ||
      prev.mcpApp.resourceUri !== next.mcpApp.resourceUri ||
      prev.mcpApp.toolName !== next.mcpApp.toolName ||
      prev.mcpApp.title !== next.mcpApp.title ||
      prev.mcpApp.input !== next.mcpApp.input ||
      prev.mcpApp.result !== next.mcpApp.result
    ) {
      return false;
    }
  }
  if (prev._meta !== next._meta || prev.meta !== next.meta) return false;
  if (prev.autonomousAction !== next.autonomousAction) {
    if (!prev.autonomousAction || !next.autonomousAction) return false;
    if (
      prev.autonomousAction.id !== next.autonomousAction.id ||
      Boolean(prev.autonomousAction.undone) !== Boolean(next.autonomousAction.undone) ||
      prev.autonomousAction.actionSummary !== next.autonomousAction.actionSummary ||
      prev.autonomousAction.checkpointRef !== next.autonomousAction.checkpointRef
    ) {
      return false;
    }
  }
  return true;
}

function areChatItemRowPropsEqual(prev: ChatItemRowProps, next: ChatItemRowProps): boolean {
  if (
    prev.threadId !== next.threadId ||
    prev.workspaceId !== next.workspaceId ||
    prev.enter !== next.enter ||
    prev.onUndoAutonomousAction !== next.onUndoAutonomousAction
  ) {
    return false;
  }
  if (
    next.item.kind === 'user' &&
    (prev.fileRestoreEnabled !== next.fileRestoreEnabled ||
      prev.restoreCommandAvailable !== next.restoreCommandAvailable ||
      prev.onEditUserMessage !== next.onEditUserMessage ||
      prev.onRewindTranscript !== next.onRewindTranscript ||
      prev.onRestoreFiles !== next.onRestoreFiles)
  ) {
    return false;
  }
  if (!areChatItemsVisuallyEqual(prev.item, next.item)) return false;
  const isTool = next.item.kind === 'tool' || next.item.kind === 'command';
  const usesSubagents = isTool && (next.item.toolKind === 'subagent' || Boolean(next.item.subagentMeta));
  const usesSwarm = isTool && (next.item.toolKind === 'swarm' || Boolean(next.item.swarmMeta));
  if (usesSubagents) {
    const prevRun =
      prev.matchedSubagentRun !== undefined
        ? prev.matchedSubagentRun
        : matchSubagentRun(prev.item, dedupeSubagentRuns(prev.subagentRuns));
    const nextRun =
      next.matchedSubagentRun !== undefined
        ? next.matchedSubagentRun
        : matchSubagentRun(next.item, dedupeSubagentRuns(next.subagentRuns));
    if (!areSubagentRunCardsEqual(prevRun, nextRun)) return false;
  }
  if (usesSwarm && prev.swarmState !== next.swarmState) {
    const prevS = prev.swarmState;
    const nextS = next.swarmState;
    if (!prevS || !nextS) return false;
    const rowSwarmId = next.item.swarmMeta?.swarmId;
    if (rowSwarmId && prevS.swarmId !== rowSwarmId && nextS.swarmId !== rowSwarmId) {
      // Unrelated swarm update — skip re-rendering this settled row.
    } else {
      return false;
    }
  }
  if (prev.taskListEntry !== next.taskListEntry) return false;
  if (isTool && prev.workspacePath !== next.workspacePath) {
    return false;
  }
  if (
    isTool &&
    isStrictShowCanvasInvocation(next.item) &&
    (prev.surfaceHomeMeta !== next.surfaceHomeMeta ||
      prev.liveShowViews !== next.liveShowViews)
  ) {
    return false;
  }
  return true;
}

export const ChatItemRow = React.memo(ChatItemRowInner, areChatItemRowPropsEqual);
ChatItemRow.displayName = 'ChatItemRow';

