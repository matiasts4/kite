// Kite Code — `kite-ctx` TypeScript Client
// Wraps Tauri IPC commands (`ctx_pack_voice_context`, `ctx_kv_plan`, `ctx_share_put`,
// `ctx_share_get`, `ctx_ccr_retrieve`, `ctx_read_compact`) with safe in-memory fallbacks
// for browser/Vitest environments.

import * as ipc from '../../ipc';

function hasTauriRuntime(): boolean {
  try {
    return typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  } catch {
    return (
      typeof window !== 'undefined' &&
      Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__)
    );
  }
}

function invokeCtxFlat<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const flatFn = (ipc as { invokeFlatCommand?: typeof ipc.invokeFlatCommand }).invokeFlatCommand;
  return typeof flatFn === 'function' ? flatFn<T>(cmd, args) : ipc.invokeCommand<T>(cmd, args);
}

export interface VoiceContextPackInput {
  workspaceId?: string;
  workspaceName?: string;
  workspacePath?: string;
  gitBranch?: string;
  mode?: string;
  boundThreadId?: string;
  voiceSessionActive?: boolean;
  terminalsSummary?: string;
  threadsSummary?: string;
  subagentsSummary?: string;
  agentsSummary?: string;
  workingContextSummary?: string;
  draftProposalSummary?: string;
  maxTokens?: number;
}

export interface VoiceContextPackResult {
  packedText: string;
  estimatedTokens: number;
  source: 'tauri' | 'fallback';
}

export interface KvPlanInput {
  staticPrefix: string;
  dynamicTail: string;
}

export interface KvPlanResult {
  stablePrefix: string;
  dynamicTail: string;
  prefixHash: string;
  volatileTokensScrubbed: number;
  source: 'tauri' | 'fallback';
}

export interface CtxShareEntry {
  key: string;
  value: string;
  scope?: CtxShareScope;
  scopeId?: string;
  updatedAt: number;
  ttlMs?: number;
}

export interface CtxReadCompactOptions {
  mode?: 'signatures' | 'map' | 'lines' | 'full';
  startLine?: number;
  endLine?: number;
  workspaceId?: string;
}

export interface CtxReadCompactResult {
  path: string;
  mode: string;
  content: string;
  source: 'tauri' | 'fallback';
}

export interface CtxOutlineSliceSpec {
  path: string;
  ranges: Array<[number, number]>;
}

export interface CtxOutlineSlicesOptions {
  paths?: string[];
  slices?: CtxOutlineSliceSpec[];
  lineRanges?: string[];
  maxBytes?: number;
  workspaceId?: string;
  fresh?: boolean;
}

export interface CtxOutlineSlicesResult {
  text: string;
  filesProcessed: number;
  cacheHits: number;
  diffDeltas: number;
  rawBytes: number;
  deliveredBytes: number;
  elapsedMs: number;
  source: 'tauri' | 'fallback';
}

export type CtxShareScope = 'session' | 'project' | 'global';

export interface CtxSharePutOptions {
  ttlMs?: number;
  scope?: CtxShareScope;
  scopeId?: string;
  agent?: string;
}

export interface CtxShareGetOptions {
  nowMs?: number;
  scope?: CtxShareScope;
  scopeId?: string;
  full?: boolean;
}

export interface CtxProjectPulse {
  summary: string;
  oddSpecs: Array<{ slug: string; done: number; total: number }>;
  recentCommits: string[];
  dirtyDirs: Array<{ dir: string; count: number }>;
  totalDirty?: number;
  sharedKeys: string[];
  tokenCount: number;
}

function buildLocalShareKey(key: string, scope?: CtxShareScope, scopeId?: string): string {
  const cleanScopeId = scopeId?.trim();
  if (scope && scope !== 'session' && cleanScopeId) {
    return `${scope}:${cleanScopeId}:${key}`;
  }
  return key;
}

const DEFAULT_VOICE_MAX_TOKENS = 240;
const APPROX_CHARS_PER_TOKEN = 4;
const VOLATILE_TIMESTAMP_RE = /\b(?:hace\s+\d+\s*[smhd]|(?:\d+\s*[smhd]\s+ago))\b/gi;

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / APPROX_CHARS_PER_TOKEN);
}

function stableHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function compressVoiceLines(lines: string[], maxTokens: number): string {
  const maxChars = Math.max(160, maxTokens * APPROX_CHARS_PER_TOKEN);
  const filtered = lines.map((l) => l.trim()).filter(Boolean);
  const joined = filtered.join('\n');
  if (joined.length <= maxChars) return joined;

  // Keep 70% head + 25% tail to match CrusherConfig::voice()
  const headBudget = Math.floor(maxChars * 0.7);
  const tailBudget = Math.floor(maxChars * 0.25);
  const head = joined.slice(0, headBudget).trimEnd();
  const tail = joined.slice(joined.length - tailBudget).trimStart();
  return `${head}\n…\n${tail}`;
}

export class CtxClient {
  private shareStore = new Map<string, CtxShareEntry>();
  private ccrStore = new Map<string, string>();
  private compactFileFallbackStore = new Map<string, string>();

  public getInMemoryShareMap(): ReadonlyMap<string, CtxShareEntry> {
    return this.shareStore;
  }

  public getInMemoryCcrMap(): ReadonlyMap<string, string> {
    return this.ccrStore;
  }

  public registerFallbackFileContent(path: string, content: string): void {
    const normalized = path.replace(/\\/g, '/').trim();
    if (!normalized) return;
    this.compactFileFallbackStore.set(normalized, content);
  }

  public ccrStoreLocal(content: string): string {
    const clean = (content || '').trim();
    const hash = stableHash(clean);
    this.ccrStore.set(hash, clean);
    return hash;
  }

  public packVoiceContextSync(input: VoiceContextPackInput): VoiceContextPackResult {
    const maxTokens = input.maxTokens ?? DEFAULT_VOICE_MAX_TOKENS;
    const lines: string[] = [];

    const projParts: string[] = [];
    if (input.workspaceName) projParts.push(`Proyecto="${input.workspaceName}"`);
    if (input.gitBranch) projParts.push(`Rama=${input.gitBranch}`);
    if (input.mode) projParts.push(`Modo=${input.mode}`);
    if (input.voiceSessionActive) {
      projParts.push(
        input.boundThreadId ? `Voz=activa(${input.boundThreadId})` : 'Voz=activa'
      );
    }
    if (projParts.length > 0) lines.push(projParts.join(' | '));
    if (input.draftProposalSummary) lines.push(`Propuesta: ${input.draftProposalSummary}`);
    if (input.workingContextSummary) lines.push(`Sesión: ${input.workingContextSummary}`);
    if (input.subagentsSummary) lines.push(`Subagentes: ${input.subagentsSummary}`);
    if (input.terminalsSummary) lines.push(`Terminales: ${input.terminalsSummary}`);
    if (input.threadsSummary) lines.push(`Hilos: ${input.threadsSummary}`);
    if (input.agentsSummary) lines.push(`Agentes: ${input.agentsSummary}`);

    const packedText = compressVoiceLines(lines, maxTokens);
    return {
      packedText,
      estimatedTokens: estimateTokens(packedText),
      source: 'fallback',
    };
  }

  public async packVoiceContext(input: VoiceContextPackInput): Promise<VoiceContextPackResult> {
    const syncFallback = this.packVoiceContextSync(input);
    if (hasTauriRuntime()) {
      try {
        const res = await invokeCtxFlat<{
          text?: string;
          packedText?: string;
          packed_text?: string;
          compressedTokens?: number;
          estimatedTokens?: number;
          estimated_tokens?: number;
        }>('ctx_pack_voice_context', {
          text: syncFallback.packedText,
          maxTokens: input.maxTokens ?? DEFAULT_VOICE_MAX_TOKENS,
        });
        const text = (res?.text ?? res?.packedText ?? res?.packed_text ?? '').trim();
        if (text) {
          return {
            packedText: text,
            estimatedTokens:
              res?.compressedTokens ??
              res?.estimatedTokens ??
              res?.estimated_tokens ??
              estimateTokens(text),
            source: 'tauri',
          };
        }
      } catch {
        // Fallback to deterministic local voice packing
      }
    }
    return syncFallback;
  }

  public kvPlanSync(input: KvPlanInput): KvPlanResult {
    let volatileCount = 0;
    const stablePrefix = (input.staticPrefix || '').replace(VOLATILE_TIMESTAMP_RE, () => {
      volatileCount += 1;
      return '[tiempo-relativo]';
    });
    return {
      stablePrefix,
      dynamicTail: input.dynamicTail || '',
      prefixHash: stableHash(stablePrefix),
      volatileTokensScrubbed: volatileCount,
      source: 'fallback',
    };
  }

