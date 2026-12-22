import React, { useCallback, useId, useMemo, useRef, useState, useEffect, useLayoutEffect } from 'react';
import { AnimatePresence } from 'motion/react';
import './composer/composer.css';
import { useMessages } from '../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';
import { useReduceMotion } from '../../../motion/standard/context';
import { prefersReducedMotion } from '../../../motion/contract';
import {
  ChatProvider,
  ChatMode,
  ChatAttachment,
  ApprovalRequest,
  OrchestratorSelection,
} from './types';
import type { CatalogEmptyKind } from './catalogEmptyState';
import type { ChatItem, ProviderSlashCommand } from '../../../types';
import { insertQuoteAtCaret } from './citeDraft';
import {
  citationSendLength,
  draftHasCitation,
  expandCitations,
  readCitationClipboard,
  writeCitationClipboard,
  type CitationInput,
} from './citationChip';
import {
  draftHasMention,
  expandMentions,
  filterMentionMenu,
  insertDropAtCaret,
  insertMentionAtCaret,
  KITE_FILES_MIME,
  KITE_THREAD_MIME,
  mentionFromTerminalExcerpt,
  mentionQueryAt,
  readMentionClipboard,
  writeMentionClipboard,
  deleteComposerChipKey,
} from './mentionChip';
import type { DriverDeclaration } from '../../../lib/session/types';
import {
  type ApprovalDecision,
} from './ChatApprovalCard';
import type { ApprovalPlacement } from './approvalPlacement';
import { invokeCommand, listConnections } from '../../../lib/ipc';
import { NATIVE_SWARM_SIDECAR_ID } from '../../../lib/ipc/nativeSwarm';
import { openSidecarInRightDock } from '../../../lib/sidecarNav';
import { openSubagentInRightDock } from '../../../lib/subagentNav';
import {
  verifiedSpawnConnections,
  type ConnectionCandidate,
} from './connectionBinding';
import { ComposerSurface } from './composer/ComposerSurface';
import { ComposerTopDock } from './composer/ComposerTopDock';
import { ComposerContextStripMotion } from './DraftTransitionMotion';
import { ComposerCommandMenu } from './ComposerCommandMenu';
import {
  buildCommandMenuItems,
  commandQueryAt,
  replaceCommandToken,
  type CommandMenuItem,
} from './composerCommandModel';
import { useVoiceSession } from '../../../lib/operator/voice/voiceSessionStore';
import { composerTextWithLiveSpeech, typedDraftFromComposer } from './liveTranscriptDraft';
import { VoiceModeFooterBar } from './composer/VoiceModeFooterBar';
import {
  clampVoicePlaybackSpeed,
} from '../../../lib/operator/voice/callResilience';
import { InCallTextSyncBatcher } from '../../../lib/operator/voice/pttController';
import { loadOperatorConfig, saveOperatorConfig } from '../../../lib/operator/operatorConfig';
import {
  isCrossProviderSwarmCommand,
  isNativeSwarmCommand,
  resolveCompactionCapability,
  restoreStash,
  slashIntent,
  stashDraft,
  stashFileRestorable,
  type StashEntry,
} from './threadInteraction';
import { pasteBecomesFile } from './threadInteraction';
import { consumeFreshContext, resolveSessionCommand } from './sessionCommands';
import { askThreadSideQuestion } from '../../../lib/ipc/learningGovernance';
import type { ContextUsageFacts } from '../../../lib/session/types';
import { ComposerContextStrip } from './composer/ComposerContextStrip';
import { AttachMenuPopover } from './composer/AttachMenuPopover';
import { isPlainKey } from './composer/composerTextHelpers';
import { CitationDraftEditor } from './composer/CitationDraftEditor';
import { ComposerAttachments } from './composer/ComposerAttachments';
import { BrowserContextPills } from './composer/BrowserContextPills';
import {
  appendBrowserContextToDraft,
  expandBrowserContext,
  removeBrowserContextAt,
  splitBrowserContextFromDraft,
} from './browserContextChip';
import { ComposerDictationButton } from './composer/ComposerDictationButton';
import { ComposerPrimaryActionButton } from './composer/ComposerPrimaryActionButton';
import { resolvePrimaryAction, useDefaultFollowUp } from './composerPrimaryAction';
import { isAntigravityOrchestratorModel } from './driverDeclaration';
import { ComposerConfigControls } from './composer/ComposerConfigControls';
import { HostSelectorPill } from './composer/HostSelectorPill';
import {
  remoteNodeCreateThread,
  remoteNodeSendMessage,
} from '../../../lib/ipc/remote';
import { openRemoteThread } from '../../../lib/remoteNodeNav';
import { remoteNodeStore } from '../../../lib/remote/remoteNodeStore';
import { normalizeWorkspaceBasename } from '../../../lib/remote/workspaceMatcher';
import type { UnregisteredWorkingDir } from '../../../lib/workspacePathLabel';
import { usePromptHistory } from './composer/usePromptHistory';
import type { ChangedFile } from './ChangedFilesCard';
import { FileCodeIcon, FolderIcon } from './ChatIcons';
import { ComposerModToolbar } from '../../mods/ComposerModToolbar';
import { ComposerContextRing } from './composer/ComposerContextRing';
import { ComposerBotCompanion } from './composer/ComposerBotCompanion';
import type { AvatarChoice } from '../../AgentAvatar';

export {
  extractUserPromptHistory,
  getNextHistoryIndex,
  isNoNewlineBefore,
  isNoNewlineAfter,
  isPlainKey,
} from './composer/composerTextHelpers';

