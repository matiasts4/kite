// Kite Code — Closed-Loop Subagent Return Watcher (S2)
// Watches child subagents launched from Voice Mode via Tauri `chat-subagent-event` (with a
// bounded fallback poll only while active subagents are tracked), reads real final output via
// `dispatch_read`, records concise findings into Working Context & Episodic Memory, projects
// a proactive assistant report into the thread timeline, and speaks through `VoiceTurnArbitrator`.

import * as ipc from '../ipc';
import { invokeCommand, listChatSummaries, loadChatThread } from '../ipc';
import type { SubagentDelegationMode } from './contract';
import { ctxClient } from './context/ctxClient';
import { recordDelegation } from './context/episodicMemory';
import {
  MAX_ACTIONABLE_DIGEST_CHARS,
  resolveWorkingContextScopeKey,
  upsertSubagentFinding,
} from './context/workingContext';
import { ttsNarrator } from './ttsNarrator';
import {
  normalizeForVoiceSpeech,
  stripFileReferencesForQualitativeSpeech,
} from './voice/speechProsody';
import { voiceTurnArbitrator } from './voice/turnArbitrator';
import { voiceSessionStore } from './voice/voiceSessionStore';
import { createDispatchRequestId } from './executor/actions/dispatchId';

export interface TrackedSubagentMeta {
  childThreadId: string;
  parentThreadId?: string;
  role: string;
  provider?: string;
  mode?: SubagentDelegationMode;
  task: string;
  workspaceId?: string;
  createdAt?: number;
}

export interface SubagentRunEventPayload {
  kind?: string;
  threadId?: string;
  subagentId?: string;
  childThreadId?: string;
  status?: string;
  run?: {
    subagentId?: string;
    childThreadId?: string;
    role?: string;
    provider?: string;
    status?: string;
    latestActivity?: string;
    items?: Array<{ kind?: string; text?: string; detail?: string }>;
  };
}

export interface SubagentReturnWatcherOptions {
  /** Spoken delivery sink (called through VoiceTurnArbitrator). Defaults to `ttsNarrator.speak`. */
  speak?: (text: string) => void | Promise<void>;
  /** Live flag checking whether a voice session is open. Defaults to `voiceSessionStore`. */
  isVoiceSessionOpen?: () => boolean;
  /** Optional custom reader override for tests. */
  readOutput?: (childThreadId: string, fallbackItems?: Array<{ kind?: string; text?: string }>) => Promise<string>;
  /** Fallback poll interval in ms while tracked subagents are active (default 4000ms). */
  pollIntervalMs?: number;
  /** Clock override for deterministic tests. */
  now?: () => number;
}

interface WatcherRuntime {
  speak: (text: string) => void | Promise<void>;
  isVoiceSessionOpen: () => boolean;
  readOutput: (childThreadId: string, fallbackItems?: Array<{ kind?: string; text?: string }>) => Promise<string>;
  pollIntervalMs: number;
  now: () => number;
}

const FALLBACK_POLL_MS = 8000;
const STORAGE_KEY = 'kite.voiceTrackedSubagents.v1';
const MAX_TRACKED_AGE_MS = 30 * 60 * 1000;
const MAX_TRACKED_ENTRIES = 16;
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'waiting']);

const trackedSubagents = new Map<string, TrackedSubagentMeta>();
const handledSettlements = new Set<string>();
const inFlightSettlements = new Set<string>();
let storageHydrated = false;

function persistTrackedToStorage(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const entries = Array.from(trackedSubagents.values()).slice(-MAX_TRACKED_ENTRIES);
    if (entries.length === 0) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    }
  } catch {}
}

function hydrateTrackedFromStorage(nowMs: number): void {
  if (storageHydrated) return;
  storageHydrated = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    let mutated = false;
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const cid = typeof item.childThreadId === 'string' ? item.childThreadId.trim() : '';
      if (!cid) continue;
      const createdAt = typeof item.createdAt === 'number' ? item.createdAt : 0;
      if (createdAt > 0 && nowMs - createdAt > MAX_TRACKED_AGE_MS) {
        mutated = true;
        continue;
      }
      if (!trackedSubagents.has(cid)) {
        trackedSubagents.set(cid, {
          childThreadId: cid,
          parentThreadId: typeof item.parentThreadId === 'string' ? item.parentThreadId : undefined,
          role: typeof item.role === 'string' && item.role.trim() ? item.role : 'Explorer',
          provider: typeof item.provider === 'string' ? item.provider : undefined,
          mode:
            item.mode === 'explore' || item.mode === 'execute' || item.mode === 'odd'
              ? item.mode
              : undefined,
          task: typeof item.task === 'string' ? item.task : '',
          workspaceId: typeof item.workspaceId === 'string' ? item.workspaceId : undefined,
          createdAt: createdAt || nowMs,
        });
      }
    }
    if (mutated) {
      persistTrackedToStorage();
    }
  } catch {}
}

