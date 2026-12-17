import { useEffect, useSyncExternalStore } from 'react';
import {
  listVoiceCallReceipts,
  type VoiceCallReceipt,
} from '../operator/voice/voiceCallReceipts';

const DEFAULT_RECEIPT_LIMIT = 15;

let receiptsByThread = new Map<string, VoiceCallReceipt>();
let hasFetched = false;
let inFlightFetch: Promise<void> | null = null;
let lastVoiceSessionEndedAt: number | null = null;
let windowListenerAttached = false;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function handleVoiceReceiptUpdated(event: Event): void {
  const custom = event as CustomEvent<VoiceCallReceipt | undefined>;
  const receipt = custom.detail;
  if (!receipt || !receipt.boundThreadId) return;
  receiptsByThread.set(receipt.boundThreadId, receipt);
  notifyListeners();
}

function ensureWindowListener(): void {
  if (windowListenerAttached || typeof window === 'undefined') return;
  window.addEventListener('kite:voice-receipt-updated', handleVoiceReceiptUpdated);
  windowListenerAttached = true;
}

function subscribe(listener: () => void): () => void {
  ensureWindowListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function loadReceipts(force = false): Promise<void> {
  if (!force && hasFetched) {
    return Promise.resolve();
  }
  if (inFlightFetch) {
    return inFlightFetch;
  }
  inFlightFetch = listVoiceCallReceipts(DEFAULT_RECEIPT_LIMIT)
    .then((list) => {
      const next = new Map<string, VoiceCallReceipt>();
      for (const item of list) {
        if (item.boundThreadId && !next.has(item.boundThreadId)) {
          next.set(item.boundThreadId, item);
        }
      }
      receiptsByThread = next;
      hasFetched = true;
      notifyListeners();
    })
    .catch((err) => {
      console.warn('[voiceReceiptCache] Failed to load voice call receipts:', err);
    })
    .finally(() => {
      inFlightFetch = null;
    });
  return inFlightFetch;
}

/**
 * Invalidates the cached voice receipt map and refreshes immediately if any
 * thread view is actively subscribed.
 */
export function invalidateVoiceReceiptCache(): void {
  hasFetched = false;
  inFlightFetch = null;
  if (listeners.size > 0) {
    void loadReceipts(true);
  }
}

/**
 * Resets all module-level cache state and event listeners for unit tests.
 */
export function resetVoiceReceiptCacheForTests(): void {
  receiptsByThread = new Map<string, VoiceCallReceipt>();
  hasFetched = false;
  inFlightFetch = null;
  lastVoiceSessionEndedAt = null;
  listeners.clear();
  if (windowListenerAttached && typeof window !== 'undefined') {
    window.removeEventListener('kite:voice-receipt-updated', handleVoiceReceiptUpdated);
    windowListenerAttached = false;
  }
}

/**
 * Returns the latest voice call receipt bound to `threadId`, fetching the
 * shared receipt list at most once across thread switches and refreshing on
 * live `kite:voice-receipt-updated` events or newer `voiceSessionEndedAt`.
 */
export function useThreadVoiceReceipt(
  threadId: string | null | undefined,
  voiceSessionEndedAt: number | null | undefined,
): VoiceCallReceipt | null {
  const receipt = useSyncExternalStore(
    subscribe,
    () => (threadId ? (receiptsByThread.get(threadId) ?? null) : null),
    () => null,
  );

  useEffect(() => {
    if (!threadId) return;
    const hasNewerEndedAt =
      voiceSessionEndedAt != null &&
      (lastVoiceSessionEndedAt === null || voiceSessionEndedAt > lastVoiceSessionEndedAt);

    if (hasNewerEndedAt) {
      lastVoiceSessionEndedAt = voiceSessionEndedAt;
      void loadReceipts(hasFetched);
      return;
    }

    if (!hasFetched) {
      void loadReceipts(false);
    }
  }, [threadId, voiceSessionEndedAt]);

  return receipt;
}
