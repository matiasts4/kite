/// <reference types="vitest" />
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function resolveFsAllowRoots(): string[] {
  const cwd = process.cwd();
  const roots = new Set<string>([
    searchForWorkspaceRoot(cwd),
    cwd,
    path.resolve(cwd, '../canto-ui'),
  ]);
  try {
    const nmReal = fs.realpathSync(path.join(cwd, 'node_modules'));
    roots.add(nmReal);
    roots.add(path.dirname(nmReal));
  } catch {
    // node_modules may not exist yet during config inspection
  }
  let dir = path.dirname(cwd);
  while (true) {
    const nm = path.join(dir, 'node_modules');
    if (fs.existsSync(nm)) {
      roots.add(nm);
      roots.add(dir);
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return [...roots];
}

const BROWSER_LANE_API = process.env.KITE_BROWSER_API_URL || 'http://127.0.0.1:1421';

function resolveVitestMaxWorkers(): number {
  const raw = process.env.VITEST_MAX_WORKERS;
  if (!raw) return 2;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return 2;
  return Math.max(1, Math.min(4, parsed));
}

// Kite exclusively uses `@pierre/highlights` (`PREFERRED_DIFF_HIGHLIGHTER = 'highlights'`)
// and the syntax themes declared in `VISUAL_THEME_PACKS` (`src/lib/themeCustomizations.ts`).
// `@pierre/diffs` dynamically imports Shiki/TextMate backends and all 76 theme loaders
// in both the main bundle and its `?worker` bundle, otherwise emitting hundreds of unused chunks.
const USED_HIGHLIGHTS_THEMES = [
  'pierre-dark',
  'pierre-light',
  'tokyo-night',
  'catppuccin-mocha',
  'nord',
  'dracula',
  'solarized-light',
  'catppuccin-latte',
  'github-light',
  'github-dark',
] as const;

const FILTERED_HIGHLIGHTS_THEME_LOADER = `export const themes = {\n${USED_HIGHLIGHTS_THEMES.map(
  (name) => `  ${JSON.stringify(name)}: () => import(${JSON.stringify(`@pierre/highlights/themes/${name}`)}),`,
).join('\n')}\n};\n`;

const UNUSED_SHIKI_STUBS: Record<string, string> = {
  'shiki/langs': 'export const bundledLanguages = {};',
  'shiki/core':
    "export const createCssVariablesTheme = () => ({}); export const normalizeTheme = (t) => t; export const createHighlighterCore = async () => { throw new Error('Shiki highlighter is disabled in Kite production builds; use highlights.'); };",
  'shiki/textmate': 'export const EncodedTokenMetadata = {}; export const INITIAL = 0;',
  'shiki/wasm': 'export default null;',
  'shiki/engine/oniguruma': 'export const createOnigurumaEngine = async () => ({});',
  'shiki/engine/javascript': 'export const createJavaScriptRegexEngine = () => ({});',
  '@pierre/theming/themes': 'export const themes = { getTheme: () => undefined };',
  '@pierre/highlights/themes/loader': FILTERED_HIGHLIGHTS_THEME_LOADER,
};

function stripUnusedShikiPlugin(): Plugin {
  const prefix = '\0kite-stub:';
  return {
    name: 'kite-strip-unused-shiki',
    enforce: 'pre',
    resolveId(source) {
      if (Object.prototype.hasOwnProperty.call(UNUSED_SHIKI_STUBS, source)) {
        return `${prefix}${source}`;
      }
      return null;
    },
    load(id) {
      if (id.startsWith(prefix)) {
        return UNUSED_SHIKI_STUBS[id.slice(prefix.length)] ?? null;
      }
      return null;
    },
  };
}

export default defineConfig(({ command, mode }) => ({
  plugins: [react(), ...(command === 'build' || mode === 'test' ? [stripUnusedShikiPlugin()] : [])],
  clearScreen: false,
  resolve: {
    dedupe: ['react', 'react-dom', 'motion'],
  },
  worker: {
    format: 'es',
    plugins: () => (command === 'build' ? [stripUnusedShikiPlugin()] : []),
  },
  define:
    mode === 'browser'
      ? {
          'import.meta.env.VITE_KITE_BROWSER_TEST': JSON.stringify('1'),
        }
      : {},
  optimizeDeps: {
    entries: ['index.html'],
  },
  server: {
    host: true,
    port: mode === 'browser' ? 1430 : 1420,
    strictPort: true,
    fs: {
      allow: resolveFsAllowRoots(),
    },
    watch: {
      ignored: [
        '**/src-tauri/target/**',
        '**/crates/**/target/**',
        '**/.codegraph/**',
        '**/.kite/**',
        '**/.git/kite-space/**',
        '**/test-results/**',
        '**/bench-results/**',
        '**/releases/**',
        '**/dist/**',
      ],
    },
    proxy:
      mode === 'browser'
        ? {
            '/api': {
              target: BROWSER_LANE_API,
              changeOrigin: true,
            },
          }
        : undefined,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('vite/preload-helper') || id.includes('commonjsHelpers')) {
            return 'vendor-runtime';
          }
          const lazyPixelPackMatch = id.match(
            /[\\/]pixel-packs[\\/](?:packs[\\/])?(?!core\.|pack\.|index\.|types\.|canvas\.|registry\.)([a-z0-9-]+)\.(?:js|mjs|cjs|ts)$/i,
          );
          if (lazyPixelPackMatch) {
            return `pixel-pack-${lazyPixelPackMatch[1].toLowerCase()}`;
          }
          if (id.includes('@canto-ui') || /[\\/]canto-ui[\\/]packages[\\/]/.test(id)) {
            return 'vendor-canto';
          }
          if (!id.includes('node_modules')) return;
          if (id.includes('@xterm')) {
            return 'vendor-xterm';
          }
          if (/[\\/]node_modules[\\/]motion[\\/]/.test(id) || /[\\/]node_modules[\\/]framer-motion[\\/]/.test(id)) {
            return 'vendor-motion';
          }
          if (id.includes('@tauri-apps')) {
            return 'vendor-tauri';
          }
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    server: {
      deps: {
        inline: [/@canto-ui/, /@base-ui/],
      },
    },
    environmentMatchGlobs: [
      ['src/lib/operator/planner/**/*.test.ts', 'node'],
      ['src/lib/operator/providers/resolvePlanner.test.ts', 'node'],
      ['src/lib/operator/fixtures/**/*.test.ts', 'node'],
      ['src/lib/operator/config/**/*.test.ts', 'node'],
      ['src/lib/remote/qrSvg.test.ts', 'node'],
      ['src/lib/show/**/*.test.ts', 'node'],
      ['src/lib/session/**/*.test.ts', 'node'],
      ['src/lib/storage/**/*.test.ts', 'node'],
      ['src/components/code/**/*.test.ts', 'node'],
      ['src/components/views/diffs/**/*.test.ts', 'node'],
      ['src/components/views/files/**/*.test.ts', 'node'],
      ['src/components/dock/dockConfig.test.ts', 'node'],
      ['src/motion/animate/**/*.test.ts', 'node'],
      ['src/motion/standard/**/*.test.ts', 'node'],
      ['src/lib/packCharacters.test.ts', 'node'],
      ['src/lib/agentInboxLoop.test.ts', 'node'],
      ['src/lib/agentNames.test.ts', 'node'],
      ['src/lib/browserOcclusion.test.ts', 'node'],
      ['src/lib/contextMonitor.test.ts', 'node'],
      ['src/lib/headroomMonitor.test.ts', 'node'],
      ['src/lib/newThreadRequest.test.ts', 'node'],
      ['src/lib/terminalSprites.test.ts', 'node'],
      ['src/visual-language.test.ts', 'node'],
      ['src/lib/quota/sessionDetection.test.ts', 'node'],
      ['src/components/views/terminal/canvas/binarySnapshotDecoder.test.ts', 'node'],
      ['src/components/views/terminal/canvas/binarySnapshotSpec.test.ts', 'node'],
      ['src/components/views/terminal/canvas/cursorPaintPhase.test.ts', 'node'],
      ['src/components/views/terminal/canvas/outputClock.test.ts', 'node'],
      ['src/components/views/terminal/canvas/ptyResizeGate.test.ts', 'node'],
      ['src/components/views/terminal/canvas/snapshotApply.test.ts', 'node'],
      ['src/components/views/terminal/canvas/terminalGridText.test.ts', 'node'],
      ['src/components/app/useModHostDataPublisher.test.ts', 'node'],
      ['src/components/sidebar/workspaceMenuHelpers.test.ts', 'node'],
      ['src/components/views/browser/browserSurfaceRegistry.test.ts', 'node'],
      ['src/components/views/chat/activityPresentation.test.ts', 'node'],
      ['src/components/views/chat/catalogEmptyState.test.ts', 'node'],
      ['src/components/views/chat/citationChip.test.ts', 'node'],
      ['src/components/views/chat/composer/composerMenu.test.ts', 'node'],
      ['src/components/views/chat/composerCommandModel.test.ts', 'node'],
      ['src/components/views/chat/connectionBinding.test.ts', 'node'],
      ['src/components/views/chat/driverDeclaration.test.ts', 'node'],
      ['src/components/views/chat/effortGlyph.test.ts', 'node'],
      ['src/components/views/chat/hooks/useChatDraftConfig.test.ts', 'node'],
      ['src/components/views/chat/liveTranscriptDraft.test.ts', 'node'],
      ['src/components/views/chat/mentionChip.test.ts', 'node'],
      ['src/components/views/chat/sessionCommands.test.ts', 'node'],
      ['src/components/views/chat/subagentRunHelpers.test.ts', 'node'],
      ['src/components/views/chat/threadSplitTree.test.ts', 'node'],
      ['src/components/views/chat/toolVisibility.test.ts', 'node'],
      ['src/components/views/subagents/swarmPackModel.test.ts', 'node'],
      ['src/lib/connections/types.test.ts', 'node'],
      ['src/lib/diffs/diffFileContents.test.ts', 'node'],
      ['src/lib/diffs/diffRendering.test.ts', 'node'],
      ['src/lib/ipc/accounts.test.ts', 'node'],
      ['src/lib/liveChatRunsStore.test.ts', 'node'],
      ['src/lib/mods/modSchema.test.ts', 'node'],
      ['src/lib/notifications/deliveryPolicy.test.ts', 'node'],
      ['src/lib/notifications/presentation.test.ts', 'node'],
      ['src/lib/operator/assistantFailureNotice.test.ts', 'node'],
      ['src/lib/operator/chatIndex.test.ts', 'node'],
      ['src/lib/operator/context/liveWorkRadar.test.ts', 'node'],
      ['src/lib/operator/context/reactEnvelope.test.ts', 'node'],
      ['src/lib/operator/context/threadSearch.test.ts', 'node'],
      ['src/lib/operator/contract.test.ts', 'node'],
      ['src/lib/operator/executor/actions/argosV2Peek.test.ts', 'node'],
      ['src/lib/operator/executor/actions/manageRoutines.test.ts', 'node'],
      ['src/lib/operator/executor/actions/manageTasks.test.ts', 'node'],
      ['src/lib/operator/executor/actions/resolveProactive.test.ts', 'node'],
      ['src/lib/operator/executor/actions/workStatusAndSearch.test.ts', 'node'],
      ['src/lib/operator/voice/audioSpanSync.test.ts', 'node'],
      ['src/lib/operator/voice/nativeAudioBridge.test.ts', 'node'],
      ['src/lib/operator/voice/realtimeBridge.test.ts', 'node'],
      ['src/lib/operator/voice/realtimeContext.test.ts', 'node'],
      ['src/lib/operator/voice/speechPartial.test.ts', 'node'],
      ['src/lib/operator/workStatusWatcher.test.ts', 'node'],
      ['src/lib/panels/panelRegistry.test.ts', 'node'],
      ['src/lib/templates/legacyPacks.test.ts', 'node'],
    ],
    setupFiles: ['./src/test/setup.ts'],
    // Motion adds transform/collect work to many suites; 5s is tight on a
    // loaded local machine, so allow slow UI interaction tests to finish.
    testTimeout: 15000,
    minWorkers: 1,
    maxWorkers: resolveVitestMaxWorkers(),
    exclude: ['**/node_modules/**', '**/dist/**', '**/.git/**', '**/.kite/**', '**/scratch/**', '**/scripts/**'],
  },
}));
