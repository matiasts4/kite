export type QuickCommandScope = 'global' | 'workspace';
export type QuickCommandKind = 'command' | 'prompt';

export interface QuickCommand {
  id: string;
  title: string;
  body: string;
  kind: QuickCommandKind;
  scope: QuickCommandScope;
  workspaceId?: string;
  description?: string;
  tags: string[];
  executeOnRun: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface QuickCommandInput {
  title: string;
  body: string;
  kind?: QuickCommandKind;
  scope: QuickCommandScope;
  workspaceId?: string;
  description?: string;
  tags?: string[];
  executeOnRun?: boolean;
}

export interface QuickCommandPatch {
  title?: string;
  body?: string;
  kind?: QuickCommandKind;
  description?: string;
  tags?: string[];
  executeOnRun?: boolean;
}

export interface QuickCommandsState {
  version: 1;
  global: QuickCommand[];
  workspaces: Record<string, QuickCommand[]>;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export interface ListQuickCommandsOptions {
  scope?: QuickCommandScope | 'all';
  workspaceId?: string | null;
  query?: string;
  kind?: QuickCommandKind;
}

export const QUICK_COMMANDS_STORAGE_KEY = 'kite.terminalUx.quickCommands.v1';

const DEFAULT_TS = 1_700_000_000_000;

export const DEFAULT_GLOBAL_QUICK_COMMANDS: readonly QuickCommand[] = [
  {
    id: 'builtin-git-status', title: 'Git Status', body: 'git status -sb',
    kind: 'command', scope: 'global', description: 'Inspect branch status and modified files',
    tags: ['git', 'status'], executeOnRun: true, createdAt: DEFAULT_TS, updatedAt: DEFAULT_TS,
  },
  {
    id: 'builtin-git-diff-stat', title: 'Diff Summary', body: 'git diff --stat',
    kind: 'command', scope: 'global', description: 'Review line changes across working tree files',
    tags: ['git', 'diff'], executeOnRun: true, createdAt: DEFAULT_TS, updatedAt: DEFAULT_TS,
  },
  {
    id: 'builtin-npm-test', title: 'Run Tests', body: 'npm test',
    kind: 'command', scope: 'global', description: 'Execute the project test suite',
    tags: ['test', 'verify'], executeOnRun: false, createdAt: DEFAULT_TS, updatedAt: DEFAULT_TS,
  },
  {
    id: 'builtin-prompt-explain-failure', title: 'Explain Last Failure',
    body: 'Analyze the terminal error output above, identify the root cause, and propose the minimal fix.',
    kind: 'prompt', scope: 'global', description: 'Reusable agent prompt for debugging build or test failures',
    tags: ['agent', 'debug', 'prompt'], executeOnRun: false, createdAt: DEFAULT_TS, updatedAt: DEFAULT_TS,
  },
  {
    id: 'builtin-prompt-review-staged', title: 'Review Staged Changes',
    body: 'Review my staged git diff for bugs, missing edge cases, and test gaps before I commit.',
    kind: 'prompt', scope: 'global', description: 'Reusable agent prompt for pre-commit review',
    tags: ['agent', 'review', 'git'], executeOnRun: false, createdAt: DEFAULT_TS, updatedAt: DEFAULT_TS,
  },
];

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function normalizeTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    if (typeof tag !== 'string') continue;
    const clean = tag.trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

const cloneCommand = (cmd: QuickCommand): QuickCommand => ({ ...cmd, tags: [...cmd.tags] });

function generateId(prefix = 'qc'): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isValidCommand(value: unknown): value is QuickCommand {
  if (!value || typeof value !== 'object') return false;
  const o = value as Record<string, unknown>;
  if (typeof o.id !== 'string' || !o.id.trim()) return false;
  if (typeof o.title !== 'string' || !o.title.trim()) return false;
  if (typeof o.body !== 'string' || !o.body.trim()) return false;
  if (o.kind !== 'command' && o.kind !== 'prompt') return false;
  if (o.scope !== 'global' && o.scope !== 'workspace') return false;
  if (o.scope === 'workspace' && (typeof o.workspaceId !== 'string' || !o.workspaceId.trim())) return false;
  if (typeof o.executeOnRun !== 'boolean') return false;
  if (!Array.isArray(o.tags) || !o.tags.every((t) => typeof t === 'string')) return false;
  return Number.isFinite(o.createdAt) && Number.isFinite(o.updatedAt);
}

function normalizeParsedState(raw: unknown): QuickCommandsState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1 || !Array.isArray(obj.global)) return null;
  if (!obj.workspaces || typeof obj.workspaces !== 'object' || Array.isArray(obj.workspaces)) return null;