/** Returns true while at least one Voice-delegated background subagent is still active. */
export function hasActiveTrackedSubagents(): boolean {
  hydrateTrackedFromStorage(activeRuntime?.now() ?? Date.now());
  return trackedSubagents.size > 0;
}

let activeRuntime: WatcherRuntime | null = null;
let unlistenTauriEvent: (() => void) | null = null;
let fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
let watcherGeneration = 0;

function extractLastAssistantFromItems(
  items?: Array<{ kind?: string; text?: string }> | null
): string {
  if (!Array.isArray(items) || items.length === 0) return '';
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it?.kind === 'assistant' && typeof it.text === 'string' && it.text.trim()) {
      return it.text.trim();
    }
  }
  return '';
}

/**
 * Reads the final assistant response from a child subagent or workspace thread
 * using Rust's `dispatch_read` (`last: true`), falling back cleanly to `loadChatThread`
 * and optional event-carried `items`.
 */
export async function readThreadFinalOutput(
  threadId: string,
  fallbackItems?: Array<{ kind?: string; text?: string }>
): Promise<string> {
  const cleanId = (threadId || '').trim();
  if (!cleanId) return '';

  // 1. Primary path: Rust `dispatch_read` with `last: true`
  try {
    const receipt = await invokeCommand<{
      status?: string;
      text?: string;
      error?: string;
    }>('dispatch_read', {
      id: createDispatchRequestId('read'),
      address: `thread:${cleanId}`,
      last: true,
      lines: 120,
      caller: 'human',
    });
    if (typeof receipt?.text === 'string' && receipt.text.trim()) {
      return receipt.text.trim();
    }
  } catch {
    // Fall through to thread loader fallback
  }

  // 2. Fallback: load persisted thread items and grab the last assistant response
  try {
    const thread = await loadChatThread(cleanId);
    const extracted = extractLastAssistantFromItems(thread?.items as any);
    if (extracted) return extracted;
  } catch {
    // Fall through to event items fallback
  }

  // 3. Last resort: items carried directly on the `subagentRunUpdated` payload
  return extractLastAssistantFromItems(fallbackItems);
}

const TECH_SECTION_HEADING_RE =
  /^(?:detalle(?:s)?\s+t[eé]cnic(?:o|os)|archivos?(?:\s+(?:revisados|modificados|editados|tocados|afectados|analizados|clave|relevantes|inspeccionados))?|files?(?:\s+(?:changed|edited|modified|reviewed|inspected|touched|referenced))?|rutas?(?:\s+relevantes)?|referencias?(?:\s+(?:de\s+archivos|t[eé]cnicas))?|evidencia\s+t[eé]cnica|ubicaci[oó]n\s+en\s+c[oó]digo|code\s+references?)\b/i;

const BOILERPLATE_HEADING_RE =
  /^(?:resumen(?:\s+ejecutivo)?|hallazgos?(?:\s+(?:principales|clave))?|conclusiones?|an[aá]lisis|observaciones?|opciones?(?:\s+recomendadas)?|summary|executive\s+summary|findings?|key\s+findings?)$/i;

const FILE_META_FILLER_SENTENCE_RE =
  /^(?:se\s+)?(?:edit[oó]|editaron|revis[oó]|revisaron|revis[eé]|analic[eé]|analiz[oó]|analizaron|modific[oó]|modificaron|toc[oó]|tocaron|consult[oó]|consult[eé]|inspeccion[oó]|inspeccion[eé])\s+(?:ese\s+m[oó]dulo|esos\s+m[oó]dulos|el\s+archivo|los\s+archivos)\.?$/i;

