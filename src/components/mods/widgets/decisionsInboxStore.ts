import { useSyncExternalStore } from 'react';
import { setShared } from '../../../lib/extensions/extensionSharedBus';
import type { ModAskItem, ModGitSlice } from '../../../lib/mods/modTypes';

export const DECISIONS_INBOX_STORAGE_KEY = 'kite.decisionsInbox.v1';
export const DECISIONS_INBOX_COUNTS_BUS_KEY = 'decisions-inbox.counts';
export const DECISIONS_INBOX_FINDINGS_BUS_KEY = 'decisions-inbox.findings';
export const GIT_WORKBENCH_PR_SUMMARY_BUS_KEY = 'git-workbench.pr-summary';

export type FindingSeverity = 'high' | 'medium' | 'low';

export interface DecisionOption {
  index: number;
  label: string;
  decision?: 'approve' | 'deny';
  promptText?: string;
  actionKind?: 'approval' | 'prompt' | 'open-show' | 'focus-thread';
  recommended?: boolean;
}

export interface EnrichedDecisionAsk extends ModAskItem {
  recommendation: string;
  recommendedOptionIndex: number;
  rationale: string;
  options: DecisionOption[];
  snoozedUntilMs: number | null;
  isSnoozed: boolean;
}

export interface DecisionFinding {
  id: string;
  severity: FindingSeverity;
  summary: string;
  filePath?: string;
  line?: number;
  source?: string;
  createdAtMs: number;
  dismissed: boolean;
  convertedToPrompt: boolean;
}

export type DecisionPrStatus =
  | 'awaiting-review'
  | 'changes-requested'
  | 'failing-checks'
  | 'ready';

export interface DecisionPrItem {
  id: string;
  number?: number;
  title: string;
  branch?: string;
  author?: string;
  url?: string;
  status: DecisionPrStatus;
  unresolvedComments: number;
  failingChecks: number;
  updatedAtMs?: number;
}

export interface DecisionsInboxCounts {
  unsnoozedAsks: number;
  snoozedAsks: number;
  activeFindings: number;
  highFindings: number;
  awaitingPrs: number;
  urgentTotal: number;
}

export interface DecisionsInboxPersistedState {
  snoozedUntilById: Record<string, number>;
  localFindings: DecisionFinding[];
  dismissedFindingIds: string[];
  convertedFindingIds: string[];
}

const MAX_LOCAL_FINDINGS = 80;
const MAX_OPTIONS = 9;

function createEmptyState(): DecisionsInboxPersistedState {
  return {
    snoozedUntilById: {},
    localFindings: [],
    dismissedFindingIds: [],
    convertedFindingIds: [],
  };
}

function isSeverity(value: unknown): value is FindingSeverity {
  return value === 'high' || value === 'medium' || value === 'low';
}

function sanitizeOptionalString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function sanitizeFinding(raw: unknown): DecisionFinding | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = sanitizeOptionalString(obj.id, 120);
  const summary = sanitizeOptionalString(obj.summary, 400);
  if (!id || !summary) return null;
  const severity: FindingSeverity = isSeverity(obj.severity) ? obj.severity : 'medium';
  const filePath = sanitizeOptionalString(obj.filePath, 260);
  const line =
    typeof obj.line === 'number' && Number.isInteger(obj.line) && obj.line >= 1
      ? obj.line
      : undefined;
  const source = sanitizeOptionalString(obj.source, 80);
  const createdAtMs =
    typeof obj.createdAtMs === 'number' && Number.isFinite(obj.createdAtMs)
      ? obj.createdAtMs
      : Date.now();
  return {
    id,
    severity,
    summary,
    ...(filePath ? { filePath } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(source ? { source } : {}),
    createdAtMs,
    dismissed: obj.dismissed === true,
    convertedToPrompt: obj.convertedToPrompt === true,
  };
}

