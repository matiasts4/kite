import type { DiscoveredBrowserServer } from '../../../lib/ipc/browser';

export const BROWSER_HISTORY_STORAGE_KEY = 'kite.browser.history.v1';
export const BROWSER_BOOKMARKS_STORAGE_KEY = 'kite.browser.bookmarks.v1';
export const MAX_BROWSER_HISTORY_ENTRIES = 150;

export interface BrowserHistoryEntry {
  url: string;
  title: string;
  faviconUrl?: string;
  visitCount: number;
  lastVisitedAt: number;
}

export interface BrowserBookmarkEntry {
  workspaceId: string;
  url: string;
  title: string;
  createdAt: number;
}

export type OmniboxSuggestionKind = 'server' | 'bookmark' | 'history';

export interface OmniboxSuggestion {
  id: string;
  kind: OmniboxSuggestionKind;
  url: string;
  title: string;
  subtitle?: string;
  faviconUrl?: string;
  score: number;
}

export interface RankOmniboxOptions {
  workspaceId?: string | null;
  servers?: readonly DiscoveredBrowserServer[];
  limit?: number;
}

const DEFAULT_WORKSPACE_KEY = '__global__';

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch (err) {
    console.warn('[browserHistoryStore] localStorage unavailable:', err);
  }
  return null;
}

function readJsonArray<T>(key: string): T[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch (err) {
    console.warn(`[browserHistoryStore] Failed to parse ${key}:`, err);
    return [];
  }
}

function writeJsonArray<T>(key: string, items: readonly T[]): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(items));
  } catch (err) {
    console.warn(`[browserHistoryStore] Failed to write ${key}:`, err);
  }
}

function normalizeUrlKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'about:blank') return '';
  return trimmed;
}

function workspaceKey(workspaceId?: string | null): string {
  const trimmed = workspaceId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_WORKSPACE_KEY;
}

function sortHistoryEntries(entries: BrowserHistoryEntry[]): BrowserHistoryEntry[] {
  return [...entries].sort((a, b) => {
    if (b.lastVisitedAt !== a.lastVisitedAt) {
      return b.lastVisitedAt - a.lastVisitedAt;
    }
    return b.visitCount - a.visitCount;
  });
}

/** Records a browser page visit, deduplicating by URL and capping at 150 entries. */
export function recordBrowserVisit(
  url: string,
  title?: string,
  faviconUrl?: string,
): BrowserHistoryEntry[] {
  const cleanUrl = normalizeUrlKey(url);
  if (!cleanUrl) return listBrowserHistory();

  const existing = readJsonArray<BrowserHistoryEntry>(BROWSER_HISTORY_STORAGE_KEY);
  const now = Date.now();
  const idx = existing.findIndex((item) => item.url === cleanUrl);
  const cleanTitle = title?.trim() || cleanUrl;
  const cleanFavicon = faviconUrl?.trim() || undefined;

  let next: BrowserHistoryEntry[];
  if (idx >= 0) {
    const prev = existing[idx];
    const updated: BrowserHistoryEntry = {
      url: cleanUrl,
      title: cleanTitle !== cleanUrl ? cleanTitle : prev.title || cleanUrl,
      faviconUrl: cleanFavicon ?? prev.faviconUrl,
      visitCount: (prev.visitCount || 1) + 1,
      lastVisitedAt: now,
    };
    next = [...existing.slice(0, idx), updated, ...existing.slice(idx + 1)];
  } else {
    next = [
      {
        url: cleanUrl,
        title: cleanTitle,
        faviconUrl: cleanFavicon,
        visitCount: 1,
        lastVisitedAt: now,
      },
      ...existing,
    ];
  }

  const sorted = sortHistoryEntries(next).slice(0, MAX_BROWSER_HISTORY_ENTRIES);
  writeJsonArray(BROWSER_HISTORY_STORAGE_KEY, sorted);
  return sorted;
}

/** Lists persisted browser history sorted by recency and visit count. */
export function listBrowserHistory(): BrowserHistoryEntry[] {
  const items = readJsonArray<BrowserHistoryEntry>(BROWSER_HISTORY_STORAGE_KEY);
  return sortHistoryEntries(items);
}

/** Clears all persisted browser history entries. */
export function clearBrowserHistory(): void {
  writeJsonArray(BROWSER_HISTORY_STORAGE_KEY, []);
}

