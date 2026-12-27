import { describe, expect, it } from 'vitest';
import type { ChatItem, SubagentRun } from '../../../../types';
import {
  buildComposerChangedFilesProps,
  changedFilesForThread,
} from './threadTurnHelpers';

function makeFileItem(
  id: string,
  filePath: string,
  addedLines: number,
  removedLines: number,
  createdAtUnixMs = 1000,
): ChatItem {
  return {
    id,
    kind: 'tool',
    toolKind: 'edit',
    title: `Edit ${filePath}`,
    detail: filePath,
    filePath,
    addedLines,
    removedLines,
    text: '',
    status: 'completed',
    streaming: false,
    exitCode: null,
    createdAtUnixMs,
    attachments: [],
  };
}

function makeUserItem(id: string, text: string, createdAtUnixMs = 1000): ChatItem {
  return {
    id,
    kind: 'user',
    title: null,
    detail: null,
    text,
    status: null,
    streaming: false,
    exitCode: null,
    createdAtUnixMs,
    attachments: [],
  };
}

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

  it('accumulates changed files across the entire conversation (all turns + subagents) rather than only the last user turn', () => {
    const items: ChatItem[] = [
      makeUserItem('u1', 'First turn', 100),
      makeFileItem('e1', 'src/a.ts', 10, 2, 110),
      makeFileItem('e2', 'src/shared.ts', 3, 1, 120),
      makeUserItem('u2', 'Second turn with follow-up question', 200),
      makeFileItem('e3', 'src/shared.ts', 4, 0, 210),
      makeUserItem('u3', 'Third turn with no direct edits', 300),
    ];
    const subagentRuns: SubagentRun[] = [
      {
        subagentId: 'sub-1',
        parentThreadId: 't-1',
        parentToolCallId: 'call-1',
        role: 'Hunter',
        status: 'completed',
        stepCount: 2,
        items: [],
        changedFilesSummary: {
          filesCount: 2,
          addedLines: 7,
          removedLines: 2,
          paths: ['src/sub.ts', 'src/a.ts'],
          files: [
            { path: 'src/sub.ts', additions: 6, deletions: 2 },
            { path: 'src/a.ts', additions: 1, deletions: 0 },
          ],
        },
        startedAtUnixMs: 115,
        updatedAtUnixMs: 150,
      },
    ];

    const fullResult = buildComposerChangedFilesProps(items, 'ws-1', 'kite', subagentRuns, null);
    expect(fullResult.changedFiles).toEqual([
      { path: 'src/a.ts', additions: 11, deletions: 2 },
      { path: 'src/shared.ts', additions: 7, deletions: 1 },
      { path: 'src/sub.ts', additions: 6, deletions: 2 },
    ]);

    // Collapsed/tail-sliced view (only items from index 3 onward + earlierChangedFilesSummary for items 0..3)
    // MUST match the expanded total identically — zero jump on expand!
    const collapsedResult = buildComposerChangedFilesProps(
      items.slice(3),
      'ws-1',
      'kite',
      subagentRuns,
      null,
      {
        hasEarlierItems: true,
        earlierChangedFilesSummary: [
          { path: 'src/a.ts', additions: 10, deletions: 2 },
          { path: 'src/shared.ts', additions: 3, deletions: 1 },
        ],
      },
    );
    expect(collapsedResult.changedFiles).toEqual(fullResult.changedFiles);

    // Live edit arriving while still collapsed immediately updates accumulated totals without double-counting
    const liveResult = buildComposerChangedFilesProps(
      [...items.slice(3), makeFileItem('e-live', 'src/live.ts', 8, 1, 350)],
      'ws-1',
      'kite',
      subagentRuns,
      null,
      {
        hasEarlierItems: true,
        earlierChangedFilesSummary: [
          { path: 'src/a.ts', additions: 10, deletions: 2 },
          { path: 'src/shared.ts', additions: 3, deletions: 1 },
        ],
      },
    );
    expect(liveResult.changedFiles).toEqual([
      { path: 'src/a.ts', additions: 11, deletions: 2 },
      { path: 'src/shared.ts', additions: 7, deletions: 1 },
      { path: 'src/live.ts', additions: 8, deletions: 1 },
      { path: 'src/sub.ts', additions: 6, deletions: 2 },
    ]);

    expect(changedFilesForThread(items, { subagentRuns, workspaceName: 'kite' })).toEqual(
      fullResult.changedFiles,
    );
  });

  it('uses authoritative changedFilesSummary on collapsed threads when earlierChangedFilesSummary is absent (legacy fallback)', () => {
    const tailOnlyItems: ChatItem[] = [
      makeUserItem('u5', 'Latest turn', 500),
      makeFileItem('e5', 'src/tail.ts', 2, 1, 510),
    ];
    const result = buildComposerChangedFilesProps(
      tailOnlyItems,
      'ws-1',
      'kite',
      null,
      {
        filesCount: 3,
        addedLines: 40,
        removedLines: 5,
        paths: ['src/earlier1.ts', 'src/earlier2.ts', 'src/tail.ts'],
        files: [
          { path: 'src/earlier1.ts', additions: 20, deletions: 2 },
          { path: 'src/earlier2.ts', additions: 18, deletions: 2 },
          { path: 'src/tail.ts', additions: 2, deletions: 1 },
        ],
      },
      { hasEarlierItems: true },
    );

    expect(result.changedFiles).toEqual([
      { path: 'src/earlier1.ts', additions: 20, deletions: 2 },
      { path: 'src/earlier2.ts', additions: 18, deletions: 2 },
      { path: 'src/tail.ts', additions: 2, deletions: 1 },
    ]);
  });
});
