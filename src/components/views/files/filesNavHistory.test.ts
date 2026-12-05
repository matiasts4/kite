import { describe, it, expect } from 'vitest';
import {
  EMPTY_FILES_NAV_HISTORY,
  MAX_FILES_NAV_HISTORY,
  canGoBack,
  canGoForward,
  peekBackTarget,
  peekForwardTarget,
  pruneDeletedFromNavHistory,
  pushNavHistory,
  rebindRenamedInNavHistory,
  stepNavHistory,
  type FilesNavHistoryEntry,
} from './filesNavHistory';

function fileEntry(name: string, rel = name): FilesNavHistoryEntry {
  return {
    kind: 'file',
    workspaceId: 'ws-1',
    entryId: `id-${rel}`,
    relativePath: rel,
    displayName: name,
  };
}

describe('filesNavHistory', () => {
  it('pushes entries, deduplicates consecutive duplicates, and navigates back and forward', () => {
    let state = EMPTY_FILES_NAV_HISTORY;
    expect(canGoBack(state)).toBe(false);
    expect(canGoForward(state)).toBe(false);

    state = pushNavHistory(state, fileEntry('guide.md', 'docs/guide.md'));
    state = pushNavHistory(state, fileEntry('guide.md', 'docs/guide.md'));
    expect(state.entries).toHaveLength(1);
    expect(canGoBack(state)).toBe(false);

    state = pushNavHistory(state, fileEntry('hero.png', 'assets/hero.png'));
    expect(state.entries).toHaveLength(2);
    expect(canGoBack(state)).toBe(true);
    expect(canGoForward(state)).toBe(false);
    expect(peekBackTarget(state)?.displayName).toBe('guide.md');

    const back = stepNavHistory(state, -1);
    expect(back.target?.relativePath).toBe('docs/guide.md');
    state = back.state;
    expect(canGoBack(state)).toBe(false);
    expect(canGoForward(state)).toBe(true);
    expect(peekForwardTarget(state)?.displayName).toBe('hero.png');

    // Opening a fresh file trims the forward branch
    state = pushNavHistory(state, fileEntry('other.png', 'assets/other.png'));
    expect(state.entries.map((e) => e.displayName)).toEqual(['guide.md', 'other.png']);
    expect(canGoForward(state)).toBe(false);

    // Stepping back then forward restores other.png
    const b2 = stepNavHistory(state, -1);
    const f2 = stepNavHistory(b2.state, 1);
    expect(f2.target?.displayName).toBe('other.png');
  });

  it('caps history length at MAX_FILES_NAV_HISTORY', () => {
    let state = EMPTY_FILES_NAV_HISTORY;
    for (let i = 0; i < MAX_FILES_NAV_HISTORY + 10; i += 1) {
      state = pushNavHistory(state, fileEntry(`file-${i}.ts`, `src/file-${i}.ts`));
    }
    expect(state.entries).toHaveLength(MAX_FILES_NAV_HISTORY);
    expect(state.index).toBe(MAX_FILES_NAV_HISTORY - 1);
    expect(state.entries[0].displayName).toBe('file-10.ts');
  });

  it('prunes deleted files and folder descendants cleanly without adjacent duplicates', () => {
    let state = EMPTY_FILES_NAV_HISTORY;
    state = pushNavHistory(state, fileEntry('guide.md', 'docs/guide.md'));
    state = pushNavHistory(state, fileEntry('hero.png', 'assets/hero.png'));
    state = pushNavHistory(state, fileEntry('guide.md', 'docs/guide.md'));

    state = pruneDeletedFromNavHistory(state, 'id-assets/hero.png', 'assets/hero.png');
    expect(state.entries.map((e) => e.displayName)).toEqual(['guide.md']);
    expect(state.index).toBe(0);
  });

  it('rebinds renamed files and descendant paths inside renamed folders', () => {
    let state = EMPTY_FILES_NAV_HISTORY;
    state = pushNavHistory(state, fileEntry('guide.md', 'docs/guide.md'));
    state = pushNavHistory(state, fileEntry('hero.png', 'assets/hero.png'));

    state = rebindRenamedInNavHistory(
      state,
      'assets/hero.png',
      'assets/banner.png',
      'id-new-banner',
      'banner.png'
    );
    expect(state.entries[1]).toMatchObject({
      entryId: 'id-new-banner',
      relativePath: 'assets/banner.png',
      displayName: 'banner.png',
    });

    state = rebindRenamedInNavHistory(state, 'docs', 'guides', 'id-guides', 'guides');
    expect(state.entries[0].relativePath).toBe('guides/guide.md');
  });
});