function readPersistedState(): DecisionsInboxPersistedState {
  if (typeof localStorage === 'undefined') return createEmptyState();
  try {
    const raw = localStorage.getItem(DECISIONS_INBOX_STORAGE_KEY);
    if (!raw) return createEmptyState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createEmptyState();
    }
    const obj = parsed as Record<string, unknown>;
    const snoozedUntilById: Record<string, number> = {};
    if (obj.snoozedUntilById && typeof obj.snoozedUntilById === 'object' && !Array.isArray(obj.snoozedUntilById)) {
      for (const [k, v] of Object.entries(obj.snoozedUntilById as Record<string, unknown>)) {
        if (k && typeof v === 'number' && Number.isFinite(v) && v > 0) {
          snoozedUntilById[k] = v;
        }
      }
    }
    const localFindings: DecisionFinding[] = [];
    if (Array.isArray(obj.localFindings)) {
      for (const item of obj.localFindings) {
        const clean = sanitizeFinding(item);
        if (clean) localFindings.push(clean);
      }
    }
    const dismissedFindingIds = Array.isArray(obj.dismissedFindingIds)
      ? obj.dismissedFindingIds.filter((v): v is string => typeof v === 'string' && v.length > 0)
      : [];
    const convertedFindingIds = Array.isArray(obj.convertedFindingIds)
      ? obj.convertedFindingIds.filter((v): v is string => typeof v === 'string' && v.length > 0)
      : [];
    return {
      snoozedUntilById,
      localFindings: localFindings.slice(0, MAX_LOCAL_FINDINGS),
      dismissedFindingIds,
      convertedFindingIds,
    };
  } catch {
    return createEmptyState();
  }
}

function writePersistedState(state: DecisionsInboxPersistedState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(DECISIONS_INBOX_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private mode failures gracefully.
  }
}

let storeState: DecisionsInboxPersistedState = readPersistedState();
const listeners = new Set<() => void>();
let lastPublishedCountsJson = '';

