import { describe, expect, it } from 'vitest';
import type { LiveStageSnapshot } from '../context/stageSnapshot';
import type {
  WorkspaceAutonomousAgentSnapshot,
  WorkspaceThreadSnapshot,
} from '../contract';
import { parseDirectorUiIntent } from './directorUiIntent';
import { planTurnHeuristic } from './heuristic';
import directorFastIntents from '../fixtures/directorFastIntents.es.json';

const CHAT_SPLIT_STAGE: LiveStageSnapshot = {
  workMode: 'chat',
  threadSurface: 'thread',
  activeOverlay: 'none',
  selectedThreadId: 'thr-auth-1',
  selectedThreadTitle: 'Autenticación y Sesiones',
  selectedAgentId: null,
  selectedAgentName: null,
  openThreadIds: ['thr-auth-1', 'thr-ui-2', 'thr-perf-3'],
  openThreads: [
    { id: 'thr-auth-1', title: 'Autenticación y Sesiones' },
    { id: 'thr-ui-2', title: 'Diseño RightDock' },
    { id: 'thr-perf-3', title: 'Optimización de Latencia' },
  ],
  focusedThreadId: 'thr-auth-1',
  splitPaneCount: 3,
  sidebarVisible: true,
  rightDockVisible: true,
  rightDockScopeKey: 'ws-kite',
  rightDockTabs: ['agents', 'diffs'],
  rightDockActiveTab: 'agents',
  browserUrl: null,
  updatedAt: 1000,
};

const ACTIVE_THREADS: WorkspaceThreadSnapshot[] = [
  {
    id: 'thr-auth-1',
    title: 'Autenticación y Sesiones',
    provider: 'claude',
    status: 'waiting',
    updatedAtUnixMs: 3000,
  },
  {
    id: 'thr-ui-2',
    title: 'Diseño RightDock',
    provider: 'antigravity',
    status: 'idle',
    updatedAtUnixMs: 2000,
  },
  {
    id: 'thr-billing-4',
    title: 'Facturación Stripe',
    provider: 'codex',
    status: 'idle',
    updatedAtUnixMs: 1500,
  },
];

const AGENTS: WorkspaceAutonomousAgentSnapshot[] = [
  { id: 'ag-atlas', name: 'Atlas', engine: 'claude', status: 'running' },
  { id: 'ag-sentinel', name: 'Sentinel', engine: 'codex', status: 'idle' },
];

