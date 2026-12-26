import { invokeFlatCommand, isTauriEnvironment } from './core';

export const AUTO_ARCHIVE_SETTINGS_CHANGED_EVENT = 'kite:auto-archive-settings-changed';
export const DEFAULT_AUTO_ARCHIVE_INACTIVE_DAYS = 30;
export const MIN_AUTO_ARCHIVE_INACTIVE_DAYS = 1;
export const MAX_AUTO_ARCHIVE_INACTIVE_DAYS = 3650;
export const AUTO_ARCHIVE_DAY_PRESETS = [7, 14, 30, 60, 90] as const;

export interface ChatAutoArchiveSettings {
  enabled: boolean;
  inactiveDays: number;
}

export interface AutoArchivePreview {
  totalCount: number;
  sidebarCount: number;
  agentCount: number;
  inactiveDays: number;
}

export interface AutoArchiveSweepResult {
  archivedCount: number;
  sidebarCount: number;
  agentCount: number;
  archivedIds: string[];
}

export const DEFAULT_AUTO_ARCHIVE_SETTINGS: ChatAutoArchiveSettings = {
  enabled: false,
  inactiveDays: DEFAULT_AUTO_ARCHIVE_INACTIVE_DAYS,
};

let cachedSettings: ChatAutoArchiveSettings = { ...DEFAULT_AUTO_ARCHIVE_SETTINGS };
let lastSyncedActiveSignature = '';

export function clampAutoArchiveDays(days: number): number {
  if (!Number.isFinite(days)) return DEFAULT_AUTO_ARCHIVE_INACTIVE_DAYS;
  return Math.max(
    MIN_AUTO_ARCHIVE_INACTIVE_DAYS,
    Math.min(MAX_AUTO_ARCHIVE_INACTIVE_DAYS, Math.round(days))
  );
}

export function isPresetAutoArchiveDays(days: number): boolean {
  return (AUTO_ARCHIVE_DAY_PRESETS as readonly number[]).includes(days);
}

function normalizeAutoArchiveSettings(
  raw: Partial<ChatAutoArchiveSettings> | null | undefined
): ChatAutoArchiveSettings {
  return {
    enabled: Boolean(raw?.enabled),
    inactiveDays:
      typeof raw?.inactiveDays === 'number'
        ? clampAutoArchiveDays(raw.inactiveDays)
        : DEFAULT_AUTO_ARCHIVE_INACTIVE_DAYS,
  };
}

export function getCachedChatAutoArchiveSettings(): ChatAutoArchiveSettings {
  return cachedSettings;
}

export async function getChatAutoArchiveSettings(): Promise<ChatAutoArchiveSettings> {
  if (!isTauriEnvironment()) {
    return { ...cachedSettings };
  }
  try {
    const result = await invokeFlatCommand<Partial<ChatAutoArchiveSettings>>(
      'get_chat_auto_archive_settings',
      {}
    );
    cachedSettings = normalizeAutoArchiveSettings(result);
    return cachedSettings;
  } catch (err) {
    console.warn('[autoArchiveSettings] get_chat_auto_archive_settings failed:', err);
    return { ...cachedSettings };
  }
}

export async function setChatAutoArchiveSettings(
  patch: Partial<ChatAutoArchiveSettings>
): Promise<ChatAutoArchiveSettings> {
  const payload: { enabled?: boolean; inactiveDays?: number } = {};
  if (typeof patch.enabled === 'boolean') {
    payload.enabled = patch.enabled;
  }
  if (typeof patch.inactiveDays === 'number' && Number.isFinite(patch.inactiveDays)) {
    payload.inactiveDays = clampAutoArchiveDays(patch.inactiveDays);
  }
  if (!isTauriEnvironment()) {
    cachedSettings = normalizeAutoArchiveSettings({ ...cachedSettings, ...payload });
    return cachedSettings;
  }
  const result = await invokeFlatCommand<Partial<ChatAutoArchiveSettings>>(
    'set_chat_auto_archive_settings',
    payload
  );
  cachedSettings = normalizeAutoArchiveSettings({ ...cachedSettings, ...payload, ...result });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ChatAutoArchiveSettings>(AUTO_ARCHIVE_SETTINGS_CHANGED_EVENT, {
        detail: cachedSettings,
      })
    );
  }
  return cachedSettings;
}

export async function previewChatAutoArchive(options?: {
  inactiveDays?: number;
  excludeThreadIds?: string[];
}): Promise<AutoArchivePreview> {
  const days =
    typeof options?.inactiveDays === 'number'
      ? clampAutoArchiveDays(options.inactiveDays)
      : cachedSettings.inactiveDays;
  if (!isTauriEnvironment()) {
    return { totalCount: 0, sidebarCount: 0, agentCount: 0, inactiveDays: days };
  }
  const res = await invokeFlatCommand<Partial<AutoArchivePreview>>(
    'preview_chat_auto_archive',
    {
      inactiveDays: days,
      ...(options?.excludeThreadIds?.length ? { excludeThreadIds: options.excludeThreadIds } : {}),
    }
  );
  return {
    totalCount: typeof res?.totalCount === 'number' ? res.totalCount : 0,
    sidebarCount: typeof res?.sidebarCount === 'number' ? res.sidebarCount : 0,
    agentCount: typeof res?.agentCount === 'number' ? res.agentCount : 0,
    inactiveDays:
      typeof res?.inactiveDays === 'number' ? clampAutoArchiveDays(res.inactiveDays) : days,
  };
}

export async function runChatAutoArchiveNow(options?: {
  inactiveDays?: number;
  excludeThreadIds?: string[];
}): Promise<AutoArchiveSweepResult> {
  const days =
    typeof options?.inactiveDays === 'number'
      ? clampAutoArchiveDays(options.inactiveDays)
      : cachedSettings.inactiveDays;
  if (!isTauriEnvironment()) {
    return { archivedCount: 0, sidebarCount: 0, agentCount: 0, archivedIds: [] };
  }
  const res = await invokeFlatCommand<Partial<AutoArchiveSweepResult>>(
    'run_chat_auto_archive_now',
    {
      inactiveDays: days,
      ...(options?.excludeThreadIds?.length ? { excludeThreadIds: options.excludeThreadIds } : {}),
    }
  );
  return {
    archivedCount: typeof res?.archivedCount === 'number' ? res.archivedCount : 0,
    sidebarCount: typeof res?.sidebarCount === 'number' ? res.sidebarCount : 0,
    agentCount: typeof res?.agentCount === 'number' ? res.agentCount : 0,
    archivedIds: Array.isArray(res?.archivedIds) ? res.archivedIds : [],
  };
}

export function syncAutoArchiveActiveThreads(
  threadIds: Array<string | null | undefined>
): void {
  if (!isTauriEnvironment()) return;
  const clean = Array.from(
    new Set(
      threadIds
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter((id) => id.length > 0 && !id.startsWith('draft:'))
    )
  ).sort();
  const signature = clean.join('\0');
  if (signature === lastSyncedActiveSignature) return;
  lastSyncedActiveSignature = signature;
  void invokeFlatCommand<void>('set_chat_auto_archive_active_threads', {
    threadIds: clean,
  }).catch((err) => {
    lastSyncedActiveSignature = '';
    console.warn('[autoArchiveSettings] set_chat_auto_archive_active_threads failed:', err);
  });
}
