import { isTauriEnvironment } from '../ipc';
import { loadAgentMind, writeAgentMemory } from '../ipc/agents';
import { loadAgentSoul } from '../ipc/agentHome';

export const ARGOS_PRIMARY_AGENT_ID = 'a1111111-1111-4111-8111-111111111111';

const LOCAL_MEMORY_NOTES_STORAGE_KEY = 'kite.zed.memoryNotes.v1';

export type ArgosSurface = 'voice' | 'orb' | 'companion-bar' | 'agents-chat';

export interface ArgosPrimaryIdentity {
  agentId: string;
  name: string;
  engine: 'antigravity';
  isPrimary: true;
  nonDeletable: true;
  surfaces: readonly ArgosSurface[];
}

export interface ArgosMindContext {
  agentId: string;
  source: 'agent_mind' | 'local';
  soulText: string;
  memoryText: string;
  userText: string;
  soulRevision?: string | null;
  memoryRevision: string | null;
  userRevision: string | null;
}

let cachedArgosMindContext: ArgosMindContext | null = null;

export function getCachedArgosMindContext(): ArgosMindContext | null {
  return cachedArgosMindContext;
}

export function resetArgosMindCacheForTests(): void {
  cachedArgosMindContext = null;
}

export interface ArgosMemorySyncResult {
  agentId: string;
  syncedToBackend: boolean;
  revision: string | null;
}

export function getArgosPrimaryIdentity(): ArgosPrimaryIdentity {
  return {
    agentId: ARGOS_PRIMARY_AGENT_ID,
    name: 'Argos',
    engine: 'antigravity',
    isPrimary: true,
    nonDeletable: true,
    surfaces: ['voice', 'orb', 'companion-bar', 'agents-chat'],
  };
}

export function resolveArgosVoiceRouteAgentId(boundAgentId?: string | null): string {
  const trimmed = (boundAgentId ?? '').trim();
  return trimmed || ARGOS_PRIMARY_AGENT_ID;
}

export function isArgosPrimaryAgentId(agentId?: string | null): boolean {
  return typeof agentId === 'string' && agentId.trim() === ARGOS_PRIMARY_AGENT_ID;
}

export function isSpecialistBoundAgent(agentId?: string | null): boolean {
  const trimmed = typeof agentId === 'string' ? agentId.trim() : '';
  return trimmed.length > 0 && trimmed !== ARGOS_PRIMARY_AGENT_ID;
}

function inTauriRuntime(): boolean {
  if (typeof isTauriEnvironment === 'function') {
    try {
      return Boolean(isTauriEnvironment());
    } catch {
      return false;
    }
  }
  if (typeof window === 'undefined') return false;
  const host = window as Window & { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  return Boolean(host.__TAURI_INTERNALS__ || host.__TAURI__);
}

function readLocalNotesText(): string {
  if (typeof localStorage === 'undefined') return '';
  try {
    const raw = localStorage.getItem(LOCAL_MEMORY_NOTES_STORAGE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return '';
    return parsed
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object' && typeof item.content === 'string') {
          return item.content.trim();
        }
        return '';
      })
      .filter(Boolean)
      .map((line) => `- ${line}`)
      .join('\n');
  } catch (err) {
    console.warn('[argosIdentity] Failed reading local memory notes:', err);
    return '';
  }
}