  public async kvPlan(input: KvPlanInput): Promise<KvPlanResult> {
    if (hasTauriRuntime()) {
      try {
        const res = await invokeCtxFlat<{
          stablePrefix?: string;
          stable_prefix?: string;
          dynamicTail?: string;
          dynamic_tail?: string;
          prefixHash?: string;
          prefix_hash?: string;
          volatileTokensScrubbed?: number;
          volatile_tokens_scrubbed?: number;
          staticPrefixClean?: boolean;
          volatileFindings?: unknown[];
        }>('ctx_kv_plan', {
          provider: 'argos',
          staticPrefix: input.staticPrefix,
          turnTexts: input.dynamicTail ? [input.dynamicTail] : [],
        });
        const stablePrefix = res?.stablePrefix ?? res?.stable_prefix;
        if (typeof stablePrefix === 'string' && stablePrefix.length > 0) {
          return {
            stablePrefix,
            dynamicTail: res?.dynamicTail ?? res?.dynamic_tail ?? input.dynamicTail,
            prefixHash: res?.prefixHash ?? res?.prefix_hash ?? stableHash(stablePrefix),
            volatileTokensScrubbed: res?.volatileTokensScrubbed ?? res?.volatile_tokens_scrubbed ?? 0,
            source: 'tauri',
          };
        }
        if (typeof res?.staticPrefixClean === 'boolean') {
          const localPlan = this.kvPlanSync(input);
          return {
            ...localPlan,
            volatileTokensScrubbed: Array.isArray(res.volatileFindings)
              ? res.volatileFindings.length
              : localPlan.volatileTokensScrubbed,
            source: 'tauri',
          };
        }
      } catch {
        // Fall through to deterministic KV plan
      }
    }
    return this.kvPlanSync(input);
  }

  public async sharePut(
    key: string,
    value: string,
    ttlMsOrOpts?: number | CtxSharePutOptions
  ): Promise<boolean> {
    const cleanKey = (key || '').trim();
    if (!cleanKey) return false;
    const opts: CtxSharePutOptions =
      typeof ttlMsOrOpts === 'number' ? { ttlMs: ttlMsOrOpts } : ttlMsOrOpts ?? {};
    const localKey = buildLocalShareKey(cleanKey, opts.scope, opts.scopeId);

    this.shareStore.set(localKey, {
      key: cleanKey,
      value,
      ...(opts.scope ? { scope: opts.scope } : {}),
      ...(opts.scopeId ? { scopeId: opts.scopeId } : {}),
      updatedAt: Date.now(),
      ...(typeof opts.ttlMs === 'number' ? { ttlMs: opts.ttlMs } : {}),
    });

    if (hasTauriRuntime()) {
      try {
        await invokeCtxFlat('ctx_share_put', {
          key: cleanKey,
          content: value,
          ...(opts.scope ? { scope: opts.scope } : {}),
          ...(opts.scopeId ? { scopeId: opts.scopeId } : {}),
          ...(opts.agent ? { agent: opts.agent } : {}),
        });
      } catch (err) {
        console.warn('[kite-ctx] ctx_share_put fallback to in-memory store:', err);
      }
    }
    return true;
  }

  public async shareGet(
    key: string,
    nowMsOrOpts: number | CtxShareGetOptions = Date.now()
  ): Promise<string | null> {
    const cleanKey = (key || '').trim();
    if (!cleanKey) return null;
    const opts: CtxShareGetOptions =
      typeof nowMsOrOpts === 'number' ? { nowMs: nowMsOrOpts } : nowMsOrOpts ?? {};
    const nowMs = opts.nowMs ?? Date.now();
    const localKey = buildLocalShareKey(cleanKey, opts.scope, opts.scopeId);

    if (hasTauriRuntime()) {
      try {
        const res = await invokeCtxFlat<{ value?: string | null; content?: string | null; found?: boolean } | string | null>('ctx_share_get', {
          key: cleanKey,
          ...(opts.scope ? { scope: opts.scope } : {}),
          ...(opts.scopeId ? { scopeId: opts.scopeId } : {}),
          full: opts.full ?? true,
        });
        if (typeof res === 'string') return res;
        if (res && typeof res === 'object') {
          const text = res.content ?? res.value;
          if (typeof text === 'string') return text;
        }
      } catch (err) {
        console.warn('[kite-ctx] ctx_share_get fallback to in-memory store:', err);
      }
    }

    let resolvedKey = localKey;
    let entry = this.shareStore.get(resolvedKey);
    if (opts.scope === 'session' || opts.scope === 'global') {
      if (entry && entry.scope && entry.scope !== opts.scope) {
        entry = undefined;
      }
    } else if (!entry && !opts.scope && !opts.scopeId) {
      let newest: CtxShareEntry | undefined;
      for (const [k, candidate] of this.shareStore.entries()) {
        if (candidate.key === cleanKey && (!newest || candidate.updatedAt >= newest.updatedAt)) {
          newest = candidate;
          resolvedKey = k;
        }
      }
      entry = newest;
    }
    if (!entry) return null;
    if (typeof entry.ttlMs === 'number' && entry.ttlMs > 0 && nowMs - entry.updatedAt > entry.ttlMs) {
      this.shareStore.delete(resolvedKey);
      return null;
    }
    return entry.value;
  }