  const global: QuickCommand[] = [];
  for (const item of obj.global) {
    if (!isValidCommand(item)) return null;
    global.push({ ...cloneCommand(item), scope: 'global', workspaceId: undefined, tags: normalizeTags(item.tags) });
  }

  const workspaces: Record<string, QuickCommand[]> = {};
  for (const [workspaceId, list] of Object.entries(obj.workspaces as Record<string, unknown>)) {
    if (!workspaceId.trim() || !Array.isArray(list)) return null;
    const validList: QuickCommand[] = [];
    for (const item of list) {
      if (!isValidCommand(item)) return null;
      validList.push({ ...cloneCommand(item), scope: 'workspace', workspaceId, tags: normalizeTags(item.tags) });
    }
    workspaces[workspaceId] = validList;
  }

  return { version: 1, global, workspaces };
}

export function createDefaultQuickCommandsState(): QuickCommandsState {
  return { version: 1, global: DEFAULT_GLOBAL_QUICK_COMMANDS.map(cloneCommand), workspaces: {} };
}

export function loadQuickCommandsState(storage?: StorageLike | null): QuickCommandsState {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return createDefaultQuickCommandsState();
  try {
    const raw = target.getItem(QUICK_COMMANDS_STORAGE_KEY);
    if (!raw) return createDefaultQuickCommandsState();
    return normalizeParsedState(JSON.parse(raw) as unknown) ?? createDefaultQuickCommandsState();
  } catch {
    return createDefaultQuickCommandsState();
  }
}

