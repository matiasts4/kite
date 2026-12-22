/**
 * Typed IPC and window event bus bridge for Kite Inline Interactive Surfaces.
 */

import { invokeFlatCommand, isTauriEnvironment } from '../ipc/core';
import type { AgentUiMode, SurfaceEventRequest, SurfaceEventResult, SurfaceKind } from './types';
import { serializeSurfaceSpecForBackend, viewSpecToSurfaceSnapshot } from './surfaceWireAdapter';

export const AGENT_UI_MODE_CHANGED_EVENT = 'kite:agent-ui-mode-changed';
export const INSERT_COMPOSER_TEXT_EVENT = 'kite:insert-composer-text';

const AGENT_UI_MODE_STORAGE_KEY = 'kite.agentUiMode';
const VALID_MODES = new Set<AgentUiMode>(['proactive', 'asked', 'off']);

export interface InsertComposerTextDetail {
  threadId?: string;
  text: string;
}

export interface SaveSurfaceExportInput {
  workspacePath?: string | null;
  suggestedName: string;
  content: string;
  isBase64?: boolean;
}

export interface SaveSurfaceExportResult {
  savedPath: string;
}

function normalizeAgentUiMode(raw: unknown): AgentUiMode {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase() as AgentUiMode;
    if (VALID_MODES.has(clean)) return clean;
  }
  return 'proactive';
}

/** Reads the cached `AgentUiMode` synchronously from localStorage for instant first-frame sync. */
export function getCachedAgentUiMode(): AgentUiMode {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return 'proactive';
  }
  try {
    return normalizeAgentUiMode(window.localStorage.getItem(AGENT_UI_MODE_STORAGE_KEY));
  } catch (err) {
    console.warn('[SurfaceIPC] Failed reading cached Agent UI mode:', err);
    return 'proactive';
  }
}

function writeCachedAgentUiMode(mode: AgentUiMode): void {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return;
  try {
    window.localStorage.setItem(AGENT_UI_MODE_STORAGE_KEY, mode);
  } catch (err) {
    console.warn('[SurfaceIPC] Failed persisting cached Agent UI mode:', err);
  }
}

/** Dispatches a request to insert text (e.g., "Ask about this") into the chat composer. */
export function requestInsertComposerText(detail: InsertComposerTextDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<InsertComposerTextDetail>(INSERT_COMPOSER_TEXT_EVENT, { detail })
  );
}

/** Fetches the current `AgentUiMode` from the backend (or localStorage cache outside Tauri). */
export async function getAgentUiMode(): Promise<AgentUiMode> {
  const cached = getCachedAgentUiMode();
  if (!isTauriEnvironment()) {
    return cached;
  }
  try {
    const raw = await invokeFlatCommand<string | { mode?: string }>('show_get_agent_ui_mode', {});
    const resolved = normalizeAgentUiMode(typeof raw === 'string' ? raw : raw?.mode);
    writeCachedAgentUiMode(resolved);
    return resolved;
  } catch (err) {
    console.warn('[SurfaceIPC] Failed fetching Agent UI mode; using cached value:', err);
    return cached;
  }
}

/** Updates `AgentUiMode` in the backend and localStorage, emitting `AGENT_UI_MODE_CHANGED_EVENT`. */
export async function setAgentUiMode(mode: AgentUiMode): Promise<AgentUiMode> {
  const normalized = normalizeAgentUiMode(mode);
  let persisted = normalized;

  if (isTauriEnvironment()) {
    const raw = await invokeFlatCommand<string | { mode?: string }>('show_set_agent_ui_mode', {
      mode: normalized,
    });
    persisted = normalizeAgentUiMode(typeof raw === 'string' ? raw : raw?.mode ?? normalized);
  }

  writeCachedAgentUiMode(persisted);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<{ mode: AgentUiMode }>(AGENT_UI_MODE_CHANGED_EVENT, {
        detail: { mode: persisted },
      })
    );
  }
  return persisted;
}

/** Submits a batched surface edit, form submission, review decision, or dispatch event. */
export async function submitSurfaceEvent(
  request: SurfaceEventRequest,
  surfaceKind?: SurfaceKind
): Promise<SurfaceEventResult> {
  const threadId = request.threadId.trim();
  const id = request.id.trim();
  if (!threadId || !id) {
    throw new Error('[SurfaceIPC] submitSurfaceEvent requires non-empty threadId and id.');
  }
  const op = request.kind === 'export_docs' ? 'docs' : 'edit';
  const serializedSpec =
    request.spec && surfaceKind
      ? serializeSurfaceSpecForBackend(surfaceKind, request.spec)
      : request.spec;

  if (!isTauriEnvironment()) {
    const fallbackSnap = {
      id,
      threadId,
      kind: surfaceKind ?? 'diagram',
      title: id,
      version: request.baseVersion + (op === 'docs' ? 0 : 1),
      spec: request.spec ?? ({ direction: 'LR', nodes: [], edges: [] } as never),
      closed: false,
      events: [],
      updatedAt: Date.now(),
    };
    return {
      snapshot: fallbackSnap,
      dispatched: false,
      formattedPrompt: (request.summary ?? []).join('\n'),
    };
  }

  const raw = await invokeFlatCommand<{
    ok: boolean;
    conflict?: boolean;
    currentVersion: number;
    error?: string;
    formattedPrompt?: string;
    deliveredToThread?: boolean;
    deliveryNote?: string;
    view?: unknown;
  }>('show_submit_surface_event', {
    request: {
      threadId,
      pane: id,
      op,
      baseVersion: request.baseVersion,
      ...(serializedSpec ? { spec: serializedSpec } : {}),
      summary: request.summary ?? [],
      ...(request.changes ? { changes: request.changes } : {}),
      ...(request.note ? { note: request.note } : {}),
      ...(request.payload ? { payload: request.payload } : {}),
    },
  });

  const mappedSnapshot =
    viewSpecToSurfaceSnapshot(raw.view) ?? {
      id,
      threadId,
      kind: surfaceKind ?? 'diagram',
      title: id,
      version: raw.currentVersion || request.baseVersion,
      spec: request.spec ?? ({ direction: 'LR', nodes: [], edges: [] } as never),
      closed: false,
      events: [],
      updatedAt: Date.now(),
    };

  if (!raw.ok) {
    return {
      snapshot: mappedSnapshot,
      dispatched: false,
      formattedPrompt: raw.formattedPrompt ?? '',
      conflict: Boolean(raw.conflict),
      conflictMessage: raw.error ?? 'Failed to apply surface edits.',
    };
  }

  return {
    snapshot: mappedSnapshot,
    dispatched: Boolean(raw.deliveredToThread),
    formattedPrompt: raw.formattedPrompt ?? '',
  };
}

/** Saves an exported surface file (text or base64 PNG) via the confined backend command. */
export async function saveSurfaceExportFile(
  input: SaveSurfaceExportInput
): Promise<SaveSurfaceExportResult> {
  const suggestedName = input.suggestedName.trim();
  if (!suggestedName) {
    throw new Error('[SurfaceIPC] saveSurfaceExportFile requires a non-empty suggestedName.');
  }
  return invokeFlatCommand<SaveSurfaceExportResult>('show_save_export_file', {
    request: {
      workspacePath: input.workspacePath ?? null,
      suggestedName,
      content: input.content,
      isBase64: Boolean(input.isBase64),
    },
  });
}
