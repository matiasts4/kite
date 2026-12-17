import type React from 'react';

export const MAX_MARKDOWN_CACHE_ENTRIES = 400;
export const MAX_MARKDOWN_CACHE_CHARS = 2_000_000;
export const MAX_MARKDOWN_CACHE_ENTRY_CHARS = 64_000;

interface CacheEntry {
  tree: React.ReactNode;
  chars: number;
}

export interface MarkdownCacheStats {
  entries: number;
  chars: number;
  hits: number;
  misses: number;
}

const cache = new Map<string, CacheEntry>();
let totalChars = 0;
let hits = 0;
let misses = 0;

function evictOverflow(): void {
  while (
    cache.size > MAX_MARKDOWN_CACHE_ENTRIES ||
    totalChars > MAX_MARKDOWN_CACHE_CHARS
  ) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (oldest) {
      totalChars -= oldest.chars;
    }
  }
}

/**
 * Returns a cached parsed ReactMarkdown element tree for `text`, or builds
 * and caches it under bounded entry-count and character-budget LRU limits.
 */
export function getCachedMarkdownTree(
  text: string,
  build: () => React.ReactNode,
): React.ReactNode {
  const existing = cache.get(text);
  if (existing !== undefined) {
    cache.delete(text);
    cache.set(text, existing);
    hits += 1;
    return existing.tree;
  }

  misses += 1;
  const tree = build();
  if (text.length === 0 || text.length > MAX_MARKDOWN_CACHE_ENTRY_CHARS) {
    return tree;
  }

  cache.set(text, { tree, chars: text.length });
  totalChars += text.length;
  evictOverflow();
  return tree;
}

/**
 * Clears all cached markdown trees and resets hit/miss counters.
 */
export function clearMarkdownCache(): void {
  cache.clear();
  totalChars = 0;
  hits = 0;
  misses = 0;
}

/**
 * Returns current markdown LRU cache occupancy and hit/miss statistics.
 */
export function getMarkdownCacheStats(): MarkdownCacheStats {
  return {
    entries: cache.size,
    chars: totalChars,
    hits,
    misses,
  };
}
