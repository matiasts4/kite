import { describe, expect, it } from 'vitest';
import type { CellSnapshot } from './terminalCanvasTypes';
import { collectFindHits, collectFindHitsDetailed } from './terminalGridText';

function makeCell(ch: string, width = 1): CellSnapshot {
  return {
    ch,
    width,
    fg: [255, 255, 255],
    bg: [0, 0, 0],
    hasBg: false,
    bold: false,
    italic: false,
    underline: false,
    inverse: false,
    dim: false,
  };
}

function makeMatrix(lines: string[]): CellSnapshot[][] {
  return lines.map((line) => Array.from(line, (ch) => makeCell(ch, 1)));
}

describe('collectFindHits', () => {
  it('matches substrings case-insensitively by default', () => {
    const matrix = makeMatrix(['Hello world hello HELLO']);
    const hits = collectFindHits(matrix, [false], 'hello');
    expect(hits).toEqual([
      { row: 0, startCol: 0, endCol: 5 },
      { row: 0, startCol: 12, endCol: 17 },
      { row: 0, startCol: 18, endCol: 23 },
    ]);
  });

  it('matches substrings case-sensitively when caseSensitive is true', () => {
    const matrix = makeMatrix(['Hello world hello HELLO']);
    const hits = collectFindHits(matrix, [false], 'Hello', { caseSensitive: true });
    expect(hits).toEqual([{ row: 0, startCol: 0, endCol: 5 }]);
  });

  it('matches regex patterns case-insensitively and case-sensitively', () => {
    const matrix = makeMatrix(['err-10 WARN-20 ERR-30']);
    expect(collectFindHits(matrix, [false], 'err-\\d+', { useRegex: true })).toEqual([
      { row: 0, startCol: 0, endCol: 6 },
      { row: 0, startCol: 15, endCol: 21 },
    ]);
    expect(
      collectFindHits(matrix, [false], 'ERR-\\d+', { useRegex: true, caseSensitive: true }),
    ).toEqual([{ row: 0, startCol: 15, endCol: 21 }]);
  });

  it('returns empty hits and error message for invalid regex without throwing', () => {
    const matrix = makeMatrix(['sample text']);
    const detailed = collectFindHitsDetailed(matrix, [false], '[unclosed', { useRegex: true });
    expect(detailed.hits).toEqual([]);
    expect(detailed.error).toBeTruthy();
    expect(collectFindHits(matrix, [false], '[unclosed', { useRegex: true })).toEqual([]);
  });

  it('guards against infinite loops on zero-length regex matches', () => {
    const matrix = makeMatrix(['abc']);
    const detailed = collectFindHitsDetailed(matrix, [false], 'z*', { useRegex: true });
    expect(detailed.error).toBeNull();
    expect(detailed.hits).toEqual([]);
    const mixed = collectFindHitsDetailed(matrix, [false], 'b*', { useRegex: true });
    expect(mixed.error).toBeNull();
    expect(mixed.hits).toEqual([{ row: 0, startCol: 1, endCol: 2 }]);
  });

  it('maps multi-row wrapped matches accurately for substring and regex queries', () => {
    const matrix = makeMatrix(['foo_ba', 'r_baz']);
    const wrapped = [true, false];

    expect(collectFindHits(matrix, wrapped, 'foo_bar')).toEqual([
      { row: 0, startCol: 0, endCol: 6 },
      { row: 1, startCol: 0, endCol: 1 },
    ]);

    expect(
      collectFindHits(matrix, wrapped, 'BAR_BAZ', { useRegex: true, caseSensitive: false }),
    ).toEqual([
      { row: 0, startCol: 4, endCol: 6 },
      { row: 1, startCol: 0, endCol: 5 },
    ]);

    expect(
      collectFindHits(matrix, wrapped, 'BAR_BAZ', { useRegex: true, caseSensitive: true }),
    ).toEqual([]);
  });

  it('preserves whitespace inside regex queries while ignoring whitespace-only input', () => {
    const matrix = makeMatrix(['a  b  c']);
    expect(collectFindHitsDetailed(matrix, [false], '   ', { useRegex: true })).toEqual({
      hits: [],
      error: null,
    });
    expect(collectFindHits(matrix, [false], 'a\\s+b', { useRegex: true })).toEqual([
      { row: 0, startCol: 0, endCol: 4 },
    ]);
  });

  it('respects wide cell widths when mapping match spans', () => {
    const matrix: CellSnapshot[][] = [
      [makeCell('A', 1), makeCell('界', 2), makeCell('', 0), makeCell('B', 1)],
    ];
    expect(collectFindHits(matrix, [false], 'A界B', { caseSensitive: true })).toEqual([
      { row: 0, startCol: 0, endCol: 4 },
    ]);
  });
});
