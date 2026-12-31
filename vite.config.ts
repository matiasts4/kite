/// <reference types="vitest" />
import fs from 'node:fs';
import os from 'node:os';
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
  const cpuCount =
    typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const maxAllowed = Math.max(4, Math.min(12, cpuCount || 4));
  const isSwarmOrThreadWorker =
    Boolean(process.env.KITE_SWARM_ID?.trim()) ||
    process.env.KITE_THREAD_MODE === '1' ||
    process.env.KITE_DISPATCH === '1';
  const defaultWorkers = isSwarmOrThreadWorker
    ? 2
    : Math.max(2, Math.min(6, Math.floor((cpuCount || 4) / 2)));
  const raw = process.env.VITEST_MAX_WORKERS;
  if (!raw) return defaultWorkers;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return defaultWorkers;
  return Math.max(1, Math.min(maxAllowed, parsed));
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
          if (/[\\/]node_modules[\\/](mermaid|@mermaid-js)[\\/]/.test(id)) {
            return 'vendor-mermaid';
          }
          if (/[\\/]node_modules[\\/]elkjs[\\/]/.test(id)) {
            return 'vendor-elk';
          }
          if (/[\\/]node_modules[\\/](cytoscape|dagre|d3-[^\\/]+)[\\/]/.test(id)) {
            return 'vendor-graph';
          }
          if (/[\\/]node_modules[\\/]three[\\/]/.test(id)) {
            return 'vendor-three';
          }
          if (/[\\/]node_modules[\\/]@pierre[\\/]/.test(id)) {
            return 'vendor-pierre';
          }
          if (/[\\/]node_modules[\\/]lucide-react[\\/]/.test(id)) {
            return 'vendor-icons';
          }
          if (/[\\/]node_modules[\\/](react-markdown|remark-[^\\/]+|rehype-[^\\/]+|unified|mdast-[^\\/]+|micromark[^\\/]*|hast-[^\\/]+)[\\/]/.test(id)) {
            return 'vendor-markdown';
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
    // Pure Node by default (~2ms env boot) so every new logic `.test.ts` file
    // stays fast automatically without hand-maintained allowlists.
    // All `.test.tsx` suites run in `jsdom`; new `.test.ts` suites needing DOM
    // globals should add `// @vitest-environment jsdom` at line 1 or use `.test.tsx`.
    environment: 'node',
    server: {
      deps: {
        inline: [/@canto-ui/, /@base-ui/],
      },
    },
    environmentMatchGlobs: [
      ['**/*.test.tsx', 'jsdom'],
      // Bounded legacy DOM-dependent `.test.ts` suites (do not grow; prefer `// @vitest-environment jsdom`).
      ['src/components/agent-presence/studio3d/studio3dSchema.test.ts', 'jsdom'],
      ['src/components/app/useAppGlobalEvents.test.ts', 'jsdom'],
      ['src/components/app/useAppSidebarHandlers.test.ts', 'jsdom'],
      ['src/components/app/useAppTheme.test.ts', 'jsdom'],
      ['src/components/dock/dockScopeStore.test.ts', 'jsdom'],
      ['src/components/sidebar/threadOrderPrefs.test.ts', 'jsdom'],
      ['src/components/sidebar/triageInboxModel.test.ts', 'jsdom'],
      ['src/components/views/TerminalAppearanceIntegration.test.ts', 'jsdom'],
      ['src/components/views/browser/browserDomAnnotatorStore.test.ts', 'jsdom'],
      ['src/components/views/browser/browserHistoryStore.test.ts', 'jsdom'],
      ['src/components/views/chat/childApprovals.test.ts', 'jsdom'],
      ['src/components/views/chat/hooks/useChatConnectionBindings.test.ts', 'jsdom'],
      ['src/components/views/chat/hooks/useChatGridPersistence.test.ts', 'jsdom'],
      ['src/components/views/chat/hooks/useChatModels.test.ts', 'jsdom'],
      ['src/components/views/chat/hooks/useChatTurnActions.test.ts', 'jsdom'],
      ['src/components/views/chat/hooks/useSubagentEvents.test.ts', 'jsdom'],
      ['src/components/views/chat/markdownCache.test.ts', 'jsdom'],
      ['src/components/views/chat/providerRegistry.test.ts', 'jsdom'],
      ['src/components/views/chat/session/threadPrefetch.test.ts', 'jsdom'],
      ['src/components/views/chat/taskList/taskListModel.test.ts', 'jsdom'],
      ['src/components/views/chat/threadInteraction.test.ts', 'jsdom'],
      ['src/components/views/chat/turnPolling.test.ts', 'jsdom'],
      ['src/components/views/chat/usageDetails.test.ts', 'jsdom'],
      ['src/components/views/chat/useSmoothStreamingText.test.ts', 'jsdom'],
      ['src/components/views/plugins/useAgentPluginCoverage.test.ts', 'jsdom'],
      ['src/components/views/plugins/usePluginConnections.test.ts', 'jsdom'],
      ['src/components/views/settings/settingsHydrationCache.test.ts', 'jsdom'],
      ['src/components/views/subagents/swarmGifExport.test.ts', 'jsdom'],
      ['src/components/views/subagents/useGlobalSubagents.test.ts', 'jsdom'],
      ['src/components/views/terminal/canvas/canvasGridRenderer.dirtyRows.test.ts', 'jsdom'],
      ['src/components/views/terminal/canvas/terminalBenchMetrics.test.ts', 'jsdom'],
      ['src/components/views/terminal/canvas/terminalTheme.test.ts', 'jsdom'],
      ['src/components/views/terminal/canvas/useTerminalSnapshotPoller.gridReuse.test.ts', 'jsdom'],
      ['src/hooks/useRemoteNodeSession.test.ts', 'jsdom'],
      ['src/hooks/useRemoteNodes.test.ts', 'jsdom'],
      ['src/hooks/useWorkspaceGitSummary.test.ts', 'jsdom'],
      ['src/lib/accounts/accountVaultStore.test.ts', 'jsdom'],
      ['src/lib/accounts/guidedLoginCoordinator.test.ts', 'jsdom'],
      ['src/lib/agentHandoff.test.ts', 'jsdom'],
      ['src/lib/agentUpdates.test.ts', 'jsdom'],
      ['src/lib/chat/sessionReviveFork.test.ts', 'jsdom'],
      ['src/lib/diffPreviewNav.test.ts', 'jsdom'],
      ['src/lib/extensions/extensionSharedBus.test.ts', 'jsdom'],
      ['src/lib/filePreviewNav.test.ts', 'jsdom'],
      ['src/lib/i18n/i18n.test.ts', 'jsdom'],
      ['src/lib/idlePollingOptimization.test.ts', 'jsdom'],
      ['src/lib/ipc/core.test.ts', 'jsdom'],
      ['src/lib/ipc/harness.test.ts', 'jsdom'],
      ['src/lib/ipc/modCatalog.test.ts', 'jsdom'],
      ['src/lib/ipc/oddTracker.test.ts', 'jsdom'],
      ['src/lib/ipc/projectMemory.test.ts', 'jsdom'],
      ['src/lib/ipc/projectRoadmap.test.ts', 'jsdom'],
      ['src/lib/ipc/remote.test.ts', 'jsdom'],
      ['src/lib/ipc/showCanvas.test.ts', 'jsdom'],
      ['src/lib/ipc/templateCatalog.test.ts', 'jsdom'],
      ['src/lib/ipc/workspaceMods.test.ts', 'jsdom'],
      ['src/lib/lifecycle/lifecycle.test.ts', 'jsdom'],
      ['src/lib/mods/modHostContext.test.ts', 'jsdom'],
      ['src/lib/mods/modIntentAndRenderer.test.ts', 'jsdom'],
      ['src/lib/mods/modRegistry.test.ts', 'jsdom'],
      ['src/lib/navigation/navHistory.test.ts', 'jsdom'],
      ['src/lib/notificationsFocus.test.ts', 'jsdom'],
      ['src/lib/notifications/audioCues.test.ts', 'jsdom'],
      ['src/lib/notifications/terminalNotificationBridge.test.ts', 'jsdom'],
      ['src/lib/notifications/useNotifications.test.ts', 'jsdom'],
      ['src/lib/operator/capabilities/authority.test.ts', 'jsdom'],
      ['src/lib/operator/capabilities/registry.test.ts', 'jsdom'],
      ['src/lib/operator/context/contextMemoryPhase2.test.ts', 'jsdom'],
      ['src/lib/operator/context/stageSnapshot.test.ts', 'jsdom'],
      ['src/lib/operator/context/threadContextHydrator.test.ts', 'jsdom'],
      ['src/lib/operator/dom/semanticResolver.test.ts', 'jsdom'],
      ['src/lib/operator/executor/actions/crossProjectWorkspace.test.ts', 'jsdom'],
      ['src/lib/operator/executor/actions/directorActions.test.ts', 'jsdom'],
      ['src/lib/operator/executor/actions/openBrowser.test.ts', 'jsdom'],
      ['src/lib/operator/executor/actions/workspaceOps.test.ts', 'jsdom'],
      ['src/lib/operator/executor/executor.test.ts', 'jsdom'],
      ['src/lib/operator/executor/ui-bus.test.ts', 'jsdom'],
      ['src/lib/operator/hooks/useOperatorTurn.test.ts', 'jsdom'],
      ['src/lib/operator/index.fastPath.test.ts', 'jsdom'],
      ['src/lib/operator/operator.test.ts', 'jsdom'],
      ['src/lib/operator/operatorLog.test.ts', 'jsdom'],
      ['src/lib/operator/operatorProviders.test.ts', 'jsdom'],
      ['src/lib/operator/proactiveWatcher.test.ts', 'jsdom'],
      ['src/lib/operator/providers/openaiCompat.test.ts', 'jsdom'],
      ['src/lib/operator/runLedger.test.ts', 'jsdom'],
      ['src/lib/operator/trace/trace.test.ts', 'jsdom'],
      ['src/lib/operator/voice/audioDucking.test.ts', 'jsdom'],
      ['src/lib/operator/voice/audioSettingsSync.test.ts', 'jsdom'],
      ['src/lib/operator/voice/callResilience.test.ts', 'jsdom'],
      ['src/lib/operator/voice/pcm24kPlayer.test.ts', 'jsdom'],
      ['src/lib/operator/voice/voiceCallReceipts.test.ts', 'jsdom'],
      ['src/lib/operator/voice/voiceSoundCues.test.ts', 'jsdom'],
      ['src/lib/operator/voice/zedVoice.test.ts', 'jsdom'],
      ['src/lib/operator/voice/zedVoiceNative.test.ts', 'jsdom'],
      ['src/lib/pack/studio3dCharacterPacks.test.ts', 'jsdom'],
      ['src/lib/panels/oddTrackerData.test.ts', 'jsdom'],
      ['src/lib/panels/panelCommands.test.ts', 'jsdom'],
      ['src/lib/panels/projectRoadmapData.test.ts', 'jsdom'],
      ['src/lib/panels/quotasPanelData.test.ts', 'jsdom'],
      ['src/lib/panels/skillsPanelData.test.ts', 'jsdom'],
      ['src/lib/pixelfx/pixelFxPrefs.test.ts', 'jsdom'],
      ['src/lib/quota/quotaManager.test.ts', 'jsdom'],
      ['src/lib/quota/quotaPreferences.test.ts', 'jsdom'],
      ['src/lib/remote/argosRemoteBridge.test.ts', 'jsdom'],
      ['src/lib/remote/remoteNodeStore.test.ts', 'jsdom'],
      ['src/lib/sessionThreadActivity.test.ts', 'jsdom'],
      ['src/lib/shortcuts/shortcutsRegistry.test.ts', 'jsdom'],
      ['src/lib/shortcuts/useGlobalShortcuts.test.ts', 'jsdom'],
      ['src/lib/sidebarAgentPrefs.test.ts', 'jsdom'],
      ['src/lib/stages/commandCenterData.test.ts', 'jsdom'],
      ['src/lib/stages/plansBoardData.test.ts', 'jsdom'],
      ['src/lib/stages/stageRegistry.test.ts', 'jsdom'],
      ['src/lib/stages/useWorkspaceStage.test.ts', 'jsdom'],
      ['src/lib/subagentDispatcher.test.ts', 'jsdom'],
      ['src/lib/surfaces/surfaceStore.test.ts', 'jsdom'],
      ['src/lib/templates/layoutPreferences.test.ts', 'jsdom'],
      ['src/lib/templates/surfaceSlotRegistry.test.ts', 'jsdom'],
      ['src/lib/templates/templateRuntime.test.ts', 'jsdom'],
      ['src/lib/terminalAppearancePrefs.test.ts', 'jsdom'],
      ['src/lib/terminalHostSize.test.ts', 'jsdom'],
      ['src/lib/terminalLinkNav.test.ts', 'jsdom'],
      ['src/lib/terminalRegistry.test.ts', 'jsdom'],
      ['src/lib/terminalSyncOutput.test.ts', 'jsdom'],
      ['src/lib/terminalViewport.test.ts', 'jsdom'],
      ['src/lib/themeCustomizations.test.ts', 'jsdom'],
      ['src/lib/toast.test.ts', 'jsdom'],
      ['src/lib/viewportGuard.test.ts', 'jsdom'],
      ['src/lib/voice/voiceReceiptCache.test.ts', 'jsdom'],
      ['src/lib/workbench/threadViewAssociation.test.ts', 'jsdom'],
      ['src/motion/contract.test.ts', 'jsdom'],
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
