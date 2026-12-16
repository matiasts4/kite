import { listPrompts, saveShellState, type PromptItem as IpcPromptItem } from '../ipc';

export interface CanonicalPromptItem {
  id: string;
  title: string;
  content: string;
  category?: string;
  createdAtUnixMs?: number;
}

export const STORAGE_PROMPTS_KEY = 'kite_user_prompts';
export const PROMPTS_UPDATED_EVENT = 'kite:prompts-updated';
const LEGACY_PROMPT_DECK_MIGRATED_KEY = 'kite.promptDeckMigratedToCanonical.v1';

export const DEFAULT_STARTER_PROMPTS: CanonicalPromptItem[] = [
  {
    id: 'starter-review-diff',
    title: 'Review diff on current branch',
    category: 'Review',
    content:
      'Review the diff on this branch with a focus on correctness, API contracts, potential regressions, edge cases, and test coverage. Highlight any breaking changes.',
    createdAtUnixMs: 1_700_000_000_000,
  },
  {
    id: 'starter-unit-tests',
    title: 'Write comprehensive unit tests',
    category: 'Code',
    content:
      'Write exhaustive unit and integration tests for this component/module covering happy paths, boundary conditions, error handling, and asynchronous states.',
    createdAtUnixMs: 1_700_000_001_000,
  },
  {
    id: 'starter-explain-arch',
    title: 'Explain architecture & call paths',
    category: 'Docs',
    content:
      'Trace and explain the architecture of this feature: list key modules, state stores, call paths, data flow, and external system boundaries.',
    createdAtUnixMs: 1_700_000_002_000,
  },
  {
    id: 'starter-refactor-clean',
    title: 'Refactor for performance & clarity',
    category: 'Refactor',
    content:
      'Refactor this code to improve maintainability, reduce cognitive complexity, and eliminate duplicate logic while preserving 100% backward compatibility and passing all tests.',
    createdAtUnixMs: 1_700_000_003_000,
  },
  {
    id: 'starter-autonomous-agent',
    title: 'Autonomous agent task brief',
    category: 'Agent',
    content:
      'You are assigned as an autonomous agent to execute this task end-to-end: investigate requirements, check existing patterns, implement minimal clean changes, and verify with tests.',
    createdAtUnixMs: 1_700_000_004_000,
  },
];

function isValidPromptRecord(value: unknown): value is CanonicalPromptItem {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<CanonicalPromptItem>;
  return typeof candidate.id === 'string' && typeof candidate.title === 'string' && typeof candidate.content === 'string';
}

export function readStoredCanonicalPrompts(): CanonicalPromptItem[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_PROMPTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidPromptRecord);
  } catch {
    return [];
  }
}

export function persistCanonicalPrompts(items: CanonicalPromptItem[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_PROMPTS_KEY, JSON.stringify(items));
    }
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  if (typeof saveShellState === 'function') {
    saveShellState({ userPrompts: items }).catch(() => {});
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PROMPTS_UPDATED_EVENT, { detail: { items } }));
  }
}

export async function loadCanonicalPrompts(options?: {
  untitledFallback?: string;
  seedStartersIfEmpty?: boolean;
}): Promise<CanonicalPromptItem[]> {
  const untitled = options?.untitledFallback ?? 'Untitled prompt';
  const seedStartersIfEmpty = options?.seedStartersIfEmpty ?? true;

  let ipcItems: IpcPromptItem[] = [];
  if (typeof listPrompts === 'function') {
    ipcItems = await listPrompts().catch(() => []);
  }

  if (Array.isArray(ipcItems) && ipcItems.length > 0) {
    const loaded: CanonicalPromptItem[] = ipcItems.map((item, idx) => ({
      id: item.id || `prompt-${idx}`,
      title: item.title || untitled,
      content: item.content || item.prompt || '',
      category: item.category || 'Code',
      createdAtUnixMs: item.createdAtUnixMs,
    }));
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_PROMPTS_KEY, JSON.stringify(loaded));
      }
    } catch {
      // Ignore storage error.
    }
    return loaded;
  }

  const stored = readStoredCanonicalPrompts();
  if (stored.length > 0) {
    return stored;
  }

  if (!seedStartersIfEmpty) {
    return [];
  }

  const seeded = DEFAULT_STARTER_PROMPTS.map((item) => ({ ...item }));
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_PROMPTS_KEY, JSON.stringify(seeded));
    }
  } catch {
    // Ignore storage error.
  }
  return seeded;
}

export interface LegacyPromptDeckMacro {
  id: string;
  title: string;
  category?: string;
  template: string;
}

const LEGACY_CATEGORY_MAP: Record<string, string> = {
  review: 'Review',
  tests: 'Code',
  architecture: 'Refactor',
  odd: 'Agent',
};

export function mergeLegacyPromptDeckMacros(
  currentPrompts: CanonicalPromptItem[],
  legacyMacros: readonly LegacyPromptDeckMacro[]
): { items: CanonicalPromptItem[]; mergedCount: number } {
  if (typeof localStorage !== 'undefined' && localStorage.getItem(LEGACY_PROMPT_DECK_MIGRATED_KEY) === '1') {
    return { items: currentPrompts, mergedCount: 0 };
  }
  if (!Array.isArray(legacyMacros) || legacyMacros.length === 0) {
    return { items: currentPrompts, mergedCount: 0 };
  }

  const existingIds = new Set(currentPrompts.map((p) => p.id));
  const existingSignatures = new Set(
    currentPrompts.map((p) => `${p.title.trim().toLowerCase()}::${p.content.trim()}`)
  );

  const additions: CanonicalPromptItem[] = [];
  for (const macro of legacyMacros) {
    const title = typeof macro.title === 'string' ? macro.title.trim() : '';
    const content = typeof macro.template === 'string' ? macro.template.trim() : '';
    if (!title || !content) continue;
    const signature = `${title.toLowerCase()}::${content}`;
    if (existingIds.has(macro.id) || existingSignatures.has(signature)) continue;
    existingIds.add(macro.id);
    existingSignatures.add(signature);
    additions.push({
      id: macro.id,
      title,
      content,
      category: LEGACY_CATEGORY_MAP[String(macro.category ?? '').toLowerCase()] ?? macro.category ?? 'Code',
      createdAtUnixMs: Date.now(),
    });
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LEGACY_PROMPT_DECK_MIGRATED_KEY, '1');
    }
  } catch {
    // Ignore storage error.
  }

  if (additions.length === 0) {
    return { items: currentPrompts, mergedCount: 0 };
  }

  const next = [...additions, ...currentPrompts];
  persistCanonicalPrompts(next);
  return { items: next, mergedCount: additions.length };
}