function normalizeHeadingTitle(rawHeading: string): string {
  return stripFileReferencesForQualitativeSpeech(
    rawHeading
      .replace(/`([^`]+)`/g, '$1')
      .replace(/[*~]+/g, '')
      .replace(/\b(?:thread:|agent:|session:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
      .replace(/\(\s*(?:run|id|uuid|hilo|thread|ruta|path)?\s*:?\s*\)/gi, '')
  )
    .replace(/[:.\s]+$/g, '')
    .trim();
}

function cleanBulletOrLineForQualitativeVoice(rawLine: string): string | null {
  const withoutMarker = rawLine
    .trim()
    .replace(/^[-*•]\s+/, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/([a-zA-Z0-9.-]+)(?:\/[^\s,;()'"`]*)?/gi, (_m, host: string) =>
      host.replace(/^www\./i, '')
    )
    .replace(/[*~`]+/g, '')
    .trim();
  if (!withoutMarker) return null;

  const stripped = stripFileReferencesForQualitativeSpeech(withoutMarker);
  if (!stripped || /^[.,;:!?—–-]+$/.test(stripped)) {
    return null;
  }

  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

/**
 * Removes code fences, technical file-inventory sections (`## Detalle técnico`,
 * `## Archivos revisados`, etc.), boilerplate headings, and pure file-list bullets so
 * spoken voice synthesis prioritizes qualitative causes, behaviors, and options.
 */
export function extractQualitativeSubagentText(rawText: string): string {
  const withoutFences = rawText.replace(/```[\s\S]*?```/g, ' ');
  const lines = withoutFences.split(/\r?\n/);

  const filterLines = (skipTechnicalSections: boolean): string[] => {
    const out: string[] = [];
    let inTechnicalSection = false;

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      const mdHeading = trimmed.match(/^#{1,6}\s+(.+?)\s*$/);
      const boldHeading = !mdHeading ? trimmed.match(/^\*\*([^*]{2,80})\*\*:?\s*$/) : null;
      const colonLabel =
        !mdHeading && !boldHeading ? trimmed.match(/^([^:\n]{2,60}):\s*$/) : null;

      const headingCandidate = mdHeading?.[1] || boldHeading?.[1] || colonLabel?.[1];
      if (headingCandidate && (!colonLabel || TECH_SECTION_HEADING_RE.test(headingCandidate.trim()))) {
        const normalizedHeading = normalizeHeadingTitle(headingCandidate);
        if (TECH_SECTION_HEADING_RE.test(headingCandidate.trim())) {
          inTechnicalSection = true;
          continue;
        }
        inTechnicalSection = false;
        if (!normalizedHeading || BOILERPLATE_HEADING_RE.test(normalizedHeading)) {
          continue;
        }
        out.push(normalizedHeading);
        continue;
      }

      if (skipTechnicalSections && inTechnicalSection) {
        continue;
      }

      const cleanedLine = cleanBulletOrLineForQualitativeVoice(trimmed);
      if (cleanedLine) {
        out.push(cleanedLine);
      }
    }

    return out;
  };

  let kept = filterLines(true);
  if (kept.length === 0) {
    kept = filterLines(false);
  }

  return kept
    .map((line) => (/[.!?…]$/.test(line) ? line : `${line}.`))
    .join(' ');
}

const FILE_PATH_RE = /(?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]{1,8}(?::\d+)?/g;
const BACKTICK_SYMBOL_RE = /`([^`\n]{2,64})`/g;
const SIGNAL_LINE_RE =
  /(?:error|fail(?:ed)?|exception|ts\d+|err_|panic|verdict|conclusi[oó]n|hallazgo|next|siguiente|fix|warning|blocked|waiting|confirmaci[oó]n|pass(?:ed)?)/i;

function clampActionableDigest(text: string, maxChars: number = MAX_ACTIONABLE_DIGEST_CHARS): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > maxChars * 0.5 ? cut.slice(0, sp) : cut).trim()}…`;
}

/**
 * Builds a concise, structured technical digest (`<= 450` chars) preserving concrete file paths,
 * symbols, error/verdict lines, and actionable next-step detail for WorkingContext & receipts.
 */