describe('directorUiIntent — deterministic L0 Director UI router (S2, S3)', () => {
  it('enforces the Argos-only Director authorization boundary strictly', () => {
    const res = parseDirectorUiIntent('ve a agentes', {
      directorAuthorized: false,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(res.match).toBeNull();
    expect(res.rejectReason).toBe('veto_director_unauthorized');
  });

  it('matches view navigation across all 9 views, close_overlay, and named agent focus', () => {
    const viewCases: Array<[string, string]> = [
      ['ve a agentes', 'agents'],
      ['pásame a código', 'code'],
      ['vuelve a hilos', 'threads'],
      ['ábreme ajustes', 'settings'],
      ['muéstrame tareas', 'tasks'],
      ['abre rutinas', 'routines'],
      ['ir a campañas', 'campaigns'],
      ['abre el marketplace', 'marketplace'],
      ['abre la galería', 'marketplace'],
      ['muéstrame los mods', 'marketplace'],
      ['abre layouts', 'marketplace'],
      ['muéstrame diffs', 'diffs'],
      ['switch to settings', 'settings'],
    ];

    for (const [utterance, expectedView] of viewCases) {
      const res = parseDirectorUiIntent(utterance, {
        directorAuthorized: true,
        stage: CHAT_SPLIT_STAGE,
      });
      expect(res.match, utterance).not.toBeNull();
      expect(res.match?.tier, utterance).toBe('tier_a_zero_ipc');
      expect(res.match?.actions).toEqual([{ type: 'navigate_view', view: expectedView }]);
      expect(res.match?.idempotent).toBe(true);
    }

    // close_overlay maps back to stage.workMode
    const closeOverlay = parseDirectorUiIntent('cierra ajustes', {
      directorAuthorized: true,
      stage: { ...CHAT_SPLIT_STAGE, activeOverlay: 'settings', workMode: 'code' },
    });
    expect(closeOverlay.match?.actions).toEqual([{ type: 'navigate_view', view: 'code' }]);

    // Named autonomous agent focus matches only when agent exists in warm roster
    const focusAgent = parseDirectorUiIntent('muéstrame al agente Atlas', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
      autonomousAgents: AGENTS,
    });
    expect(focusAgent.match?.actions).toEqual([
      { type: 'navigate_view', view: 'agents', agentId: 'ag-atlas', agentQuery: 'Atlas' },
    ]);
  });

  it('matches left-sidebar, right-dock, bottom-drawer, and built-in dock panels', () => {
    const hideLeft = parseDirectorUiIntent('oculta la barra lateral izquierda', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(hideLeft.match?.actions).toEqual([
      { type: 'control_dock', operation: 'toggle_dock', region: 'left-sidebar', visible: false },
    ]);
    expect(hideLeft.match?.idempotent).toBe(true);

    const toggleLeft = parseDirectorUiIntent('alterna el sidebar', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(toggleLeft.match?.actions).toEqual([
      { type: 'control_dock', operation: 'toggle_dock', region: 'left-sidebar' },
    ]);
    expect(toggleLeft.match?.idempotent).toBe(false);

    const hideDock = parseDirectorUiIntent('minimiza el right dock', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(hideDock.match?.actions).toEqual([
      { type: 'control_dock', operation: 'toggle_dock', region: 'right-dock', visible: false },
    ]);

    const openTranscript = parseDirectorUiIntent('abre la transcripción', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(openTranscript.match?.actions).toEqual([
      { type: 'control_dock', operation: 'open', panel: 'voice-transcript', region: 'right-dock' },
    ]);

    const closeDiffs = parseDirectorUiIntent('cierra el panel de diffs', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(closeDiffs.match?.actions).toEqual([
      { type: 'control_dock', operation: 'close', panel: 'diffs', region: 'right-dock' },
    ]);

    const openBottom = parseDirectorUiIntent('muestra el drawer inferior', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(openBottom.match?.actions).toEqual([
      { type: 'control_dock', operation: 'toggle_dock', region: 'bottom-drawer', visible: true },
    ]);
  });

  it('handles thread splits, positional open-pane focus/remove/keep_only, voice materialization, and warm vs Tier-B topic lookup', () => {
    // Stage-aware equalize in chat split mode
    const eq = parseDirectorUiIntent('iguala los paneles', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(eq.match?.actions).toEqual([{ type: 'control_thread_layout', operation: 'equalize' }]);

    // Positional focus (zero IPC from openThreads)
    const focusSecond = parseDirectorUiIntent('enfoca el segundo hilo', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(focusSecond.match?.tier).toBe('tier_a_zero_ipc');
    expect(focusSecond.match?.actions).toEqual([
      { type: 'control_thread_layout', operation: 'open', threadId: 'thr-ui-2' },
    ]);

    // Positional remove from split
    const removeThird = parseDirectorUiIntent('cierra el tercer split', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(removeThird.match?.actions).toEqual([
      { type: 'control_thread_layout', operation: 'remove_from_split', threadId: 'thr-perf-3' },
    ]);

    // Keep only first two
    const keepTwo = parseDirectorUiIntent('deja solo los dos primeros', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(keepTwo.match?.actions).toEqual([
      {
        type: 'control_thread_layout',
        operation: 'keep_only',
        threadIds: ['thr-auth-1', 'thr-ui-2'],
      },
    ]);

    // Warm topic match resolves to threadId in Tier A (zero IPC)
    const warmOpen = parseDirectorUiIntent('muéstrame el hilo de Stripe', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
      activeThreads: ACTIVE_THREADS,
    });
    expect(warmOpen.match?.tier).toBe('tier_a_zero_ipc');
    expect(warmOpen.match?.actions).toEqual([
      { type: 'control_thread_layout', operation: 'open', threadId: 'thr-billing-4' },
    ]);

    // Cold topic match emits Tier-B query for bounded single lookup
    const coldSplit = parseDirectorUiIntent('splitea el hilo de pagos', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
      activeThreads: ACTIVE_THREADS,
    });
    expect(coldSplit.match?.tier).toBe('tier_b_cached_lookup');
    expect(coldSplit.match?.requiresThreadLookup).toBe(true);
    expect(coldSplit.match?.actions).toEqual([
      { type: 'control_thread_layout', operation: 'split_open', query: 'pagos', axis: 'vertical' },
    ]);

    // Materialize voice session
    const mat = parseDirectorUiIntent('pasa esta conversación a un hilo', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(mat.match?.actions).toEqual([
      { type: 'control_thread_layout', operation: 'materialize_voice', target: 'thread' },
    ]);
  });

  it('handles embedded browser localhost/ports, external override, browser.close, and bounded 2-clause UI chains', () => {
    const port = parseDirectorUiIntent('abre el puerto 5173 en el browser', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(port.match?.actions).toEqual([
      { type: 'open_browser', url: 'http://localhost:5173' },
    ]);

    const localhost = parseDirectorUiIntent('abre localhost:3000/dashboard', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(localhost.match?.actions).toEqual([
      { type: 'open_browser', url: 'http://localhost:3000/dashboard' },
    ]);

    const external = parseDirectorUiIntent('abre docs.rs en el navegador externo', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(external.match?.actions).toEqual([
      { type: 'open_browser', url: 'docs.rs', external: true },
    ]);

    const closeBrowser = parseDirectorUiIntent('cierra el browser', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(closeBrowser.match?.actions).toEqual([
      { type: 'control_dock', operation: 'close', panel: 'browser', region: 'right-dock' },
    ]);

    // Bounded 2-clause Tier-A UI chain
    const chain = parseDirectorUiIntent('oculta la barra izquierda y abre diffs', {
      directorAuthorized: true,
      stage: CHAT_SPLIT_STAGE,
    });
    expect(chain.match?.actions).toEqual([
      { type: 'control_dock', operation: 'toggle_dock', region: 'left-sidebar', visible: false },
      { type: 'navigate_view', view: 'diffs' },
    ]);
  });

  it('vetoes questions, delegation tails, QA prompts, negations, and file-name false positives (0% hijack)', () => {
    const traps = [
      've a agentes y dime cuáles están corriendo',
      'abre el browser en localhost:5173 y testea el login',
      '¿qué hay en el panel de diffs?',
      'abre diffs y revisa el error de autenticación',
      'crea un hilo para arreglar el dock derecho',
      'cierra sesión de gmail en el navegador',
      'abre App.tsx',
      'no cierres el dock',
      'abre un hilo nuevo',
      'cierra el panel 1',
    ];

    for (const phrase of traps) {
      const res = parseDirectorUiIntent(phrase, {
        directorAuthorized: true,
        stage: CHAT_SPLIT_STAGE,
        activeThreads: ACTIVE_THREADS,
      });
      expect(res.match, `Trap hijacked: "${phrase}"`).toBeNull();
    }
  });

  it('keeps Code-mode pane layout intact when stage is code or omitted, and routes chat split equalize to ThreadGrid', () => {
    const codeEq = planTurnHeuristic('iguala los paneles');
    expect(codeEq.actions).toEqual([{ type: 'manage_pane_layout', operation: 'equalize' }]);

    const chatEq = planTurnHeuristic('iguala los paneles', {
      stage: CHAT_SPLIT_STAGE,
      directorAuthorized: true,
    });
    expect(chatEq.actions).toEqual([{ type: 'control_thread_layout', operation: 'equalize' }]);
  });

  it(`S5: passes all ${directorFastIntents.positive.length} positive golden utterances (>= 80), 0 false positives across ${directorFastIntents.adversarialTraps.length} adversarial traps (>= 40), and stays < 2ms p99`, () => {
    expect(directorFastIntents.positive.length).toBeGreaterThanOrEqual(80);
    expect(directorFastIntents.adversarialTraps.length).toBeGreaterThanOrEqual(40);

    const timingsMs: number[] = [];

    for (const tc of directorFastIntents.positive as Array<{
      id: string;
      input: string;
      overlay?: LiveStageSnapshot['activeOverlay'];
      workMode?: LiveStageSnapshot['workMode'];
      expectedTier: string;
      expectedActions: unknown[];
    }>) {
      const stage: LiveStageSnapshot = {
        ...CHAT_SPLIT_STAGE,
        ...(tc.overlay ? { activeOverlay: tc.overlay } : {}),
        ...(tc.workMode ? { workMode: tc.workMode } : {}),
      };
      const t0 = performance.now();
      const res = parseDirectorUiIntent(tc.input, {
        directorAuthorized: true,
        stage,
        activeThreads: ACTIVE_THREADS,
        autonomousAgents: AGENTS,
      });
      timingsMs.push(performance.now() - t0);

      expect(res.match, `Missed positive golden case "${tc.id}": "${tc.input}" (reject=${res.rejectReason})`).not.toBeNull();
      expect(res.match?.tier, `Wrong tier on "${tc.id}"`).toBe(tc.expectedTier);
      expect(res.match?.actions, `Wrong actions on "${tc.id}"`).toEqual(tc.expectedActions);
    }

    for (const trap of directorFastIntents.adversarialTraps as Array<{
      id: string;
      input: string;
      overlay?: LiveStageSnapshot['activeOverlay'];
      directorAuthorized?: boolean;
    }>) {
      const stage: LiveStageSnapshot = {
        ...CHAT_SPLIT_STAGE,
        ...(trap.overlay ? { activeOverlay: trap.overlay } : {}),
      };
      const t0 = performance.now();
      const res = parseDirectorUiIntent(trap.input, {
        directorAuthorized: trap.directorAuthorized ?? true,
        stage,
        activeThreads: ACTIVE_THREADS,
        autonomousAgents: AGENTS,
      });
      timingsMs.push(performance.now() - t0);

      expect(
        res.match,
        `FALSE POSITIVE on adversarial trap "${trap.id}": "${trap.input}" -> matched ${res.match?.intentId}`
      ).toBeNull();
    }

    // Warm pass p99 latency budget check (< 2 ms per utterance)
    timingsMs.sort((a, b) => a - b);
    const p99Idx = Math.min(timingsMs.length - 1, Math.floor(timingsMs.length * 0.99));
    const p99Ms = timingsMs[p99Idx];
    expect(p99Ms).toBeLessThan(2);
  });
});
