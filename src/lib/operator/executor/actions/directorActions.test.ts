import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../../ipc';
import * as voiceContextIpc from '../../../ipc/voiceContext';
import { OPEN_RIGHT_DOCK_BROWSER_EVENT } from '../../../terminalLinkNav';
import { DIRECTOR_RESTRICTED_ERROR_CODE } from '../../capabilities/authority';
import { ARGOS_PRIMARY_AGENT_ID } from '../../argosIdentity';
import {
  ARGOS_DIRECTOR_SESSION_KEY,
  voiceSessionStore,
} from '../../voice/voiceSessionStore';
import {
  publishStageSnapshot,
  resetStageSnapshotForTests,
} from '../../context/stageSnapshot';
import {
  resetSubagentReturnWatcherForTests,
  trackDelegatedSubagent,
} from '../../subagentReturnWatcher';
import { executeCapabilityOperation } from '../../capabilities/registry';
import { sendUiAck, type UiBusRequestPayload } from '../ui-bus';
import {
  executeControlDockAction,
  executeControlThreadLayoutAction,
  executeInspectCapabilityAction,
  executeRunCapabilityAction,
  normalizeBrowserUrl,
} from './directorActions';
import { promoteDirectorVoiceSessionInBackground } from './directorControls';
import { executeOpenBrowserAction } from './openBrowser';
import { executeNavigateViewAction } from './workspaceOps';

vi.mock('../../../ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../ipc')>();
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    invokeCommand: vi.fn(async () => ({})),
    listChatSummaries: vi.fn(async () => [
      {
        id: 'thr-auth-1',
        title: 'Autenticación y Sesiones',
        provider: 'claude',
        status: 'waiting',
        updatedAtUnixMs: 2000,
        workspaceId: 'ws-kite',
      },
      {
        id: 'thr-ui-2',
        title: 'Diseño RightDock',
        provider: 'antigravity',
        status: 'idle',
        updatedAtUnixMs: 1000,
        workspaceId: 'ws-kite',
      },
    ]),
    listLiveChatRuns: vi.fn(async () => []),
    listAllSubagentRuns: vi.fn(async () => ({
      runs: [],
      totalCount: 0,
      activeCount: 0,
      waitingCount: 0,
    })),
    listAgentProfiles: vi.fn(async () => []),
  };
});

vi.mock('../../../ipc/voiceContext', () => ({
  syncVoiceTurnToThread: vi.fn(async () => ({
    ok: true,
    threadId: 'thr-new-dir',
    voiceTurnId: 'vt-1',
    updated: true,
  })),
  getAgentVoiceContext: vi.fn(async () => null),
}));

