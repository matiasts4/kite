import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  detectHighlightLanguage,
  getHighlighterCacheStats,
  getSupportedExtensionCount,
  highlightCode,
  highlightCodeSync,
  resetHighlighterCache,
  resolveHighlightThemeName,
  setHighlighterAdapterForTests,
  type HighlighterEngineAdapter,
} from './ShikiCodeHighlighter';

afterEach(() => {
  setHighlighterAdapterForTests(null);
  resetHighlighterCache();
});

describe('ShikiCodeHighlighter', () => {
  it('detects 30+ languages from extensions, special filenames, and explicit fence tags', () => {
    expect(getSupportedExtensionCount()).toBeGreaterThanOrEqual(30);

    expect(detectHighlightLanguage('src/index.ts')).toBe('typescript');
    expect(detectHighlightLanguage('src/App.tsx')).toBe('tsx');
    expect(detectHighlightLanguage('scripts/run.mjs')).toBe('javascript');
    expect(detectHighlightLanguage('src-tauri/src/main.rs')).toBe('rust');
    expect(detectHighlightLanguage('app/worker.py')).toBe('python');
    expect(detectHighlightLanguage('data/config.jsonc')).toBe('jsonc');
    expect(detectHighlightLanguage('.github/workflows/ci.yml')).toBe('yaml');
    expect(detectHighlightLanguage('Cargo.toml')).toBe('toml');
    expect(detectHighlightLanguage('styles/theme.css')).toBe('css');
    expect(detectHighlightLanguage('public/index.html')).toBe('html');
    expect(detectHighlightLanguage('db/schema.sql')).toBe('sql');
    expect(detectHighlightLanguage('scripts/setup.sh')).toBe('bash');
    expect(detectHighlightLanguage('docs/README.md')).toBe('markdown');
    expect(detectHighlightLanguage('cmd/server/main.go')).toBe('go');
    expect(detectHighlightLanguage('native/engine.cpp')).toBe('cpp');
    expect(detectHighlightLanguage('Dockerfile')).toBe('dockerfile');
    expect(detectHighlightLanguage('Makefile')).toBe('make');
    expect(detectHighlightLanguage('.env.local')).toBe('dotenv');
    expect(detectHighlightLanguage(null, 'language-c++')).toBe('cpp');
    expect(detectHighlightLanguage(null, 'rs')).toBe('rust');
    expect(detectHighlightLanguage(null, 'unknown-language-xyz')).toBe('plaintext');
  });

  it('syncs theme names with dark/light appearance and respects supported overrides', () => {
    expect(resolveHighlightThemeName('dark')).toBe('pierre-dark');
    expect(resolveHighlightThemeName('light')).toBe('pierre-light');
    expect(resolveHighlightThemeName('dark', 'tokyo-night')).toBe('tokyo-night');
    expect(resolveHighlightThemeName('light', 'github-light')).toBe('github-light');
  });

  it('caches highlighted results in LRU order and separates dark vs light entries', async () => {
    const tokenize = vi.fn((code: string, opts: { themeName: string }) => [
      [{ content: code, color: opts.themeName === 'pierre-light' ? 'blue' : 'cyan' }],
    ]);
    const adapter: HighlighterEngineAdapter = {
      isReady: () => true,
      ensureReady: async () => true,
      tokenize,
    };
    setHighlighterAdapterForTests(adapter);

    const first = await highlightCode('const x = 1;', { filePath: 'a.ts', appearance: 'dark' });
    expect(first.engine).toBe('highlights');
    expect(first.cached).toBe(false);
    expect(first.lines[0][0].color).toBe('cyan');

    const second = highlightCodeSync('const x = 1;', { filePath: 'a.ts', appearance: 'dark' });
    expect(second.cached).toBe(true);
    expect(tokenize).toHaveBeenCalledTimes(1);

    const light = await highlightCode('const x = 1;', { filePath: 'a.ts', appearance: 'light' });
    expect(light.cached).toBe(false);
    expect(light.lines[0][0].color).toBe('blue');
    expect(tokenize).toHaveBeenCalledTimes(2);

    const stats = getHighlighterCacheStats();
    expect(stats.size).toBe(2);
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(2);
  });

  it('evicts least-recently-used entries when cache exceeds capacity', async () => {
    const adapter: HighlighterEngineAdapter = {
      isReady: () => true,
      ensureReady: async () => true,
      tokenize: (code) => [[{ content: code, color: 'green' }]],
    };
    setHighlighterAdapterForTests(adapter);

    for (let i = 0; i < 165; i++) {
      await highlightCode(`const v${i} = ${i};`, { lang: 'ts', appearance: 'dark' });
    }
    const stats = getHighlighterCacheStats();
    expect(stats.size).toBe(160);
    expect(stats.evictions).toBe(5);
  });

  it('falls back gracefully to plain text when engine is unavailable, throws, or input exceeds limit', async () => {
    const failingAdapter: HighlighterEngineAdapter = {
      isReady: () => false,
      ensureReady: async () => false,
      tokenize: () => {
        throw new Error('boom');
      },
    };
    setHighlighterAdapterForTests(failingAdapter);

    const fallback = await highlightCode('fn main() {}', { filePath: 'main.rs' });
    expect(fallback.engine).toBe('fallback');
    expect(fallback.lang).toBe('rust');
    expect(fallback.lines).toEqual([[{ content: 'fn main() {}' }]]);

    const huge = await highlightCode('x'.repeat(200), {
      filePath: 'big.ts',
      maxCodeChars: 50,
    });
    expect(huge.engine).toBe('fallback');
    expect(huge.lines[0][0].content).toHaveLength(200);
  });
});
