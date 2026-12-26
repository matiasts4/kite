const DB_NAME = 'kite-studio3d-snapshots-v1';
const STORE_NAME = 'snapshots';
const DB_VERSION = 1;
const MAX_PERSISTED_ENTRIES = 220;
const MAX_PERSISTED_BYTES = 4_200_000;

interface PersistedSnapshotRecord {
  key: string;
  dataUrl: string;
  bytes: number;
  touchedAt: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
const pendingWrites = new Map<string, PersistedSnapshotRecord>();
let flushTimer: number | null = null;

function isIndexedDBAvailable(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.indexedDB !== 'undefined' &&
      window.indexedDB !== null &&
      !(typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent))
    );
  } catch {
    return false;
  }
}

function openSnapshotDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDBAvailable()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('touchedAt', 'touchedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export async function loadPersistedStudio3DSnapshots(): Promise<
  Array<{ key: string; dataUrl: string }>
> {
  const db = await openSnapshotDb();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const records = Array.isArray(req.result)
          ? (req.result as PersistedSnapshotRecord[])
          : [];
        records.sort((a, b) => (a.touchedAt || 0) - (b.touchedAt || 0));
        resolve(
          records
            .filter((r) => typeof r?.key === 'string' && typeof r?.dataUrl === 'string')
            .map((r) => ({ key: r.key, dataUrl: r.dataUrl }))
        );
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function flushPendingWrites(): Promise<void> {
  if (pendingWrites.size === 0) return;
  const batch = Array.from(pendingWrites.values());
  pendingWrites.clear();

  const db = await openSnapshotDb();
  if (!db) return;

  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const rec of batch) {
      store.put(rec);
    }
    const allReq = store.getAll();
    allReq.onsuccess = () => {
      const records = Array.isArray(allReq.result)
        ? (allReq.result as PersistedSnapshotRecord[])
        : [];
      let totalBytes = 0;
      for (const r of records) totalBytes += r.bytes || 0;
      if (records.length <= MAX_PERSISTED_ENTRIES && totalBytes <= MAX_PERSISTED_BYTES) {
        return;
      }
      records.sort((a, b) => (a.touchedAt || 0) - (b.touchedAt || 0));
      let remainingCount = records.length;
      for (const oldest of records) {
        if (remainingCount <= MAX_PERSISTED_ENTRIES && totalBytes <= MAX_PERSISTED_BYTES) {
          break;
        }
        store.delete(oldest.key);
        remainingCount -= 1;
        totalBytes = Math.max(0, totalBytes - (oldest.bytes || 0));
      }
    };
  } catch {
    // Best-effort cache write; never disrupt rendering on storage errors
  }
}

export function persistStudio3DSnapshot(key: string, dataUrl: string): void {
  if (!isIndexedDBAvailable()) return;
  pendingWrites.set(key, {
    key,
    dataUrl,
    bytes: dataUrl.length * 2,
    touchedAt: Date.now(),
  });
  if (flushTimer !== null) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    void flushPendingWrites();
  }, 120);
}

export function clearPersistedStudio3DSnapshots(): void {
  pendingWrites.clear();
  if (flushTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!isIndexedDBAvailable()) return;
  void openSnapshotDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
    } catch {
      // Ignore cleanup errors
    }
  });
}