/** Lists bookmarks scoped to the given workspace. */
export function listBrowserBookmarks(workspaceId?: string | null): BrowserBookmarkEntry[] {
  const ws = workspaceKey(workspaceId);
  return readJsonArray<BrowserBookmarkEntry>(BROWSER_BOOKMARKS_STORAGE_KEY)
    .filter((entry) => entry.workspaceId === ws)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Returns true when the URL is bookmarked in the given workspace. */
export function isBrowserBookmarked(
  workspaceId: string | null | undefined,
  url: string,
): boolean {
  const cleanUrl = normalizeUrlKey(url);
  if (!cleanUrl) return false;
  const ws = workspaceKey(workspaceId);
  return readJsonArray<BrowserBookmarkEntry>(BROWSER_BOOKMARKS_STORAGE_KEY).some(
    (entry) => entry.workspaceId === ws && entry.url === cleanUrl,
  );
}

/** Toggles a bookmark for the workspace and returns whether it is now bookmarked. */
export function toggleBrowserBookmark(
  workspaceId: string | null | undefined,
  url: string,
  title?: string,
): boolean {
  const cleanUrl = normalizeUrlKey(url);
  if (!cleanUrl) return false;

  const ws = workspaceKey(workspaceId);
  const all = readJsonArray<BrowserBookmarkEntry>(BROWSER_BOOKMARKS_STORAGE_KEY);
  const idx = all.findIndex((entry) => entry.workspaceId === ws && entry.url === cleanUrl);

  if (idx >= 0) {
    const next = [...all.slice(0, idx), ...all.slice(idx + 1)];
    writeJsonArray(BROWSER_BOOKMARKS_STORAGE_KEY, next);
    return false;
  }

  const next: BrowserBookmarkEntry[] = [
    {
      workspaceId: ws,
      url: cleanUrl,
      title: title?.trim() || cleanUrl,
      createdAt: Date.now(),
    },
    ...all,
  ];
  writeJsonArray(BROWSER_BOOKMARKS_STORAGE_KEY, next);
  return true;
}

function matchScore(query: string, url: string, title: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const lowerUrl = url.toLowerCase();
  const lowerTitle = title.toLowerCase();

  if (lowerUrl === q || lowerTitle === q) return 100;
  if (lowerUrl.startsWith(q) || lowerTitle.startsWith(q)) return 80;

  const hostStripped = lowerUrl.replace(/^https?:\/\//u, '');
  if (hostStripped.startsWith(q)) return 75;
  if (lowerTitle.includes(q)) return 55;
  if (lowerUrl.includes(q)) return 45;
  return 0;
}

/** Ranks local dev servers, workspace bookmarks, and visited history for the omnibox. */
export function rankOmniboxSuggestions(
  query: string,
  options: RankOmniboxOptions = {},
): OmniboxSuggestion[] {
  const trimmed = query.trim();
  const limit = options.limit ?? 10;
  const seenUrls = new Set<string>();
  const candidates: OmniboxSuggestion[] = [];

  for (const srv of options.servers ?? []) {
    const cleanUrl = normalizeUrlKey(srv.url);
    if (!cleanUrl || seenUrls.has(cleanUrl)) continue;
    const title = srv.titleHint?.trim() || srv.frameworkHint?.trim() || `localhost:${srv.port}`;
    const base = matchScore(trimmed, cleanUrl, title);
    if (trimmed && base === 0) continue;
    seenUrls.add(cleanUrl);
    candidates.push({
      id: `server:${cleanUrl}`,
      kind: 'server',
      url: cleanUrl,
      title,
      subtitle: `:${srv.port}`,
      score: base + 30,
    });
  }

  for (const bm of listBrowserBookmarks(options.workspaceId)) {
    const cleanUrl = normalizeUrlKey(bm.url);
    if (!cleanUrl || seenUrls.has(cleanUrl)) continue;
    const base = matchScore(trimmed, cleanUrl, bm.title);
    if (trimmed && base === 0) continue;
    seenUrls.add(cleanUrl);
    candidates.push({
      id: `bookmark:${cleanUrl}`,
      kind: 'bookmark',
      url: cleanUrl,
      title: bm.title,
      subtitle: cleanUrl,
      score: base + 20,
    });
  }

  const history = listBrowserHistory();
  for (let i = 0; i < history.length; i += 1) {
    const entry = history[i];
    const cleanUrl = normalizeUrlKey(entry.url);
    if (!cleanUrl || seenUrls.has(cleanUrl)) continue;
    const base = matchScore(trimmed, cleanUrl, entry.title);
    if (trimmed && base === 0) continue;
    seenUrls.add(cleanUrl);
    const recencyBonus = Math.max(0, 12 - i * 0.25);
    const frequencyBonus = Math.min(8, (entry.visitCount - 1) * 1.5);
    candidates.push({
      id: `history:${cleanUrl}`,
      kind: 'history',
      url: cleanUrl,
      title: entry.title,
      subtitle: cleanUrl,
      faviconUrl: entry.faviconUrl,
      score: base + recencyBonus + frequencyBonus,
    });
  }

  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, limit));
}
