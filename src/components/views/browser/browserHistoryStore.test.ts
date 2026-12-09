import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BROWSER_BOOKMARKS_STORAGE_KEY,
  BROWSER_HISTORY_STORAGE_KEY,
  MAX_BROWSER_HISTORY_ENTRIES,
  clearBrowserHistory,
  isBrowserBookmarked,
  listBrowserBookmarks,
  listBrowserHistory,
  rankOmniboxSuggestions,
  recordBrowserVisit,
  toggleBrowserBookmark,
} from './browserHistoryStore';

describe('browserHistoryStore', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('records visits, deduplicates by URL, and increments visitCount', () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(2000);

    recordBrowserVisit('https://example.com', 'Example');
    const updated = recordBrowserVisit(
      'https://example.com',
      'Example Updated',
      'https://example.com/favicon.ico',
    );

    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({
      url: 'https://example.com',
      title: 'Example Updated',
      faviconUrl: 'https://example.com/favicon.ico',
      visitCount: 2,
      lastVisitedAt: 2000,
    });
  });

  it('ignores empty and about:blank URLs', () => {
    recordBrowserVisit('');
    recordBrowserVisit('   ');
    recordBrowserVisit('about:blank');

    expect(listBrowserHistory()).toEqual([]);
  });

  it('caps history at MAX_BROWSER_HISTORY_ENTRIES keeping most recent', () => {
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 10;
      return now;
    });

    for (let i = 0; i < MAX_BROWSER_HISTORY_ENTRIES + 15; i += 1) {
      recordBrowserVisit(`https://example.com/page-${i}`, `Page ${i}`);
    }

    const history = listBrowserHistory();
    expect(history).toHaveLength(MAX_BROWSER_HISTORY_ENTRIES);
    expect(history[0].url).toBe(`https://example.com/page-${MAX_BROWSER_HISTORY_ENTRIES + 14}`);
  });

  it('clears history cleanly', () => {
    recordBrowserVisit('https://kite.dev', 'Kite');
    expect(listBrowserHistory()).toHaveLength(1);
    clearBrowserHistory();
    expect(listBrowserHistory()).toEqual([]);
  });

  it('toggles bookmarks scoped per workspace', () => {
    expect(isBrowserBookmarked('ws-1', 'http://localhost:3000')).toBe(false);

    const added = toggleBrowserBookmark('ws-1', 'http://localhost:3000', 'Local App');
    expect(added).toBe(true);
    expect(isBrowserBookmarked('ws-1', 'http://localhost:3000')).toBe(true);
    expect(isBrowserBookmarked('ws-2', 'http://localhost:3000')).toBe(false);
    expect(listBrowserBookmarks('ws-1')).toHaveLength(1);
    expect(listBrowserBookmarks('ws-2')).toHaveLength(0);

    const removed = toggleBrowserBookmark('ws-1', 'http://localhost:3000');
    expect(removed).toBe(false);
    expect(isBrowserBookmarked('ws-1', 'http://localhost:3000')).toBe(false);
  });

  it('ranks servers, bookmarks, and history without duplicates', () => {
    recordBrowserVisit('http://localhost:3000', 'App History');
    recordBrowserVisit('https://docs.kite.dev/guide', 'Kite Docs');
    toggleBrowserBookmark('ws-1', 'https://docs.kite.dev/guide', 'Bookmarked Docs');

    const suggestions = rankOmniboxSuggestions('docs', {
      workspaceId: 'ws-1',
      servers: [
        {
          url: 'http://localhost:3000',
          port: 3000,
          source: 'vite',
          frameworkHint: 'Vite',
          titleHint: 'Kite App',
        },
      ],
    });

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      kind: 'bookmark',
      url: 'https://docs.kite.dev/guide',
      title: 'Bookmarked Docs',
    });

    const allSuggestions = rankOmniboxSuggestions('', {
      workspaceId: 'ws-1',
      servers: [
        {
          url: 'http://localhost:3000',
          port: 3000,
          source: 'vite',
          frameworkHint: 'Vite',
          titleHint: 'Kite App',
        },
      ],
    });

    expect(allSuggestions.map((s) => s.kind)).toEqual(['server', 'bookmark']);
  });

  it('recovers gracefully from corrupted localStorage JSON', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    window.localStorage.setItem(BROWSER_HISTORY_STORAGE_KEY, '{bad-json');
    window.localStorage.setItem(BROWSER_BOOKMARKS_STORAGE_KEY, 'not-an-array');

    expect(listBrowserHistory()).toEqual([]);
    expect(listBrowserBookmarks('ws-1')).toEqual([]);
    expect(warnSpy).toHaveBeenCalled();
  });
});