  public async getProjectPulse(
    workspaceId?: string,
    maxTokens: number = 200
  ): Promise<CtxProjectPulse | null> {
    if (!hasTauriRuntime()) return null;
    try {
      const res = await invokeCtxFlat<Partial<CtxProjectPulse> | null>('ctx_project_pulse', {
        ...(workspaceId?.trim() ? { workspaceId: workspaceId.trim() } : {}),
        maxTokens,
      });
      if (!res || typeof res !== 'object' || typeof res.summary !== 'string') {
        return null;
      }
      return {
        summary: res.summary,
        oddSpecs: Array.isArray(res.oddSpecs) ? res.oddSpecs : [],
        recentCommits: Array.isArray(res.recentCommits) ? res.recentCommits : [],
        dirtyDirs: Array.isArray(res.dirtyDirs) ? res.dirtyDirs : [],
        ...(typeof res.totalDirty === 'number' ? { totalDirty: res.totalDirty } : {}),
        sharedKeys: Array.isArray(res.sharedKeys) ? res.sharedKeys : [],
        tokenCount: typeof res.tokenCount === 'number' ? res.tokenCount : 0,
      };
    } catch (err) {
      console.warn('[kite-ctx] ctx_project_pulse unavailable:', err);
      return null;
    }
  }

  public async ccrRetrieve(
    hash: string,
    opts?: { lines?: string; search?: string }
  ): Promise<string | null> {
    const cleanHash = (hash || '').trim().replace(/^<<ccr:/i, '').replace(/>>$/, '');
    if (!cleanHash) return null;

    if (hasTauriRuntime()) {
      try {
        const res = await invokeCtxFlat<{ content?: string | null; text?: string | null } | string | null>(
          'ctx_ccr_retrieve',
          {
            hash: cleanHash,
            ...(opts?.lines ? { lines: opts.lines } : {}),
            ...(opts?.search ? { search: opts.search } : {}),
          }
        );
        if (typeof res === 'string') return res;
        const val = res?.content ?? res?.text;
        if (typeof val === 'string') return val;
      } catch {
        // Fallback to local CCR map
      }
    }

    const local = this.ccrStore.get(cleanHash);
    if (!local) return null;
    if (opts?.search) {
      const needle = opts.search.toLowerCase();
      const matchingLines = local
        .split(/\r?\n/)
        .filter((l) => l.toLowerCase().includes(needle));
      return matchingLines.join('\n') || local;
    }
    return local;
  }

