import { isEphemeralDraftId } from '../ephemeralDraft';
import { buildTrimmedStubIndices } from '../pane/threadTurnHelpers';
import type { ChatAttachment, ExtendedChatThread } from '../types';

export const CHAT_THREAD_STORAGE_PREFIX = 'kite.chat.thread.';
export const MAX_LOCAL_HYDRATION_STUB_ITEMS = 25;
export const MAX_LOCAL_HYDRATION_ITEM_TEXT_CHARS = 3_000;
export const MAX_LOCAL_HYDRATION_STUB_BYTES = 150 * 1024;

function stripAttachmentPreview(att: ChatAttachment): ChatAttachment {
  if (!att || !att.previewDataUrl) return att;
  // Keep legacy inline previews only when there is no external file/resource backing them.
  if (!att.path && !att.resourceId) return att;
  const { previewDataUrl: _stripped, ...rest } = att;
  return rest;
}

export function stripExternalizedAttachmentPreviews(
  thread: ExtendedChatThread
): ExtendedChatThread {
  let itemsChanged = false;
  const nextItems = Array.isArray(thread.items)
    ? thread.items.map((item) => {
        const atts = (item as { attachments?: ChatAttachment[] }).attachments;
        if (!Array.isArray(atts) || atts.length === 0) return item;
        let attChanged = false;
        const cleaned = atts.map((att) => {
          const next = stripAttachmentPreview(att);
          if (next !== att) attChanged = true;
          return next;
        });
        if (!attChanged) return item;
        itemsChanged = true;
        return { ...item, attachments: cleaned };
      })
    : thread.items;

  let queuedChanged = false;
  const nextQueued = Array.isArray(thread.queuedRuns)
    ? thread.queuedRuns.map((run) => {
        if (!Array.isArray(run.attachments) || run.attachments.length === 0) return run;
        let attChanged = false;
        const cleaned = run.attachments.map((att) => {
          const next = stripAttachmentPreview(att);
          if (next !== att) attChanged = true;
          return next;
        });
        if (!attChanged) return run;
        queuedChanged = true;
        return { ...run, attachments: cleaned };
      })
    : thread.queuedRuns;

  if (!itemsChanged && !queuedChanged) return thread;
  return {
    ...thread,
    ...(itemsChanged ? { items: nextItems } : {}),
    ...(queuedChanged ? { queuedRuns: nextQueued } : {}),
  };
}

/**
 * Builds a bounded hydration stub (`< 150 KB` serialized) for `localStorage` so
 * first-frame cold boot renders the recent tail while `kite.sqlite` remains the
 * durable source of truth for full transcripts and subagent step histories.
 */
export function toLocalHydrationStub(thread: ExtendedChatThread): ExtendedChatThread {
  const sanitized = stripExternalizedAttachmentPreviews(thread);
  const rawItems = Array.isArray(sanitized.items) ? sanitized.items : [];
  const trimItems = (maxItems: number, maxChars: number) => {
    const tail = rawItems.length > maxItems ? rawItems.slice(rawItems.length - maxItems) : rawItems;
    return tail.map((item) => {
      const text =
        typeof item.text === 'string' && item.text.length > maxChars
          ? item.text.slice(0, maxChars)
          : item.text;
      const detail =
        typeof item.detail === 'string' && item.detail.length > maxChars
          ? item.detail.slice(0, maxChars)
          : item.detail;
      if (text === item.text && detail === item.detail) return item;
      return { ...item, text, detail };
    });
  };
  const slimRuns = Array.isArray(sanitized.subagentRuns)
    ? sanitized.subagentRuns.map((run) =>
        Array.isArray(run.items) && run.items.length === 0 ? run : { ...run, items: [] }
      )
    : sanitized.subagentRuns;

  let stub: ExtendedChatThread = {
    ...sanitized,
    ...(rawItems.length > MAX_LOCAL_HYDRATION_STUB_ITEMS
      ? buildTrimmedStubIndices(sanitized, rawItems, rawItems.length - MAX_LOCAL_HYDRATION_STUB_ITEMS)
      : {}),
    items: trimItems(MAX_LOCAL_HYDRATION_STUB_ITEMS, MAX_LOCAL_HYDRATION_ITEM_TEXT_CHARS),
    ...(slimRuns !== undefined ? { subagentRuns: slimRuns } : {}),
  };

  try {
    if (JSON.stringify(stub).length > MAX_LOCAL_HYDRATION_STUB_BYTES) {
      stub = {
        ...stub,
        ...(rawItems.length > 8 ? buildTrimmedStubIndices(sanitized, rawItems, rawItems.length - 8) : {}),
        items: trimItems(8, 1_000),
      };
    }
  } catch {}
  return stub;
}

/**
 * Strips heavy transcript `items[]`, queued runs, and subagent step `items[]`
 * before storing a thread in `knownThreadsList` or `localStorage['kite.chat.summaries.v1']`.
 */
export function toThreadSummary(thread: ExtendedChatThread): ExtendedChatThread {
  const { items: _droppedItems, queuedRuns: _droppedQueue, subagentRuns, ...rest } = thread;
  if (!Array.isArray(subagentRuns)) {
    return rest as ExtendedChatThread;
  }
  const slimRuns = subagentRuns.map((run) =>
    Array.isArray(run.items) && run.items.length === 0 ? run : { ...run, items: [] }
  );
  return { ...rest, subagentRuns: slimRuns } as ExtendedChatThread;
}

export const normalizeLoadedThread = (thread: ExtendedChatThread): ExtendedChatThread =>
  Array.isArray(thread.items) ? thread : { ...thread, items: [] };

export const readCachedThread = (tid: string): ExtendedChatThread | null => {
  if (isEphemeralDraftId(tid)) return null;
  try {
    const key = `${CHAT_THREAD_STORAGE_PREFIX}${tid}`;
    const localRaw = localStorage.getItem(key);
    if (localRaw) {
      const parsed = JSON.parse(localRaw) as ExtendedChatThread | null;
      if (parsed && parsed.id) {
        if (parsed.isHydratingTail) {
          localStorage.removeItem(key);
          return null;
        }
        return normalizeLoadedThread(parsed);
      }
    }
  } catch {}
  return null;
};