function emitChange(): void {
  writePersistedState(storeState);
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

export function getDecisionsInboxState(): DecisionsInboxPersistedState {
  return storeState;
}

export function subscribeDecisionsInbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDecisionsInboxState(): DecisionsInboxPersistedState {
  return useSyncExternalStore(
    subscribeDecisionsInbox,
    getDecisionsInboxState,
    getDecisionsInboxState
  );
}

/** Snoozes an ask item for `minutes` (minimum 1 minute). */
export function snoozeItem(id: string, minutes: number, nowMs: number = Date.now()): void {
  const trimmed = id.trim();
  if (!trimmed) return;
  const clampedMinutes = Math.max(1, Math.min(24 * 60, Math.round(minutes)));
  const untilMs = nowMs + clampedMinutes * 60_000;
  storeState = {
    ...storeState,
    snoozedUntilById: {
      ...storeState.snoozedUntilById,
      [trimmed]: untilMs,
    },
  };
  emitChange();
}

/** Immediately wakes a snoozed ask item. */
export function wakeItem(id: string): void {
  const trimmed = id.trim();
  if (!trimmed || !(trimmed in storeState.snoozedUntilById)) return;
  const nextSnoozed = { ...storeState.snoozedUntilById };
  delete nextSnoozed[trimmed];
  storeState = {
    ...storeState,
    snoozedUntilById: nextSnoozed,
  };
  emitChange();
}

/** Returns whether an item is actively snoozed at `nowMs`. */
export function isSnoozed(id: string, nowMs: number = Date.now()): boolean {
  const until = storeState.snoozedUntilById[id];
  return typeof until === 'number' && until > nowMs;
}

export function getSnoozedUntil(id: string): number | null {
  const until = storeState.snoozedUntilById[id];
  return typeof until === 'number' && Number.isFinite(until) ? until : null;
}

export function pruneExpiredSnoozes(nowMs: number = Date.now()): void {
  const entries = Object.entries(storeState.snoozedUntilById);
  const active: Record<string, number> = {};
  let changed = false;
  for (const [id, until] of entries) {
    if (until > nowMs) {
      active[id] = until;
    } else {
      changed = true;
    }
  }
  if (!changed) return;
  storeState = {
    ...storeState,
    snoozedUntilById: active,
  };
  emitChange();
}

export function addLocalFinding(input: {
  severity: FindingSeverity;
  summary: string;
  filePath?: string;
  line?: number;
  source?: string;
  nowMs?: number;
}): DecisionFinding | null {
  const summary = input.summary.trim();
  if (!summary) return null;
  const nowMs = input.nowMs ?? Date.now();
  const finding: DecisionFinding = {
    id: `find-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
    severity: isSeverity(input.severity) ? input.severity : 'medium',
    summary: summary.slice(0, 400),
    ...(input.filePath?.trim() ? { filePath: input.filePath.trim().slice(0, 260) } : {}),
    ...(typeof input.line === 'number' && Number.isInteger(input.line) && input.line >= 1
      ? { line: input.line }
      : {}),
    ...(input.source?.trim() ? { source: input.source.trim().slice(0, 80) } : {}),
    createdAtMs: nowMs,
    dismissed: false,
    convertedToPrompt: false,
  };
  storeState = {
    ...storeState,
    localFindings: [finding, ...storeState.localFindings].slice(0, MAX_LOCAL_FINDINGS),
  };
  emitChange();
  return finding;
}

export function dismissFinding(id: string): void {
  if (!id) return;
  const nextDismissed = storeState.dismissedFindingIds.includes(id)
    ? storeState.dismissedFindingIds
    : [...storeState.dismissedFindingIds, id];
  const nextLocal = storeState.localFindings.map((item) =>
    item.id === id ? { ...item, dismissed: true } : item
  );
  storeState = {
    ...storeState,
    dismissedFindingIds: nextDismissed,
    localFindings: nextLocal,
  };
  emitChange();
}

export function restoreFinding(id: string): void {
  if (!id) return;
  storeState = {
    ...storeState,
    dismissedFindingIds: storeState.dismissedFindingIds.filter((item) => item !== id),
    localFindings: storeState.localFindings.map((item) =>
      item.id === id ? { ...item, dismissed: false } : item
    ),
  };
  emitChange();
}

export function markFindingConverted(id: string): void {
  if (!id) return;
  const nextConverted = storeState.convertedFindingIds.includes(id)
    ? storeState.convertedFindingIds
    : [...storeState.convertedFindingIds, id];
  const nextLocal = storeState.localFindings.map((item) =>
    item.id === id ? { ...item, convertedToPrompt: true } : item
  );
  storeState = {
    ...storeState,
    convertedFindingIds: nextConverted,
    localFindings: nextLocal,
  };
  emitChange();
}

function parseNumberedOptionsFromSummary(summary: string): DecisionOption[] {
  const lines = summary.split(/\r?\n/);
  const options: DecisionOption[] = [];
  const optionRe = /^\s*([1-9])[.)]\s+(.+)$/;
  for (const line of lines) {
    const match = optionRe.exec(line);
    if (!match) continue;
    const labelRaw = match[2].trim();
    if (!labelRaw) continue;
    const isRecommended = /\(recommended\)|\[recommended\]|\*recommended\*/i.test(labelRaw);
    const label = labelRaw
      .replace(/\s*(?:\(recommended\)|\[recommended\]|\*recommended\*)\s*/gi, '')
      .trim()
      .slice(0, 72);
    if (!label) continue;
    options.push({
      index: options.length + 1,
      label,
      actionKind: 'prompt',
      promptText: `Choose option ${options.length + 1}: ${label}`,
      ...(isRecommended ? { recommended: true } : {}),
    });
    if (options.length >= MAX_OPTIONS) break;
  }
  return options;
}

function extractTaggedField(summary: string, labels: readonly string[]): string | null {
  const pattern = new RegExp(`(?:^|\\n)\\s*(?:${labels.join('|')})\\s*:\\s*(.+)$`, 'im');
  const match = pattern.exec(summary);
  return match ? match[1].trim() : null;
}

function firstMeaningfulLine(summary: string): string | null {
  const lines = summary
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^[1-9][.)]\s+/.test(line) && !/^(?:recommendation|recommended|rationale|why)\s*:/i.test(line));
  return lines[0] ?? null;
}

/**
 * Enriches a live `ModAskItem` with parsed recommendation, rationale, numbered
 * 1..9 options, and snooze metadata.
 */
export function enrichAskItem(
  ask: ModAskItem,
  snoozedUntilById: Record<string, number>,
  nowMs: number = Date.now()
): EnrichedDecisionAsk {
  const rawSummary = ask.summary?.trim() ?? '';
  const parsedRec = rawSummary
    ? extractTaggedField(rawSummary, ['recommendation', 'recommended', 'recommend'])
    : null;
  const parsedRationale = rawSummary
    ? extractTaggedField(rawSummary, ['rationale', 'why', 'reason'])
    : null;
  const parsedOptions = rawSummary ? parseNumberedOptionsFromSummary(rawSummary) : [];

  let options: DecisionOption[];
  let recommendation: string;
  let rationale: string;

  if (ask.kind === 'approval') {
    const preferDeny = Boolean(
      parsedRec && /\b(?:deny|reject|block|decline)\b/i.test(parsedRec)
    );
    options =
      parsedOptions.length >= 2
        ? parsedOptions.map((opt, idx) => ({
            ...opt,
            index: idx + 1,
            decision: idx === 0 ? 'approve' : idx === 1 ? 'deny' : undefined,
            actionKind: idx <= 1 ? 'approval' : 'prompt',
          }))
        : [
            {
              index: 1,
              label: 'Approve',
              decision: 'approve',
              actionKind: 'approval',
              recommended: !preferDeny && !ask.urgent,
            },
            {
              index: 2,
              label: 'Deny',
              decision: 'deny',
              actionKind: 'approval',
              recommended: preferDeny,
            },
          ];
    recommendation =
      parsedRec ??
      (ask.urgent
        ? 'Inspect before approving'
        : 'Approve');
    rationale =
      parsedRationale ??
      firstMeaningfulLine(rawSummary) ??
      'Agent paused awaiting explicit permission to continue this step.';
  } else if (ask.kind === 'show-question') {
    options =
      parsedOptions.length > 0
        ? parsedOptions
        : [
            {
              index: 1,
              label: 'Open Show',
              actionKind: 'open-show',
              recommended: true,
            },
            {
              index: 2,
              label: 'Jump to thread',
              actionKind: 'focus-thread',
            },
          ];
    const recOpt = options.find((opt) => opt.recommended) ?? options[0];
    recommendation = parsedRec ?? recOpt.label;
    rationale =
      parsedRationale ??
      firstMeaningfulLine(rawSummary) ??
      'Agent needs a structured answer in Show before continuing.';
  } else {
    options =
      parsedOptions.length > 0
        ? parsedOptions
        : [
            {
              index: 1,
              label: 'Inspect thread',
              actionKind: 'focus-thread',
              recommended: true,
            },
            {
              index: 2,
              label: 'Ask agent to retry',
              actionKind: 'prompt',
              promptText: `Investigate the error "${ask.title}" and retry safely.`,
            },
          ];
    recommendation = parsedRec ?? 'Inspect error in thread';
    rationale =
      parsedRationale ??
      firstMeaningfulLine(rawSummary) ??
      'Run hit a blocking error and needs supervision.';
  }

  const explicitRecIdx = options.findIndex((opt) => opt.recommended);
  const recommendedOptionIndex = explicitRecIdx >= 0 ? options[explicitRecIdx].index : 1;
  if (explicitRecIdx < 0 && options[0] && !(ask.kind === 'approval' && ask.urgent)) {
    options[0] = { ...options[0], recommended: true };
  }

  const rawUntil = snoozedUntilById[ask.id];
  const snoozedUntilMs = typeof rawUntil === 'number' && Number.isFinite(rawUntil) ? rawUntil : null;
  const snoozed = snoozedUntilMs !== null && snoozedUntilMs > nowMs;

  return {
    ...ask,
    recommendation,
    recommendedOptionIndex,
    rationale,
    options: options.slice(0, MAX_OPTIONS),
    snoozedUntilMs,
    isSnoozed: snoozed,
  };
}

/**
 * Merges findings from `extensionSharedBus` `'decisions-inbox.findings'` with
 * persisted local findings and dismissed/converted state.
 */
export function hydrateFindings(
  busRaw: unknown,
  state: DecisionsInboxPersistedState
): DecisionFinding[] {
  const dismissedSet = new Set(state.dismissedFindingIds);
  const convertedSet = new Set(state.convertedFindingIds);
  const byId = new Map<string, DecisionFinding>();

  const busItems = Array.isArray(busRaw)
    ? busRaw
    : busRaw && typeof busRaw === 'object' && Array.isArray((busRaw as Record<string, unknown>).items)
      ? ((busRaw as Record<string, unknown>).items as unknown[])
      : [];

  for (const item of busItems) {
    const clean = sanitizeFinding(item);
    if (!clean) continue;
    byId.set(clean.id, {
      ...clean,
      dismissed: clean.dismissed || dismissedSet.has(clean.id),
      convertedToPrompt: clean.convertedToPrompt || convertedSet.has(clean.id),
    });
  }

  for (const local of state.localFindings) {
    byId.set(local.id, {
      ...local,
      dismissed: local.dismissed || dismissedSet.has(local.id),
      convertedToPrompt: local.convertedToPrompt || convertedSet.has(local.id),
    });
  }

  const severityRank: Record<FindingSeverity, number> = { high: 0, medium: 1, low: 2 };
  return Array.from(byId.values()).sort(
    (a, b) => severityRank[a.severity] - severityRank[b.severity] || b.createdAtMs - a.createdAtMs
  );
}

function normalizePrStatus(raw: unknown, failingChecks: number): DecisionPrStatus {
  if (
    raw === 'awaiting-review' ||
    raw === 'changes-requested' ||
    raw === 'failing-checks' ||
    raw === 'ready'
  ) {
    return raw;
  }
  if (failingChecks > 0) return 'failing-checks';
  return 'awaiting-review';
}

function sanitizePrItem(raw: unknown, fallbackIndex: number): DecisionPrItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const title = sanitizeOptionalString(obj.title, 200);
  if (!title) return null;
  const number =
    typeof obj.number === 'number' && Number.isInteger(obj.number) && obj.number > 0
      ? obj.number
      : undefined;
  const id =
    sanitizeOptionalString(obj.id, 120) ??
    (number !== undefined ? `pr-${number}` : `pr-${fallbackIndex}`);
  const unresolvedComments =
    typeof obj.unresolvedComments === 'number' && Number.isFinite(obj.unresolvedComments)
      ? Math.max(0, Math.floor(obj.unresolvedComments))
      : 0;
  const failingChecks =
    typeof obj.failingChecks === 'number' && Number.isFinite(obj.failingChecks)
      ? Math.max(0, Math.floor(obj.failingChecks))
      : 0;
  return {
    id,
    ...(number !== undefined ? { number } : {}),
    title,
    ...(sanitizeOptionalString(obj.branch, 120) ? { branch: sanitizeOptionalString(obj.branch, 120) } : {}),
    ...(sanitizeOptionalString(obj.author, 80) ? { author: sanitizeOptionalString(obj.author, 80) } : {}),
    ...(sanitizeOptionalString(obj.url, 300) ? { url: sanitizeOptionalString(obj.url, 300) } : {}),
    status: normalizePrStatus(obj.status, failingChecks),
    unresolvedComments,
    failingChecks,
    ...(typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs)
      ? { updatedAtMs: obj.updatedAtMs }
      : {}),
  };
}

/**
 * Hydrates PR review items from `extensionSharedBus` `'git-workbench.prSummary'`.
 * Accepts an array of PR items, `{ items: [...] }`, `{ prs: [...] }`, or a single PR summary object.
 */
export function hydratePrSummary(busRaw: unknown, _gitSlice?: ModGitSlice): DecisionPrItem[] {
  if (!busRaw) return [];
  let candidates: unknown[] = [];
  if (Array.isArray(busRaw)) {
    candidates = busRaw;
  } else if (typeof busRaw === 'object') {
    const obj = busRaw as Record<string, unknown>;
    if (Array.isArray(obj.prs)) {
      candidates = obj.prs;
    } else if (Array.isArray(obj.items)) {
      candidates = obj.items;
    } else if (typeof obj.title === 'string') {
      candidates = [obj];
    }
  }
  const result: DecisionPrItem[] = [];
  candidates.forEach((item, idx) => {
    const clean = sanitizePrItem(item, idx + 1);
    if (clean) result.push(clean);
  });
  return result;
}

export function computeInboxCounts(
  asks: readonly EnrichedDecisionAsk[],
  findings: readonly DecisionFinding[],
  prs: readonly DecisionPrItem[]
): DecisionsInboxCounts {
  let unsnoozedAsks = 0;
  let snoozedAsks = 0;
  for (const ask of asks) {
    if (ask.isSnoozed) snoozedAsks += 1;
    else unsnoozedAsks += 1;
  }
  let activeFindings = 0;
  let highFindings = 0;
  for (const finding of findings) {
    if (finding.dismissed) continue;
    activeFindings += 1;
    if (finding.severity === 'high') highFindings += 1;
  }
  const awaitingPrs = prs.length;
  return {
    unsnoozedAsks,
    snoozedAsks,
    activeFindings,
    highFindings,
    awaitingPrs,
    urgentTotal: unsnoozedAsks + highFindings,
  };
}

export function publishInboxCounts(counts: DecisionsInboxCounts): void {
  const serialized = JSON.stringify(counts);
  if (serialized === lastPublishedCountsJson) return;
  lastPublishedCountsJson = serialized;
  setShared(DECISIONS_INBOX_COUNTS_BUS_KEY, counts);
}

export function resetDecisionsInboxStoreForTests(): void {
  storeState = createEmptyState();
  lastPublishedCountsJson = '';
  listeners.clear();
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(DECISIONS_INBOX_STORAGE_KEY);
    } catch {
      // Ignore storage failures in test teardown.
    }
  }
}