export function saveQuickCommandsState(
  state: QuickCommandsState,
  storage?: StorageLike | null,
): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return false;
  try {
    target.setItem(QUICK_COMMANDS_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function filterQuickCommands(commands: readonly QuickCommand[], query: string): QuickCommand[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [...commands];
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return commands.filter((cmd) => {
    const haystack = [cmd.title, cmd.body, cmd.description ?? '', cmd.kind, ...cmd.tags].join(' ').toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function listQuickCommands(
  state: QuickCommandsState,
  options: ListQuickCommandsOptions = {},
): QuickCommand[] {
  const { scope = 'all', workspaceId, query = '', kind } = options;
  let items: QuickCommand[];
  if (scope === 'global') {
    items = [...state.global];
  } else if (scope === 'workspace') {
    items = workspaceId ? [...(state.workspaces[workspaceId] ?? [])] : [];
  } else {
    items = [...(workspaceId ? (state.workspaces[workspaceId] ?? []) : []), ...state.global];
  }
  if (kind) items = items.filter((item) => item.kind === kind);
  return filterQuickCommands(items, query);
}

export function addQuickCommand(
  state: QuickCommandsState,
  input: QuickCommandInput,
  now = Date.now(),
): { state: QuickCommandsState; command: QuickCommand } {
  const title = input.title.trim();
  const body = input.body.trim();
  if (!title) throw new Error('Quick command title is required.');
  if (!body) throw new Error('Quick command body is required.');
  if (input.scope === 'workspace' && !input.workspaceId?.trim()) {
    throw new Error('workspaceId is required for workspace-scoped quick commands.');
  }

  const kind: QuickCommandKind = input.kind ?? 'command';
  const command: QuickCommand = {
    id: generateId(kind === 'prompt' ? 'qp' : 'qc'),
    title,
    body,
    kind,
    scope: input.scope,
    workspaceId: input.scope === 'workspace' ? input.workspaceId?.trim() : undefined,
    description: input.description?.trim() || undefined,
    tags: normalizeTags(input.tags),
    executeOnRun: input.executeOnRun ?? kind === 'command',
    createdAt: now,
    updatedAt: now,
  };

  if (command.scope === 'global') {
    return { command, state: { ...state, global: [...state.global, command] } };
  }
  const wsId = command.workspaceId!;
  return {
    command,
    state: {
      ...state,
      workspaces: { ...state.workspaces, [wsId]: [...(state.workspaces[wsId] ?? []), command] },
    },
  };
}

export function updateQuickCommand(
  state: QuickCommandsState,
  id: string,
  patch: QuickCommandPatch,
  workspaceId?: string | null,
  now = Date.now(),
): { state: QuickCommandsState; command: QuickCommand | null } {
  const applyPatch = (cmd: QuickCommand): QuickCommand => {
    const nextTitle = patch.title !== undefined ? patch.title.trim() : cmd.title;
    const nextBody = patch.body !== undefined ? patch.body.trim() : cmd.body;
    if (!nextTitle) throw new Error('Quick command title cannot be empty.');
    if (!nextBody) throw new Error('Quick command body cannot be empty.');
    return {
      ...cmd,
      title: nextTitle,
      body: nextBody,
      kind: patch.kind ?? cmd.kind,
      description: patch.description !== undefined ? patch.description.trim() || undefined : cmd.description,
      tags: patch.tags !== undefined ? normalizeTags(patch.tags) : [...cmd.tags],
      executeOnRun: patch.executeOnRun ?? cmd.executeOnRun,
      updatedAt: now,
    };
  };

  const globalIdx = state.global.findIndex((item) => item.id === id);
  if (globalIdx !== -1) {
    const updated = applyPatch(state.global[globalIdx]);
    const nextGlobal = [...state.global];
    nextGlobal[globalIdx] = updated;
    return { command: updated, state: { ...state, global: nextGlobal } };
  }

  for (const wsId of workspaceId ? [workspaceId] : Object.keys(state.workspaces)) {
    const list = state.workspaces[wsId];
    const wsIdx = list ? list.findIndex((item) => item.id === id) : -1;
    if (wsIdx !== -1 && list) {
      const updated = applyPatch(list[wsIdx]);
      const nextList = [...list];
      nextList[wsIdx] = updated;
      return { command: updated, state: { ...state, workspaces: { ...state.workspaces, [wsId]: nextList } } };
    }
  }
  return { state, command: null };
}

export function deleteQuickCommand(
  state: QuickCommandsState,
  id: string,
  workspaceId?: string | null,
): { state: QuickCommandsState; removed: boolean } {
  const nextGlobal = state.global.filter((item) => item.id !== id);
  if (nextGlobal.length !== state.global.length) {
    return { removed: true, state: { ...state, global: nextGlobal } };
  }

  for (const wsId of workspaceId ? [workspaceId] : Object.keys(state.workspaces)) {
    const list = state.workspaces[wsId];
    if (!list) continue;
    const nextList = list.filter((item) => item.id !== id);
    if (nextList.length !== list.length) {
      return { removed: true, state: { ...state, workspaces: { ...state.workspaces, [wsId]: nextList } } };
    }
  }
  return { state, removed: false };
}

export function resetQuickCommandsToDefaults(
  state: QuickCommandsState,
  scope: QuickCommandScope | 'all' = 'global',
  workspaceId?: string | null,
): QuickCommandsState {
  if (scope === 'all') return createDefaultQuickCommandsState();
  if (scope === 'global') return { ...state, global: DEFAULT_GLOBAL_QUICK_COMMANDS.map(cloneCommand) };
  if (!workspaceId) return state;
  const nextWorkspaces = { ...state.workspaces };
  delete nextWorkspaces[workspaceId];
  return { ...state, workspaces: nextWorkspaces };
}

export const exportQuickCommandsJson = (state: QuickCommandsState): string => JSON.stringify(state, null, 2);

export function importQuickCommandsJson(
  raw: string,
  mode: 'merge' | 'replace' = 'merge',
  existingState: QuickCommandsState = createDefaultQuickCommandsState(),
): { state: QuickCommandsState; importedCount: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON payload for quick commands import.');
  }
  const incoming = normalizeParsedState(parsed);
  if (!incoming) throw new Error('Quick commands JSON does not match version 1 schema.');

  const importedCount =
    incoming.global.length + Object.values(incoming.workspaces).reduce((sum, list) => sum + list.length, 0);
  if (mode === 'replace') return { state: incoming, importedCount };

  const mergeLists = (base: QuickCommand[], added: QuickCommand[]): QuickCommand[] => {
    const byId = new Map<string, QuickCommand>();
    for (const item of base) byId.set(item.id, cloneCommand(item));
    for (const item of added) byId.set(item.id, cloneCommand(item));
    return [...byId.values()];
  };

  const mergedWorkspaces: Record<string, QuickCommand[]> = {};
  for (const wsId of new Set([...Object.keys(existingState.workspaces), ...Object.keys(incoming.workspaces)])) {
    mergedWorkspaces[wsId] = mergeLists(existingState.workspaces[wsId] ?? [], incoming.workspaces[wsId] ?? []);
  }
  return {
    importedCount,
    state: { version: 1, global: mergeLists(existingState.global, incoming.global), workspaces: mergedWorkspaces },
  };
}