export function buildActionableDigest(params: {
  role: string;
  status: 'completed' | 'failed' | 'waiting';
  rawOutput: string;
  fallbackSummary?: string;
  maxChars?: number;
}): string {
  const maxChars = Math.min(MAX_ACTIONABLE_DIGEST_CHARS, Math.max(80, params.maxChars ?? MAX_ACTIONABLE_DIGEST_CHARS));
  const prefix = `[${params.role}:${params.status}]`;
  const raw = (params.rawOutput || '').trim();
  if (!raw) {
    const fb = (params.fallbackSummary || '').trim();
    return clampActionableDigest(fb ? `${prefix} ${fb}` : prefix, maxChars);
  }

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('```') && !/^#{1,6}\s*$/.test(l) && !/^[-=]{3,}$/.test(l))
    .map((l) => l.replace(/^#{1,6}\s+/, '').replace(/^[-*•]\s+/, '').trim())
    .filter(Boolean);

  const signalLines = lines.filter((l) => SIGNAL_LINE_RE.test(l));
  const chosenLines: string[] = [];
  for (const l of [...signalLines, ...lines]) {
    if (chosenLines.includes(l)) continue;
    chosenLines.push(l);
    if (chosenLines.length >= 3) break;
  }

  const body = chosenLines.join(' | ');
  const fileMatches = Array.from(new Set(raw.match(FILE_PATH_RE) ?? []));
  const symbolMatches: string[] = [];
  let sym: RegExpExecArray | null;
  BACKTICK_SYMBOL_RE.lastIndex = 0;
  while ((sym = BACKTICK_SYMBOL_RE.exec(raw)) !== null) {
    const token = sym[1].trim();
    if (token && !fileMatches.includes(token) && !symbolMatches.includes(token)) {
      symbolMatches.push(token);
      if (symbolMatches.length >= 4) break;
    }
  }

  const missingFiles = fileMatches.filter((f) => !body.includes(f)).slice(0, 3);
  const missingSymbols = symbolMatches.filter((s) => !body.includes(s)).slice(0, 3);
  const extras: string[] = [];
  if (missingFiles.length > 0) extras.push(`Files: ${missingFiles.join(', ')}`);
  if (missingSymbols.length > 0) extras.push(`Symbols: ${missingSymbols.join(', ')}`);

  const combined = extras.length > 0 ? `${prefix} ${body} | ${extras.join(' | ')}` : `${prefix} ${body}`;
  return clampActionableDigest(combined, maxChars);
}

export interface DualActionableFindingParams {
  targetId: string;
  role: string;
  status: 'completed' | 'failed' | 'waiting';
  taskSummary: string;
  rawOutput: string;
  findingsSummary: string;
  speech: string;
  provider?: string;
  mode?: SubagentDelegationMode;
  workspaceId?: string;
  parentThreadId?: string;
  now: number;
}

export interface DualActionableFindingResult {
  ccrHash: string;
  actionableDigest: string;
  workingScopeKey: string;
}

/**
 * Dual persistence for settled subagents and delegated threads:
 * 1) Full output + metadata header in local CCR + `sharePut('finding:<id>')` (project + session scopes).
 * 2) Actionable digest (`<= 450` chars) + `findingsSummary` + `ccrHash` in `WorkingContext`.
 */
export function persistDualActionableFinding(
  params: DualActionableFindingParams
): DualActionableFindingResult {
  const rawBody = (params.rawOutput || '').trim() || params.findingsSummary || params.speech;
  const metaHeader = `[${params.role} | ${params.status}${params.provider ? ` | ${params.provider}` : ''}] ${params.taskSummary}`;
  const ccrBody = `${metaHeader}\n\n${rawBody}`;
  const ccrHash = ctxClient.ccrStoreLocal(ccrBody);
  const sharePayload = `${metaHeader} <<ccr:${ccrHash}>>\n\n${rawBody}`;

  if (params.workspaceId) {
    void ctxClient
      .sharePut(`finding:${params.targetId}`, sharePayload, {
        scope: 'project',
        scopeId: params.workspaceId,
        agent: params.role,
      })
      .catch((err) => {
        console.warn('[subagentReturnWatcher] Failed to publish project finding:', err);
      });
  }

  void ctxClient
    .sharePut(`finding:${params.targetId}`, sharePayload, {
      scope: 'session',
      scopeId: params.parentThreadId || 'argos-voice',
      agent: params.role,
    })
    .catch((err) => {
      console.warn('[subagentReturnWatcher] Failed to publish session finding:', err);
    });

  const actionableDigest = buildActionableDigest({
    role: params.role,
    status: params.status,
    rawOutput: params.rawOutput,
    fallbackSummary: params.findingsSummary || params.speech,
  });

  const workingScopeKey = resolveWorkingContextScopeKey(params.parentThreadId, params.workspaceId);
  upsertSubagentFinding(workingScopeKey, {
    subagentId: params.targetId,
    role: params.role,
    provider: params.provider,
    mode: params.mode,
    status: params.status,
    taskSummary: params.taskSummary,
    findingsSummary: params.findingsSummary || params.speech,
    actionableDigest,
    ccrHash,
    updatedAt: params.now,
  });

  return {
    ccrHash,
    actionableDigest,
    workingScopeKey,
  };
}

/**
 * Condenses raw subagent output (potentially markdown with headings, bullets, code fences,
 * file inventories, file paths, and UUIDs) into clean qualitative Spanish prose suitable for
 * Working Context and TTS without reciting filenames.
 */
export function summarizeSubagentFindingsForVoice(
  rawText: string,
  maxChars: number = 320
): string {
  if (!rawText || !rawText.trim()) return '';

  const qualitative = extractQualitativeSubagentText(rawText);
  if (!qualitative) return '';

  const voiceClean = normalizeForVoiceSpeech(qualitative, { omitFilenames: true })
    .replace(/_/g, ' ')
    .replace(/\.\s*\./g, '.')
    .replace(/\s+/g, ' ')
    .trim();

  if (!voiceClean) return '';

  // Keep up to the first 3 informative sentences within maxChars, skipping pure file-meta filler when possible
  const allSentences = voiceClean
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);

  if (allSentences.length === 0) {
    return voiceClean.slice(0, maxChars).trim();
  }

  const substantive = allSentences.filter((s) => !FILE_META_FILLER_SENTENCE_RE.test(s));
  const sentences = substantive.length > 0 ? substantive : allSentences;

  const chosen: string[] = [];
  let total = 0;
  for (const s of sentences) {
    if (chosen.length >= 3) break;
    if (total > 0 && total + s.length + 1 > maxChars) break;
    chosen.push(s);
    total += s.length + 1;
  }

  let result = chosen.join(' ').trim();
  if (!result) {
    result = sentences[0].slice(0, maxChars).trim();
  }
  if (!/[.!?]$/.test(result)) {
    result = `${result}.`;
  }
  return result;
}

/**
 * Composes a concise, natural 2–4 sentence spoken report when a child subagent settles,
 * including its concrete findings and a conversational next-step proposal.
 */
export function composeSubagentReturnSpeech(params: {
  role?: string;
  status: 'completed' | 'failed' | 'waiting';
  mode?: SubagentDelegationMode;
  findingsSummary?: string;
  errorDetail?: string;
}): string {
  const rawRole = (params.role || '').trim();
  const roleLabel =
    !rawRole || rawRole.toLowerCase() === 'explorer'
      ? 'explorador'
      : rawRole.toLowerCase() === 'subagent'
        ? 'delegado'
        : rawRole;

  if (params.status === 'waiting') {
    const detail = params.findingsSummary ? ` ${params.findingsSummary}` : '';
    return `El subagente ${roleLabel} necesita tu confirmación para seguir.${detail} ¿Cómo querés que proceda?`;
  }

  if (params.status === 'failed') {
    const cleanErr = params.errorDetail
      ? summarizeSubagentFindingsForVoice(params.errorDetail, 140)
      : '';
    return `El subagente ${roleLabel} se detuvo con un problema${cleanErr ? `: ${cleanErr}` : '.'} ¿Querés que lo reintente o ajustamos el enfoque?`;
  }

  const findings = (params.findingsSummary || '').trim();
  const followUp =
    params.mode === 'odd'
      ? '¿Querés que revisemos esa especificación o avanzamos con la implementación?'
      : params.mode === 'execute'
        ? '¿Querés que validemos el resultado o seguimos con el siguiente paso?'
        : '¿Querés que analicemos opciones sobre esto, profundicemos en algún punto o pasemos a planificar el cambio?';

  if (findings) {
    return `Volvió el subagente ${roleLabel}. ${findings} ${followUp}`;
  }
  return `Volvió el subagente ${roleLabel} y terminó su revisión. ${followUp}`;
}

function defaultSpeak(text: string): void {
  try {
    void ttsNarrator.speak(text).catch(() => {});
  } catch {}
}

function defaultIsVoiceOpen(): boolean {
  const snap = voiceSessionStore.getSnapshot();
  return snap.phase === 'active' || snap.phase === 'starting';
}

function stopFallbackPollIfIdle(): void {
  if (trackedSubagents.size === 0 && fallbackPollTimer !== null) {
    clearInterval(fallbackPollTimer);
    fallbackPollTimer = null;
  }
}

function ensureFallbackPoll(): void {
  if (!activeRuntime || trackedSubagents.size === 0 || fallbackPollTimer !== null) return;
  fallbackPollTimer = setInterval(() => {
    void pollTrackedSubagentsOnce();
  }, activeRuntime.pollIntervalMs);
}

async function pollTrackedSubagentsOnce(): Promise<void> {
  if (!activeRuntime) {
    stopFallbackPollIfIdle();
    return;
  }
  const now = activeRuntime.now();
  hydrateTrackedFromStorage(now);
  if (trackedSubagents.size === 0) {
    stopFallbackPollIfIdle();
    return;
  }
  // Expire very old stale tracked subagents
  let expiredAny = false;
  for (const [id, meta] of trackedSubagents.entries()) {
    if (meta.createdAt && now - meta.createdAt > MAX_TRACKED_AGE_MS) {
      trackedSubagents.delete(id);
      expiredAny = true;
    }
  }
  if (expiredAny) {
    persistTrackedToStorage();
  }
  if (trackedSubagents.size === 0) {
    stopFallbackPollIfIdle();
    return;
  }

  try {
    const summaries = await listChatSummaries();
    if (!Array.isArray(summaries)) return;
    for (const meta of Array.from(trackedSubagents.values())) {
      const match = summaries.find((s) => s.id === meta.childThreadId);
      if (!match) continue;
      const rawStatus = (match.status || '').toLowerCase();
      if (rawStatus === 'running' || rawStatus === 'pending') continue;
      const mappedStatus =
        rawStatus === 'error' || rawStatus === 'failed'
          ? 'failed'
          : rawStatus === 'waiting'
            ? 'waiting'
            : 'completed';
      await handleSubagentSettlementEvent({
        kind: 'subagentRunUpdated',
        threadId: meta.parentThreadId || match.parentThreadId || undefined,
        subagentId: meta.childThreadId,
        run: {
          subagentId: meta.childThreadId,
          childThreadId: meta.childThreadId,
          role: meta.role,
          provider: meta.provider || match.provider,
          status: mappedStatus,
        },
      });
    }
  } catch {
    // Non-fatal fallback poll failure
  }
}

/**
 * Registers a newly dispatched child subagent so the return watcher can capture
 * its findings, persist them, and speak a concise summary when it settles.
 */
export function trackDelegatedSubagent(meta: TrackedSubagentMeta): void {
  const id = (meta.childThreadId || '').trim();
  if (!id) return;
  const now = activeRuntime?.now() ?? Date.now();
  hydrateTrackedFromStorage(now);
  const normalized: TrackedSubagentMeta = {
    ...meta,
    childThreadId: id,
    createdAt: meta.createdAt ?? now,
  };
  trackedSubagents.set(id, normalized);
  while (trackedSubagents.size > MAX_TRACKED_ENTRIES) {
    const oldestKey = trackedSubagents.keys().next().value;
    if (!oldestKey) break;
    trackedSubagents.delete(oldestKey);
  }
  persistTrackedToStorage();

  const workingScopeKey = resolveWorkingContextScopeKey(
    normalized.parentThreadId,
    normalized.workspaceId
  );
  upsertSubagentFinding(workingScopeKey, {
    subagentId: id,
    role: normalized.role,
    provider: normalized.provider,
    mode: normalized.mode,
    status: 'running',
    taskSummary: normalized.task,
    updatedAt: now,
  });

  ensureFallbackPoll();
}

export function untrackDelegatedSubagent(childThreadId: string): void {
  const clean = (childThreadId || '').trim();
  if (!clean) return;
  hydrateTrackedFromStorage(activeRuntime?.now() ?? Date.now());
  trackedSubagents.delete(clean);
  persistTrackedToStorage();
  stopFallbackPollIfIdle();
}

/**
 * Returns tracked delegated subagents ordered from newest launch to oldest.
 */
export function listTrackedSubagents(): TrackedSubagentMeta[] {
  hydrateTrackedFromStorage(activeRuntime?.now() ?? Date.now());
  return Array.from(trackedSubagents.values()).sort(
    (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)
  );
}

/**
 * Processes a `chat-subagent-event` payload (or fallback poll transition).
 * Reads real findings via `dispatch_read`, records them into Working Context & Episodic Memory,
 * appends a proactive report to the voice thread timeline, and narrates via `VoiceTurnArbitrator`.
 */
export async function handleSubagentSettlementEvent(
  payload: SubagentRunEventPayload
): Promise<boolean> {
  if (!payload) return false;
  const kind = payload.kind || 'subagentRunUpdated';
  if (kind !== 'subagentRunUpdated' && kind !== 'subagentStepsUpdated') {
    return false;
  }

  const run = payload.run;
  const rawStatus = (run?.status || payload.status || '').toLowerCase();
  if (!TERMINAL_STATUSES.has(rawStatus)) {
    return false;
  }
  const status = rawStatus as 'completed' | 'failed' | 'waiting';

  const childThreadId = (
    run?.childThreadId ||
    payload.childThreadId ||
    run?.subagentId ||
    payload.subagentId ||
    ''
  ).trim();
  if (!childThreadId) return false;

  const now = activeRuntime?.now() ?? Date.now();
  hydrateTrackedFromStorage(now);
  const tracked = trackedSubagents.get(childThreadId);
  const voiceSnap = voiceSessionStore.getSnapshot();
  const parentThreadId = (
    tracked?.parentThreadId ||
    payload.threadId ||
    voiceSnap.boundThreadId ||
    ''
  ).trim();

  // Only handle subagents we explicitly tracked OR child runs belonging to the active voice thread.
  const belongsToActiveVoiceThread =
    Boolean(voiceSnap.boundThreadId) &&
    Boolean(payload.threadId) &&
    payload.threadId === voiceSnap.boundThreadId;
  if (!tracked && !belongsToActiveVoiceThread) {
    return false;
  }

  const dedupeKey = `${childThreadId}:${status}`;
  if (handledSettlements.has(dedupeKey) || inFlightSettlements.has(dedupeKey)) {
    return false;
  }
  inFlightSettlements.add(dedupeKey);

  try {
    const runtime = activeRuntime;
    const now = runtime?.now() ?? Date.now();
    const role = tracked?.role || run?.role || 'Explorer';
    const provider = tracked?.provider || run?.provider;
    const mode = tracked?.mode || 'explore';
    const workspaceId = tracked?.workspaceId;

    const reader = runtime?.readOutput ?? readThreadFinalOutput;
    const rawOutput = await reader(childThreadId, run?.items);
    const findingsSummary =
      summarizeSubagentFindingsForVoice(rawOutput, 340) ||
      (run?.latestActivity ? summarizeSubagentFindingsForVoice(run.latestActivity, 220) : '');

    const speech = composeSubagentReturnSpeech({
      role,
      status,
      mode,
      findingsSummary,
      errorDetail: status === 'failed' ? run?.latestActivity || rawOutput : undefined,
    });

    handledSettlements.add(dedupeKey);
    if (status === 'completed' || status === 'failed') {
      trackedSubagents.delete(childThreadId);
      persistTrackedToStorage();
      stopFallbackPollIfIdle();
    }

    // 0 & 1. Dual persistence: full output in CCR + sharePut('finding:<id>') and actionable digest in WorkingContext
    const taskSummary = tracked?.task || `Subagente ${role}`;
    const { ccrHash, actionableDigest } = persistDualActionableFinding({
      targetId: childThreadId,
      role,
      status,
      taskSummary,
      rawOutput,
      findingsSummary,
      speech,
      provider,
      mode,
      workspaceId,
      parentThreadId: parentThreadId || undefined,
      now,
    });

    // 2. Update workspace-scoped episodic DelegationLedger with real findings
    if (workspaceId) {
      void recordDelegation(workspaceId, {
        kind: 'subagent',
        name: role,
        role,
        provider,
        resourceId: childThreadId,
        taskSummary,
        status: status === 'waiting' ? 'waiting' : status === 'failed' ? 'failed' : 'completed',
        outcomeSummary: findingsSummary || speech,
        updatedAt: now,
      }).catch(() => {});
    }

    // 3. Project proactive assistant report into the voice thread timeline (when bound to a thread)
    if (parentThreadId) {
      voiceSessionStore.addThreadVoiceTurn(parentThreadId, {
        turnId: `subagent-return-${childThreadId}-${status}-${now}`,
        userPrompt: '',
        source: 'voz',
        isProactiveReport: true,
        overallSuccess: status !== 'failed',
        receipts: [
          {
            actionIdx: 0,
            type: 'spawn_subagent',
            ok: status !== 'failed',
            summaryEs:
              status === 'completed'
                ? `Subagente «${role}» volvió con hallazgos`
                : status === 'waiting'
                  ? `Subagente «${role}» espera confirmación`
                  : `Subagente «${role}» finalizó con error`,
            spokenSummaryEs: speech,
            data: {
              via: 'thread',
              role,
              provider,
              mode,
              threadId: childThreadId,
              parentThreadId,
              actionableDigest,
              ccrHash,
            },
          },
        ],
        reply: speech,
        createdAt: now,
      });
    }

    // 4. Refresh workspace snapshot listeners
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('kite:threads-changed'));
      } catch {}
    }

    // 5. Deliver concise voice synthesis via VoiceTurnArbitrator (folds concurrent updates, never overlaps)
    const latestVoiceSnap = voiceSessionStore.getSnapshot();
    const shouldSpeak = runtime ? runtime.isVoiceSessionOpen() : defaultIsVoiceOpen();
    if (
      shouldSpeak &&
      !latestVoiceSnap.speakerMuted &&
      latestVoiceSnap.progressUpdatesEnabled !== false
    ) {
      const speakSink = runtime?.speak ?? defaultSpeak;
      voiceTurnArbitrator.requestProactiveSpeech(
        speech,
        (queuedText) => {
          try {
            const res = speakSink(queuedText);
            if (res instanceof Promise) {
              void res.catch(() => {});
            }
          } catch {}
        },
        now,
        {
          role,
          summary: findingsSummary || speech,
          foldable: true,
        }
      );
    }

    return true;
  } finally {
    inFlightSettlements.delete(dedupeKey);
  }
}

