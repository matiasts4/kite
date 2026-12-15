import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { Workspace } from '../../../types';
import { SelectMenu } from '../../ui/SelectMenu';
import { AgentLearningPanel } from './AgentLearningPanel';
import { PromptFootprintMeter } from './sections/PromptFootprintMeter';
import { AgentMemoryGraphView } from './sections/AgentMemoryGraphView';
import { PendingWritesQueuePanel } from './sections/PendingWritesQueuePanel';
import { AgentCalibrationSection } from './sections/AgentCalibrationSection';
import { translate, useMessages } from '../../../lib/i18n';
import { agentMemoryAutopilotMessages } from '../../../lib/i18n/messages/agentMemoryAutopilot';
import './agent-home.css';
import {
  AgentHomeSnapshot,
  AgentMindDelta,
  AgentMindSnapshot,
  MemoryEntryMeta,
  MemoryTarget,
  MemoryTopicSummary,
  KnowledgePackDef,
  KnowledgePackSnapshot,
  KnowledgePackSearchMatch,
  MEMORY_DELIMITER,
  parseMemoryEntries,
  clusterMemory,
} from './types';
import { loadAgentMind, writeAgentMemory } from '../../../lib/ipc';
import {
  computeAgentMindTurnDelta,
  deleteAgentMemoryTopic,
  forgetAgentMemoryFact,
  listAgentMemoryTopics,
  loadAgentSoul,
  readAgentMemoryTopic,
  writeAgentMemoryTopic,
  writeAgentSoul,
} from '../../../lib/ipc/agentHome';

const STALE_MEMORY_MS = 14 * 24 * 60 * 60 * 1000;

export function normalizeMemoryKey(raw: string): string {
  const trimmed = raw.trim().replace(/^-+\s*/, '').trim();
  const stripped = trimmed.replace(/^(Decision|Convention|Constraint|Preference):\s*/i, '');
  return stripped
    .split(/[^a-zA-Z0-9]+/)
    .filter((s) => s.length > 0)
    .map((s) => s.toLowerCase())
    .join(' ')
    .slice(0, 160);
}

