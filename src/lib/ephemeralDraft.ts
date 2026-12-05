export const EPHEMERAL_DRAFT_PREFIX = 'draft-';

const DEFAULT_DRAFT_TITLES = new Set([
  'New Chat',
  'New Agent Chat',
  'Chat',
  'Chat Thread',
]);

/**
 * Returns `true` when `threadId` identifies an in-memory ephemeral draft that
 * has not yet been persisted to SQLite.
 */
export function isEphemeralDraftId(threadId: string | null | undefined): boolean {
  return typeof threadId === 'string' && threadId.startsWith(EPHEMERAL_DRAFT_PREFIX);
}

/**
 * Returns `true` when `title` is empty or one of the default placeholder titles
 * assigned to a freshly opened thread.
 */
export function isDefaultDraftTitle(title: string | null | undefined): boolean {
  const trimmed = (title ?? '').trim();
  return trimmed.length === 0 || DEFAULT_DRAFT_TITLES.has(trimmed);
}

/**
 * Generates an ephemeral draft ID using only `[a-zA-Z0-9_-]` (<= 80 chars) so
 * attachment staging (`attachment_segment`) accepts it before materialization.
 */
export function createEphemeralDraftId(): string {
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${EPHEMERAL_DRAFT_PREFIX}${stamp}-${rand}`;
}
