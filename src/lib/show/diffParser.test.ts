import { describe, expect, it } from 'vitest';
import { buildSplitRows, parseUnifiedDiff } from './diffParser';

const SAMPLE_PATCH = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -10,4 +10,5 @@ function boot() {
   const ready = true;
-  const mode = 'old';
+  const mode = 'new';
+  const trace = true;
   return ready;
 }
diff --git a/src/newFile.ts b/src/newFile.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/newFile.ts
@@ -0,0 +1,2 @@
+export const hello = 'world';
+export const version = 2;
diff --git a/assets/logo.png b/assets/logo.png
new file mode 100644
Binary files /dev/null and b/assets/logo.png differ
`;

describe('diffParser', () => {
  it('parses multi-file unified diffs including added files, binary files, line numbers, and counts', () => {
    const files = parseUnifiedDiff(SAMPLE_PATCH);
    expect(files).toHaveLength(3);

    const appFile = files[0];
    expect(appFile.displayPath).toBe('src/app.ts');
    expect(appFile.status).toBe('modified');
    expect(appFile.additions).toBe(2);
    expect(appFile.deletions).toBe(1);
    expect(appFile.hunks).toHaveLength(1);
    expect(appFile.hunks[0].lines).toEqual([
      { type: 'context', content: '  const ready = true;', oldLine: 10, newLine: 10 },
      { type: 'del', content: "  const mode = 'old';", oldLine: 11, newLine: null },
      { type: 'add', content: "  const mode = 'new';", oldLine: null, newLine: 11 },
      { type: 'add', content: '  const trace = true;', oldLine: null, newLine: 12 },
      { type: 'context', content: '  return ready;', oldLine: 12, newLine: 13 },
      { type: 'context', content: '}', oldLine: 13, newLine: 14 },
    ]);

    const newFile = files[1];
    expect(newFile.status).toBe('added');
    expect(newFile.additions).toBe(2);
    expect(newFile.deletions).toBe(0);

    const binaryFile = files[2];
    expect(binaryFile.binary).toBe(true);
    expect(binaryFile.displayPath).toBe('assets/logo.png');
  });

  it('builds aligned side-by-side split rows for hunks', () => {
    const [appFile] = parseUnifiedDiff(SAMPLE_PATCH);
    const rows = buildSplitRows(appFile.hunks[0]);
    expect(rows).toHaveLength(5);

    expect(rows[0].kind).toBe('context');
    expect(rows[0].left?.oldLine).toBe(10);
    expect(rows[0].right?.newLine).toBe(10);

    expect(rows[1].kind).toBe('change');
    expect(rows[1].left?.type).toBe('del');
    expect(rows[1].right?.type).toBe('add');

    expect(rows[2].kind).toBe('change');
    expect(rows[2].left).toBeNull();
    expect(rows[2].right?.content).toBe('  const trace = true;');
  });
});