function appendLocalNote(cleanNote: string, workspace?: string): void {
  if (typeof localStorage === 'undefined' || !cleanNote) return;
  try {
    const raw = localStorage.getItem(LOCAL_MEMORY_NOTES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const list: Array<{ id: string; content: string; createdAt: string; workspace?: string }> =
      Array.isArray(parsed)
        ? parsed.filter((item) => item && typeof item === 'object' && typeof item.content === 'string')
        : [];
    if (list.some((item) => item.content.trim() === cleanNote)) {
      return;
    }
    const next = [
      ...list,
      {
        id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        content: cleanNote,
        createdAt: new Date().toISOString(),
        ...(workspace ? { workspace } : {}),
      },
    ].slice(-50);
    localStorage.setItem(LOCAL_MEMORY_NOTES_STORAGE_KEY, JSON.stringify(next));
  } catch (err) {
    console.warn('[argosIdentity] Failed persisting local memory note:', err);
  }
}

export async function loadArgosMindContext(): Promise<ArgosMindContext> {
  const localFallback = (): ArgosMindContext => {
    const ctx: ArgosMindContext = {
      agentId: ARGOS_PRIMARY_AGENT_ID,
      source: 'local',
      soulText: '',
      memoryText: readLocalNotesText(),
      userText: '',
      soulRevision: null,
      memoryRevision: null,
      userRevision: null,
    };
    cachedArgosMindContext = ctx;
    return ctx;
  };

  if (!inTauriRuntime() || typeof loadAgentMind !== 'function') {
    return localFallback();
  }

  try {
    const [snapshot, homeSnapshot] = await Promise.all([
      loadAgentMind(ARGOS_PRIMARY_AGENT_ID),
      typeof loadAgentSoul === 'function'
        ? loadAgentSoul(ARGOS_PRIMARY_AGENT_ID).catch((err: unknown) => {
            console.warn('[argosIdentity] Failed loading Argos SOUL.md:', err);
            return null;
          })
        : Promise.resolve(null),
    ]);
    const snapshotRecord = snapshot as unknown as Record<string, unknown> | null;
    const soulFromMind =
      typeof snapshotRecord?.soul === 'string'
        ? snapshotRecord.soul
        : typeof snapshotRecord?.soulContent === 'string'
          ? snapshotRecord.soulContent
          : '';
    const soulText =
      typeof homeSnapshot?.soul === 'string' && homeSnapshot.soul.trim()
        ? homeSnapshot.soul
        : soulFromMind;

    const ctx: ArgosMindContext = {
      agentId: ARGOS_PRIMARY_AGENT_ID,
      source: 'agent_mind',
      soulText,
      memoryText: typeof snapshot?.memory === 'string' ? snapshot.memory : '',
      userText: typeof snapshot?.user === 'string' ? snapshot.user : '',
      soulRevision: homeSnapshot?.revision ?? null,
      memoryRevision: snapshot?.memoryRevision ?? null,
      userRevision: snapshot?.userRevision ?? null,
    };
    cachedArgosMindContext = ctx;
    return ctx;
  } catch (err) {
    console.warn('[argosIdentity] Failed loading Argos agent mind; using local fallback:', err);
    return localFallback();
  }
}

export async function syncArgosMemoryToAgentMind(
  note: string,
  workspace?: string,
): Promise<ArgosMemorySyncResult> {
  const cleanNote = note.trim();
  if (!cleanNote) {
    return {
      agentId: ARGOS_PRIMARY_AGENT_ID,
      syncedToBackend: false,
      revision: null,
    };
  }

  appendLocalNote(cleanNote, workspace);

  if (
    !inTauriRuntime() ||
    typeof loadAgentMind !== 'function' ||
    typeof writeAgentMemory !== 'function'
  ) {
    return {
      agentId: ARGOS_PRIMARY_AGENT_ID,
      syncedToBackend: false,
      revision: null,
    };
  }

  try {
    const current = await loadAgentMind(ARGOS_PRIMARY_AGENT_ID);
    const existing = typeof current?.memory === 'string' ? current.memory : '';
    const line = `- ${cleanNote}`;
    const nextText = existing.includes(cleanNote)
      ? existing
      : existing.trim()
        ? `${existing.trimEnd()}\n${line}\n`
        : `# Argos Memory\n\n${line}\n`;
    const updated = await writeAgentMemory(
      ARGOS_PRIMARY_AGENT_ID,
      'memory',
      nextText,
      'structured',
      current?.memoryRevision ?? null,
      true,
    );
    if (cachedArgosMindContext) {
      cachedArgosMindContext = {
        ...cachedArgosMindContext,
        source: 'agent_mind',
        memoryText: typeof updated?.memory === 'string' ? updated.memory : nextText,
        memoryRevision: updated?.memoryRevision ?? null,
      };
    }
    return {
      agentId: ARGOS_PRIMARY_AGENT_ID,
      syncedToBackend: true,
      revision: updated?.memoryRevision ?? null,
    };
  } catch (err) {
    console.warn('[argosIdentity] Failed syncing memory note to Argos agent mind:', err);
    return {
      agentId: ARGOS_PRIMARY_AGENT_ID,
      syncedToBackend: false,
      revision: null,
    };
  }
}