export function jaccardMemorySimilarity(a: string, b: string): number {
  const normA = normalizeMemoryKey(a);
  const normB = normalizeMemoryKey(b);
  const setA = new Set(normA ? normA.split(' ') : []);
  const setB = new Set(normB ? normB.split(' ') : []);
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

// Memory list thresholds
const USER_MEMORY_BUDGET = 1375;
const DEFAULT_AGENT_MEMORY_BUDGET = 2200;
const MAX_RAW_BYTE_SIZE = 262144; // 256 KB hard renderer boundary

function formatBudget(bytes: number): string {
  if (bytes < 1000) return String(bytes);
  const k = bytes / 1000;
  return `${Number.isInteger(k) ? k : k.toFixed(1)}k`;
}

function getUtf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

function countGraphemes(str: string): number {
  const intlAny = Intl as unknown as { Segmenter?: new (locales?: string | string[], options?: { granularity?: string }) => { segment: (input: string) => Iterable<unknown> } };
  if (typeof intlAny !== 'undefined' && typeof intlAny.Segmenter === 'function') {
    const segmenter = new intlAny.Segmenter(undefined, { granularity: 'grapheme' });
    let count = 0;
    for (const _ of segmenter.segment(str)) {
      count += 1;
    }
    return count;
  }
  return [...str].length;
}

function serializeMemoryEntries(entries: string[]): string {
  return entries
    .map((e) => e.trim())
    .filter((e) => e.length > 0)
    .join(MEMORY_DELIMITER);
}

function measureMemoryLength(rawText: string): number {
  return countGraphemes(serializeMemoryEntries(parseMemoryEntries(rawText)));
}

// Clean inline SVGs (no external icon dependencies, no emojis)
const BrainIcon: React.FC<{ size?: number; className?: string }> = ({ size = 16, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
    <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
    <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
    <path d="M17.599 6.5a3 3 0 0 0 .399-1.375" />
    <path d="M6.002 5.125A3 3 0 0 0 6.401 6.5" />
    <path d="M3.477 10.878a4 4 0 0 0 .025.244" />
    <path d="M20.498 11.122a4 4 0 0 0 .025-.244" />
    <path d="M5.997 18.875a4 4 0 0 0 .866 1.13" />
    <path d="M17.137 20.005a4 4 0 0 0 .866-1.13" />
  </svg>
);

const UserRoundIcon: React.FC<{ size?: number; className?: string }> = ({ size = 16, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <circle cx="12" cy="8" r="5" />
    <path d="M20 21a8 8 0 0 0-16 0" />
  </svg>
);

const ArrowUpIcon: React.FC<{ size?: number; className?: string }> = ({ size = 13, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <line x1="12" y1="19" x2="12" y2="5" />
    <polyline points="5 12 12 5 19 12" />
  </svg>
);

const PencilIcon: React.FC<{ size?: number; className?: string }> = ({ size = 11, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
  </svg>
);

const Trash2Icon: React.FC<{ size?: number; className?: string }> = ({ size = 11, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    <line x1="10" y1="11" x2="10" y2="17" />
    <line x1="14" y1="11" x2="14" y2="17" />
  </svg>
);

const RotateCcwIcon: React.FC<{ size?: number; className?: string }> = ({ size = 11, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <polyline points="1 4 1 10 7 10" />
    <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
  </svg>
);

const AlertTriangleIcon: React.FC<{ size?: number; className?: string }> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

export interface WriteAgentMemoryArgs {
  agentId: string;
  target: MemoryTarget;
  text: string;
  editKind: 'structured' | 'rawBuilderEdit';
  expectedRevision: string;
  confirmedByBuilder: true;
}

export interface AgentMemoryTabProps {
  agentId?: string;
  agentName?: string;
  mind: AgentMindSnapshot | null;
  workspaceId?: string | null;
  workspaces?: Workspace[];
  placeDisplayNames?: string[];
  memoryTarget?: MemoryTarget;
  setMemoryTarget?: (target: MemoryTarget) => void;
  memoryBudget?: number | null;
  memorySaving?: boolean;
  lastDeletedEntry?: { target: MemoryTarget; index: number; text: string } | null;
  onSaveRawMemory?: (draft: string) => Promise<void>;
  onAddMemoryNote?: (text: string) => Promise<void>;
  onSaveInlineEntry?: (index: number, draft: string) => Promise<void>;
  onDeleteEntry?: (index: number, text: string) => Promise<void>;
  onUndoDeleteEntry?: () => Promise<void>;
  // Optional memory controls
  profile?: { id: string; name: string; memoryBudget?: number | null };
  readOnly?: boolean;
  saving?: boolean;
  error?: string | null;
  successMessage?: string | null;
  onWrite?: (args: WriteAgentMemoryArgs) => Promise<boolean | void>;
  onMindUpdated?: (mind: AgentMindSnapshot) => void;
  initialView?: 'notes' | 'soul' | 'calibration' | 'topics' | 'packs' | 'learned' | 'graph';
  onOpenThread?: (threadId: string) => void;
}

export const AgentMemoryTab: React.FC<AgentMemoryTabProps> = ({
  agentId: agentIdProp,
  agentName: agentNameProp,
  mind: mindProp,
  workspaceId: workspaceIdProp = null,
  workspaces: workspacesProp = [],
  placeDisplayNames: _placeDisplayNamesProp,
  memoryTarget: memoryTargetProp,
  setMemoryTarget: setMemoryTargetProp,
  memoryBudget: memoryBudgetProp,
  memorySaving: memorySavingProp,
  lastDeletedEntry: lastDeletedEntryProp,
  onSaveRawMemory: onSaveRawMemoryProp,
  onAddMemoryNote: onAddMemoryNoteProp,
  onSaveInlineEntry: onSaveInlineEntryProp,
  onDeleteEntry: onDeleteEntryProp,
  onUndoDeleteEntry: onUndoDeleteEntryProp,
  profile,
  readOnly: readOnlyProp = false,
  saving: savingProp = false,
  error: errorProp = null,
  successMessage: successMessageProp = null,
  onWrite: onWriteProp,
  onMindUpdated: onMindUpdatedProp,
  initialView,
  onOpenThread: onOpenThreadProp,
}) => {
  const { t } = useMessages(agentMemoryAutopilotMessages);
  const [internalTarget, setInternalTarget] = useState<MemoryTarget>('memory');
  const [memoryRoomView, setMemoryRoomView] = useState<
    'notes' | 'soul' | 'calibration' | 'topics' | 'packs' | 'learned' | 'graph'
  >(initialView ?? 'notes');
  const [newNoteText, setNewNoteText] = useState<string>('');
  const [duplicateAcknowledged, setDuplicateAcknowledged] = useState<boolean>(false);
  const [searchFilter, setSearchFilter] = useState<string>('');
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [metaOverride, setMetaOverride] = useState<Record<string, MemoryEntryMeta> | null>(null);
  const [editingEntry, setEditingEntry] = useState<{ index: number; draft: string; original: string } | null>(null);
  const [rawDraft, setRawDraft] = useState<string | null>(null);
  const [internalLastDeleted, setInternalLastDeleted] = useState<{ target: MemoryTarget; index: number; text: string } | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [localSaving, setLocalSaving] = useState<boolean>(false);
  const [localMind, setLocalMind] = useState<AgentMindSnapshot | null>(mindProp);

  // Agent Home state (SOUL.md, memory/*.md topics, Forget Fact, Turn Delta)
  const [soulSnapshot, setSoulSnapshot] = useState<AgentHomeSnapshot | null>(null);
  const [soulDraft, setSoulDraft] = useState<string>('');
  const [soulBusy, setSoulBusy] = useState<boolean>(false);
  const [soulError, setSoulError] = useState<string | null>(null);
  const [soulStatus, setSoulStatus] = useState<string | null>(null);
  const [turnDelta, setTurnDelta] = useState<AgentMindDelta | null>(null);

  const [topics, setTopics] = useState<MemoryTopicSummary[]>([]);
  const [maxTopicBytes, setMaxTopicBytes] = useState<number>(20480);
  const [selectedTopicSlug, setSelectedTopicSlug] = useState<string | null>(null);
  const [topicSlugInput, setTopicSlugInput] = useState<string>('');
  const [topicContentDraft, setTopicContentDraft] = useState<string>('');
  const [topicRevision, setTopicRevision] = useState<string | null>(null);
  const [topicBusy, setTopicBusy] = useState<boolean>(false);
  const [topicsError, setTopicsError] = useState<string | null>(null);
  const [topicStatus, setTopicStatus] = useState<string | null>(null);

  const [forgetQuery, setForgetQuery] = useState<string>('');
  const [forgetBusy, setForgetBusy] = useState<boolean>(false);
  const [forgetError, setForgetError] = useState<string | null>(null);
  const [forgetStatus, setForgetStatus] = useState<string | null>(null);

  const defaultRootChoice = useMemo(() => {
    if (workspaceIdProp && workspacesProp.some((w) => w.id === workspaceIdProp)) {
      return workspaceIdProp;
    }
    if (workspacesProp.length > 0) {
      return workspacesProp[0].id;
    }
    return '__custom__';
  }, [workspaceIdProp, workspacesProp]);

  // Knowledge Packs state
  const [knowledgeSnapshot, setKnowledgeSnapshot] = useState<KnowledgePackSnapshot | null>(null);
  const [editingPackId, setEditingPackId] = useState<string | null>(null);
  const [editingPackEnabled, setEditingPackEnabled] = useState<boolean>(true);
  const [packName, setPackName] = useState<string>('');
  const [selectedRootChoice, setSelectedRootChoice] = useState<string>(defaultRootChoice);
  const [packRoot, setPackRoot] = useState<string>('');
  const [packGlobs, setPackGlobs] = useState<string>('odd/tasks/*.md, docs/**');
  const [packBusy, setPackBusy] = useState<boolean>(false);
  const [packError, setPackError] = useState<string | null>(null);
  const [packSearchQuery, setPackSearchQuery] = useState<string>('');
  const [packSearchMatches, setPackSearchMatches] = useState<KnowledgePackSearchMatch[]>([]);
  const [packSearchChars, setPackSearchChars] = useState<number>(0);

  const activeMind = mindProp ?? localMind;
  const effectiveAgentName = profile?.name ?? agentNameProp ?? t('thisAgent');
  const effectiveAgentId = profile?.id ?? agentIdProp ?? activeMind?.agentId ?? '';
  const activeTarget = memoryTargetProp ?? internalTarget;

  useEffect(() => {
    if (!editingPackId && !packRoot.trim()) {
      setSelectedRootChoice(defaultRootChoice);
    }
  }, [defaultRootChoice, editingPackId, packRoot]);

  // Sync internal state when agent changes
  useEffect(() => {
    if (effectiveAgentId.length > 0) {
      if (setMemoryTargetProp) {
        setMemoryTargetProp('memory');
      } else {
        setInternalTarget('memory');
      }
      setNewNoteText('');
      setDuplicateAcknowledged(false);
      setSearchFilter('');
      setMetaOverride(null);
      setEditingEntry(null);
      setRawDraft(null);
      setInternalLastDeleted(null);
      setInlineError(null);
      setPackError(null);
      setPackSearchMatches([]);
      setSoulSnapshot(null);
      setSoulDraft('');
      setSoulError(null);
      setSoulStatus(null);
      setTurnDelta(null);
      setTopics([]);
      setSelectedTopicSlug(null);
      setTopicSlugInput('');
      setTopicContentDraft('');
      setTopicRevision(null);
      setTopicsError(null);
      setTopicStatus(null);
      setForgetQuery('');
      setForgetError(null);
      setForgetStatus(null);
    }
  }, [effectiveAgentId, setMemoryTargetProp]);

  const loadSoulData = useCallback(async () => {
    if (!effectiveAgentId) return;
    setSoulBusy(true);
    setSoulError(null);
    try {
      const snap = await loadAgentSoul(effectiveAgentId);
      setSoulSnapshot(snap);
      setSoulDraft(snap.soul ?? '');
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : translate(agentMemoryAutopilotMessages, 'soulLoadError');
      console.warn('[AgentMemoryTab] loadAgentSoul failed:', err);
      setSoulError(msg);
    } finally {
      setSoulBusy(false);
    }
  }, [effectiveAgentId]);

  const loadTopicsData = useCallback(async () => {
    if (!effectiveAgentId) return;
    setTopicBusy(true);
    setTopicsError(null);
    try {
      const res = await listAgentMemoryTopics(effectiveAgentId);
      setTopics(res.topics ?? []);
      if (typeof res.maxTopicBytes === 'number' && res.maxTopicBytes > 0) {
        setMaxTopicBytes(res.maxTopicBytes);
      }
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : translate(agentMemoryAutopilotMessages, 'topicsListError');
      console.warn('[AgentMemoryTab] listAgentMemoryTopics failed:', err);
      setTopicsError(msg);
    } finally {
      setTopicBusy(false);
    }
  }, [effectiveAgentId]);

  useEffect(() => {
    if (initialView) {
      setMemoryRoomView(initialView);
    }
  }, [initialView]);

  useEffect(() => {
    if (memoryRoomView === 'soul' && effectiveAgentId) {
      void loadSoulData();
    } else if (memoryRoomView === 'topics' && effectiveAgentId) {
      void loadTopicsData();
    }
  }, [memoryRoomView, effectiveAgentId, loadSoulData, loadTopicsData]);

  const loadKnowledgePacks = useCallback(async () => {
    if (!effectiveAgentId) return;
    setPackError(null);
    try {
      const snap = await invoke<KnowledgePackSnapshot>('list_agent_knowledge_packs', {
        request: { agentId: effectiveAgentId },
      });
      if (snap) {
        setKnowledgeSnapshot(snap);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
      if (msg) setPackError(msg);
    }
  }, [effectiveAgentId]);

  useEffect(() => {
    if (memoryRoomView === 'packs' && effectiveAgentId) {
      void loadKnowledgePacks();
    }
  }, [memoryRoomView, effectiveAgentId, loadKnowledgePacks]);

  // Keep localMind synchronized if parent passes mind or load it via IPC
  useEffect(() => {
    if (mindProp) {
      setLocalMind(mindProp);
    } else if (effectiveAgentId) {
      let active = true;
      loadAgentMind(effectiveAgentId)
        .then((snapshot) => {
          if (active) {
            setLocalMind(snapshot);
            onMindUpdatedProp?.(snapshot);
          }
        })
        .catch((err) => {
          console.error('[AgentMemoryTab] Failed to load agent mind:', err);
        });
      return () => {
        active = false;
      };
    }
  }, [mindProp, effectiveAgentId, onMindUpdatedProp]);

  const refreshAgentMind = useCallback(() => {
    if (!effectiveAgentId) return;
    void loadAgentMind(effectiveAgentId)
      .then((snapshot) => {
        setLocalMind(snapshot);
        onMindUpdatedProp?.(snapshot);
      })
      .catch((err) => {
        console.warn('[AgentMemoryTab] Failed to refresh agent mind:', err);
        setInlineError(err instanceof Error ? err.message : t('writeMemoryError'));
      });
  }, [effectiveAgentId, onMindUpdatedProp, t]);

  // Active bounded file content and revision
  const activeRawText = useMemo(() => {
    if (!activeMind) return '';
    return activeTarget === 'memory' ? activeMind.memory : activeMind.user;
  }, [activeMind, activeTarget]);

  const activeRevision = useMemo(() => {
    if (!activeMind) return null;
    return activeTarget === 'memory' ? activeMind.memoryRevision : activeMind.userRevision;
  }, [activeMind, activeTarget]);

  // Parse structured entries and clusters
  const memoryEntries = useMemo(() => {
    return parseMemoryEntries(activeRawText);
  }, [activeRawText]);

  const memoryClusters = useMemo(() => {
    return clusterMemory(memoryEntries);
  }, [memoryEntries]);

  const notesCount = useMemo(() => {
    return activeMind ? parseMemoryEntries(activeMind.memory).length : 0;
  }, [activeMind]);

  const aboutYouCount = useMemo(() => {
    return activeMind ? parseMemoryEntries(activeMind.user).length : 0;
  }, [activeMind]);

  // Read issues detection
  const isMemoryUnreadable = useMemo(() => {
    if (!activeMind || !activeMind.readIssues) return false;
    const issueCode = activeTarget === 'memory' ? 'memoryUnreadable' : 'userUnreadable';
    return activeMind.readIssues.some((issue) => issue.code === issueCode);
  }, [activeMind, activeTarget]);

  // Budget calculations
  const memoryUsedLength = useMemo(() => {
    return measureMemoryLength(activeRawText);
  }, [activeRawText]);

  const activeBudget = useMemo(() => {
    if (activeTarget === 'user') return USER_MEMORY_BUDGET;
    return memoryBudgetProp ?? profile?.memoryBudget ?? DEFAULT_AGENT_MEMORY_BUDGET;
  }, [activeTarget, memoryBudgetProp, profile?.memoryBudget]);

  const usedFraction = activeBudget > 0 ? Math.min(memoryUsedLength / activeBudget, 1) : 1;
  const isOverCap = memoryUsedLength > activeBudget;
  const isSaving = Boolean(memorySavingProp || savingProp || localSaving);
  const isLocked = Boolean(readOnlyProp || isSaving || activeRevision === null || isMemoryUnreadable);

  const activeUndoEntry = lastDeletedEntryProp ?? internalLastDeleted;

  const hairlineStyle = {
    '--memory-used': `${Math.max(2, usedFraction * 100)}%`,
  } as React.CSSProperties;

  const handleSelectTarget = (target: MemoryTarget) => {
    setMemoryRoomView('notes');
    if (setMemoryTargetProp) {
      setMemoryTargetProp(target);
    } else {
      setInternalTarget(target);
    }
    setNewNoteText('');
    setDuplicateAcknowledged(false);
    setEditingEntry(null);
    setRawDraft(null);
    setInlineError(null);
  };

  const memoryMetaMap = metaOverride ?? activeMind?.memoryMeta ?? {};

  const getEntryMeta = useCallback(
    (entryText: string): MemoryEntryMeta | undefined => {
      return memoryMetaMap[normalizeMemoryKey(entryText)];
    },
    [memoryMetaMap]
  );

  const handleMemoryMetaAction = async (
    entryText: string,
    action: 'pin' | 'unpin' | 'archive' | 'unarchive' | 'verify'
  ) => {
    if (!effectiveAgentId) return;
    setInlineError(null);
    try {
      const res = await invoke<{ agentId: string; memoryMeta: Record<string, MemoryEntryMeta> }>(
        'update_agent_memory_meta',
        {
          request: { agentId: effectiveAgentId, entryText, action },
        }
      );
      if (res?.memoryMeta) {
        setMetaOverride(res.memoryMeta);
      }
    } catch (err: unknown) {
      setInlineError(err instanceof Error ? err.message : t('updateMetaError'));
    }
  };

  const nearDuplicateMatch = useMemo(() => {
    const trimmed = newNoteText.trim();
    if (trimmed.length < 12) return null;
    let best: { entry: string; score: number } | null = null;
    for (const existing of memoryEntries) {
      const score = jaccardMemorySimilarity(existing, trimmed);
      if (score >= 0.85 && (!best || score > best.score)) {
        best = { entry: existing, score };
      }
    }
    return best;
  }, [newNoteText, memoryEntries]);

  const filteredClusters = useMemo(() => {
    const query = searchFilter.trim().toLowerCase();
    return memoryClusters
      .map((cluster) => {
        const entries = cluster.entries
          .filter((entry) => {
            const meta = getEntryMeta(entry.text);
            if (!showArchived && meta?.archived) return false;
            if (query && !entry.text.toLowerCase().includes(query)) return false;
            return true;
          })
          .sort((a, b) => {
            const pinA = getEntryMeta(a.text)?.pinned ? 1 : 0;
            const pinB = getEntryMeta(b.text)?.pinned ? 1 : 0;
            return pinB - pinA;
          });
        return { ...cluster, entries };
      })
      .filter((cluster) => cluster.entries.length > 0);
  }, [memoryClusters, searchFilter, showArchived, getEntryMeta]);

  const isCustomRoot = selectedRootChoice === '__custom__';
  const canSubmitPack = Boolean(
    effectiveAgentId && packName.trim() && (!isCustomRoot || packRoot.trim())
  );

  const resetPackForm = useCallback(() => {
    setEditingPackId(null);
    setEditingPackEnabled(true);
    setPackName('');
    setPackRoot('');
    setPackGlobs('odd/tasks/*.md, docs/**');
    setSelectedRootChoice(defaultRootChoice);
  }, [defaultRootChoice]);

  const handleSaveKnowledgePack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitPack) return;
    setPackBusy(true);
    setPackError(null);
    try {
      const globs = packGlobs
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean);
      const effectiveWorkspaceId = isCustomRoot
        ? (workspaceIdProp ?? undefined)
        : selectedRootChoice;
      const snap = await invoke<KnowledgePackSnapshot>('save_agent_knowledge_pack', {
        request: {
          agentId: effectiveAgentId,
          ...(editingPackId ? { id: editingPackId } : {}),
          name: packName.trim(),
          root: isCustomRoot ? packRoot.trim() : '',
          globs,
          enabled: editingPackId ? editingPackEnabled : true,
          ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
          autoAuthorizePlace: true,
        },
      });
      setKnowledgeSnapshot(snap);
      resetPackForm();
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'message' in err
            ? String((err as { message: unknown }).message)
            : t('packAttachError');
      setPackError(msg);
    } finally {
      setPackBusy(false);
    }
  };

  const handleEditKnowledgePack = (pack: KnowledgePackDef) => {
    setEditingPackId(pack.id);
    setEditingPackEnabled(pack.enabled);
    setPackName(pack.name);
    setPackGlobs(pack.globs.join(', '));
    setSelectedRootChoice('__custom__');
    setPackRoot(pack.root);
    setPackError(null);
  };

  const handleToggleKnowledgePack = async (pack: KnowledgePackDef) => {
    if (!effectiveAgentId) return;
    setPackBusy(true);
    setPackError(null);
    try {
      const snap = await invoke<KnowledgePackSnapshot>('save_agent_knowledge_pack', {
        request: {
          agentId: effectiveAgentId,
          id: pack.id,
          name: pack.name,
          root: pack.root,
          globs: pack.globs,
          enabled: !pack.enabled,
          ...(workspaceIdProp ? { workspaceId: workspaceIdProp } : {}),
          autoAuthorizePlace: true,
        },
      });
      setKnowledgeSnapshot(snap);
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'message' in err
            ? String((err as { message: unknown }).message)
            : t('packUpdateError');
      setPackError(msg);
    } finally {
      setPackBusy(false);
    }
  };

  const handleDeleteKnowledgePack = async (packId: string) => {
    if (!effectiveAgentId) return;
    setPackBusy(true);
    setPackError(null);
    try {
      const snap = await invoke<KnowledgePackSnapshot>('delete_agent_knowledge_pack', {
        request: { agentId: effectiveAgentId, packId },
      });
      setKnowledgeSnapshot(snap);
      if (editingPackId === packId) {
        resetPackForm();
      }
    } catch (err: unknown) {
      setPackError(err instanceof Error ? err.message : t('packRemoveError'));
    } finally {
      setPackBusy(false);
    }
  };

  const handleReindexKnowledgePacks = async () => {
    if (!effectiveAgentId) return;
    setPackBusy(true);
    setPackError(null);
    try {
      const snap = await invoke<KnowledgePackSnapshot>('reindex_agent_knowledge_packs', {
        request: {
          agentId: effectiveAgentId,
          ...(workspaceIdProp ? { workspaceId: workspaceIdProp } : {}),
          autoAuthorizePlace: true,
        },
      });
      setKnowledgeSnapshot(snap);
    } catch (err: unknown) {
      setPackError(err instanceof Error ? err.message : t('packReindexError'));
    } finally {
      setPackBusy(false);
    }
  };

  const handleSearchKnowledgePacks = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveAgentId || !packSearchQuery.trim()) return;
    setPackBusy(true);
    setPackError(null);
    try {
      const snap = await invoke<{ matches: KnowledgePackSearchMatch[]; totalChars: number }>(
        'search_agent_knowledge_packs',
        {
          request: { agentId: effectiveAgentId, query: packSearchQuery.trim(), limit: 8 },
        }
      );
      setPackSearchMatches(snap?.matches ?? []);
      setPackSearchChars(snap?.totalChars ?? 0);
    } catch (err: unknown) {
      setPackError(err instanceof Error ? err.message : t('packSearchError'));
    } finally {
      setPackBusy(false);
    }
  };

  const handleSaveSoul = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveAgentId) return;
    setSoulBusy(true);
    setSoulError(null);
    setSoulStatus(null);
    try {
      const saved = await writeAgentSoul(
        effectiveAgentId,
        soulDraft,
        soulSnapshot?.revision ?? null,
        true
      );
      setSoulSnapshot(saved);
      setSoulDraft(saved.soul ?? '');
      setSoulStatus(t('soulSaveSuccess'));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('soulSaveError');
      console.warn('[AgentMemoryTab] writeAgentSoul failed:', err);
      setSoulError(msg);
    } finally {
      setSoulBusy(false);
    }
  };

  const handleCheckTurnDelta = async () => {
    if (!effectiveAgentId) return;
    setSoulBusy(true);
    setSoulError(null);
    try {
      const delta = await computeAgentMindTurnDelta(effectiveAgentId, false);
      setTurnDelta(delta);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('turnDeltaError');
      console.warn('[AgentMemoryTab] computeAgentMindTurnDelta failed:', err);
      setSoulError(msg);
    } finally {
      setSoulBusy(false);
    }
  };

  const handleSelectTopic = async (slug: string) => {
    if (!effectiveAgentId) return;
    setTopicBusy(true);
    setTopicsError(null);
    setTopicStatus(null);
    try {
      const doc = await readAgentMemoryTopic(effectiveAgentId, slug);
      setSelectedTopicSlug(doc.slug);
      setTopicSlugInput(doc.slug);
      setTopicContentDraft(doc.content);
      setTopicRevision(doc.revision);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('topicReadError');
      console.warn('[AgentMemoryTab] readAgentMemoryTopic failed:', err);
      setTopicsError(msg);
    } finally {
      setTopicBusy(false);
    }
  };

  const handleNewTopic = () => {
    setSelectedTopicSlug(null);
    setTopicSlugInput('');
    setTopicContentDraft('');
    setTopicRevision(null);
    setTopicsError(null);
    setTopicStatus(null);
  };

  const handleSaveTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSlug = (selectedTopicSlug ?? topicSlugInput).trim();
    if (!effectiveAgentId || !targetSlug) return;
    setTopicBusy(true);
    setTopicsError(null);
    setTopicStatus(null);
    try {
      const saved = await writeAgentMemoryTopic(
        effectiveAgentId,
        targetSlug,
        topicContentDraft,
        topicRevision,
        true
      );
      setSelectedTopicSlug(saved.slug);
      setTopicSlugInput(saved.slug);
      setTopicContentDraft(saved.content);
      setTopicRevision(saved.revision);
      setTopicStatus(t('topicSaveSuccess', { slug: saved.slug }));
      await loadTopicsData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('topicSaveError');
      console.warn('[AgentMemoryTab] writeAgentMemoryTopic failed:', err);
      setTopicsError(msg);
    } finally {
      setTopicBusy(false);
    }
  };

  const handleDeleteTopic = async () => {
    if (!effectiveAgentId || !selectedTopicSlug) return;
    setTopicBusy(true);
    setTopicsError(null);
    setTopicStatus(null);
    try {
      const res = await deleteAgentMemoryTopic(
        effectiveAgentId,
        selectedTopicSlug,
        topicRevision,
        true
      );
      setTopics(res.topics ?? []);
      setSelectedTopicSlug(null);
      setTopicSlugInput('');
      setTopicContentDraft('');
      setTopicRevision(null);
      setTopicStatus(t('topicDeleteSuccess', { slug: res.slug }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('topicDeleteError');
      console.warn('[AgentMemoryTab] deleteAgentMemoryTopic failed:', err);
      setTopicsError(msg);
    } finally {
      setTopicBusy(false);
    }
  };

  const handleForgetFact = async (e: React.FormEvent) => {
    e.preventDefault();
    const query = forgetQuery.trim();
    if (!effectiveAgentId || !query) return;
    setForgetBusy(true);
    setForgetError(null);
    setForgetStatus(null);
    try {
      const res = await forgetAgentMemoryFact(effectiveAgentId, query, true);
      if (res.removedCount > 0) {
        const filesLabel = res.affectedFiles.join(', ') || 'MEMORY.md';
        setForgetStatus(
          t('forgetRemovedStatus', { count: res.removedCount, files: filesLabel })
        );
        setForgetQuery('');
        try {
          const updatedMind = await loadAgentMind(effectiveAgentId);
          setLocalMind(updatedMind);
          onMindUpdatedProp?.(updatedMind);
        } catch (refreshErr: unknown) {
          console.warn('[AgentMemoryTab] Failed to refresh mind after forget:', refreshErr);
          setForgetError(
            refreshErr instanceof Error ? refreshErr.message : t('forgetReloadError')
          );
        }
      } else {
        setForgetStatus(t('forgetNotFoundStatus', { query }));
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('forgetErrorFallback');
      console.warn('[AgentMemoryTab] forgetAgentMemoryFact failed:', err);
      setForgetError(msg);
    } finally {
      setForgetBusy(false);
    }
  };

  const validateEdit = (text: string, kind: 'structured' | 'rawBuilderEdit'): boolean => {
    if (getUtf8ByteLength(text) > MAX_RAW_BYTE_SIZE) {
      setInlineError(t('editTooLargeError'));
      return false;
    }
    if (kind === 'structured' && measureMemoryLength(text) > activeBudget) {
      setInlineError(
        t(
          activeTarget === 'memory' ? 'atBudgetCapMemoryError' : 'atBudgetCapUserError',
          { budget: formatBudget(activeBudget) }
        )
      );
      return false;
    }
    return true;
  };

  const executeWrite = async (
    text: string,
    editKind: 'structured' | 'rawBuilderEdit'
  ): Promise<boolean> => {
    if (isLocked || !activeRevision) return false;
    if (!validateEdit(text, editKind)) return false;

    setInlineError(null);
    setLocalSaving(true);
    try {
      if (onWriteProp) {
        const res = await onWriteProp({
          agentId: effectiveAgentId,
          target: activeTarget,
          text,
          editKind,
          expectedRevision: activeRevision,
          confirmedByBuilder: true,
        });
        return res !== false;
      }

      if (editKind === 'rawBuilderEdit' && onSaveRawMemoryProp) {
        await onSaveRawMemoryProp(text);
        return true;
      }

      if (effectiveAgentId) {
        const updatedMind = await writeAgentMemory(
          effectiveAgentId,
          activeTarget,
          text,
          editKind,
          activeRevision,
          true
        );
        setLocalMind(updatedMind);
        if (onMindUpdatedProp) {
          onMindUpdatedProp(updatedMind);
        }
        return true;
      }

      return true;
    } catch (err: unknown) {
      console.error('[AgentMemoryTab] Error writing agent memory:', err);
      setInlineError(err instanceof Error ? err.message : t('writeMemoryError'));
      return false;
    } finally {
      setLocalSaving(false);
    }
  };

  const handleAddNote = async () => {
    const trimmed = newNoteText.trim();
    if (trimmed.length === 0) return;

    if (memoryEntries.includes(trimmed)) {
      setNewNoteText('');
      return;
    }

    if (nearDuplicateMatch && !duplicateAcknowledged) {
      return;
    }

    setDuplicateAcknowledged(false);

    if (onAddMemoryNoteProp) {
      setInlineError(null);
      try {
        const nextEntries = [...memoryEntries, trimmed];
        if (!validateEdit(serializeMemoryEntries(nextEntries), 'structured')) {
          return;
        }
        await onAddMemoryNoteProp(trimmed);
        setNewNoteText('');
      } catch (err: unknown) {
        console.error('[AgentMemoryTab] Add note error:', err);
        setInlineError(err instanceof Error ? err.message : t('addNoteError'));
      }
    } else {
      const nextText = serializeMemoryEntries([...memoryEntries, trimmed]);
      const ok = await executeWrite(nextText, 'structured');
      if (ok) {
        setNewNoteText('');
      }
    }
  };

  const handleSaveInline = async () => {
    if (!editingEntry) return;
    const trimmed = editingEntry.draft.trim();
    const next = [...memoryEntries];

    if (next[editingEntry.index] !== editingEntry.original) {
      setInlineError(t('noteChangedWhileOpenError'));
      return;
    }

    if (onSaveInlineEntryProp) {
      setInlineError(null);
      try {
        if (trimmed.length > 0) {
          const testList = [...next];
          testList[editingEntry.index] = trimmed;
          if (!validateEdit(serializeMemoryEntries(testList), 'structured')) {
            return;
          }
        }
        await onSaveInlineEntryProp(editingEntry.index, trimmed);
        setEditingEntry(null);
      } catch (err: unknown) {
        console.error('[AgentMemoryTab] Inline edit error:', err);
        setInlineError(err instanceof Error ? err.message : t('updateEntryError'));
      }
    } else {
      if (trimmed.length === 0) {
        next.splice(editingEntry.index, 1);
      } else {
        next[editingEntry.index] = trimmed;
      }
      const nextText = serializeMemoryEntries(next);
      const ok = await executeWrite(nextText, 'structured');
      if (ok) {
        setEditingEntry(null);
      }
    }
  };

  const handleDeleteEntry = async (index: number, text: string) => {
    if (memoryEntries[index] !== text) {
      setInlineError(t('noteChangedBeforeDeleteError'));
      return;
    }

    if (onDeleteEntryProp) {
      setInlineError(null);
      try {
        await onDeleteEntryProp(index, text);
        setEditingEntry(null);
        setInternalLastDeleted({ target: activeTarget, index, text });
      } catch (err: unknown) {
        console.error('[AgentMemoryTab] Delete error:', err);
        setInlineError(err instanceof Error ? err.message : t('deleteEntryError'));
      }
    } else {
      const next = [...memoryEntries];
      next.splice(index, 1);
      const nextText = serializeMemoryEntries(next);
      const ok = await executeWrite(nextText, 'structured');
      if (ok) {
        setEditingEntry(null);
        setInternalLastDeleted({ target: activeTarget, index, text });
      }
    }
  };

  const handleUndo = async () => {
    if (!activeUndoEntry || activeUndoEntry.target !== activeTarget) return;

    if (onUndoDeleteEntryProp) {
      setInlineError(null);
      try {
        await onUndoDeleteEntryProp();
        setInternalLastDeleted(null);
      } catch (err: unknown) {
        console.error('[AgentMemoryTab] Undo error:', err);
        setInlineError(err instanceof Error ? err.message : t('restoreEntryError'));
      }
    } else {
      const next = [...memoryEntries];
      const targetIdx = Math.min(activeUndoEntry.index, next.length);
      next.splice(targetIdx, 0, activeUndoEntry.text);
      const nextText = serializeMemoryEntries(next);
      const ok = await executeWrite(nextText, 'structured');
      if (ok) {
        setInternalLastDeleted(null);
      }
    }
  };

  const handleSaveRaw = async () => {
    if (rawDraft === null) return;

    if (onSaveRawMemoryProp) {
      setInlineError(null);
      try {
        if (!validateEdit(rawDraft, 'rawBuilderEdit')) {
          return;
        }
        await onSaveRawMemoryProp(rawDraft);
        setRawDraft(null);
      } catch (err: unknown) {
        console.error('[AgentMemoryTab] Raw save error:', err);
        setInlineError(err instanceof Error ? err.message : t('saveRawError'));
      }
    } else {
      const ok = await executeWrite(rawDraft, 'rawBuilderEdit');
      if (ok) {
        setRawDraft(null);
      }
    }
  };

  // Raw Builder Mode
  if (rawDraft !== null) {
    return (
      <div className="agent-face agent-memory agent-memory--raw">
        <header className="agent-memory__raw-toolbar">
          <strong>{activeTarget === 'memory' ? t('rawEditingNotes') : t('rawEditingUser')}</strong>
          <span>{t('rawBypassNotice')}</span>
          <button
            type="button"
            className="secondary-button action-button--row"
            disabled={isSaving}
            onClick={() => setRawDraft(null)}
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            className="primary-button action-button--row"
            disabled={
              isSaving ||
              rawDraft === activeRawText ||
              getUtf8ByteLength(rawDraft) > MAX_RAW_BYTE_SIZE
            }
            onClick={() => void handleSaveRaw()}
          >
            {isSaving ? t('saving') : t('rawSaveButton')}
          </button>
        </header>

        {(inlineError || errorProp) && (
          <p className="agent-feedback agent-feedback--error agent-memory__feedback" role="alert">
            {inlineError || errorProp}
          </p>
        )}

        <label className="sr-only" htmlFor="agent-memory-raw-editor">
          {activeTarget === 'memory' ? t('rawNotesLabel') : t('rawUserLabel')}
        </label>
        <textarea
          id="agent-memory-raw-editor"
          spellCheck={false}
          value={rawDraft}
          onChange={(e) => setRawDraft(e.currentTarget.value)}
        />
      </div>
    );
  }

  // Calculated lede or empty state copy
  const isUnreadable = isMemoryUnreadable || activeRevision === null;
  const isAtCap = memoryUsedLength > activeBudget;
  const isWarningLede = isAtCap || isUnreadable || Boolean(inlineError);
  const isEmpty = memoryEntries.length === 0;

  const defaultLedeOrTitle = isUnreadable
    ? t('unreadableLede')
    : inlineError || (
      isAtCap
        ? t(activeTarget === 'memory' ? 'atCapLedeMemory' : 'atCapLedeUser')
        : isEmpty
          ? t(activeTarget === 'memory' ? 'emptyLedeMemory' : 'emptyLedeUser', {
              agent: effectiveAgentName,
            })
          : t(activeTarget === 'memory' ? 'ledeMemory' : 'ledeUser', {
              agent: effectiveAgentName,
            })
    );

  const emptyExampleDescription = t(
    activeTarget === 'memory' ? 'emptyExampleMemory' : 'emptyExampleUser'
  );

  const tabCoreLabel = t('tabCoreMemory');
  const tabAboutYouLabel = t('tabAboutYou');
  const tabSoulLabel = t('tabSoul');
  const tabCalibrationLabel = t('tabCalibration');
  const tabTopicsLabel = t('tabTopics');
  const tabPacksLabel = t('tabKnowledgePacks');
  const tabLearnedLabel = t('tabLearned');

  return (
    <div className="agent-face agent-memory agent-memory--ledger">
      {/* Subbar with target toggle, meter & raw button */}
      <div className="agent-mind-bar">
        <div className="ui-tabs">
          <div aria-label={t('memoryRoomAria')} className="ui-tabs__list" role="tablist">
            <button
              type="button"
              role="tab"
              tabIndex={memoryRoomView === 'notes' && activeTarget === 'memory' ? 0 : -1}
              aria-selected={memoryRoomView === 'notes' && activeTarget === 'memory'}
              className={memoryRoomView === 'notes' && activeTarget === 'memory' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTarget('memory')}
            >
              <span className="ui-tab__label" data-label={tabCoreLabel}>
                {tabCoreLabel}
              </span>
              {notesCount > 0 ? (
                <span className="ui-tab__count" data-count="">
                  {notesCount}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              role="tab"
              tabIndex={memoryRoomView === 'notes' && activeTarget === 'user' ? 0 : -1}
              aria-selected={memoryRoomView === 'notes' && activeTarget === 'user'}
              className={memoryRoomView === 'notes' && activeTarget === 'user' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTarget('user')}
            >
              <span className="ui-tab__label" data-label={tabAboutYouLabel}>
                {tabAboutYouLabel}
              </span>
              {aboutYouCount > 0 ? (
                <span className="ui-tab__count" data-count="">
                  {aboutYouCount}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              role="tab"
              tabIndex={memoryRoomView === 'soul' ? 0 : -1}
              aria-selected={memoryRoomView === 'soul'}
              className={memoryRoomView === 'soul' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => setMemoryRoomView('soul')}
            >
              <span className="ui-tab__label" data-label={tabSoulLabel}>
                {tabSoulLabel}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              tabIndex={memoryRoomView === 'calibration' ? 0 : -1}
              aria-selected={memoryRoomView === 'calibration'}
              className={memoryRoomView === 'calibration' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => setMemoryRoomView('calibration')}
            >
              <span className="ui-tab__label" data-label={tabCalibrationLabel}>
                {tabCalibrationLabel}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              tabIndex={memoryRoomView === 'topics' ? 0 : -1}
              aria-selected={memoryRoomView === 'topics'}
              className={memoryRoomView === 'topics' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => setMemoryRoomView('topics')}
            >
              <span className="ui-tab__label" data-label={tabTopicsLabel}>
                {tabTopicsLabel}
              </span>
              {topics.length > 0 ? (
                <span className="ui-tab__count" data-count="">
                  {topics.length}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              role="tab"
              tabIndex={memoryRoomView === 'packs' ? 0 : -1}
              aria-selected={memoryRoomView === 'packs'}
              className={memoryRoomView === 'packs' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => setMemoryRoomView('packs')}
            >
              <span className="ui-tab__label" data-label={tabPacksLabel}>
                {tabPacksLabel}
              </span>
              {(knowledgeSnapshot?.packs.length ?? 0) > 0 ? (
                <span className="ui-tab__count" data-count="">
                  {knowledgeSnapshot?.packs.length}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              role="tab"
              tabIndex={memoryRoomView === 'learned' ? 0 : -1}
              aria-selected={memoryRoomView === 'learned'}
              className={memoryRoomView === 'learned' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => setMemoryRoomView('learned')}
            >
              <span className="ui-tab__label" data-label={tabLearnedLabel}>
                {tabLearnedLabel}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              tabIndex={memoryRoomView === 'graph' ? 0 : -1}
              aria-selected={memoryRoomView === 'graph'}
              className={memoryRoomView === 'graph' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => setMemoryRoomView('graph')}
            >
              <span className="ui-tab__label" data-label="Graph">
                Graph
              </span>
            </button>
          </div>

          {memoryRoomView === 'notes' ? (
            <div className="ui-tabs__trailing">
              <div className="agent-memory__budget">
                {activeUndoEntry && activeUndoEntry.target === activeTarget && (
                  <button
                    type="button"
                    disabled={isLocked}
                    onClick={() => void handleUndo()}
                    title={t('undoTitle')}
                  >
                    <RotateCcwIcon size={11} />
                    {t('undo')}
                  </button>
                )}

                <span
                  className={`agent-memory__meter${isOverCap ? ' agent-memory__meter--over' : ''}`}
                  title={
                    isOverCap
                      ? t('budgetOverTitle', { budget: formatBudget(activeBudget) })
                      : t('budgetNormalTitle', { userBudget: formatBudget(USER_MEMORY_BUDGET) })
                  }
                >
                  <span
                    aria-label={t('budgetUsedAria')}
                    aria-valuemax={100}
                    aria-valuemin={0}
                    aria-valuenow={Math.round(usedFraction * 100)}
                    className={`agent-memory__hairline${isOverCap ? ' agent-memory__hairline--over' : ''}`}
                    role="progressbar"
                    style={hairlineStyle}
                  />
                  <span data-count="">
                    {t('budgetOf', {
                      used: formatBudget(memoryUsedLength),
                      budget: formatBudget(activeBudget),
                    })}
                  </span>
                </span>

                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() => setRawDraft(activeRawText)}
                  title={t('rawTitle')}
                >
                  {t('raw')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {memoryRoomView === 'calibration' ? (
        <AgentCalibrationSection
          agentId={effectiveAgentId}
          agentName={effectiveAgentName}
          readOnly={readOnlyProp}
        />
      ) : null}

      {memoryRoomView === 'soul' ? (
        <div className="agent-memory__room" id="agent-soul-room" role="tabpanel">
          <div className="agent-mind-column agent-home__panel">
            <p className="agent-mind-lede">
              {t('soulLedePrefix')}
              <code>SOUL.md</code>
              {t('soulLedeSuffix')}
            </p>

            {soulError ? (
              <p className="agent-feedback agent-feedback--error" role="alert">
                {soulError}
              </p>
            ) : null}

            {soulStatus ? (
              <p className="agent-home__status" role="status">
                {soulStatus}
              </p>
            ) : null}

            <form className="ui-card agent-home__card" onSubmit={(e) => void handleSaveSoul(e)}>
              <div className="agent-home__header">
                <h2 className="agent-home__title">SOUL.md</h2>
                <span className="agent-home__meta">
                  {soulSnapshot?.revision
                    ? t('soulRev', { rev: soulSnapshot.revision.slice(0, 8) })
                    : t('soulNewFile')}
                </span>
              </div>
              <label className="sr-only" htmlFor="agent-soul-editor">
                {t('soulEditorLabel')}
              </label>
              <textarea
                id="agent-soul-editor"
                className="agent-home__textarea"
                aria-label={t('soulEditorLabel')}
                placeholder={t('soulEditorPlaceholder')}
                value={soulDraft}
                disabled={soulBusy || readOnlyProp}
                onChange={(e) => setSoulDraft(e.currentTarget.value)}
              />
              <div className="agent-home__actions">
                <button
                  type="submit"
                  className="primary-button"
                  disabled={soulBusy || readOnlyProp || !effectiveAgentId}
                >
                  {soulBusy ? t('saving') : t('saveSoul')}
                </button>
                <button
                  type="button"
                  className="chrome-button"
                  disabled={soulBusy || !effectiveAgentId}
                  onClick={() => void handleCheckTurnDelta()}
                >
                  {t('checkTurnDelta')}
                </button>
              </div>
            </form>

            {turnDelta ? (
              <div className="agent-home__delta-card" role="status">
                <strong>
                  {turnDelta.changed
                    ? t('turnDeltaChanged', { count: turnDelta.changedFiles.length })
                    : t('turnDeltaUnchanged')}
                </strong>
                {turnDelta.diffSummary ? (
                  <span className="agent-home__meta">{turnDelta.diffSummary}</span>
                ) : null}
                {turnDelta.notices.length > 0 ? (
                  <ul className="agent-home__delta-list">
                    {turnDelta.notices.map((notice) => (
                      <li key={notice}>{notice}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : memoryRoomView === 'topics' ? (
        <div className="agent-memory__room" id="agent-topics-room" role="tabpanel">
          <div className="agent-mind-column agent-home__panel">
            <p className="agent-mind-lede">
              {t('topicsLedePrefix')}
              <code>memory/&lt;topic&gt;.md</code>
              {t('topicsLedeSuffix')}
            </p>

            {topicsError ? (
              <p className="agent-feedback agent-feedback--error" role="alert">
                {topicsError}
              </p>
            ) : null}

            {topicStatus ? (
              <p className="agent-home__status" role="status">
                {topicStatus}
              </p>
            ) : null}

            <div className="agent-home__topics-grid">
              <div className="agent-home__topics-sidebar">
                <div className="agent-home__header">
                  <span className="ui-eyebrow">{t('topicsCountHeader', { count: topics.length })}</span>
                  <button
                    type="button"
                    className="chrome-button agent-home__new-topic-btn"
                    disabled={topicBusy || readOnlyProp}
                    onClick={handleNewTopic}
                  >
                    {t('newTopicButton')}
                  </button>
                </div>
                {topics.length > 0 ? (
                  <div className="agent-home__topic-list">
                    {topics.map((topic) => (
                      <button
                        key={topic.slug}
                        type="button"
                        className={`agent-home__topic-item${selectedTopicSlug === topic.slug ? ' agent-home__topic-item--active' : ''}`}
                        onClick={() => void handleSelectTopic(topic.slug)}
                      >
                        <strong>{topic.title}</strong>
                        <span className="agent-home__topic-slug">
                          memory/{topic.slug}.md · {topic.byteSize} B
                        </span>
                        {topic.preview ? (
                          <span className="agent-home__topic-preview">{topic.preview}</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="agent-home__meta">{t('noTopicsYet')}</span>
                )}
              </div>

              <form className="ui-card agent-home__card" onSubmit={(e) => void handleSaveTopic(e)}>
                <div className="agent-home__field-group">
                  <label className="ui-eyebrow" htmlFor="agent-topic-slug">
                    {t('topicSlugLabel')}
                  </label>
                  <input
                    id="agent-topic-slug"
                    type="text"
                    className="ui-field"
                    aria-label={t('topicSlugAria')}
                    placeholder={t('topicSlugPlaceholder')}
                    value={topicSlugInput}
                    disabled={topicBusy || readOnlyProp || Boolean(selectedTopicSlug)}
                    onChange={(e) => setTopicSlugInput(e.currentTarget.value)}
                  />
                </div>
                <div className="agent-home__field-group">
                  <div className="agent-home__header">
                    <label className="ui-eyebrow" htmlFor="agent-topic-content">
                      {t('topicMarkdownLabel')}
                    </label>
                    <span className="agent-home__meta">
                      {t('topicBytesUsed', {
                        used: getUtf8ByteLength(topicContentDraft),
                        max: maxTopicBytes,
                      })}
                    </span>
                  </div>
                  <textarea
                    id="agent-topic-content"
                    className="agent-home__textarea"
                    aria-label={t('topicMarkdownAria')}
                    placeholder={t('topicMarkdownPlaceholder')}
                    value={topicContentDraft}
                    disabled={topicBusy || readOnlyProp}
                    onChange={(e) => setTopicContentDraft(e.currentTarget.value)}
                  />
                </div>
                <div className="agent-home__actions">
                  <button
                    type="submit"
                    className="primary-button"
                    disabled={
                      topicBusy ||
                      readOnlyProp ||
                      !effectiveAgentId ||
                      !(selectedTopicSlug ?? topicSlugInput).trim()
                    }
                  >
                    {topicBusy ? t('saving') : t('saveTopic')}
                  </button>
                  {selectedTopicSlug ? (
                    <button
                      type="button"
                      className="danger-button"
                      disabled={topicBusy || readOnlyProp}
                      onClick={() => void handleDeleteTopic()}
                    >
                      {t('deleteTopic')}
                    </button>
                  ) : null}
                </div>
              </form>
            </div>
          </div>
        </div>
      ) : memoryRoomView === 'packs' ? (
        <div className="agent-memory__room" id="agent-knowledge-packs-room" role="tabpanel">
          <div className="agent-mind-column agent-knowledge">
            <p className="agent-mind-lede">
              {t('packsLedePrefix')}
              <code>kite_ctx</code>
              {t('packsLedeSuffix')}
            </p>

            {packError ? (
              <p className="agent-feedback agent-feedback--error" role="alert">
                {packError}
              </p>
            ) : null}

            <form className="ui-card agent-knowledge__form" onSubmit={(e) => void handleSaveKnowledgePack(e)}>
              <div className="agent-knowledge__form-grid">
                <label className="agent-knowledge__field">
                  <span className="ui-eyebrow">{t('packNameLabel')}</span>
                  <input
                    type="text"
                    className="ui-field"
                    placeholder={t('packNamePlaceholder')}
                    value={packName}
                    onChange={(e) => setPackName(e.currentTarget.value)}
                  />
                </label>
                <div className="agent-knowledge__field">
                  <span className="ui-eyebrow">{t('packRootLabel')}</span>
                  <SelectMenu
                    variant="field"
                    label={t('packRootLabel')}
                    value={selectedRootChoice}
                    triggerLabel={
                      isCustomRoot
                        ? t('packCustomPath')
                        : workspacesProp.find((w) => w.id === selectedRootChoice)?.displayName ||
                          t('packSelectWorkspace')
                    }
                    rows={[
                      ...workspacesProp.map((ws) => ({
                        id: ws.id,
                        title: ws.displayName,
                        detail: t('packWorkspaceDetail'),
                      })),
                      {
                        id: '__custom__',
                        title: t('packCustomPath'),
                        detail: t('packCustomPathDetail'),
                      },
                    ]}
                    onSelect={(id) => {
                      setSelectedRootChoice(id);
                      if (id !== '__custom__') {
                        setPackRoot('');
                      }
                    }}
                  />
                  {isCustomRoot ? (
                    <input
                      type="text"
                      className="ui-field"
                      aria-label={t('packCustomPathAria')}
                      placeholder="C:\repo\docs"
                      value={packRoot}
                      onChange={(e) => setPackRoot(e.currentTarget.value)}
                    />
                  ) : null}
                </div>
                <label className="agent-knowledge__field">
                  <span className="ui-eyebrow">{t('packGlobsLabel')}</span>
                  <input
                    type="text"
                    className="ui-field"
                    placeholder="odd/tasks/*.md, docs/**"
                    value={packGlobs}
                    onChange={(e) => setPackGlobs(e.currentTarget.value)}
                  />
                </label>
              </div>
              <div className="agent-knowledge__actions">
                <button
                  type="submit"
                  className="primary-button"
                  disabled={packBusy || !canSubmitPack}
                >
                  {editingPackId ? t('saveKnowledgePack') : t('attachKnowledgePack')}
                </button>
                {editingPackId ? (
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={packBusy}
                    onClick={resetPackForm}
                  >
                    {t('cancelEdit')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="chrome-button"
                  disabled={packBusy}
                  onClick={() => void handleReindexKnowledgePacks()}
                >
                  {t('reindexAll')}
                </button>
                {knowledgeSnapshot ? (
                  <span className="agent-knowledge__budget">
                    {t('packsBudgetSummary', {
                      chunks: knowledgeSnapshot.totalChunks,
                      len: knowledgeSnapshot.manifestPreview.length,
                    })}
                  </span>
                ) : null}
              </div>
            </form>

            {knowledgeSnapshot && knowledgeSnapshot.packs.length > 0 ? (
              <div className="agent-knowledge__list">
                {knowledgeSnapshot.packs.map((pack) => {
                  const entry = knowledgeSnapshot.entries.find((item) => item.packId === pack.id);
                  return (
                    <div key={pack.id} className="ui-card agent-knowledge__item">
                      <div className="agent-knowledge__item-info">
                        <div>
                          <strong>{pack.name}</strong>
                          {!pack.enabled ? (
                            <span className="agent-memory__badge">{t('packDisabledBadge')}</span>
                          ) : null}
                        </div>
                        <span className="agent-knowledge__meta">
                          {t('packItemMeta', {
                            root: pack.root,
                            globs: pack.globs.join(', ') || '*',
                            files: entry?.fileCount ?? 0,
                            chunks: entry?.chunkCount ?? 0,
                          })}
                        </span>
                      </div>
                      <div className="agent-knowledge__item-actions">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={pack.enabled}
                          aria-label={t('packEnableAria', { name: pack.name })}
                          className={`agent-skills__switch${pack.enabled ? ' is-checked' : ''}`}
                          disabled={packBusy}
                          onClick={() => void handleToggleKnowledgePack(pack)}
                        >
                          <span className="agent-skills__switch-thumb" />
                        </button>
                        <button
                          type="button"
                          className="chrome-button"
                          disabled={packBusy}
                          onClick={() => handleEditKnowledgePack(pack)}
                        >
                          {t('edit')}
                        </button>
                        <button
                          type="button"
                          className="chrome-button"
                          disabled={packBusy}
                          onClick={() => void handleDeleteKnowledgePack(pack.id)}
                        >
                          {t('remove')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="ui-card agent-knowledge__empty">
                {t('packsEmpty')}
              </div>
            )}

            <form className="ui-card agent-knowledge__search" onSubmit={(e) => void handleSearchKnowledgePacks(e)}>
              <div className="agent-knowledge__search-row">
                <input
                  type="search"
                  className="ui-field"
                  aria-label={t('packSearchAria')}
                  placeholder={t('packSearchPlaceholder')}
                  value={packSearchQuery}
                  onChange={(e) => setPackSearchQuery(e.currentTarget.value)}
                />
                <button
                  type="submit"
                  className="chrome-button"
                  disabled={packBusy || !packSearchQuery.trim()}
                >
                  {t('searchPacksButton')}
                </button>
              </div>
              {packSearchMatches.length > 0 ? (
                <div className="agent-knowledge__matches">
                  <div className="agent-knowledge__meta">
                    {t('packSearchSummary', {
                      count: packSearchMatches.length,
                      chars: packSearchChars,
                    })}
                  </div>
                  {packSearchMatches.map((m, idx) => (
                    <div key={`${m.packId}-${m.lineStart}-${idx}`} className="agent-knowledge__match">
                      <strong>{m.heading}</strong> <span>({m.packName} · L{m.lineStart}-{m.lineEnd})</span>
                      <p>{m.preview}</p>
                    </div>
                  ))}
                </div>
              ) : null}
            </form>
          </div>
        </div>
      ) : memoryRoomView === 'learned' ? (
        <div className="agent-memory__room" id="agent-learned-room" role="tabpanel">
          <AgentLearningPanel
            agentId={effectiveAgentId}
            agentName={effectiveAgentName}
            workspaceId={workspaceIdProp}
            readOnly={readOnlyProp}
            onOpenThread={onOpenThreadProp}
            onMindChanged={refreshAgentMind}
          />
        </div>
      ) : memoryRoomView === 'graph' ? (
        <div className="agent-memory__room" id="agent-graph-room" role="tabpanel">
          <div className="agent-mind-column">
            {effectiveAgentId ? (
              <AgentMemoryGraphView
                agentId={effectiveAgentId}
                skills={activeMind?.skills ?? []}
              />
            ) : (
              <p className="agent-mind-lede" role="status">
                Select an agent to inspect its memory and skill graph.
              </p>
            )}
          </div>
        </div>
      ) : (
        <>

      {/* Read Issue Alert Banner */}
      {(isMemoryUnreadable || activeRevision === null) && (
        <div className="agent-memory__read-issue" role="alert">
          <AlertTriangleIcon size={17} />
          <span>
            <strong>{t('memoryReadOnlyTitle')}</strong>
            {' '}{t('memoryReadOnlyBody')}
          </span>
        </div>
      )}

      {/* Success Notification */}
      {successMessageProp && (
        <p className="sr-only" role="status">
          {successMessageProp}
        </p>
      )}

      {/* Error Notification */}
      {(inlineError || errorProp) && (
        <p className="agent-feedback agent-feedback--error agent-memory__feedback" role="alert">
          {inlineError || errorProp}
        </p>
      )}

      {/* Ledger Body */}
      <div className="agent-memory__room" id="agent-memory-room" role="tabpanel">
        {effectiveAgentId ? (
          <div
            className="agent-mind-column"
            style={{ display: 'flex', flexDirection: 'column', gap: '12px', paddingBottom: 0 }}
          >
            <PromptFootprintMeter agentId={effectiveAgentId} />
            <PendingWritesQueuePanel
              agentId={effectiveAgentId}
              onMutated={refreshAgentMind}
            />
          </div>
        ) : null}
        {activeTarget === 'memory' && effectiveAgentId && !readOnlyProp ? (
          <div className="agent-mind-column">
            <form className="agent-home__forget-bar" onSubmit={(e) => void handleForgetFact(e)}>
              <div className="agent-home__forget-row">
                <input
                  type="text"
                  className="ui-field"
                  aria-label={t('forgetFactAria')}
                  placeholder={t('forgetFactPlaceholder')}
                  value={forgetQuery}
                  disabled={forgetBusy}
                  onChange={(e) => setForgetQuery(e.currentTarget.value)}
                />
                <button
                  type="submit"
                  className="chrome-button agent-home__forget-btn"
                  disabled={forgetBusy || !forgetQuery.trim()}
                >
                  {forgetBusy ? t('forgetting') : t('forgetFact')}
                </button>
              </div>
              {forgetError ? (
                <p className="agent-home__status agent-home__status--error" role="alert">
                  {forgetError}
                </p>
              ) : null}
              {forgetStatus ? (
                <p className="agent-home__status" role="status">
                  {forgetStatus}
                </p>
              ) : null}
            </form>
          </div>
        ) : null}
        {memoryClusters.length > 0 ? (
          <div className="agent-mind-column">
            <p className={`agent-mind-lede${isWarningLede ? ' agent-mind-lede--warning' : ''}`}>
              {defaultLedeOrTitle}
            </p>

            <div className="agent-memory__toolbar">
              <input
                type="search"
                className="ui-field agent-memory__filter-input"
                aria-label={t('filterMemoryAria')}
                placeholder={t('filterMemoryPlaceholder')}
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.currentTarget.value)}
              />
              <button
                type="button"
                className="chrome-button"
                onClick={() => setShowArchived((v) => !v)}
              >
                {showArchived ? t('hideArchived') : t('showArchived')}
              </button>
            </div>

            <div className="agent-memory__clusters">
              {filteredClusters.map((cluster) => (
                <section
                  key={`${cluster.heading ?? 'unheaded'}-${cluster.entries[0]?.index ?? 'empty'}`}
                  className="ui-card agent-memory__cluster"
                >
                  {cluster.heading && <h2 className="ui-eyebrow">{cluster.heading}</h2>}
                  <div>
                    {cluster.entries.map((entry) => {
                      const entryMeta = getEntryMeta(entry.text);
                      const isPinned = Boolean(entryMeta?.pinned);
                      const isArchived = Boolean(entryMeta?.archived);
                      const verifiedAt = entryMeta?.lastVerifiedAtUnixMs ?? activeMind?.memoryUpdatedAtUnixMs ?? 0;
                      const isStale = verifiedAt > 0 && Date.now() - verifiedAt > STALE_MEMORY_MS;
                      return (
                      <div key={`${entry.index}-${entry.text}`} className="agent-memory__entry">
                        {editingEntry?.index === entry.index && editingEntry.original === entry.text ? (
                          <div className="agent-memory__inline-editor">
                            <label className="sr-only" htmlFor={`memory-entry-${entry.index}`}>
                              {t('editMemoryEntry')}
                            </label>
                            <textarea
                              id={`memory-entry-${entry.index}`}
                              rows={2}
                              value={editingEntry.draft}
                              onChange={(e) => {
                                const val = e.currentTarget.value;
                                setEditingEntry((prev) => (prev ? { ...prev, draft: val } : null));
                              }}
                              autoFocus
                            />
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={isSaving}
                              onClick={() => setEditingEntry(null)}
                            >
                              {t('cancel')}
                            </button>
                            <button
                              type="button"
                              className="primary-button"
                              disabled={isSaving || editingEntry.draft.trim() === entry.text}
                              onClick={() => void handleSaveInline()}
                            >
                              {t('save')}
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="agent-memory__entry-text"
                              disabled={isLocked}
                              onClick={() =>
                                setEditingEntry({
                                  index: entry.index,
                                  original: entry.text,
                                  draft: entry.text,
                                })
                              }
                              title={t('editMemoryEntry')}
                            >
                              <span>{entry.body}</span>
                              {isPinned ? <span className="agent-memory__badge agent-memory__badge--pinned">{t('badgePinned')}</span> : null}
                              {isArchived ? <span className="agent-memory__badge">{t('badgeArchived')}</span> : null}
                              {isStale ? <span className="agent-memory__badge agent-memory__badge--stale">{t('badgeStale')}</span> : null}
                            </button>
                            <div className="agent-memory__entry-actions">
                              {effectiveAgentId ? (
                                <>
                                  <button
                                    type="button"
                                    className="agent-memory__meta-btn"
                                    aria-label={isPinned ? t('unpinMemoryEntry') : t('pinMemoryEntry')}
                                    onClick={() => void handleMemoryMetaAction(entry.text, isPinned ? 'unpin' : 'pin')}
                                  >
                                    {isPinned ? t('unpin') : t('pin')}
                                  </button>
                                  {isStale ? (
                                    <button
                                      type="button"
                                      className="agent-memory__meta-btn"
                                      aria-label={t('verifyMemoryEntry')}
                                      onClick={() => void handleMemoryMetaAction(entry.text, 'verify')}
                                    >
                                      {t('verify')}
                                    </button>
                                  ) : null}
                                  <button
                                    type="button"
                                    className="agent-memory__meta-btn"
                                    aria-label={isArchived ? t('restoreMemoryEntry') : t('archiveMemoryEntry')}
                                    onClick={() => void handleMemoryMetaAction(entry.text, isArchived ? 'unarchive' : 'archive')}
                                  >
                                    {isArchived ? t('restore') : t('archive')}
                                  </button>
                                </>
                              ) : null}
                              <button
                                type="button"
                                aria-label={t('editMemoryEntry')}
                                disabled={isLocked}
                                onClick={() =>
                                  setEditingEntry({
                                    index: entry.index,
                                    original: entry.text,
                                    draft: entry.text,
                                  })
                                }
                              >
                                <PencilIcon size={11} />
                              </button>
                              <button
                                type="button"
                                aria-label={t('deleteMemoryEntry')}
                                disabled={isLocked}
                                onClick={() => void handleDeleteEntry(entry.index, entry.text)}
                              >
                                <Trash2Icon size={11} />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          </div>
        ) : (
          <section className="empty-surface empty-surface--inline agent-memory__empty" role="status">
            <span aria-hidden="true" className="empty-surface__icon">
              {activeTarget === 'memory' ? <BrainIcon size={22} /> : <UserRoundIcon size={22} />}
            </span>
            <div className="empty-surface__copy">
              <h1>{defaultLedeOrTitle}</h1>
              {isEmpty && !isWarningLede && <p>{emptyExampleDescription}</p>}
            </div>
            <span className="sr-only">{t('noMemoryEntries')}</span>
          </section>
        )}
      </div>

      {/* Composer at Bottom */}
      <div className="agent-memory__composer-shell">
        {nearDuplicateMatch && !duplicateAcknowledged ? (
          <div className="agent-memory__dup-warning" role="status">
            <span>
              {t('possibleDuplicate', { pct: Math.round(nearDuplicateMatch.score * 100) })}
            </span>
            <button
              type="button"
              className="chrome-button"
              onClick={() => setDuplicateAcknowledged(true)}
            >
              {t('addAnyway')}
            </button>
          </div>
        ) : null}
        <div className="agent-memory__composer">
          <label className="sr-only" htmlFor="agent-memory-note">
            {activeTarget === 'memory' ? t('addMemoryNoteLabel') : t('addUserDetailLabel')}
          </label>
          <textarea
            id="agent-memory-note"
            rows={1}
            value={newNoteText}
            disabled={isLocked}
            onChange={(e) => {
              setNewNoteText(e.currentTarget.value);
              setDuplicateAcknowledged(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !(e.nativeEvent as any)?.isComposing) {
                e.preventDefault();
                void handleAddNote();
              }
            }}
            placeholder={
              activeTarget === 'memory'
                ? t('addMemoryNotePlaceholder')
                : t('addUserDetailPlaceholder')
            }
          />
          {newNoteText.trim().length > 0 && (
            <button
              type="button"
              className="agent-memory__send"
              aria-label={t('addButtonAria')}
              disabled={isLocked || (Boolean(nearDuplicateMatch) && !duplicateAcknowledged)}
              onClick={() => void handleAddNote()}
            >
              <ArrowUpIcon size={13} />
            </button>
          )}
        </div>
      </div>
        </>
      )}
    </div>
  );
};

export { AgentMemoryTab as AgentMemoryPane };
export default AgentMemoryTab;
