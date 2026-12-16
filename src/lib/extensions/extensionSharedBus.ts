import { useCallback, useSyncExternalStore } from 'react';

export const SHARED_KEY_RE = /^[a-z0-9][a-z0-9._:-]{1,95}$/;
export const MAX_SHARED_PAYLOAD_BYTES = 64 * 1024;
export const SHARED_STORAGE_PREFIX = 'kite.ext.shared:';

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const memoryStore = new Map<string, unknown>();
const listenersByKey = new Map<string, Set<() => void>>();

function measureUtf8Bytes(text: string): number {
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).byteLength : text.length * 3;
}

export function isValidSharedKey(key: string): boolean {
  return typeof key === 'string' && SHARED_KEY_RE.test(key);
}

function hasForbiddenPrototypeKey(value: unknown, seen = new WeakSet<object>()): string | null {
  if (value === null || typeof value !== 'object') return null;
  if (seen.has(value)) return 'Circular reference is not allowed';
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const err = hasForbiddenPrototypeKey(value[i], seen);
      if (err) return err;
    }
    return null;
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      return `Forbidden prototype key "${key}"`;
    }
    const propVal = (value as Record<string, unknown>)[key];
    const err = hasForbiddenPrototypeKey(propVal, seen);
    if (err) return err;
  }
  return null;
}

function notifyKeyListeners(key: string): void {
  const listeners = listenersByKey.get(key);
  if (!listeners) return;
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

function readPersistedValue(key: string): unknown {
  if (typeof sessionStorage === 'undefined') return undefined;
  try {
    const raw = sessionStorage.getItem(`${SHARED_STORAGE_PREFIX}${key}`);
    if (raw === null) return undefined;
    if (measureUtf8Bytes(raw) > MAX_SHARED_PAYLOAD_BYTES) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (hasForbiddenPrototypeKey(parsed) !== null) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function writePersistedValue(key: string, serialized: string): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(`${SHARED_STORAGE_PREFIX}${key}`, serialized);
  } catch {
    // Ignore storage quota or private-mode failures gracefully.
  }
}

function removePersistedValue(key: string): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.removeItem(`${SHARED_STORAGE_PREFIX}${key}`);
  } catch {
    // Ignore storage access failures gracefully.
  }
}

/**
 * Reads a value from the cross-extension shared state bus, hydrating from
 * `sessionStorage` if previously persisted.
 */
export function getShared<T = unknown>(key: string): T | undefined {
  if (!isValidSharedKey(key)) return undefined;
  if (memoryStore.has(key)) {
    return memoryStore.get(key) as T;
  }
  const persisted = readPersistedValue(key);
  if (persisted !== undefined) {
    memoryStore.set(key, persisted);
    return persisted as T;
  }
  return undefined;
}

/**
 * Writes a JSON-safe value (<= 64 KiB, zero prototype-pollution keys) to the
 * cross-extension shared state bus and notifies subscribers for `key`.
 */
export function setShared<T = unknown>(
  key: string,
  value: T,
  opts?: { persist?: boolean }
): { ok: true } | { ok: false; error: string } {
  if (!isValidSharedKey(key)) {
    return {
      ok: false,
      error: 'Shared state key must match ^[a-z0-9][a-z0-9._:-]{1,95}$',
    };
  }
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return { ok: false, error: 'Shared state value must be JSON-serializable' };
  }

  const protoErr = hasForbiddenPrototypeKey(value);
  if (protoErr) {
    return { ok: false, error: protoErr };
  }

  let serialized: string;
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) {
      return { ok: false, error: 'Shared state value must be JSON-serializable' };
    }
    serialized = encoded;
  } catch {
    return { ok: false, error: 'Shared state value is not JSON-serializable' };
  }

  if (measureUtf8Bytes(serialized) > MAX_SHARED_PAYLOAD_BYTES) {
    return {
      ok: false,
      error: `Shared state payload exceeds 64 KiB cap (${MAX_SHARED_PAYLOAD_BYTES} bytes)`,
    };
  }

  memoryStore.set(key, value);
  if (opts?.persist) {
    writePersistedValue(key, serialized);
  }
  notifyKeyListeners(key);
  return { ok: true };
}

/**
 * Deletes a key from the cross-extension shared state bus and `sessionStorage`.
 */
export function deleteShared(key: string): void {
  if (!isValidSharedKey(key)) return;
  const hadMemory = memoryStore.delete(key);
  removePersistedValue(key);
  if (hadMemory) {
    notifyKeyListeners(key);
  }
}

/**
 * Subscribes to updates for a single shared state key.
 */
export function subscribeShared(key: string, listener: () => void): () => void {
  if (!isValidSharedKey(key)) return () => undefined;
  let set = listenersByKey.get(key);
  if (!set) {
    set = new Set();
    listenersByKey.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = listenersByKey.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenersByKey.delete(key);
    }
  };
}

/**
 * React hook subscribing to a shared extension state key via `useSyncExternalStore`.
 */
export function useExtensionSharedState<T>(
  key: string,
  fallback: T
): readonly [T, (next: T) => void] {
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeShared(key, onStoreChange),
    [key]
  );

  const getSnapshot = useCallback((): T => {
    const current = getShared<T>(key);
    return current !== undefined ? current : fallback;
  }, [key, fallback]);

  const getServerSnapshot = useCallback((): T => fallback, [fallback]);

  const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const setValue = useCallback(
    (next: T) => {
      setShared(key, next);
    },
    [key]
  );

  return [value, setValue] as const;
}

/**
 * Clears all in-memory keys, listeners, and `kite.ext.shared:*` sessionStorage entries.
 */
export function resetExtensionSharedBusForTests(): void {
  memoryStore.clear();
  listenersByKey.clear();
  if (typeof sessionStorage !== 'undefined') {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(SHARED_STORAGE_PREFIX)) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) {
        sessionStorage.removeItem(k);
      }
    } catch {
      // Ignore storage access errors in non-DOM environments.
    }
  }
}