describe('App Director Actions — Embedded Browser, Dock, Thread Splits, Materialization & Guardrails (S1, S4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    voiceSessionStore.stopSession();
    resetStageSnapshotForTests();
    resetSubagentReturnWatcherForTests();
    delete (window as unknown as { __kiteAppUiBusMounted?: boolean }).__kiteAppUiBusMounted;
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeCommand).mockResolvedValue({});
  });

  afterEach(() => {
    voiceSessionStore.stopSession();
    resetStageSnapshotForTests();
    resetSubagentReturnWatcherForTests();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('normalizes URLs and ports and opens embedded RightDock Browser by default', async () => {
    expect(normalizeBrowserUrl('5173')).toBe('http://localhost:5173');
    expect(normalizeBrowserUrl('localhost:3000/app')).toBe('http://localhost:3000/app');
    expect(normalizeBrowserUrl('example.com')).toBe('https://example.com');

    const requests: UiBusRequestPayload[] = [];
    const onReq = (e: Event) => {
      const detail = (e as CustomEvent<UiBusRequestPayload>).detail;
      requests.push(detail);
      sendUiAck({ reqId: detail.reqId, ok: true, data: detail.payload });
    };
    window.addEventListener('kite:op-request', onReq);

    try {
      const embedded = await executeOpenBrowserAction({ url: '5173' }, 0, {
        workspaceId: 'ws-kite',
      });
      expect(embedded.ok).toBe(true);
      expect(embedded.data).toMatchObject({ url: 'http://localhost:5173', embedded: true });
      expect(requests[0].kind).toBe('control-dock');
      expect(requests[0].payload).toMatchObject({
        operation: 'open',
        panel: 'browser',
        url: 'http://localhost:5173',
      });
      expect(ipc.invokeCommand).not.toHaveBeenCalledWith('open_external_link', expect.anything());
    } finally {
      window.removeEventListener('kite:op-request', onReq);
    }

    // Fallback to openBrowserInRightDock when App ui-bus listener is absent
    const legacyBrowserEv = vi.fn();
    window.addEventListener(OPEN_RIGHT_DOCK_BROWSER_EVENT, legacyBrowserEv);
    try {
      const fallbackRes = await executeOpenBrowserAction({ url: 'https://kite.local' }, 0, {
        workspaceId: 'ws-kite',
      });
      expect(fallbackRes.ok).toBe(true);
      expect(legacyBrowserEv).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(OPEN_RIGHT_DOCK_BROWSER_EVENT, legacyBrowserEv);
    }

    // External flag opens OS browser explicitly
    const externalRes = await executeOpenBrowserAction(
      { url: 'https://docs.example.com', external: true },
      0,
      { workspaceId: 'ws-kite' }
    );
    expect(externalRes.ok).toBe(true);
    expect(ipc.invokeCommand).toHaveBeenCalledWith('open_external_link', {
      url: 'https://docs.example.com',
    });
  });

  it('runs browser.launch_qa_live choreography (RightDock browser + browser subagent)', async () => {
    const onReq = (e: Event) => {
      const detail = (e as CustomEvent<UiBusRequestPayload>).detail;
      sendUiAck({ reqId: detail.reqId, ok: true });
    };
    window.addEventListener('kite:op-request', onReq);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'dispatch_run') {
        return { status: 'submitted', threadId: 'child-qa-1' };
      }
      return {};
    });

    try {
      const res = await executeRunCapabilityAction(
        {
          type: 'run_capability',
          pack: 'browser',
          operation: 'launch_qa_live',
          params: JSON.stringify({
            url: 'http://localhost:5173',
            task: 'Probar el flujo de login en vivo',
          }),
        },
        0,
        { workspaceId: 'ws-kite', boundThreadId: 'voice-main' }
      );
      expect(res.ok).toBe(true);
      expect(ipc.invokeCommand).toHaveBeenCalledWith(
        'dispatch_run',
        expect.objectContaining({
          role: 'browser',
          via: 'thread',
        })
      );
    } finally {
      window.removeEventListener('kite:op-request', onReq);
    }
  });

  it('controls RightDock panels, splits threads by query, and materializes unbound Director calls into a real thread', async () => {
    const requests: UiBusRequestPayload[] = [];
    const onReq = (e: Event) => {
      const detail = (e as CustomEvent<UiBusRequestPayload>).detail;
      requests.push(detail);
      sendUiAck({ reqId: detail.reqId, ok: true, data: detail.payload });
    };
    window.addEventListener('kite:op-request', onReq);

    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'create_agent_chat') return { id: 'thr-new-dir' };
      return {};
    });

    try {
      const dockRes = await executeControlDockAction(
        { operation: 'open', panel: 'diffs', region: 'right-dock' },
        0,
        { workspaceId: 'ws-kite' }
      );
      expect(dockRes.ok).toBe(true);
      expect(requests[requests.length - 1]?.kind).toBe('control-dock');

      const splitRes = await executeControlThreadLayoutAction(
        { operation: 'split_open', query: 'Autenticación', axis: 'vertical' },
        0,
        {
          workspaceId: 'ws-kite',
          activeThreads: [
            {
              id: 'thr-auth-1',
              title: 'Autenticación y Sesiones',
              provider: 'claude',
              status: 'waiting',
              updatedAtUnixMs: 2000,
            },
          ],
        }
      );
      expect(splitRes.ok).toBe(true);
      expect(requests[requests.length - 1]?.kind).toBe('control-thread-layout');
      expect(requests[requests.length - 1]?.payload).toMatchObject({
        operation: 'split_open',
        threadId: 'thr-auth-1',
        axis: 'vertical',
      });

      // Unbound Director session records under ARGOS_DIRECTOR_SESSION_KEY and materializes cleanly
      voiceSessionStore.startSession(null, 'orb');
      expect(voiceSessionStore.getSnapshot().directorMode).toBe(true);
      expect(voiceSessionStore.getActiveSessionScopeKey()).toBe(ARGOS_DIRECTOR_SESSION_KEY);

      voiceSessionStore.addThreadVoiceTurn(ARGOS_DIRECTOR_SESSION_KEY, {
        turnId: 'vt-dir-1',
        userPrompt: 'Mostrame los threads pendientes',
        reply: 'Tenés uno esperando en autenticación.',
        source: 'voz',
        createdAt: 1000,
        completedAt: 1500,
      });

      const matRes = await executeControlThreadLayoutAction(
        { operation: 'materialize_voice', target: 'thread' },
        0,
        { workspaceId: 'ws-kite' }
      );
      expect(matRes.ok).toBe(true);
      expect(ipc.invokeCommand).toHaveBeenCalledWith('create_agent_chat', {
        agentId: ARGOS_PRIMARY_AGENT_ID,
        workspaceId: 'ws-kite',
      });
      expect(voiceContextIpc.syncVoiceTurnToThread).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: 'thr-new-dir',
          voiceTurnId: 'vt-dir-1',
        })
      );
      expect(voiceSessionStore.getSnapshot().boundThreadId).toBe('thr-new-dir');
      expect(voiceSessionStore.getSnapshot().boundAgentId).toBe(ARGOS_PRIMARY_AGENT_ID);
      expect(voiceSessionStore.getSnapshot().directorMode).toBe(true);
      expect(voiceSessionStore.getThreadVoiceTurns('thr-new-dir')).toHaveLength(1);
    } finally {
      window.removeEventListener('kite:op-request', onReq);
    }
  });

  it('silently promotes substantive director voice sessions to an Argos chat without forced navigation and deduplicates concurrent promotions', async () => {
    const forcedNavEvents: string[] = [];
    const onSelectThread = () => forcedNavEvents.push('kite:select-thread');
    const onSelectAgent = () => forcedNavEvents.push('kite:select-agent');
    const onNavView = () => forcedNavEvents.push('kite:navigate-view');
    const onOpReq = () => forcedNavEvents.push('kite:op-request');
    const threadsChangedSpy = vi.fn();

    window.addEventListener('kite:select-thread', onSelectThread);
    window.addEventListener('kite:select-agent', onSelectAgent);
    window.addEventListener('kite:navigate-view', onNavView);
    window.addEventListener('kite:op-request', onOpReq);
    window.addEventListener('kite:threads-changed', threadsChangedSpy);

    let createCount = 0;
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'create_agent_chat') {
        createCount += 1;
        await new Promise((r) => setTimeout(r, 10));
        return { id: 'thr-bg-argos-1' };
      }
      return {};
    });

    try {
      voiceSessionStore.startSession(null, 'orb');
      voiceSessionStore.addThreadVoiceTurn(ARGOS_DIRECTOR_SESSION_KEY, {
        turnId: 'vt-bg-1',
        userPrompt: 'Lanzá un subagente para revisar auth',
        reply: 'Listo, lancé el subagente.',
        source: 'voz',
        createdAt: 1000,
        completedAt: 1500,
      });

      const [r1, r2] = await Promise.all([
        promoteDirectorVoiceSessionInBackground({ workspaceId: 'ws-kite' }),
        promoteDirectorVoiceSessionInBackground({ workspaceId: 'ws-kite' }),
      ]);

      expect(r1).toBe('thr-bg-argos-1');
      expect(r2).toBe('thr-bg-argos-1');
      expect(createCount).toBe(1);
      expect(ipc.invokeCommand).toHaveBeenCalledWith('create_agent_chat', {
        agentId: ARGOS_PRIMARY_AGENT_ID,
        workspaceId: 'ws-kite',
      });
      expect(voiceSessionStore.getSnapshot().boundThreadId).toBe('thr-bg-argos-1');
      expect(voiceSessionStore.getSnapshot().boundAgentId).toBe(ARGOS_PRIMARY_AGENT_ID);
      expect(voiceSessionStore.getSnapshot().directorMode).toBe(true);
      expect(voiceContextIpc.syncVoiceTurnToThread).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: 'thr-bg-argos-1',
          voiceTurnId: 'vt-bg-1',
        })
      );
      expect(threadsChangedSpy).toHaveBeenCalledTimes(1);
      expect(forcedNavEvents).toEqual([]);
      voiceSessionStore.clearThreadVoiceTurns('thr-bg-argos-1');
    } finally {
      window.removeEventListener('kite:select-thread', onSelectThread);
      window.removeEventListener('kite:select-agent', onSelectAgent);
      window.removeEventListener('kite:navigate-view', onNavView);
      window.removeEventListener('kite:op-request', onOpReq);
      window.removeEventListener('kite:threads-changed', threadsChangedSpy);
    }
  });

  it('blocks navigate_view, open_browser, control_dock, control_thread_layout, and inspect_capability for Bound Autonomous Agents', async () => {
    const agentCtx = { workspaceId: 'ws-kite', boundAgentId: 'ag-sentinel' };
    const r1 = await executeNavigateViewAction({ type: 'navigate_view', view: 'agents' }, 0, agentCtx);
    const r2 = await executeOpenBrowserAction({ url: 'https://kite.dev' }, 0, agentCtx);
    const r3 = await executeControlDockAction({ operation: 'open', panel: 'browser' }, 0, agentCtx);
    const r4 = await executeControlThreadLayoutAction({ operation: 'equalize' }, 0, agentCtx);
    const r5 = await executeInspectCapabilityAction({ type: 'inspect_capability', pack: 'stage' }, 0, agentCtx);

    for (const r of [r1, r2, r3, r4, r5]) {
      expect(r.ok).toBe(false);
      expect(r.errorCode).toBe(DIRECTOR_RESTRICTED_ERROR_CODE);
    }
  });

  it('toggles left-sidebar, restricts remove_from_split to open panes, supports keep_only, and opens standalone subagents in RightDock', async () => {
    publishStageSnapshot({
      openThreadIds: ['thr-open-1', 'thr-open-2', 'thr-open-3'],
      openThreads: [
        { id: 'thr-open-1', title: 'Desarrollo Librería React' },
        { id: 'thr-open-2', title: 'Pruebas RightDock' },
        { id: 'thr-open-3', title: 'Análisis Previo' },
      ],
      splitPaneCount: 3,
    });

    const requests: UiBusRequestPayload[] = [];
    const onReq = (e: Event) => {
      const detail = (e as CustomEvent<UiBusRequestPayload>).detail;
      requests.push(detail);
      sendUiAck({ reqId: detail.reqId, ok: true, data: detail.payload });
    };
    window.addEventListener('kite:op-request', onReq);

    try {
      // 1. Hide left-sidebar directly
      const sidebarRes = await executeControlDockAction(
        { operation: 'toggle_dock', region: 'left-sidebar', visible: false },
        0,
        { workspaceId: 'ws-kite' }
      );
      expect(sidebarRes.ok).toBe(true);
      expect(requests[requests.length - 1]?.payload).toMatchObject({
        operation: 'toggle_dock',
        region: 'left-sidebar',
        visible: false,
      });

      // 2. remove_from_split must reject queries for closed workspace threads instead of picking the wrong thread
      const closedRemoveRes = await executeControlThreadLayoutAction(
        { operation: 'remove_from_split', query: 'Autenticación' },
        0,
        {
          workspaceId: 'ws-kite',
          activeThreads: [
            {
              id: 'thr-auth-1',
              title: 'Autenticación y Sesiones',
              provider: 'claude',
              status: 'idle',
              updatedAtUnixMs: 2000,
            },
          ],
        }
      );
      expect(closedRemoveRes.ok).toBe(false);
      expect(closedRemoveRes.error).toBe('thread_not_open_in_split');

      // 3. remove_from_split matches an open pane accurately
      const openRemoveRes = await executeControlThreadLayoutAction(
        { operation: 'remove_from_split', query: 'Desarrollo Librería React' },
        0,
        { workspaceId: 'ws-kite' }
      );
      expect(openRemoveRes.ok).toBe(true);
      expect(requests[requests.length - 1]?.payload).toMatchObject({
        operation: 'remove_from_split',
        threadId: 'thr-open-1',
      });

      // 4. keep_only forwards the resolved threadIds to focus only those panes
      const keepOnlyRes = await executeControlThreadLayoutAction(
        { operation: 'keep_only', queries: ['Desarrollo Librería React', 'Pruebas RightDock'] },
        0,
        { workspaceId: 'ws-kite' }
      );
      expect(keepOnlyRes.ok).toBe(true);
      expect(requests[requests.length - 1]?.payload).toMatchObject({
        operation: 'keep_only',
        threadIds: ['thr-open-1', 'thr-open-2'],
      });

      // 5. agents.open_subagent opens RightDock Agents tab directly at the launched child thread
      trackDelegatedSubagent({
        childThreadId: 'sub-argos-99',
        role: 'Explorer',
        provider: 'claude',
        mode: 'explore',
        task: 'Examinar por qué se ve mal el footer del diálogo',
        workspaceId: 'ws-kite',
      });
      const openSubRes = await executeCapabilityOperation(
        'agents',
        'open_subagent',
        { query: 'Explorer' },
        { workspaceId: 'ws-kite' }
      );
      expect(openSubRes.ok).toBe(true);
      expect(requests[requests.length - 1]?.kind).toBe('control-dock');
      expect(requests[requests.length - 1]?.payload).toMatchObject({
        operation: 'open',
        panel: 'agents',
        region: 'right-dock',
        threadId: 'sub-argos-99',
        subagentId: 'sub-argos-99',
        childThreadId: 'sub-argos-99',
      });
    } finally {
      window.removeEventListener('kite:op-request', onReq);
    }
  });
});