export interface ChatComposerProps {
  threadId: string;
  agentId?: string | null;
  agentName?: string;
  agentAvatar?: AvatarChoice | string | null;
  companionHasError?: boolean;
  engineLabel?: string;
  threadMode: ChatMode;
  threadPlan?: boolean;
  threadProvider: ChatProvider;
  threadModel: string | null;
  threadEffort?: string | null;
  threadOrchestrator?: OrchestratorSelection | null;
  threadAgent?: string | null;
  threadConnectionId?: string | null;
  threadItems?: ChatItem[];
  threadBranch?: string | null;
  threadWorkspaceId?: string | null;
  threadWorkspaceName?: string | null;
  unregisteredWorkingDir?: UnregisteredWorkingDir | null;
  workspaces?: Array<{ id: string; name: string }>;
  branches?: string[];
  onSwitchBranch?: (branch: string) => void;
  onCreateBranch?: (branch: string) => void;
  onSelectWorkspace?: (wsId: string | null) => void;
  onAddFolderAsProject?: (folderPath: string) => void | Promise<void>;
  declaration: DriverDeclaration;
  running: boolean;
  paused?: boolean;
  prompt: string;
  attachments: ChatAttachment[];
  totalTokens?: number;
  threadUsage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    contextWindowTokens?: number;
    contextUsedTokens?: number;
  } | null;
  threadContextUsage?: ContextUsageFacts | null;
  compactionCheckpoint?: Record<string, unknown> | null;
  contextWindowTokens?: number | null;
  isRefreshingModels?: boolean;
  catalogState?: CatalogEmptyKind | null;
  onRefreshModels?: (provider: ChatProvider) => void;
  ensureDynamicModels?: (provider: ChatProvider) => void;
  ensureDynamicAgents?: (provider: ChatProvider) => void;
  activeDropdown?: { threadId: string; type: 'provider' | 'model' | 'mode' } | null;
  pendingApproval?: ApprovalRequest | null;
  approvalDisplay?: 'docked' | 'slim' | 'none';
  approvalPlacement?: ApprovalPlacement;
  onChangeApprovalPlacement?: (next: ApprovalPlacement) => void;
  onJumpToApproval?: () => void;
  onChangePrompt: (val: string) => void;
  onSend: () => void;
  /** Called when the next real message should start a fresh provider session. */
  onFreshContext?: () => void | Promise<unknown>;
  /** Asks a supporting provider to compact, or triggers local deterministic compaction. */
  onCompact?: (instructions?: string) => void;
  onQueue?: (text: string, attachments?: ChatAttachment[]) => void;
  onSteer?: (text: string, attachments?: ChatAttachment[]) => void | Promise<boolean | void>;
  editingQueuedId?: string | null;
  onEditLastQueued?: () => void;
  onCancelQueueEdit?: () => void;
  onStop: () => void;
  onPickAttachments: (kind?: 'files' | 'folder') => void;
  onStageFiles: (files: File[]) => void;
  onStagePaths: (paths: string[]) => void;
  onRemoveAttachment: (resId: string) => void;
  onDropdownToggle?: (type: 'provider' | 'model' | 'mode') => void;
  onUpdateConfig: (patch: {
    provider?: ChatProvider;
    mode?: ChatMode;
    model?: string | null;
    effort?: string | null;
    orchestrator?: OrchestratorSelection | null;
    plan?: boolean;
    agent?: string | null;
    connectionId?: string | null;
  }) => void;
  onSelectConnection?: (connectionId: string) => void;
  files?: string[];
  folders?: string[];
  threads?: Array<{ id: string; title?: string }>;
  models?: string[];
  agents?: Array<{ id: string; name?: string; engine?: string }>;
  skills?: string[];
  availableCommands?: ProviderSlashCommand[];
  goal?: string | null;
  onGoalStop?: (result: { goal: string | null; paused: boolean; turnEnded: boolean }) => void;
  initialStashes?: StashEntry[];
  stashEnvironment?: string;
  onApprovalDecision?(decision: ApprovalDecision, requestId: string): void;
  onSendVoiceTurn?: (text: string) => void;
  /** Opens Voice Mode in its own conversation. Falls back to binding the current thread. */
  onStartVoiceMode?: () => void;
  /** True once the conversation has started so the pre-chat folder/branch strip collapses away. */
  conversationStarted?: boolean;
  /** Changed workspace files for the current turn, docked flush atop the composer. */
  changedFiles?: ChangedFile[];
  changedFilesWorkspaceName?: string | null;
  onOpenTurnDiff?: () => void;
  onOpenChangedFile?: (path: string) => void;
  /** Optional recessed top-strip node (e.g. QueuedRunsControl) docked flush atop ComposerSurface.Main. */
  queuedRunsSlot?: React.ReactNode;
  /** Optional controlled execution host node id (`null` = Local). */
  executionHostNodeId?: string | null;
  /** Called when the user switches the execution host selector pill. */
  onExecutionHostChange?: (nodeId: string | null) => void;
  /** Called synchronously inside useLayoutEffect whenever composer textarea height changes. */
  onHeightChange?: () => void;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  threadId,
  agentId = null,
  agentName,
  agentAvatar = null,
  companionHasError = false,
  engineLabel: _engineLabel,
  threadMode,
  threadPlan,
  threadProvider,
  threadModel,
  threadEffort,
  threadOrchestrator = null,
  threadAgent,
  threadConnectionId,
  threadItems = [],
  threadBranch,
  threadWorkspaceId,
  threadWorkspaceName,
  unregisteredWorkingDir = null,
  workspaces,
  branches = [],
  onSwitchBranch,
  onCreateBranch,
  onSelectWorkspace,
  onAddFolderAsProject,
  declaration,
  running,
  paused = false,
  prompt,
  attachments,
  threadUsage = null,
  threadContextUsage = null,
  compactionCheckpoint = null,
  contextWindowTokens = null,
  catalogState = null,
  isRefreshingModels = false,
  onRefreshModels,
  ensureDynamicModels,
  ensureDynamicAgents,
  pendingApproval,
  approvalDisplay = 'docked',
  approvalPlacement,
  onChangeApprovalPlacement,
  onJumpToApproval,
  onChangePrompt,
  onSend,
  onFreshContext,
  onCompact,
  onQueue,
  onSteer,
  editingQueuedId = null,
  onEditLastQueued,
  onCancelQueueEdit,
  onStop,
  onPickAttachments,
  onStageFiles,
  onStagePaths,
  onRemoveAttachment,
  onUpdateConfig,
  onSelectConnection,
  onApprovalDecision,
  files = [],
  folders = [],
  threads = [],
  models = [],
  agents = [],
  skills = [],
  availableCommands = [],
  goal = null,
  onGoalStop,
  initialStashes,
  stashEnvironment = '',
  onSendVoiceTurn,
  onStartVoiceMode,
  conversationStarted,
  changedFiles = [],
  changedFilesWorkspaceName,
  onOpenTurnDiff,
  onOpenChangedFile,
  queuedRunsSlot,
  executionHostNodeId,
  onExecutionHostChange,
  onHeightChange,
}) => {
  const { locale, t } = useMessages(chatComposerToolsMessages);
  const [internalExecutionHostNodeId, setInternalExecutionHostNodeId] = useState<string | null>(null);
  const resolvedExecutionHostNodeId =
    executionHostNodeId !== undefined ? executionHostNodeId : internalExecutionHostNodeId;
  const handleSelectExecutionHost = useCallback(
    (nodeId: string | null) => {
      if (executionHostNodeId === undefined) {
        setInternalExecutionHostNodeId(nodeId);
      }
      onExecutionHostChange?.(nodeId);
    },
    [executionHostNodeId, onExecutionHostChange]
  );
  const reduceMotion = useReduceMotion() || prefersReducedMotion();
  const defaultFollowUp = useDefaultFollowUp();
  const hasStarted = conversationStarted ?? (running || threadItems.length > 0);
  const voice = useVoiceSession();
  const isVoiceModeActive =
    (voice.phase === 'active' || voice.phase === 'starting') &&
    (voice.boundThreadId === threadId ||
      (voice.activeSurface === 'thread' && !voice.boundThreadId && !voice.directorMode));
  const liveInterim = isVoiceModeActive ? (voice.interimTranscript ?? '').trim() : '';
  const {
    items: browserContextSpans,
    prose: draftProse,
    tokenPrefix: browserContextPrefix,
  } = useMemo(() => splitBrowserContextFromDraft(prompt), [prompt]);
  const browserContextItems = useMemo(
    () => browserContextSpans.map((span) => span.context),
    [browserContextSpans],
  );
  const showLiveSpeech = false; // Live user speech renders in VoiceTeleprompterDock; keep textarea clean.
  const composerValue = composerTextWithLiveSpeech(draftProse, liveInterim, showLiveSpeech);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const caretRef = useRef({ start: 0, end: 0 });
  const isVoiceMutedOrPaused = Boolean(voice.micMuted || voice.isPausedForDictation);
  const isVoiceSpeaking = Boolean(voice.isSpeaking);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const draftProseRef = useRef(draftProse);
  draftProseRef.current = draftProse;
  const browserContextPrefixRef = useRef(browserContextPrefix);
  browserContextPrefixRef.current = browserContextPrefix;
  const onChangePromptRef = useRef(onChangePrompt);
  onChangePromptRef.current = onChangePrompt;
  const onChangeProse = useCallback((nextProse: string) => {
    onChangePromptRef.current(`${browserContextPrefixRef.current}${nextProse}`);
  }, []);
  const commitComposerValue = (display: string) => {
    const next = typedDraftFromComposer(display, draftProse, liveInterim, showLiveSpeech);
    if (next.typed !== draftProse) onChangeProse(next.typed);
  };
  const onHeightChangeRef = useRef(onHeightChange);
  onHeightChangeRef.current = onHeightChange;
  const prevTextareaHeightRef = useRef<number | null>(null);
  const [pendingCaret, setPendingCaret] = useState<number | null>(null);
  const [draftCaret, setDraftCaret] = useState(0);
  const [stashes, setStashes] = useState<StashEntry[]>(initialStashes ?? []);
  const [stashFileNotice, setStashFileNotice] = useState<ReturnType<typeof stashFileRestorable>>(null);
  const [sideQuestion, setSideQuestion] = useState<string | null>(null);
  const [sideAnswer, setSideAnswer] = useState<string | null>(null);
  const [sideBusy, setSideBusy] = useState(false);
  const [sideError, setSideError] = useState<string | null>(null);
  const [newSessionArmed, setNewSessionArmed] = useState(false);
  const [compactNoticeUnsupported, setCompactNoticeUnsupported] = useState(false);
  const [commandNoticeModel, setCommandNoticeModel] = useState<string | null>(null);
  const [voicePlaybackSpeed, setVoicePlaybackSpeed] = useState<number>(() =>
    clampVoicePlaybackSpeed(loadOperatorConfig().ttsRate || 1)
  );
  const onSendVoiceTurnRef = useRef(onSendVoiceTurn);
  onSendVoiceTurnRef.current = onSendVoiceTurn;
  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;
  const onFreshContextRef = useRef(onFreshContext);
  onFreshContextRef.current = onFreshContext;
  const newSessionArmedRef = useRef(newSessionArmed);
  newSessionArmedRef.current = newSessionArmed;
  const pendingLearnSendRef = useRef<string | null>(null);
  const pendingLearnTimerRef = useRef<number | null>(null);
  const learnSeqRef = useRef(0);
  const sideSeqRef = useRef(0);
  const lastVoiceSubmitAtRef = useRef(0);
  const inCallTextBatcherRef = useRef<InCallTextSyncBatcher | null>(null);

  useEffect(() => {
    const batcher = new InCallTextSyncBatcher({
      onFlush: (payload) => {
        const mergedText = payload.text.trim();
        if (!mergedText) return;
        if (onSendVoiceTurnRef.current) {
          onSendVoiceTurnRef.current(mergedText);
        } else {
          onSendRef.current();
        }
      },
    });
    inCallTextBatcherRef.current = batcher;
    return () => {
      batcher.dispose();
      if (inCallTextBatcherRef.current === batcher) {
        inCallTextBatcherRef.current = null;
      }
    };
  }, []);

  const handleChangeVoiceSpeed = (speed: number) => {
    const next = clampVoicePlaybackSpeed(speed);
    setVoicePlaybackSpeed(next);
    saveOperatorConfig({ ttsRate: next });
  };

  const dispatchNormalSend = useCallback(() => {
    const fresh = consumeFreshContext(newSessionArmedRef.current);
    setNewSessionArmed(fresh.armed);
    if (fresh.freshContext && onFreshContextRef.current) {
      const result = onFreshContextRef.current();
      if (result != null && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).then(
          () => {
            onSendRef.current();
          },
          (err) => {
            console.warn('[ChatComposer] onFreshContext failed before send:', err);
            onSendRef.current();
          },
        );
        return;
      }
    }
    onSendRef.current();
  }, []);

  useEffect(() => {
    setNewSessionArmed(false);
    setCompactNoticeUnsupported(false);
    setCommandNoticeModel(null);
    setSideQuestion(null);
    setSideAnswer(null);
    setSideBusy(false);
    setSideError(null);
    sideSeqRef.current += 1;
    pendingLearnSendRef.current = null;
    if (pendingLearnTimerRef.current !== null) {
      window.clearTimeout(pendingLearnTimerRef.current);
      pendingLearnTimerRef.current = null;
    }
    prevTextareaHeightRef.current = null;
  }, [threadId]);

  useEffect(() => {
    if (pendingLearnSendRef.current !== null && prompt === pendingLearnSendRef.current) {
      pendingLearnSendRef.current = null;
      if (pendingLearnTimerRef.current !== null) {
        window.clearTimeout(pendingLearnTimerRef.current);
        pendingLearnTimerRef.current = null;
      }
      dispatchNormalSend();
    }
  }, [prompt, dispatchNormalSend]);

  useEffect(() => {
    return () => {
      if (pendingLearnTimerRef.current !== null) {
        window.clearTimeout(pendingLearnTimerRef.current);
        pendingLearnTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!commandNoticeModel) return;
    const timer = window.setTimeout(() => setCommandNoticeModel(null), 3000);
    return () => window.clearTimeout(timer);
  }, [commandNoticeModel]);

  const footerRef = useRef<HTMLDivElement>(null);

  const openModelPicker = () => {
    const trigger = footerRef.current?.querySelector<HTMLButtonElement>(
      '.kite-composer-model-trigger[role="combobox"]',
    );
    if (!trigger) return;
    if (trigger.getAttribute('aria-expanded') !== 'true') {
      trigger.click();
    }
  };

  const [connectionCandidates, setConnectionCandidates] = useState<ConnectionCandidate[]>([]);

  useEffect(() => {
    let active = true;
    void listConnections().then((connections) => {
      if (active) setConnectionCandidates(verifiedSpawnConnections(threadProvider, connections));
    });
    return () => {
      active = false;
    };
  }, [threadProvider]);

  useEffect(() => {
    ensureDynamicModels?.(threadProvider);
    ensureDynamicAgents?.(threadProvider);
  }, [ensureDynamicModels, ensureDynamicAgents, threadProvider]);

  const [dropKind, setDropKind] = useState<'attach' | 'mention' | 'prompt' | null>(null);

  const [followUpFlip, setFollowUpFlip] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Control' || event.key === 'Meta') setFollowUpFlip(event.type === 'keydown');
    };
    const onBlur = () => setFollowUpFlip(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const { handleHistoryKey, resetPromptHistory } = usePromptHistory({
    threadId,
    threadItems,
    prompt: draftProse,
    caretRef,
    onChangePrompt: onChangeProse,
  });

  useEffect(() => {
    const onCite = (event: Event) => {
      const detail = (event as CustomEvent<CitationInput>).detail;
      if (typeof detail !== 'string' && (detail === null || typeof detail !== 'object')) return;
      const currentProse = draftProseRef.current;
      const area = textareaRef.current;
      const usingField = Boolean(area) && !draftHasCitation(currentProse);
      const start = usingField ? (area?.selectionStart ?? currentProse.length) : caretRef.current.start;
      const end = usingField ? (area?.selectionEnd ?? start) : caretRef.current.end;
      const next = insertQuoteAtCaret(currentProse, start, end, detail);
      caretRef.current = { start: next.caret, end: next.caret };
      setPendingCaret(next.caret);
      onChangeProse(next.text);
      window.requestAnimationFrame(() => {
        const field = textareaRef.current;
        if (!field || draftHasCitation(next.text)) return;
        field.focus();
        field.setSelectionRange(next.caret, next.caret);
      });
    };
    window.addEventListener('kite:cite', onCite);
    return () => window.removeEventListener('kite:cite', onCite);
  }, [onChangeProse]);

  useEffect(() => {
    const onExcerpt = (event: Event) => {
      const mention = mentionFromTerminalExcerpt((event as CustomEvent).detail);
      if (!mention) return;
      const currentProse = draftProseRef.current;
      const area = textareaRef.current;
      const plain = Boolean(area) && !draftHasCitation(currentProse) && !draftHasMention(currentProse);
      const start = plain ? (area?.selectionStart ?? caretRef.current.start) : caretRef.current.start;
      const end = plain ? (area?.selectionEnd ?? start) : caretRef.current.end;
      const next = insertMentionAtCaret(currentProse, start, end, mention);
      caretRef.current = { start: next.caret, end: next.caret };
      setDraftCaret(next.caret);
      setPendingCaret(next.caret);
      onChangeProse(next.text);
    };
    window.addEventListener('kite:terminal-excerpt', onExcerpt);
    return () => window.removeEventListener('kite:terminal-excerpt', onExcerpt);
  }, [onChangeProse]);

  useEffect(() => {
    const onBrowserScreenshot = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          dataBase64?: string;
          mimeType?: string;
          fileName?: string;
        }>
      ).detail;
      if (!detail?.dataBase64) return;
      try {
        const binary = window.atob(detail.dataBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        const mime = detail.mimeType || 'image/png';
        const fileName = detail.fileName || 'browser-screenshot.png';
        const file = new File([bytes], fileName, { type: mime });
        onStageFiles([file]);
      } catch (err) {
        console.warn('[ChatComposer] Failed to stage browser screenshot attachment:', err);
      }
    };
    window.addEventListener('kite:attach-browser-screenshot', onBrowserScreenshot);
    return () => window.removeEventListener('kite:attach-browser-screenshot', onBrowserScreenshot);
  }, [onStageFiles]);

  useEffect(() => {
    const onBrowserContext = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const currentPrompt = promptRef.current;
      const nextText = appendBrowserContextToDraft(currentPrompt, detail);
      if (nextText === currentPrompt) return;
      onChangePromptRef.current(nextText);
      window.requestAnimationFrame(() => {
        const field = textareaRef.current;
        if (field) field.focus();
      });
    };
    window.addEventListener('kite:attach-browser-context', onBrowserContext);
    return () => window.removeEventListener('kite:attach-browser-context', onBrowserContext);
  }, []);

  useLayoutEffect(() => {
    if (draftHasCitation(draftProse) || draftHasMention(draftProse) || pendingCaret === null) return;
    const field = textareaRef.current;
    if (!field) return;
    const caret = Math.min(pendingCaret, field.value.length);
    field.focus();
    field.setSelectionRange(caret, caret);
    setPendingCaret(null);
  }, [pendingCaret, draftProse]);

  // Dynamic textarea height: lock the host container during measurement so collapsing to 'auto'
  // never expands the sibling flex transcript or clamps its scrollTop, and sync live-edge on real height changes.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (!composerValue && el.value.length === 0) {
      const prevH = prevTextareaHeightRef.current;
      if (prevH !== null && prevH !== 52) {
        el.style.height = '';
        onHeightChangeRef.current?.();
      }
      prevTextareaHeightRef.current = 52;
      return;
    }
    const prevScrollTop = el.scrollTop;
    const computed = typeof window !== 'undefined' ? window.getComputedStyle(el) : null;
    const minH = Math.max(52, Number.parseFloat(computed?.minHeight ?? '') || 52);
    const parsedMaxH = Number.parseFloat(computed?.maxHeight ?? '');
    const maxH = Number.isFinite(parsedMaxH) && parsedMaxH > minH ? parsedMaxH : 220;

    const host = el.parentElement;
    const hostComputedHeight =
      host && typeof window !== 'undefined'
        ? Number.parseFloat(window.getComputedStyle(host).height)
        : Number.NaN;
    const lockedHostHeight =
      Number.isFinite(hostComputedHeight) && hostComputedHeight > 0
        ? hostComputedHeight
        : (host?.offsetHeight ?? 0);
    const prevHostMinHeight = host ? host.style.minHeight : '';

    let measuredHeight = minH;
    let nextHeight = minH;
    if (host && lockedHostHeight > 0) {
      host.style.minHeight = `${lockedHostHeight}px`;
    }
    try {
      el.style.height = 'auto';
      measuredHeight = el.scrollHeight;
      nextHeight = Math.min(maxH, Math.max(minH, measuredHeight));
      el.style.height = `${nextHeight}px`;
      if (measuredHeight > nextHeight) {
        const atLiveEdge =
          document.activeElement !== el ||
          (el.selectionStart ?? el.value.length) >= Math.max(0, el.value.length - 1);
        if (showLiveSpeech && atLiveEdge) {
          el.scrollTop = el.scrollHeight;
        } else if (prevScrollTop > 0) {
          el.scrollTop = prevScrollTop;
        }
      }
    } finally {
      if (host && lockedHostHeight > 0) {
        host.style.minHeight = prevHostMinHeight;
      }
    }

    if (prevTextareaHeightRef.current !== null && prevTextareaHeightRef.current !== nextHeight) {
      onHeightChangeRef.current?.();
    }
    prevTextareaHeightRef.current = nextHeight;
  }, [draftProse, composerValue, showLiveSpeech]);

  const insertAtCursor = (insertion: string, isMention: boolean = false) => {
    const target = textareaRef.current;
    const start = target?.selectionStart ?? caretRef.current.start;
    const end = target?.selectionEnd ?? caretRef.current.end;
    const before = draftProse.slice(0, start);
    const formatted = isMention
      ? `${before.length === 0 || /\s$/u.test(before) ? '' : ' '}@${insertion} `
      : insertion;
    const next = `${before}${formatted}${draftProse.slice(end)}`;
    const nextCaret = start + formatted.length;
    onChangeProse(next);
    requestAnimationFrame(() => {
      target?.focus();
      target?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const insertAtCursorRef = useRef(insertAtCursor);
  insertAtCursorRef.current = insertAtCursor;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleInsertPromptEvent = (event: Event) => {
      const detail = (
        event as CustomEvent<
          { text?: string; sourceModId?: string; threadId?: string; handled?: boolean } | undefined
        >
      ).detail;
      const text = typeof detail?.text === 'string' ? detail.text.trim() : '';
      if (!text) return;
      if (detail?.threadId && detail.threadId !== threadId) return;
      const target = textareaRef.current;
      // Skip if the composer textarea is already the focused element (direct input insertion already handled it),
      // unless dispatched explicitly from a mod intent chip.
      if (target && document.activeElement === target && !detail?.sourceModId) return;
      const prefix = draftProse.length > 0 && !draftProse.endsWith('\n') && !draftProse.endsWith(' ') ? '\n' : '';
      insertAtCursorRef.current(`${prefix}${text}`, false);
      if (detail) {
        detail.handled = true;
      }
    };
    window.addEventListener('kite:insert-prompt', handleInsertPromptEvent);
    return () => {
      window.removeEventListener('kite:insert-prompt', handleInsertPromptEvent);
    };
  }, [draftProse, threadId]);

  const getDropKind = (event: React.DragEvent): 'attach' | 'mention' | 'prompt' | null => {
    const types = event.dataTransfer?.types ?? [];
    if (types.includes('application/x-kite-prompt')) return 'prompt';
    if (types.includes(KITE_THREAD_MIME) || types.includes(KITE_FILES_MIME)) return 'mention';
    if (types.includes('Files')) return 'attach';
    return null;
  };

  const handleDrop = (event: React.DragEvent) => {
    setDropKind(null);
    event.preventDefault();

    const types = event.dataTransfer?.types ?? [];

    if (types.includes('application/x-kite-prompt')) {
      const promptText =
        event.dataTransfer.getData('application/x-kite-prompt') ||
        event.dataTransfer.getData('text/plain');
      if (promptText) insertAtCursor(promptText, false);
      return;
    }

    if (types.includes(KITE_THREAD_MIME) || types.includes(KITE_FILES_MIME)) {
      const threadRaw = types.includes(KITE_THREAD_MIME) ? event.dataTransfer.getData(KITE_THREAD_MIME) : '';
      const mime = threadRaw ? KITE_THREAD_MIME : KITE_FILES_MIME;
      const raw = threadRaw || event.dataTransfer.getData(KITE_FILES_MIME);
      const area = textareaRef.current;
      const plain = Boolean(area) && !draftHasCitation(draftProse) && !draftHasMention(draftProse);
      const start = plain ? (area?.selectionStart ?? caretRef.current.start) : caretRef.current.start;
      const end = plain ? (area?.selectionEnd ?? start) : caretRef.current.end;
      const next = insertDropAtCaret(draftProse, start, end, mime, raw);
      if (!next) return;
      caretRef.current = { start: next.caret, end: next.caret };
      setDraftCaret(next.caret);
      setPendingCaret(next.caret);
      onChangeProse(next.text);
      return;
    }

    if (types.includes('Files')) {
      const stagedFiles = Array.from(event.dataTransfer?.files ?? []);
      if (stagedFiles.length === 0) return;
      const paths = stagedFiles
        .map((file) => (file as File & { path?: string }).path)
        .filter((path): path is string => Boolean(path));
      if (paths.length > 0) onStagePaths(paths);
      else onStageFiles(stagedFiles);
    }
  };

  const measuredLength = citationSendLength(expandBrowserContext(prompt));
  const draftOverLimit = measuredLength > 120_000;
  const hasBrowserContext = browserContextItems.length > 0;
  const canSend =
    !draftOverLimit && Boolean(draftProse.trim() || hasBrowserContext || attachments.length > 0);

  const composerPlaceholder = isVoiceModeActive
    ? t('placeholderVoiceMode')
    : running
    ? agentName || onQueue || onSteer
      ? t('placeholderRunningFollowUp')
      : t('placeholderRunningWait')
    : agentName
    ? t('placeholderAgentMessage', { agentName })
    : threadPlan
    ? t('placeholderPlanMode')
    : threadMode === 'fullAccess'
    ? t('placeholderFullAccess')
    : threadMode === 'readOnly'
    ? t('placeholderReadOnly')
    : t('placeholderDefault');

  const onComposerCopy = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const field = event.currentTarget;
    const fullField = field.value === draftProse;
    const start = fullField ? (field.selectionStart ?? 0) : caretRef.current.start;
    const end = fullField ? (field.selectionEnd ?? start) : caretRef.current.end;
    const selected = draftProse.slice(start, end);
    if (draftHasMention(selected)) {
      event.preventDefault();
      writeMentionClipboard(event.clipboardData, selected);
      return;
    }
    if (!draftHasCitation(selected)) return;
    event.preventDefault();
    writeCitationClipboard(event.clipboardData, selected);
  };

  const onComposerPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = event.clipboardData;
    if (!dt) return;

    let pasteFiles: File[] = Array.from(dt.files ?? []);
    if (pasteFiles.length === 0 && dt.items) {
      const itemFiles = Array.from(dt.items)
        .filter((item) => item.kind === 'file' || item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      if (itemFiles.length > 0) pasteFiles = itemFiles;
    }
    if (pasteFiles.length > 0) {
      event.preventDefault();
      onStageFiles(pasteFiles);
      return;
    }

    const mentioned = readMentionClipboard(dt);
    const kite = mentioned ?? readCitationClipboard(dt);
    if (kite) {
      event.preventDefault();
      const field = event.currentTarget;
      const fullField = !draftHasCitation(draftProse) || field.value === draftProse;
      const start = fullField ? (field.selectionStart ?? draftProse.length) : caretRef.current.start;
      const end = fullField ? (field.selectionEnd ?? start) : caretRef.current.end;
      const next = `${draftProse.slice(0, start)}${kite}${draftProse.slice(end)}`;
      const caret = start + kite.length;
      caretRef.current = { start: caret, end: caret };
      setPendingCaret(caret);
      onChangeProse(next);
      return;
    }

    if (typeof dt.getData !== 'function') return;
    const text = dt.getData('text/plain');
    if (!text) return;
    const flags = event.nativeEvent as { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };
    const forceInline = Boolean((flags.ctrlKey || flags.metaKey) && flags.shiftKey);
    const bytes = new TextEncoder().encode(text).length;
    if (!pasteBecomesFile(bytes, measuredLength, text.length, forceInline)) return;
    event.preventDefault();
    onStageFiles([new File([text], 'pasted-text.txt', { type: 'text/plain' })]);
  };

  const deliverDraft = (mode: 'send' | 'queue' | 'steer') => {
    if (isVoiceModeActive && (draftProse.trim() || hasBrowserContext)) {
      const text = expandBrowserContext(expandMentions(expandCitations(prompt))).trim();
      const mappedAttachments = attachments.map((att) => ({
        id: att.resourceId,
        name: att.path ?? att.resourceId,
        path: att.path ?? undefined,
        kind: att.mimeType ?? undefined,
      }));
      onChangePrompt('');
      const now = Date.now();
      const batcher = inCallTextBatcherRef.current;
      if (batcher && (batcher.hasPending() || now - lastVoiceSubmitAtRef.current < 250)) {
        lastVoiceSubmitAtRef.current = now;
        batcher.enqueue(text, mappedAttachments, now);
        return;
      }
      lastVoiceSubmitAtRef.current = now;
      if (onSendVoiceTurn) {
        onSendVoiceTurn(text);
      } else {
        onSend();
      }
      return;
    }

    const compactionCapability = resolveCompactionCapability(threadProvider, availableCommands);
    const command = resolveSessionCommand(draftProse, threadProvider, undefined, availableCommands);
    if (command.kind === 'compact') {
      if (onCompact) {
        onChangePrompt('');
        onCompact(command.instructions);
        return;
      }
      if (!compactionCapability.supported) {
        onChangePrompt('');
        return;
      }
    }
    if (command.kind === 'refuse-compact' && !compactionCapability.supported) {
      setCompactNoticeUnsupported(true);
      onChangePrompt('');
      return;
    }
    if (command.kind === 'arm-clear') {
      setNewSessionArmed(true);
      onChangePrompt('');
      return;
    }
    if (command.kind === 'learn') {
      if (mode === 'steer' && (onSteer || onQueue)) {
        const steerTarget = onSteer ?? onQueue!;
        const result = steerTarget(command.prompt, attachments);
        if (result != null && typeof (result as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(result).then(
            (ok) => {
              if (ok !== false) onChangePrompt('');
            },
            (err) => {
              console.warn('[ChatComposer] /learn steer failed:', err);
            },
          );
        } else if ((result as unknown) !== false) {
          onChangePrompt('');
        }
        return;
      }
      if (mode === 'queue' && onQueue) {
        onQueue(command.prompt, attachments);
        onChangePrompt('');
        return;
      }
      if (pendingLearnTimerRef.current !== null) {
        window.clearTimeout(pendingLearnTimerRef.current);
        pendingLearnTimerRef.current = null;
      }
      const seq = ++learnSeqRef.current;
      pendingLearnSendRef.current = command.prompt;
      onChangePrompt(command.prompt);
      pendingLearnTimerRef.current = window.setTimeout(() => {
        pendingLearnTimerRef.current = null;
        if (learnSeqRef.current === seq && pendingLearnSendRef.current === command.prompt) {
          pendingLearnSendRef.current = null;
          dispatchNormalSend();
        }
      }, 0);
      return;
    }
    const trimmedPrompt = draftProse.trim();
    if (/^\/model(?:\s|$)/i.test(trimmedPrompt)) {
      const arg = trimmedPrompt.replace(/^\/model\s*/i, '').trim();
      if (arg) {
        const needle = arg.toLowerCase();
        const candidates: Array<{ id: string; label: string }> = [
          ...(declaration.models ?? []).map((m) => ({ id: m.id, label: m.label })),
          ...models.map((m) => ({ id: m, label: m })),
        ];
        const matched =
          candidates.find((c) => c.id.toLowerCase() === needle || c.label.toLowerCase() === needle) ??
          candidates.find((c) => c.id.toLowerCase().includes(needle) || c.label.toLowerCase().includes(needle));
        if (matched) {
          onUpdateConfig({ model: matched.id });
          setCommandNoticeModel(matched.label || matched.id);
          onChangePrompt('');
          return;
        }
      }
      onChangePrompt('');
      openModelPicker();
      return;
    }
    if (slashIntent(draftProse, threadProvider) === 'side') {
      const rawQuestion = trimmedPrompt.replace(/^\/(side|btw)\s*/i, '').trim();
      const question = rawQuestion || trimmedPrompt;
      setSideQuestion(question);
      setSideAnswer(null);
      setSideError(null);
      window.dispatchEvent(new CustomEvent('kite:side-chat', { detail: { threadId, question } }));
      onChangePrompt('');
      if (rawQuestion && threadId) {
        const seq = ++sideSeqRef.current;
        setSideBusy(true);
        void askThreadSideQuestion(threadId, rawQuestion)
          .then((res) => {
            if (sideSeqRef.current !== seq) return;
            const answerText = typeof res?.answer === 'string' ? res.answer.trim() : '';
            if (answerText) {
              setSideAnswer(answerText);
            }
          })
          .catch((err: unknown) => {
            if (sideSeqRef.current !== seq) return;
            const msg =
              err instanceof Error && err.message.trim()
                ? err.message
                : typeof err === 'string' && err.trim()
                  ? err
                  : 'Side question query failed.';
            console.warn('[ChatComposer] askThreadSideQuestion failed:', err);
            setSideError(msg);
          })
          .finally(() => {
            if (sideSeqRef.current === seq) {
              setSideBusy(false);
            }
          });
      }
      return;
    }
    if (isNativeSwarmCommand(draftProse, threadProvider)) {
      openSidecarInRightDock({
        sidecarId: NATIVE_SWARM_SIDECAR_ID,
        title: t('swarmTitle'),
        workspaceId: threadWorkspaceId ?? null,
      });
    } else if (isCrossProviderSwarmCommand(draftProse, threadProvider) && threadId) {
      openSubagentInRightDock({
        threadId,
        mode: 'swarm',
        workspaceId: threadWorkspaceId ?? null,
      });
    }
    const hasDraftPayload = Boolean(draftProse.trim() || hasBrowserContext || attachments.length > 0);
    if (editingQueuedId && onQueue && hasDraftPayload) {
      onQueue(expandBrowserContext(expandMentions(expandCitations(prompt))), attachments);
      return;
    }
    if (mode === 'steer' && (onSteer || onQueue) && hasDraftPayload) {
      const steerTarget = onSteer ?? onQueue!;
      const result = steerTarget(expandBrowserContext(expandMentions(expandCitations(prompt))), attachments);
      if (result != null && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).then(
          (ok) => {
            if (ok !== false) onChangePrompt('');
          },
          () => {}
        );
      } else if ((result as unknown) !== false) {
        onChangePrompt('');
      }
      return;
    }
    if (mode === 'queue' && onQueue && hasDraftPayload) {
      onQueue(expandBrowserContext(expandMentions(expandCitations(prompt))), attachments);
      onChangePrompt('');
      return;
    }
    const fresh = consumeFreshContext(newSessionArmed);
    setNewSessionArmed(fresh.armed);
    if (fresh.freshContext && onFreshContext) {
      const result = onFreshContext();
      if (result != null && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).then(
          () => {
            onSend();
          },
          (err) => {
            console.warn('[ChatComposer] onFreshContext failed before send:', err);
            onSend();
          },
        );
        return;
      }
    }
    if (resolvedExecutionHostNodeId && !onExecutionHostChange && draftProse.trim()) {
      const targetNodeId = resolvedExecutionHostNodeId;
      const expandedPrompt = expandBrowserContext(expandMentions(expandCitations(prompt))).trim();
      if (expandedPrompt) {
        onChangePrompt('');
        void (async () => {
          try {
            let entry = remoteNodeStore.getNodeEntry(targetNodeId);
            if (!entry || entry.workspaces.length === 0) {
              entry = await remoteNodeStore.bootstrapNode(targetNodeId, { force: true });
            }
            const localBase = normalizeWorkspaceBasename(threadWorkspaceId ?? null);
            const matchedWs =
              (localBase
                ? entry?.workspaces.find(
                    (ws) =>
                      normalizeWorkspaceBasename(ws.path) === localBase ||
                      normalizeWorkspaceBasename(ws.displayName) === localBase ||
                      normalizeWorkspaceBasename(ws.name) === localBase
                  )
                : null) ?? entry?.workspaces[0];
            const created = await remoteNodeCreateThread(targetNodeId, {
              kind: 'general',
              ...(matchedWs?.id ? { workspaceId: matchedWs.id } : {}),
              ...(threadProvider ? { provider: threadProvider } : {}),
              ...(threadModel ? { model: threadModel } : {}),
              ...(threadMode ? { mode: threadMode } : {}),
            });
            const createdId =
              typeof created?.id === 'string' && created.id.trim() ? created.id.trim() : '';
            if (createdId) {
              remoteNodeStore.upsertThreadDetail(targetNodeId, created, { clearDelta: true });
              void remoteNodeSendMessage(targetNodeId, {
                threadId: createdId,
                prompt: expandedPrompt,
                ...(threadProvider ? { provider: threadProvider } : {}),
                ...(threadModel ? { model: threadModel } : {}),
                ...(threadMode ? { mode: threadMode } : {}),
              }).catch((err) => {
                console.warn('[ChatComposer] Failed to send initial remote thread prompt:', err);
              });
              setInternalExecutionHostNodeId(null);
              openRemoteThread({
                nodeId: targetNodeId,
                workspaceId: created.workspaceId ?? matchedWs?.id,
                threadId: createdId,
              });
              return;
            }
          } catch (err) {
            console.warn('[ChatComposer] Failed to launch thread on remote node:', err);
          }
          onChangePrompt(prompt);
        })();
        return;
      }
    }
    onSend();
  };

  const menuInstanceId = useId();
  const commandListboxId = `composer-command-menu-${menuInstanceId}`;
  const mentionListboxId = `composer-mention-menu-${menuInstanceId}`;

  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [dismissedMentionKey, setDismissedMentionKey] = useState<string | null>(null);

  const mentionQuery = mentionQueryAt(draftProse, draftCaret);
  const mentionKey = mentionQuery ? `${mentionQuery.start}:${mentionQuery.query}` : null;
  const mentionRows = mentionQuery
    ? filterMentionMenu(mentionQuery.query, { files, folders, threads, models, agents })
    : [];
  const mentionOpen = Boolean(
    mentionQuery && mentionRows.length > 0 && dismissedMentionKey !== mentionKey
  );
  const clampedMentionIdx =
    mentionRows.length > 0 ? Math.min(mentionActiveIdx, mentionRows.length - 1) : 0;

  useEffect(() => {
    setMentionActiveIdx(0);
    setDismissedMentionKey(null);
  }, [mentionKey]);

  const [commandActiveIdx, setCommandActiveIdx] = useState(0);
  const [dismissedCommandKey, setDismissedCommandKey] = useState<string | null>(null);

  const commandTrigger = commandQueryAt(draftProse, draftCaret);
  const commandKey = commandTrigger
    ? `${commandTrigger.trigger}:${commandTrigger.start}:${commandTrigger.position}:${commandTrigger.query}`
    : null;
  const commandItems = commandTrigger
    ? buildCommandMenuItems({
        trigger: commandTrigger.trigger,
        query: commandTrigger.query,
        position: commandTrigger.position,
        provider: threadProvider,
        skills,
        providerCommands: availableCommands,
        locale,
      })
    : [];
  const commandOpen = Boolean(
    commandTrigger &&
      commandItems.length > 0 &&
      dismissedCommandKey !== commandKey &&
      !mentionOpen,
  );
  const clampedCommandIdx =
    commandItems.length > 0 ? Math.min(commandActiveIdx, commandItems.length - 1) : 0;

  useEffect(() => {
    setCommandActiveIdx(0);
    setDismissedCommandKey((prev) => (prev !== null && prev === commandKey ? prev : null));
  }, [commandKey]);

  const restoreEditorFocus = (caret: number) => {
    caretRef.current = { start: caret, end: caret };
    setDraftCaret(caret);
    setPendingCaret(caret);
  };

  const pickCommand = (item: CommandMenuItem, source: 'enter' | 'tab' | 'click') => {
    const range = commandTrigger ?? { start: 0, end: draftProse.length };
    if (source === 'tab') {
      const insertion = item.immediate ? item.insertText : `${item.insertText} `;
      const next = replaceCommandToken(draftProse, range, insertion);
      setCommandActiveIdx(0);
      let nextDismissedKey: string | null = null;
      if (item.immediate) {
        const nextTrigger = commandQueryAt(next.nextText, next.nextCaret);
        nextDismissedKey = nextTrigger
          ? `${nextTrigger.trigger}:${nextTrigger.start}:${nextTrigger.position}:${nextTrigger.query}`
          : null;
      }
      setDismissedCommandKey(nextDismissedKey);
      restoreEditorFocus(next.nextCaret);
      onChangeProse(next.nextText);
      return;
    }

    if (item.kind === 'command' && (item.insertText === '/clear' || item.insertText === '/new')) {
      setNewSessionArmed(true);
      setCommandActiveIdx(0);
      setDismissedCommandKey(null);
      restoreEditorFocus(0);
      onChangePrompt('');
      return;
    }

    if (item.kind === 'command' && (item.insertText === '/compact' || item.insertText === '/compress')) {
      setCommandActiveIdx(0);
      setDismissedCommandKey(null);
      if (onCompact) {
        onCompact();
        restoreEditorFocus(0);
        onChangePrompt('');
        return;
      }
      onSend();
      return;
    }

    if (item.kind === 'command' && item.insertText === '/model') {
      const next = replaceCommandToken(draftProse, range, '');
      setCommandActiveIdx(0);
      setDismissedCommandKey(null);
      caretRef.current = { start: next.nextCaret, end: next.nextCaret };
      setDraftCaret(next.nextCaret);
      onChangeProse(next.nextText);
      openModelPicker();
      return;
    }

    const next = replaceCommandToken(draftProse, range, `${item.insertText} `);
    setCommandActiveIdx(0);
    setDismissedCommandKey(null);
    restoreEditorFocus(next.nextCaret);
    onChangeProse(next.nextText);
  };

  const activeMenuControlsId = commandOpen
    ? commandListboxId
    : mentionOpen
      ? mentionListboxId
      : undefined;
  const activeMenuDescendantId = commandOpen
    ? `${commandListboxId}-opt-${clampedCommandIdx}`
    : mentionOpen
      ? `${mentionListboxId}-opt-${clampedMentionIdx}`
      : undefined;

  const pickMention = (row: (typeof mentionRows)[number]) => {
    if (!mentionQuery) return;
    const next = insertMentionAtCaret(draftProse, mentionQuery.start, draftCaret, {
      kind: row.kind,
      id: row.id,
      label: row.label,
    });
    caretRef.current = { start: next.caret, end: next.caret };
    setDraftCaret(next.caret);
    setPendingCaret(next.caret);
    setMentionActiveIdx(0);
    setDismissedMentionKey(null);
    onChangeProse(next.text);
  };

  const onComposerKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.nativeEvent as { isComposing?: boolean }).isComposing) return;
    const field = event.currentTarget;
    const fullField = field.value === draftProse;
    if (fullField && (event.key === 'Backspace' || event.key === 'Delete') && isPlainKey(event)) {
      const deleted = deleteComposerChipKey(
        draftProse,
        field.selectionStart ?? 0,
        field.selectionEnd ?? 0,
        event.key,
      );
      if (deleted) {
        event.preventDefault();
        caretRef.current = { start: deleted.caret, end: deleted.caret };
        setPendingCaret(deleted.caret);
        onChangeProse(deleted.text);
        return;
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (draftProse.trim() || hasBrowserContext) {
        const next = stashDraft(stashes, prompt, Date.now());
        setStashes(next.entries);
        setStashFileNotice(null);
        if (next.cleared) onChangePrompt('');
      } else {
        const entry = stashes.length === 1 ? stashes[0] : null;
        const fileRestore = entry ? stashFileRestorable(entry, Date.now(), stashEnvironment) : null;
        const restored = restoreStash(stashes);
        setStashes(restored.entries);
        setStashFileNotice(fileRestore);
        if (restored.text) onChangePrompt(restored.text);
      }
      return;
    }
    if (editingQueuedId && event.key === 'Escape' && onCancelQueueEdit) {
      event.preventDefault();
      onCancelQueueEdit();
      return;
    }
    if (commandOpen) {
      if (event.key === 'ArrowDown' && isPlainKey(event)) {
        event.preventDefault();
        setCommandActiveIdx((prev) => (prev + 1) % commandItems.length);
        return;
      }
      if (event.key === 'ArrowUp' && isPlainKey(event)) {
        event.preventDefault();
        setCommandActiveIdx((prev) => (prev - 1 + commandItems.length) % commandItems.length);
        return;
      }
      if (event.key === 'Escape' && isPlainKey(event)) {
        event.preventDefault();
        setDismissedCommandKey(commandKey);
        return;
      }
      if (event.key === 'Tab' && isPlainKey(event)) {
        event.preventDefault();
        const chosen = commandItems[clampedCommandIdx];
        if (chosen) pickCommand(chosen, 'tab');
        return;
      }
      if (event.key === 'Enter' && isPlainKey(event)) {
        event.preventDefault();
        const chosen = commandItems[clampedCommandIdx];
        if (chosen) pickCommand(chosen, 'enter');
        return;
      }
    }
    if (mentionOpen) {
      if (event.key === 'ArrowDown' && isPlainKey(event)) {
        event.preventDefault();
        setMentionActiveIdx((prev) => (prev + 1) % mentionRows.length);
        return;
      }
      if (event.key === 'ArrowUp' && isPlainKey(event)) {
        event.preventDefault();
        setMentionActiveIdx((prev) => (prev - 1 + mentionRows.length) % mentionRows.length);
        return;
      }
      if (
        (event.key === 'Enter' || event.key === 'Tab') &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        const chosen = mentionRows[clampedMentionIdx];
        if (chosen) pickMention(chosen);
        return;
      }
      if (event.key === 'Escape' && isPlainKey(event)) {
        event.preventDefault();
        setDismissedMentionKey(mentionKey);
        return;
      }
    }
    if (
      event.altKey &&
      event.key === 'ArrowUp' &&
      !draftProse.trim() &&
      !hasBrowserContext &&
      attachments.length === 0 &&
      onEditLastQueued
    ) {
      event.preventDefault();
      onEditLastQueued();
      return;
    }
    if (handleHistoryKey(event)) return;

    if (event.key === 'Backspace' && !draftProse && !composerValue && isPlainKey(event)) {
      if (browserContextItems.length > 0) {
        event.preventDefault();
        onChangePrompt(removeBrowserContextAt(prompt, browserContextItems.length - 1));
        return;
      }
      if (attachments.length > 0) {
        event.preventDefault();
        onRemoveAttachment(attachments[attachments.length - 1].resourceId);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (isVoiceModeActive) {
        if (!draftProse.trim() && !hasBrowserContext) return;
        deliverDraft('send');
        return;
      }
      if (!canSend) return;
      resetPromptHistory();
      const keyAction = resolvePrimaryAction({
        running,
        draftEmpty: !draftProse.trim() && !hasBrowserContext && attachments.length === 0,
        paused,
        steerSupported: Boolean(onSteer),
        defaultFollowUp,
        flip: Boolean(event.ctrlKey || event.metaKey),
      });
      deliverDraft(
        editingQueuedId && onQueue
          ? 'queue'
          : keyAction === 'steer' && onSteer
          ? 'steer'
          : keyAction === 'queue' && onQueue
          ? 'queue'
          : 'send'
      );
    }
  };

  return (
    <div
      className="kite-composer-shell"
      style={{ boxSizing: 'border-box' }}
    >
      <ComposerTopDock
        threadId={threadId}
        threadMode={threadMode}
        pendingApproval={pendingApproval}
        approvalDisplay={approvalDisplay}
        approvalPlacement={approvalPlacement}
        onChangeApprovalPlacement={onChangeApprovalPlacement}
        onJumpToApproval={onJumpToApproval}
        onApprovalDecision={onApprovalDecision}
        compactNoticeUnsupported={compactNoticeUnsupported}
        compactUnsupportedLabel={t('compactUnsupportedNotice')}
        commandNoticeModel={commandNoticeModel}
        modelSwitchedLabel={commandNoticeModel ? t('modelSwitchedTo', { model: commandNoticeModel }) : ''}
        newSessionArmed={newSessionArmed}
        newSessionArmedLabel={t('newSessionArmed')}
        newSessionArmedDetailLabel={t('newSessionArmedDetail')}
        dismissLabel={t('dismiss')}
        onDismissNewSession={() => setNewSessionArmed(false)}
        changedFiles={changedFiles}
        changedFilesWorkspaceName={changedFilesWorkspaceName ?? threadWorkspaceName}
        onOpenTurnDiff={onOpenTurnDiff}
        onOpenChangedFile={onOpenChangedFile}
        queuedRunsSlot={queuedRunsSlot}
        reduceMotion={reduceMotion}
      />

      {/* Tier 1: Main Floating Card */}
      <div
        className="kite-composer-glow-stage"
        data-voice-active={isVoiceModeActive ? 'true' : undefined}
        data-voice-state={
          !isVoiceModeActive
            ? undefined
            : isVoiceMutedOrPaused
              ? 'muted'
              : isVoiceSpeaking
                ? 'speaking'
                : 'idle'
        }
      >
        <ComposerSurface.Main
        className={isVoiceModeActive ? 'kite-composer-main--voice-active' : undefined}
        onDragOver={(event) => {
          const kind = getDropKind(event);
          if (kind !== null) {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setDropKind(kind);
          }
        }}
        onDragLeave={(e) => {
          const rel = e.relatedTarget;
          if (rel instanceof Node && e.currentTarget.contains(rel)) return;
          setDropKind(null);
        }}
        onDrop={handleDrop}
      >
        {/* Browser context pills */}
        <BrowserContextPills
          variant="composer"
          items={browserContextItems}
          onRemove={(index) => onChangePrompt(removeBrowserContextAt(prompt, index))}
        />

        {/* Attachment chips */}
        <ComposerAttachments
          attachments={attachments}
          workspaceId={threadWorkspaceId}
          onRemoveAttachment={onRemoveAttachment}
        />

        {commandOpen && commandTrigger ? (
          <ComposerCommandMenu
            items={commandItems}
            activeIndex={clampedCommandIdx}
            onHoverIndex={setCommandActiveIdx}
            onPickItem={(item) => pickCommand(item, 'click')}
            listboxId={commandListboxId}
            mode={commandTrigger.trigger === '$' ? 'skill' : 'command'}
          />
        ) : null}
        {mentionOpen ? (
          <div id={mentionListboxId} className="composer-command-menu rounded-card" role="listbox" aria-label={t('mentionsAria')}>
            {mentionRows.map((row, idx) => {
              const isSelected = idx === clampedMentionIdx;
              return (
                <button
                  key={`${row.kind}:${row.id}`}
                  id={`${mentionListboxId}-opt-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-mention-kind={row.kind}
                  className={
                    isSelected
                      ? 'composer-command-menu__option composer-command-menu__option--active'
                      : 'composer-command-menu__option'
                  }
                  onMouseEnter={() => setMentionActiveIdx(idx)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickMention(row)}
                >
                  <span className="composer-command-menu__row">
                    {row.kind === 'folder' ? (
                      <FolderIcon
                        size={13}
                        className="composer-mention-icon composer-mention-icon--folder"
                        aria-hidden="true"
                      />
                    ) : row.kind === 'file' ? (
                      <FileCodeIcon
                        size={13}
                        className="composer-mention-icon composer-mention-icon--file"
                        aria-hidden="true"
                      />
                    ) : null}
                    <span className="composer-mention-label">{row.menuLabel}</span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
        {stashFileNotice === 'attach-again' ? (
          <button type="button" onClick={() => onPickAttachments()}>
            {t('attachAgain')}
          </button>
        ) : null}
        {stashFileNotice === 'wrong-environment' ? (
          <p role="status">{t('uploadedFilesStayInEnv')}</p>
        ) : null}
        {sideQuestion ? (
          <p className="chat-note-row" role="status">
            {t('sideLabel', { question: sideQuestion })}
          </p>
        ) : null}
        {sideBusy ? (
          <p className="chat-note-row" role="status">
            Checking thread context...
          </p>
        ) : null}
        {sideError ? (
          <div
            className="chat-note-row"
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              color: 'var(--danger-ink, var(--status-failed))',
            }}
          >
            <span>{sideError}</span>
            <button
              type="button"
              className="px-2"
              style={{
                height: 'var(--vl-control-sm)',
                borderRadius: 'var(--control-radius)',
              }}
              onClick={() => setSideError(null)}
            >
              {t('dismiss')}
            </button>
          </div>
        ) : null}
        {sideAnswer ? (
          <div
            className="rounded-card px-2.5 py-2 mb-1.5 border border-[var(--block-stroke)]"
            role="status"
            aria-label="Ephemeral side answer"
            style={{
              background: 'var(--glass-field-bg, var(--chip-fill))',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: '8px',
              fontSize: 'var(--text-caption, 12px)',
              color: 'var(--text-primary)',
            }}
          >
            <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{sideAnswer}</span>
            <button
              type="button"
              className="px-2 shrink-0"
              style={{
                height: 'var(--vl-control-sm)',
                borderRadius: 'var(--control-radius)',
              }}
              onClick={() => {
                setSideQuestion(null);
                setSideAnswer(null);
              }}
            >
              {t('close')}
            </button>
          </div>
        ) : null}

        {/* Textarea Input */}
        {draftHasCitation(draftProse) || draftHasMention(draftProse) ? (
          <CitationDraftEditor
            prompt={draftProse}
            onChange={onChangeProse}
            onKeyDown={onComposerKeyDown}
            onPaste={onComposerPaste}
            onCopy={onComposerCopy}
            pendingCaret={pendingCaret}
            onPendingCaretApplied={() => setPendingCaret(null)}
            onCaret={setPendingCaret}
            onDraftCaret={setDraftCaret}
            caretRef={caretRef}
            testId={agentName ? 'agent-chat-input' : undefined}
            ariaExpanded={commandOpen || mentionOpen}
            ariaControls={activeMenuControlsId}
            ariaActiveDescendant={activeMenuDescendantId}
          />
        ) : (
          <textarea
            ref={textareaRef}
            data-testid={agentName ? 'agent-chat-input' : undefined}
            data-drop-targeted={dropKind !== null ? true : undefined}
            aria-autocomplete="list"
            aria-expanded={commandOpen || mentionOpen}
            aria-controls={activeMenuControlsId}
            aria-activedescendant={activeMenuDescendantId}
            value={composerValue}
            onPaste={onComposerPaste}
            onCopy={onComposerCopy}
            onChange={(event) => {
              const rawStart = event.target.selectionStart ?? event.target.value.length;
              const rawEnd = event.target.selectionEnd ?? rawStart;
              const start = showLiveSpeech ? Math.min(rawStart, draftProse.length) : rawStart;
              const end = showLiveSpeech ? Math.min(rawEnd, draftProse.length) : rawEnd;
              caretRef.current = { start, end };
              setDraftCaret(start);
              commitComposerValue(event.target.value);
            }}
            onKeyDown={onComposerKeyDown}
            onSelect={(event) => {
              const rawStart = event.currentTarget.selectionStart ?? 0;
              const rawEnd = event.currentTarget.selectionEnd ?? rawStart;
              const start = showLiveSpeech ? Math.min(rawStart, draftProse.length) : rawStart;
              const end = showLiveSpeech ? Math.min(rawEnd, draftProse.length) : rawEnd;
              caretRef.current = { start, end };
              setDraftCaret(start);
            }}
            placeholder={composerPlaceholder}
            rows={2}
            className="kite-composer-textarea"
          />
        )}

        {/* Drop Hint */}
        {dropKind && (
          <span className="absolute top-2 right-2 px-2.5 py-0.5 rounded-full bg-primary text-white text-2xs font-semibold pointer-events-none z-20">
            {dropKind === 'mention'
              ? t('dropToMention')
              : dropKind === 'prompt'
              ? t('dropToInsertPrompt')
              : t('dropToAttach')}
          </span>
        )}

        {/* Mod Toolbar Slot (`composer.toolbar`, 0px when unused) */}
        {!isVoiceModeActive && (
          <ComposerModToolbar threadId={threadId} workspaceId={threadWorkspaceId} />
        )}

        {/* Footer Bar */}
        {isVoiceModeActive ? (
          <VoiceModeFooterBar
            threadId={threadId}
            hasDraftText={Boolean(draftProse.trim() || hasBrowserContext)}
            onSendDraft={() => deliverDraft('send')}
            onEndSession={() => voice.stopSession()}
            startedAt={voice.startedAt}
            playbackSpeed={voicePlaybackSpeed}
            onChangePlaybackSpeed={handleChangeVoiceSpeed}
            micFlatlined={Boolean((voice as any).micFlatlined)}
            onReconnectMic={() => {
              voice.setMicMuted(true);
              setTimeout(() => voice.setMicMuted(false), 60);
            }}
          />
        ) : (
          <div
            ref={footerRef}
            className={`kite-composer-footer${
              threadProvider === 'antigravity' &&
              isAntigravityOrchestratorModel(threadModel) &&
              declaration.orchestrator
                ? ' kite-composer-footer--wrap'
                : ''
            }`}
          >
            {/* Left Controls */}
            <ComposerConfigControls
              threadProvider={threadProvider}
              threadModel={threadModel}
              threadEffort={threadEffort}
              threadOrchestrator={threadOrchestrator}
              threadAgent={threadAgent}
              threadPlan={threadPlan}
              threadMode={threadMode}
              threadConnectionId={threadConnectionId}
              declaration={declaration}
              running={running}
              catalogState={catalogState}
              connectionCandidates={connectionCandidates}
              ensureDynamicModels={ensureDynamicModels}
              isRefreshingModels={isRefreshingModels}
              onRefreshModels={onRefreshModels}
              onUpdateConfig={onUpdateConfig}
              onSelectConnection={onSelectConnection}
            />

            <HostSelectorPill
              selectedNodeId={resolvedExecutionHostNodeId}
              onSelectNodeId={handleSelectExecutionHost}
              disabled={running}
            />

            {/* Right Actions */}
            <div className="kite-composer-footer-right">
              {/* Context Occupancy Ring & Compaction Popover */}
              <ComposerContextRing
                threadId={threadId}
                provider={threadProvider}
                model={threadModel}
                usage={threadUsage}
                threadContextUsage={threadContextUsage}
                compactionCheckpoint={compactionCheckpoint}
                contextWindowTokens={contextWindowTokens}
                items={threadItems}
                availableCommands={availableCommands}
                running={running}
                freshContextArmed={newSessionArmed}
                onCompact={onCompact}
                onFreshContext={onFreshContext ? () => setNewSessionArmed((prev) => !prev) : undefined}
              />

              {/* Attachment Button with Popover */}
              <AttachMenuPopover onPickAttachments={onPickAttachments} />

              {/* Dictation Button */}
              <ComposerDictationButton
                running={running}
                prompt={draftProse}
                onChangePrompt={onChangeProse}
                voice={voice}
              />

              {/* Voice Mode Button (S1, S7) */}
              <div className="kite-voice-trigger-wrap">
                {voice.voiceError ? (
                  <div
                    data-testid="voice-error-tip"
                    role="alert"
                    className="kite-voice-error-tip rounded-control"
                  >
                    <p className="kite-voice-error-tip__msg">{voice.voiceError.message}</p>
                    <div className="kite-voice-error-tip__actions">
                      {voice.voiceError.openPrivacySettings ? (
                        <button
                          type="button"
                          onClick={() => {
                            void invokeCommand('request_dictation_permission').catch((err) => {
                              console.warn('[ChatComposer] request_dictation_permission failed:', err);
                            });
                          }}
                          className="kite-voice-error-tip__btn rounded-xs"
                        >
                          {t('micPermission')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => voice.setVoiceError(null)}
                        aria-label={t('closeMicNoticeAria')}
                        className="kite-voice-error-tip__close rounded-xs"
                      >
                        {t('close')}
                      </button>
                    </div>
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    voice.setVoiceError(null);
                    if (onStartVoiceMode) {
                      onStartVoiceMode();
                      return;
                    }
                    voice.startSession(threadId, 'thread');
                  }}
                  data-voice-starting={voice.phase === 'starting' || undefined}
                  data-voice-error={Boolean(voice.voiceError) || undefined}
                  title={t('startVoiceSession')}
                  aria-label={t('startVoiceSession')}
                  className="chat-voice-mode-control size-8 rounded-control"
                >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 10v4" />
                  <path d="M8 6v12" />
                  <path d="M12 3v18" />
                  <path d="M16 7v10" />
                  <path d="M20 11v2" />
                </svg>
              </button>
              </div>

              {draftOverLimit && (
                <span className="text-2xs font-mono text-destructive px-1 select-none" role="status">
                  {measuredLength.toLocaleString()} / 120,000
                </span>
              )}

              {/* Send / Interrupt / Queue / Steer / Resume */}
              <ComposerPrimaryActionButton
                running={running}
                prompt={draftProse}
                attachmentsCount={attachments.length + browserContextItems.length}
                paused={paused}
                threadProvider={threadProvider}
                followUpFlip={followUpFlip}
                canSend={canSend}
                agentName={agentName}
                goal={goal}
                onGoalStop={onGoalStop}
                onStop={onStop}
                onSend={onSend}
                deliverDraft={deliverDraft}
                hasQueueHandler={Boolean(onQueue)}
                hasSteerHandler={Boolean(onSteer)}
                editingQueued={Boolean(editingQueuedId)}
              />
            </div>
          </div>
        )}
      </ComposerSurface.Main>
      <ComposerBotCompanion
        agentId={agentId}
        agentName={agentName}
        agentAvatar={agentAvatar}
        running={running}
        needsAttention={Boolean(pendingApproval)}
        hasError={companionHasError}
        isTyping={prompt.trim().length > 0}
        dockObstructed={Boolean(pendingApproval || changedFiles.length > 0 || queuedRunsSlot || isVoiceModeActive || compactNoticeUnsupported || commandNoticeModel || newSessionArmed)}
      />
      </div>

      {/* Tier 2: Recessed Lower Context Strip (draft-only; pops out cleanly once chat starts) */}
      <div className="kite-composer-context-strip-anchor">
        <AnimatePresence initial={false} mode="popLayout">
          {!hasStarted && (
            <ComposerContextStripMotion
              key="composer-context-strip"
              reduceMotion={reduceMotion}
            >
              <ComposerContextStrip
                currentBranch={threadBranch || 'main'}
                branches={branches}
                currentWorkspaceId={threadWorkspaceId}
                currentWorkspace={threadWorkspaceName || t('localWorkspaceShort')}
                unregisteredWorkingDir={unregisteredWorkingDir}
                workspaces={workspaces}
                onSelectBranch={onSwitchBranch}
                onCreateBranch={onCreateBranch}
                onSelectWorkspace={onSelectWorkspace}
                onAddFolderAsProject={onAddFolderAsProject}
              />
            </ComposerContextStripMotion>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
