import { describe, expect, it } from 'vitest';
import { isAbsoluteFilePath, parseFileTarget } from './fileTarget';

describe('parseFileTarget', () => {
  it('strips file:/// prefix and extracts #L line anchor on Windows paths', () => {
    expect(
      parseFileTarget(
        'file:///C:/Users/dev/projects/kite/src/components/views/chat/turnPolling.ts#L188',
      ),
    ).toEqual({
      raw: 'file:///C:/Users/dev/projects/kite/src/components/views/chat/turnPolling.ts#L188',
      path: 'C:/Users/dev/projects/kite/src/components/views/chat/turnPolling.ts',
      line: 188,
      column: null,
      basename: 'turnPolling.ts',
      isAbsolute: true,
    });
  });

  it('extracts line ranges and line/column anchors from hash fragments', () => {
    expect(parseFileTarget('src/app.ts#L10-L20')).toMatchObject({
      path: 'src/app.ts',
      line: 10,
      column: null,
      basename: 'app.ts',
      isAbsolute: false,
    });
    expect(parseFileTarget('src/app.ts#L10C4')).toMatchObject({
      path: 'src/app.ts',
      line: 10,
      column: 4,
      basename: 'app.ts',
    });
    expect(parseFileTarget('src/app.ts#42:9')).toMatchObject({
      path: 'src/app.ts',
      line: 42,
      column: 9,
    });
  });

  it('extracts trailing :line:col and (line,col) without corrupting Windows drive letters', () => {
    expect(parseFileTarget('src/foo.ts:42:7')).toMatchObject({
      path: 'src/foo.ts',
      line: 42,
      column: 7,
      basename: 'foo.ts',
    });
    expect(parseFileTarget('C:\\dir\\file.md:12')).toMatchObject({
      path: 'C:\\dir\\file.md',
      line: 12,
      column: null,
      basename: 'file.md',
      isAbsolute: true,
    });
    expect(parseFileTarget('C:\\dir\\file.md')).toMatchObject({
      path: 'C:\\dir\\file.md',
      line: null,
      column: null,
      isAbsolute: true,
    });
    expect(parseFileTarget('src/foo.ts(15, 3)')).toMatchObject({
      path: 'src/foo.ts',
      line: 15,
      column: 3,
    });
  });

  it('decodes percent-encoding, strips query/hash on media URIs, and preserves encoded # inside filenames', () => {
    expect(parseFileTarget('file:///C:/path%20with%20spaces/pic.png?v=1#top')).toMatchObject({
      path: 'C:/path with spaces/pic.png',
      line: null,
      column: null,
      basename: 'pic.png',
      isAbsolute: true,
    });
    expect(parseFileTarget('file:///C:/dir/notes%23v2.md#preview')).toMatchObject({
      path: 'C:/dir/notes#v2.md',
      line: null,
      column: null,
      basename: 'notes#v2.md',
      isAbsolute: true,
    });
    expect(parseFileTarget('file:///C:/dir/shot%20(1).png')).toMatchObject({
      path: 'C:/dir/shot (1).png',
      line: null,
      basename: 'shot (1).png',
    });
  });

  it('handles Unix file:/// paths, file://localhost/, wrapped quotes, and directory hashes safely', () => {
    expect(parseFileTarget('file:///tmp/a.png')).toMatchObject({
      path: '/tmp/a.png',
      basename: 'a.png',
      isAbsolute: true,
    });
    expect(parseFileTarget('file://localhost/tmp/b.svg?cache=0')).toMatchObject({
      path: '/tmp/b.svg',
      basename: 'b.svg',
      isAbsolute: true,
    });
    expect(parseFileTarget('`src/C#/Program.cs`')).toMatchObject({
      path: 'src/C#/Program.cs',
      basename: 'Program.cs',
      isAbsolute: false,
    });
    expect(isAbsoluteFilePath('C:/tmp/a.png')).toBe(true);
    expect(isAbsoluteFilePath('src/a.png')).toBe(false);
  });
});
