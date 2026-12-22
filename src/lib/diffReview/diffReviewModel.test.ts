import { describe, expect, it } from 'vitest';
import {
  appendCommentAttachment,
  createDiffReviewComment,
  createDragSelectionRange,
  createImageAttachment,
  formatLineRangeLabel,
  formatReviewBatchForAgent,
  fromLegacyDiffLineComment,
  isAllowedImageAttachment,
  isLineInRange,
  normalizeLineRange,
  parseUnifiedHunks,
  remapCommentRangeAcrossHunks,
  remapCommentsAcrossPatch,
  resolveLineAttribution,
  setCommentResolved,
  toLegacyDiffLineComment,
} from './diffReviewModel';

describe('diffReviewModel', () => {
  it('normalizes reversed multi-line drag selections and clamps line bounds', () => {
    const range = createDragSelectionRange(24, 18, 'new');
    expect(range).toEqual({ startLine: 18, endLine: 24, side: 'new' });
    expect(formatLineRangeLabel(range)).toBe('L18-L24');
    expect(isLineInRange(range, 20, 'new')).toBe(true);
    expect(isLineInRange(range, 20, 'old')).toBe(false);
    expect(isLineInRange(range, 17, 'new')).toBe(false);

    expect(normalizeLineRange(0, -5, 'old')).toEqual({ startLine: 1, endLine: 1, side: 'old' });
    expect(formatLineRangeLabel({ startLine: 9, endLine: 9 })).toBe('L9');
  });

  it('validates pasted/dropped image attachments and rejects unsafe schemes', () => {
    expect(isAllowedImageAttachment('image/png', 'data:image/png;base64,abc')).toBe(true);
    expect(isAllowedImageAttachment('image/webp', 'file:///tmp/shot.webp')).toBe(true);
    expect(isAllowedImageAttachment('image/png', 'javascript:alert(1)')).toBe(false);
    expect(isAllowedImageAttachment('text/html', 'data:text/html,<h1>x</h1>')).toBe(false);
    expect(isAllowedImageAttachment('image/png', 'data:text/plain;base64,abc')).toBe(false);

    const created = createImageAttachment({
      name: 'layout-bug.png',
      mimeType: 'image/png',
      src: 'data:image/png;base64,AAAA',
      sizeBytes: 2048.7,
      alt: 'Overlap screenshot',
    });
    expect(created).toMatchObject({
      name: 'layout-bug.png',
      mimeType: 'image/png',
      src: 'data:image/png;base64,AAAA',
      sizeBytes: 2048,
      alt: 'Overlap screenshot',
    });
    expect(created?.id).toBeTruthy();

    expect(
      createImageAttachment({
        name: 'bad.svg',
        mimeType: 'application/javascript',
        src: 'blob:123',
      })
    ).toBeNull();
  });

  it('creates comments with attachments, converts to/from legacy DiffLineComment, and toggles resolved state', () => {
    const comment = createDiffReviewComment(
      {
        filePath: 'src/app/panel.tsx',
        startLine: 15,
        endLine: 12,
        side: 'new',
        linePreview: 'return <div>{count}</div>;',
        body: 'Extract this row into a memoized component.',
        attachments: [
          {
            name: 'before.png',
            mimeType: 'image/png',
            src: 'data:image/png;base64,BBBB',
          },
          {
            name: 'rejected.html',
            mimeType: 'text/html',
            src: 'data:text/html,bad',
          },
        ],
        authorKind: 'human',
        authorLabel: 'Reviewer',
      },
      1_000
    );

    expect(comment).not.toBeNull();
    expect(comment!.startLine).toBe(12);
    expect(comment!.endLine).toBe(15);
    expect(comment!.attachments).toHaveLength(1);
    expect(comment!.resolved).toBe(false);

    const updated = appendCommentAttachment(
      comment!,
      { name: 'after.webp', mimeType: 'image/webp', src: 'blob:after' },
      1_100
    );
    expect(updated?.attachments).toHaveLength(2);
    expect(updated?.updatedAtMs).toBe(1_100);

    const resolved = setCommentResolved(updated!, true, { resolvedBy: 'alice', nowMs: 2_000 });
    expect(resolved.resolved).toBe(true);
    expect(resolved.resolvedBy).toBe('alice');
    expect(resolved.resolvedAtMs).toBe(2_000);

    const reopened = setCommentResolved(resolved, false, { nowMs: 2_500 });
    expect(reopened.resolved).toBe(false);
    expect(reopened.resolvedAtMs).toBeUndefined();
    expect(reopened.resolvedBy).toBeUndefined();

    const legacy = toLegacyDiffLineComment(reopened);
    expect(legacy.lineNumber).toBe(12);
    const roundTripped = fromLegacyDiffLineComment(legacy, 'ai');
    expect(roundTripped.startLine).toBe(12);
    expect(roundTripped.endLine).toBe(12);
    expect(roundTripped.authorKind).toBe('ai');
  });

  it('remaps comment line ranges across unified diff hunks and flags overlapping edits outdated', () => {
    const patch = [
      'diff --git a/src/foo.ts b/src/foo.ts',
      '--- a/src/foo.ts',
      '+++ b/src/foo.ts',
      '@@ -5,0 +6,3 @@',
      '+const a = 1;',
      '+const b = 2;',
      '+const c = 3;',
      '@@ -20,2 +23,1 @@',
      '-const old1 = true;',
      '-const old2 = false;',
      '+const merged = true;',
    ].join('\n');

    const hunks = parseUnifiedHunks(patch);
    expect(hunks).toHaveLength(2);

    // Below pure insertion (+3), above overlap edit => shifts by +3
    expect(remapCommentRangeAcrossHunks({ startLine: 10, endLine: 12, side: 'new' }, hunks)).toEqual({
      startLine: 13,
      endLine: 15,
      outdated: false,
    });

    // Overlapping second hunk => shifts by +3 and marked outdated
    expect(remapCommentRangeAcrossHunks({ startLine: 19, endLine: 21, side: 'new' }, hunks)).toEqual({
      startLine: 22,
      endLine: 24,
      outdated: true,
    });

    // Old-side comments stay anchored
    expect(remapCommentRangeAcrossHunks({ startLine: 20, endLine: 20, side: 'old' }, hunks)).toEqual({
      startLine: 20,
      endLine: 20,
      outdated: false,
    });

    const comment = createDiffReviewComment({
      filePath: 'src/foo.ts',
      startLine: 10,
      endLine: 12,
      side: 'new',
      body: 'Rename this helper.',
    })!;
    const remapped = remapCommentsAcrossPatch([comment], 'src/foo.ts', patch);
    expect(remapped[0].startLine).toBe(13);
    expect(remapped[0].endLine).toBe(15);
    expect(remapped[0].outdated).toBe(false);
  });

  it('resolves AI-vs-human line attribution and generates structured batch markdown for the agent', () => {
    const attributions = [
      {
        startLine: 10,
        endLine: 20,
        side: 'new' as const,
        authorKind: 'ai' as const,
        label: 'Builder',
        agentId: 'agent-1',
      },
    ];
    expect(resolveLineAttribution(attributions, { startLine: 15, endLine: 16, side: 'new' })?.label).toBe('Builder');
    expect(resolveLineAttribution(attributions, { startLine: 15, endLine: 16, side: 'old' })).toBeNull();

    const c1 = createDiffReviewComment(
      {
        filePath: 'src/b.ts',
        startLine: 14,
        endLine: 16,
        side: 'new',
        linePreview: 'fetchData(`url`)',
        body: 'Handle aborted requests cleanly.',
        attachments: [
          {
            name: 'trace.png',
            mimeType: 'image/png',
            src: 'data:image/png;base64,CCCC',
            sizeBytes: 512,
          },
        ],
      },
      10
    )!;
    const c2 = createDiffReviewComment(
      {
        filePath: 'src/b.ts',
        startLine: 3,
        side: 'old',
        body: 'Confirm this fallback is no longer needed.',
      },
      20
    )!;
    const resolved = setCommentResolved(
      createDiffReviewComment({
        filePath: 'src/a.ts',
        startLine: 1,
        side: 'new',
        body: 'Already fixed.',
      })!,
      true
    );

    const md = formatReviewBatchForAgent([c1, c2, resolved], { attributions });
    expect(md).toContain('## Code Review Batch (2 comments across 1 file)');
    expect(md).not.toContain('Already fixed.');
    expect(md.indexOf('**L3**')).toBeLessThan(md.indexOf('**L14-L16**'));
    expect(md).toContain('[removed | human:Human]');
    expect(md).toContain('[new | ai:Builder (agent-1)]');
    expect(md).toContain('> `` fetchData(`url`) ``');
    expect(md).toContain('![trace.png](data:image/png;base64,CCCC) (512 bytes)');

    const withResolved = formatReviewBatchForAgent([resolved], { includeResolved: true });
    expect(withResolved).toContain('[new | human:Human | resolved]');
    expect(formatReviewBatchForAgent([resolved])).toBe('');
  });
});
