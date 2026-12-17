import { describe, expect, it } from 'vitest';
import { buildComposerChangedFilesProps } from './threadTurnHelpers';

describe('buildComposerChangedFilesProps', () => {
  it('normalizes canonical backend SubagentChangedFilesSummary objects with files[] without throwing', () => {
    const result = buildComposerChangedFilesProps(
      [],
      'ws-1',
      'kite',
      null,
      {
        filesCount: 2,
        addedLines: 14,
        removedLines: 3,
        paths: ['src/a.ts', 'src/b.ts'],
        files: [
          { path: 'src/a.ts', additions: 10, deletions: 1 },
          { path: 'src/b.ts', additions: 4, deletions: 2 },
        ],
      }
    );

    expect(result.changedFiles).toEqual([
      { path: 'src/a.ts', additions: 10, deletions: 1 },
      { path: 'src/b.ts', additions: 4, deletions: 2 },
    ]);
  });

  it('normalizes paths-only SubagentChangedFilesSummary objects when files[] is omitted', () => {
    const singlePath = buildComposerChangedFilesProps(
      [],
      'ws-1',
      'kite',
      null,
      {
        filesCount: 1,
        addedLines: 7,
        removedLines: 2,
        paths: ['src/only.ts'],
      }
    );
    expect(singlePath.changedFiles).toEqual([
      { path: 'src/only.ts', additions: 7, deletions: 2 },
    ]);

    const multiPath = buildComposerChangedFilesProps(
      [],
      'ws-1',
      'kite',
      null,
      {
        filesCount: 2,
        addedLines: 9,
        removedLines: 1,
        paths: ['src/one.ts', 'src/two.ts'],
      }
    );
    expect(multiPath.changedFiles).toEqual([
      { path: 'src/one.ts', additions: 0, deletions: 0 },
      { path: 'src/two.ts', additions: 0, deletions: 0 },
    ]);
  });

  it('handles legacy arrays, empty summary objects, null, and undefined safely', () => {
    expect(
      buildComposerChangedFilesProps([], 'ws-1', 'kite', null, [
        { path: 'src/legacy.ts', additions: 3, deletions: 1 },
      ]).changedFiles
    ).toEqual([{ path: 'src/legacy.ts', additions: 3, deletions: 1 }]);

    expect(
      buildComposerChangedFilesProps(
        [],
        'ws-1',
        'kite',
        null,
        { filesCount: 0, addedLines: 0, removedLines: 0, paths: [] }
      ).changedFiles
    ).toEqual([]);

    expect(buildComposerChangedFilesProps([], 'ws-1', 'kite', null, null).changedFiles).toEqual([]);
    expect(buildComposerChangedFilesProps([], 'ws-1', 'kite', null, undefined).changedFiles).toEqual([]);
  });
});
