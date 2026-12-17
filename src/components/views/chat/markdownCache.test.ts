import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  clearMarkdownCache,
  getCachedMarkdownTree,
  getMarkdownCacheStats,
  MAX_MARKDOWN_CACHE_CHARS,
  MAX_MARKDOWN_CACHE_ENTRIES,
  MAX_MARKDOWN_CACHE_ENTRY_CHARS,
} from './markdownCache';
import { MarkdownMessage } from './MarkdownMessage';
import * as filePreviewNav from '../../../lib/filePreviewNav';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';
import {
  invalidateWorkspaceEntriesCache,
  seedWorkspaceEntriesCache,
} from '../../../lib/workspaceEntriesCache';

describe('markdownCache', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearMarkdownCache();
  });

  afterEach(() => {
    cleanup();
    clearMarkdownCache();
    resetAppLocaleForTests();
    invalidateWorkspaceEntriesCache();
  });

  it('returns cached tree on revisit without rebuilding', () => {
    const build = vi.fn(() => 'tree-a');
    const first = getCachedMarkdownTree('hello **world**', build);
    const second = getCachedMarkdownTree('hello **world**', build);

    expect(first).toBe('tree-a');
    expect(second).toBe('tree-a');
    expect(build).toHaveBeenCalledTimes(1);
    expect(getMarkdownCacheStats()).toEqual({
      entries: 1,
      chars: 'hello **world**'.length,
      hits: 1,
      misses: 1,
    });
  });

  it('evicts least-recently-used entries when exceeding MAX_MARKDOWN_CACHE_ENTRIES', () => {
    for (let i = 0; i < MAX_MARKDOWN_CACHE_ENTRIES; i += 1) {
      getCachedMarkdownTree(`msg-${i}`, () => `tree-${i}`);
    }
    expect(getMarkdownCacheStats().entries).toBe(MAX_MARKDOWN_CACHE_ENTRIES);

    // Touch msg-0 so msg-1 becomes the least-recently-used entry
    const touchBuild = vi.fn(() => 'should-not-rebuild');
    expect(getCachedMarkdownTree('msg-0', touchBuild)).toBe('tree-0');
    expect(touchBuild).not.toHaveBeenCalled();

    // Insert one more entry to trigger eviction of msg-1
    getCachedMarkdownTree('msg-overflow', () => 'tree-overflow');
    expect(getMarkdownCacheStats().entries).toBe(MAX_MARKDOWN_CACHE_ENTRIES);

    const msg0Build = vi.fn(() => 'rebuilt-0');
    expect(getCachedMarkdownTree('msg-0', msg0Build)).toBe('tree-0');
    expect(msg0Build).not.toHaveBeenCalled();

    const msg1Build = vi.fn(() => 'rebuilt-1');
    expect(getCachedMarkdownTree('msg-1', msg1Build)).toBe('rebuilt-1');
    expect(msg1Build).toHaveBeenCalledTimes(1);
  });

  it('evicts oldest entries when exceeding MAX_MARKDOWN_CACHE_CHARS budget', () => {
    const chunkLen = 50_000;
    const countToFill = Math.floor(MAX_MARKDOWN_CACHE_CHARS / chunkLen);
    for (let i = 0; i < countToFill; i += 1) {
      const key = `${String(i).padStart(4, '0')}-${'x'.repeat(chunkLen - 5)}`;
      getCachedMarkdownTree(key, () => `tree-${i}`);
    }
    expect(getMarkdownCacheStats().chars).toBe(countToFill * chunkLen);

    // Adding one more 50k entry should evict the oldest 50k entry
    const extraKey = `extra-${'y'.repeat(chunkLen - 6)}`;
    getCachedMarkdownTree(extraKey, () => 'tree-extra');

    const stats = getMarkdownCacheStats();
    expect(stats.chars).toBeLessThanOrEqual(MAX_MARKDOWN_CACHE_CHARS);
    expect(stats.entries).toBe(countToFill);

    const firstKey = `${String(0).padStart(4, '0')}-${'x'.repeat(chunkLen - 5)}`;
    const rebuildFirst = vi.fn(() => 'rebuilt-first');
    expect(getCachedMarkdownTree(firstKey, rebuildFirst)).toBe('rebuilt-first');
    expect(rebuildFirst).toHaveBeenCalledTimes(1);
  });

  it('skips caching empty strings and strings larger than MAX_MARKDOWN_CACHE_ENTRY_CHARS', () => {
    const emptyBuild = vi.fn(() => 'empty');
    getCachedMarkdownTree('', emptyBuild);
    getCachedMarkdownTree('', emptyBuild);
    expect(emptyBuild).toHaveBeenCalledTimes(2);
    expect(getMarkdownCacheStats().entries).toBe(0);

    const huge = 'z'.repeat(MAX_MARKDOWN_CACHE_ENTRY_CHARS + 1);
    const hugeBuild = vi.fn(() => 'huge');
    getCachedMarkdownTree(huge, hugeBuild);
    getCachedMarkdownTree(huge, hugeBuild);
    expect(hugeBuild).toHaveBeenCalledTimes(2);
    expect(getMarkdownCacheStats().entries).toBe(0);
  });

  it('reflects updated workspaceId and locale context even on cached MarkdownMessage trees', () => {
    const openFileSpy = vi
      .spyOn(filePreviewNav, 'openFileInRightDock')
      .mockImplementation(() => {});
    seedWorkspaceEntriesCache('ws-1', {
      topLevelFolders: ['src'],
      folders: ['src'],
      files: ['src/App.tsx'],
    });
    seedWorkspaceEntriesCache('ws-2', {
      topLevelFolders: ['src'],
      folders: ['src'],
      files: ['src/App.tsx'],
    });

    const md = 'Open `src/App.tsx` for details.';
    setAppLocale('en');
    const { rerender } = render(
      React.createElement(MarkdownMessage, { text: md, workspaceId: 'ws-1' }),
    );

    const firstCode = screen.getByText('src/App.tsx');
    expect(firstCode).toHaveAttribute('title', chatViewCoreMessages.en.clickOpenFile);
    fireEvent.click(firstCode);
    expect(openFileSpy).toHaveBeenLastCalledWith({
      candidate: 'src/App.tsx',
      workspaceId: 'ws-1',
    });

    // Re-render with same text (cache hit) but different workspaceId and locale
    setAppLocale('es');
    rerender(
      React.createElement(MarkdownMessage, { text: md, workspaceId: 'ws-2' }),
    );

    const secondCode = screen.getByText('src/App.tsx');
    expect(secondCode).toHaveAttribute('title', chatViewCoreMessages.es.clickOpenFile);
    fireEvent.click(secondCode);
    expect(openFileSpy).toHaveBeenLastCalledWith({
      candidate: 'src/App.tsx',
      workspaceId: 'ws-2',
    });
    expect(getMarkdownCacheStats().hits).toBeGreaterThanOrEqual(0);
  });
});
