// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  addDiffComment,
  clearDiffComments,
  dispatchDiffCommentsToPrompt,
  formatBatchedDiffCommentsPrompt,
  getDiffComments,
  getDiffCommentsCount,
  getDiffCommentsCountByFile,
  getDiffCommentsForFile,
  parseRawPatchToDiffData,
  removeDiffComment,
  resetDiffCommentsStoreForTests,
  subscribeDiffComments,
  updateDiffComment,
  type DiffPromptDispatchDetail,
} from './DiffInlineComments';

describe('DiffInlineComments model and store', () => {
  beforeEach(() => {
    resetDiffCommentsStoreForTests();
  });

  it('adds, edits, removes, and clears comments scoped by workspaceId', () => {
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const unsubA = subscribeDiffComments('ws-a', listenerA);
    const unsubB = subscribeDiffComments('ws-b', listenerB);

    const c1 = addDiffComment('ws-a', {
      filePath: 'src/app.ts',
      lineNumber: 42,
      side: 'new',
      linePreview: 'const total = items.reduce((a, b) => a + b, 0);',
      body: 'Guard against empty array NaN edge case.',
    });
    expect(c1).not.toBeNull();
    expect(getDiffCommentsCount('ws-a')).toBe(1);
    expect(getDiffCommentsCount('ws-b')).toBe(0);
    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerB).not.toHaveBeenCalled();

    const c2 = addDiffComment('ws-b', {
      filePath: 'README.md',
      lineNumber: 3,
      side: 'old',
      linePreview: '# Old Title',
      body: 'Keep heading aligned with release notes.',
    });
    expect(c2).not.toBeNull();
    expect(getDiffCommentsCount('ws-a')).toBe(1);
    expect(getDiffCommentsCount('ws-b')).toBe(1);

    const updated = updateDiffComment('ws-a', c1!.id, 'Use explicit initial value and unit test it.');
    expect(updated?.body).toBe('Use explicit initial value and unit test it.');
    expect(getDiffComments('ws-a')[0].body).toBe('Use explicit initial value and unit test it.');

    expect(removeDiffComment('ws-a', c1!.id)).toBe(true);
    expect(getDiffCommentsCount('ws-a')).toBe(0);
    expect(getDiffCommentsCount('ws-b')).toBe(1);

    clearDiffComments('ws-b');
    expect(getDiffCommentsCount('ws-b')).toBe(0);

    unsubA();
    unsubB();
  });

  it('rejects empty bodies and tracks per-file counts accurately', () => {
    expect(
      addDiffComment('ws-1', {
        filePath: 'src/index.ts',
        lineNumber: 10,
        side: 'new',
        linePreview: 'export const x = 1;',
        body: '   ',
      })
    ).toBeNull();

    addDiffComment('ws-1', {
      filePath: 'src/a.ts',
      lineNumber: 20,
      side: 'new',
      linePreview: 'return a;',
      body: 'Second line comment',
    });
    addDiffComment('ws-1', {
      filePath: 'src/a.ts',
      lineNumber: 5,
      side: 'old',
      linePreview: 'return b;',
      body: 'First line comment',
    });
    addDiffComment('ws-1', {
      filePath: 'src/b.ts',
      lineNumber: 8,
      side: 'new',
      linePreview: 'const y = 2;',
      body: 'Other file comment',
    });

    const counts = getDiffCommentsCountByFile('ws-1');
    expect(counts.get('src/a.ts')).toBe(2);
    expect(counts.get('src/b.ts')).toBe(1);

    const fileAComments = getDiffCommentsForFile('ws-1', 'src/a.ts');
    expect(fileAComments.map((c) => c.lineNumber)).toEqual([5, 20]);
  });

  it('formats a crisp Markdown review batch grouped by file and line number', () => {
    expect(formatBatchedDiffCommentsPrompt([])).toBe('');

    addDiffComment('ws-1', {
      filePath: 'src/auth.ts',
      lineNumber: 18,
      side: 'new',
      linePreview: 'if (!token) return null;',
      body: 'Throw a typed AuthError instead of returning null.',
    });
    addDiffComment('ws-1', {
      filePath: 'src/ui/Button.tsx',
      lineNumber: 7,
      side: 'old',
      linePreview: 'className="btn-old"',
      body: 'Confirm no legacy CSS selectors depend on this class.',
    });
    addDiffComment('ws-1', {
      filePath: 'src/auth.ts',
      lineNumber: 4,
      side: 'new',
      linePreview: 'const secret = `raw`;',
      body: 'Avoid template literal for static key.',
    });

    const prompt = formatBatchedDiffCommentsPrompt(getDiffComments('ws-1'));
    expect(prompt).toContain('## Diff Review Comments (3 comments across 2 files)');
    expect(prompt).toContain('### `src/auth.ts`');
    expect(prompt).toContain('### `src/ui/Button.tsx`');
    // Line 4 should appear before line 18 within src/auth.ts
    expect(prompt.indexOf('**L4**')).toBeLessThan(prompt.indexOf('**L18**'));
    expect(prompt).toContain('> `` const secret = `raw`; ``');
    expect(prompt).toContain('Throw a typed AuthError instead of returning null.');
    expect(prompt).toContain('**L7** (removed):');
  });

  it('dispatches kite:insert-prompt with submit=false and submit=true', () => {
    const received: DiffPromptDispatchDetail[] = [];
    const listener = (ev: Event) => {
      received.push((ev as CustomEvent<DiffPromptDispatchDetail>).detail);
    };
    window.addEventListener('kite:insert-prompt', listener);

    try {
      expect(dispatchDiffCommentsToPrompt([])).toBe(false);

      addDiffComment('ws-1', {
        filePath: 'index.html',
        lineNumber: 2,
        side: 'new',
        linePreview: '<title>New Clean Diff</title>',
        body: 'Update page title to Code Studio.',
      });

      const comments = getDiffComments('ws-1');
      expect(dispatchDiffCommentsToPrompt(comments, { submit: false })).toBe(true);
      expect(dispatchDiffCommentsToPrompt(comments, { submit: true })).toBe(true);

      expect(received).toHaveLength(2);
      expect(received[0].source).toBe('diff-inline-comments');
      expect(received[0].submit).toBe(false);
      expect(received[0].text).toContain('index.html');
      expect(received[0].text).toContain('**L2** (new):');
      expect(received[1].submit).toBe(true);
    } finally {
      window.removeEventListener('kite:insert-prompt', listener);
    }
  });

  it('parses a raw unified patch into DiffData with line numbers', () => {
    const patch = [
      'diff --git a/src/foo.ts b/src/foo.ts',
      '--- a/src/foo.ts',
      '+++ b/src/foo.ts',
      '@@ -10,2 +10,2 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
    ].join('\n');

    const parsed = parseRawPatchToDiffData(patch);
    expect(parsed.lines.some((l) => l.kind === 'removed' && l.oldNumber === 11 && l.text === 'const b = 2;')).toBe(
      true
    );
    expect(parsed.lines.some((l) => l.kind === 'added' && l.newNumber === 11 && l.text === 'const b = 3;')).toBe(
      true
    );
  });
});