/**
 * Starts the closed-loop subagent return watcher. Replaces any previously active watcher instance.
 */
export function startSubagentReturnWatcher(
  options: SubagentReturnWatcherOptions = {}
): () => void {
  stopSubagentReturnWatcher();

  const generation = ++watcherGeneration;
  activeRuntime = {
    speak: options.speak ?? defaultSpeak,
    isVoiceSessionOpen: options.isVoiceSessionOpen ?? defaultIsVoiceOpen,
    readOutput: options.readOutput ?? readThreadFinalOutput,
    pollIntervalMs: options.pollIntervalMs ?? FALLBACK_POLL_MS,
    now: options.now ?? (() => Date.now()),
  };

  hydrateTrackedFromStorage(activeRuntime.now());

  let inTauri = false;
  try {
    inTauri = typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  } catch {
    inTauri = false;
  }
  if (inTauri) {
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<SubagentRunEventPayload>('chat-subagent-event', (event) => {
          if (generation !== watcherGeneration) return;
          void handleSubagentSettlementEvent(event.payload);
        })
      )
      .then((unlisten) => {
        if (generation !== watcherGeneration) {
          try {
            unlisten();
          } catch {}
          return;
        }
        unlistenTauriEvent = unlisten;
      })
      .catch(() => {
        // Fallback poll covers environments without Tauri event API
      });
  }

  ensureFallbackPoll();

  return () => {
    if (generation === watcherGeneration) {
      stopSubagentReturnWatcher();
    }
  };
}

export function stopSubagentReturnWatcher(): void {
  watcherGeneration += 1;
  activeRuntime = null;
  if (unlistenTauriEvent) {
    try {
      unlistenTauriEvent();
    } catch {}
    unlistenTauriEvent = null;
  }
  if (fallbackPollTimer !== null) {
    clearInterval(fallbackPollTimer);
    fallbackPollTimer = null;
  }
}

export function resetSubagentReturnWatcherForTests(): void {
  stopSubagentReturnWatcher();
  trackedSubagents.clear();
  handledSettlements.clear();
  inFlightSettlements.clear();
  storageHydrated = false;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }
}