  public async readCompact(
    path: string,
    opts: CtxReadCompactOptions = {}
  ): Promise<CtxReadCompactResult> {
    const cleanPath = (path || '').trim();
    const mode = opts.mode || 'signatures';

    if (hasTauriRuntime() && cleanPath) {
      try {
        const res = await invokeCtxFlat<{ content?: string; text?: string } | string>('ctx_read_compact', {
          path: cleanPath,
          mode,
          ...(typeof opts.startLine === 'number' ? { startLine: opts.startLine } : {}),
          ...(typeof opts.endLine === 'number' ? { endLine: opts.endLine } : {}),
          ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}),
        });
        const content =
          typeof res === 'string'
            ? res
            : typeof res?.content === 'string'
              ? res.content
              : typeof res?.text === 'string'
                ? res.text
                : '';
        if (content) {
          return {
            path: cleanPath,
            mode,
            content,
            source: 'tauri',
          };
        }
      } catch {
        // Fall back to in-memory / empty safe response
      }
    }

    const normalizedPath = cleanPath.replace(/\\/g, '/');
    const localContent = this.compactFileFallbackStore.get(normalizedPath) || '';
    if (localContent && mode === 'lines' && opts.startLine) {
      const lines = localContent.split(/\r?\n/);
      const start = Math.max(0, opts.startLine - 1);
      const end = opts.endLine ? Math.min(lines.length, opts.endLine) : Math.min(lines.length, start + 60);
      return {
        path: cleanPath,
        mode,
        content: lines.slice(start, end).join('\n'),
        source: 'fallback',
      };
    }

    return {
      path: cleanPath,
      mode,
      content: localContent,
      source: 'fallback',
    };
  }

  public async outlineSlices(
    opts: CtxOutlineSlicesOptions = {}
  ): Promise<CtxOutlineSlicesResult> {
    const cleanPaths = (opts.paths ?? []).map((p) => p.trim()).filter(Boolean);
    const cleanSlices = (opts.slices ?? []).filter((s) => s.path?.trim() && s.ranges?.length);
    const cleanLineRanges = (opts.lineRanges ?? []).map((r) => r.trim()).filter(Boolean);

    if (
      hasTauriRuntime() &&
      (cleanPaths.length > 0 || cleanSlices.length > 0 || cleanLineRanges.length > 0)
    ) {
      try {
        const res = await invokeCtxFlat<Partial<CtxOutlineSlicesResult> | null>('ctx_outline_slices', {
          ...(cleanPaths.length > 0 ? { paths: cleanPaths } : {}),
          ...(cleanSlices.length > 0 ? { slices: cleanSlices } : {}),
          ...(cleanLineRanges.length > 0 ? { lineRanges: cleanLineRanges } : {}),
          ...(typeof opts.maxBytes === 'number' ? { maxBytes: opts.maxBytes } : {}),
          ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}),
          ...(typeof opts.fresh === 'boolean' ? { fresh: opts.fresh } : {}),
        });
        if (res && typeof res.text === 'string') {
          return {
            text: res.text,
            filesProcessed: typeof res.filesProcessed === 'number' ? res.filesProcessed : cleanPaths.length + cleanSlices.length,
            cacheHits: typeof res.cacheHits === 'number' ? res.cacheHits : 0,
            diffDeltas: typeof res.diffDeltas === 'number' ? res.diffDeltas : 0,
            rawBytes: typeof res.rawBytes === 'number' ? res.rawBytes : res.text.length,
            deliveredBytes: typeof res.deliveredBytes === 'number' ? res.deliveredBytes : res.text.length,
            elapsedMs: typeof res.elapsedMs === 'number' ? res.elapsedMs : 0,
            source: 'tauri',
          };
        }
      } catch {
        // Fall back to readCompact / local fallback store
      }
    }

    const sections: string[] = [];
    const seenFiles = new Set<string>();

    for (const p of cleanPaths) {
      const normalized = p.replace(/\\/g, '/');
      seenFiles.add(normalized);
      const res = await this.readCompact(p, { mode: 'signatures', workspaceId: opts.workspaceId });
      if (res.content) {
        sections.push(`=== ${p} ===\n${res.content}`);
      }
    }

    for (const spec of cleanSlices) {
      const normalized = spec.path.replace(/\\/g, '/');
      seenFiles.add(normalized);
      for (const [startLine, endLine] of spec.ranges) {
        const res = await this.readCompact(spec.path, {
          mode: 'lines',
          startLine,
          endLine,
          workspaceId: opts.workspaceId,
        });
        if (res.content) {
          sections.push(`=== ${spec.path}:${startLine}-${endLine} ===\n${res.content}`);
        }
      }
    }

    for (const lr of cleanLineRanges) {
      const lastColon = lr.lastIndexOf(':');
      if (lastColon <= 0) continue;
      const rawPath = lr.slice(0, lastColon).trim();
      const rangeSpec = lr.slice(lastColon + 1).trim();
      const [startStr, endStr] = rangeSpec.split(',')[0]?.split('-') ?? [];
      const startLine = Number(startStr);
      const endLine = Number(endStr);
      if (!rawPath || !Number.isFinite(startLine) || !Number.isFinite(endLine)) continue;
      seenFiles.add(rawPath.replace(/\\/g, '/'));
      const res = await this.readCompact(rawPath, {
        mode: 'lines',
        startLine,
        endLine,
        workspaceId: opts.workspaceId,
      });
      if (res.content) {
        sections.push(`=== ${rawPath}:${startLine}-${endLine} ===\n${res.content}`);
      }
    }

    const text = sections.join('\n\n');
    return {
      text,
      filesProcessed: seenFiles.size,
      cacheHits: 0,
      diffDeltas: 0,
      rawBytes: text.length,
      deliveredBytes: text.length,
      elapsedMs: 0,
      source: 'fallback',
    };
  }

  public resetForTests(): void {
    this.shareStore.clear();
    this.ccrStore.clear();
    this.compactFileFallbackStore.clear();
  }
}

export const ctxClient = new CtxClient();
