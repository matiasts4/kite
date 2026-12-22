import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCapabilityIndexPrompt,
  CAPABILITY_PACK_IDS,
  executeCapabilityOperation,
  inspectCapabilityPack,
} from './registry';
import {
  DIRECTOR_RESTRICTED_ERROR_CODE,
  CONFIRMATION_REQUIRED_ERROR_CODE,
  THREAD_SCOPE_RESTRICTED_ERROR_CODE,
  isArgosDirectorAuthorized,
} from './authority';
import { ARGOS_PRIMARY_AGENT_ID } from '../argosIdentity';
import { sendUiAck, type UiBusRequestPayload } from '../executor/ui-bus';
import { trackDelegatedSubagent, resetSubagentReturnWatcherForTests } from '../subagentReturnWatcher';
import { voiceSessionStore } from '../voice/voiceSessionStore';
import * as ipc from '../../ipc';

vi.mock('../../ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ipc')>();
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => false),
    invokeCommand: vi.fn(async () => ({})),
    listChatSummaries: vi.fn(async () => []),
    listLiveChatRuns: vi.fn(async () => []),
    listAllSubagentRuns: vi.fn(async () => ({
      runs: [],
      totalCount: 0,
      activeCount: 0,
      waitingCount: 0,
    })),
  };
});

describe('Progressive-Disclosure Capability Registry & Argos-Only Authority (S1, S3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    voiceSessionStore.stopSession();
    resetSubagentReturnWatcherForTests();
  });

  it('keeps the main capability index under 220 tokens (~880 chars) and lists all 8 packs', () => {
    expect(CAPABILITY_PACK_IDS).toEqual([
      'stage',
      'dock',
      'threads',
      'browser',
      'agents',
      'code_panes',
      'planning',
      'ui_dom',
    ]);

    const indexText = buildCapabilityIndexPrompt();
    const approxTokens = Math.ceil(indexText.length / 4);
    expect(approxTokens).toBeLessThan(220);
    for (const id of CAPABILITY_PACK_IDS) {
      expect(indexText).toContain(id);
    }
  });

  it('inspects each pack compactly and fails gracefully on unknown packs or operations', async () => {
    for (const packId of CAPABILITY_PACK_IDS) {
      const res = inspectCapabilityPack(packId);
      expect(res.ok).toBe(true);
      const ops = (res.data as { operations: Array<{ operation: string }> }).operations;
      expect(ops.length).toBeGreaterThanOrEqual(4);
    }

    const unknownPack = inspectCapabilityPack('nonexistent');
    expect(unknownPack.ok).toBe(false);
    expect(unknownPack.error).toBe('unknown_capability_pack');

    const unknownOp = await executeCapabilityOperation('stage', 'does_not_exist', {});
    expect(unknownOp.ok).toBe(false);
    expect(unknownOp.error).toBe('unknown_capability_operation');
  });

  it('rejects directorOnly packs and UI actions when invoked under a Bound Autonomous Agent', async () => {
    const uiDispatched = vi.fn();
    window.addEventListener('kite:op-request', uiDispatched);

    const boundAgentCtx = {
      workspaceId: 'ws-1',
      boundAgentId: 'agent-sentinel',
      boundAgentName: 'Sentinel',
    };

    try {
      for (const packId of ['stage', 'dock', 'threads', 'browser', 'code_panes', 'ui_dom'] as const) {
        const inspectRes = inspectCapabilityPack(packId, boundAgentCtx);
        expect(inspectRes.ok).toBe(false);
        expect(inspectRes.errorCode).toBe(DIRECTOR_RESTRICTED_ERROR_CODE);
      }

      const execRes = await executeCapabilityOperation(
        'browser',
        'open_url',
        { url: 'http://localhost:5173' },
        boundAgentCtx
      );
      expect(execRes.ok).toBe(false);
      expect(execRes.errorCode).toBe(DIRECTOR_RESTRICTED_ERROR_CODE);
      expect(uiDispatched).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('kite:op-request', uiDispatched);
    }
  });

  it('validates Zod params and enforces confirmation gates on destructive operations', async () => {
    const badParams = await executeCapabilityOperation('stage', 'navigate', {
      view: 'not_a_real_view',
    });
    expect(badParams.ok).toBe(false);
    expect(badParams.error).toBe('invalid_capability_params');

    const unconfirmedClose = await executeCapabilityOperation('code_panes', 'close_terminals', {
      target: 'all',
    });
    expect(unconfirmedClose.ok).toBe(false);
    expect(unconfirmedClose.errorCode).toBe(CONFIRMATION_REQUIRED_ERROR_CODE);

    const unconfirmedCancel = await executeCapabilityOperation('agents', 'control_subagent', {
      operation: 'cancel',
      target: 'Explorer',
    });
    expect(unconfirmedCancel.ok).toBe(false);
    expect(unconfirmedCancel.errorCode).toBe(CONFIRMATION_REQUIRED_ERROR_CODE);

    const unconfirmedSwarmKill = await executeCapabilityOperation('agents', 'coordinate_swarm', {
      operation: 'kill',
      targetMember: 'worker-1',
    });
    expect(unconfirmedSwarmKill.ok).toBe(false);
    expect(unconfirmedSwarmKill.errorCode).toBe(CONFIRMATION_REQUIRED_ERROR_CODE);
  });

  it('executes stage.get_stage directly for Argos and returns live stage data', async () => {
    const res = await executeCapabilityOperation('stage', 'get_stage', {});
    expect(res.ok).toBe(true);
    expect(res.spokenSummaryEs).toContain('vista=');
    expect(ipc.invokeCommand).not.toHaveBeenCalled();
  });

  it('exposes dock.toggle_sidebar, threads.keep_only, and directorOnly agents.open_subagent', async () => {
    const dockOps = (inspectCapabilityPack('dock').data as { operations: Array<{ operation: string }> }).operations.map(
      (o) => o.operation
    );
    const threadOps = (inspectCapabilityPack('threads').data as { operations: Array<{ operation: string }> }).operations.map(
      (o) => o.operation
    );
    const agentOps = (inspectCapabilityPack('agents').data as { operations: Array<{ operation: string }> }).operations.map(
      (o) => o.operation
    );
    expect(dockOps).toContain('toggle_sidebar');
    expect(threadOps).toContain('keep_only');
    expect(agentOps).toContain('open_subagent');

    // Bound agents cannot run directorOnly agents.open_subagent
    const blocked = await executeCapabilityOperation(
      'agents',
      'open_subagent',
      {},
      { workspaceId: 'ws-1', boundAgentId: 'agent-1' }
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.errorCode).toBe(DIRECTOR_RESTRICTED_ERROR_CODE);

    // Argos opens latest tracked subagent in RightDock
    trackDelegatedSubagent({
      childThreadId: 'sub-reg-1',
      role: 'Inspector',
      provider: 'claude',
      mode: 'explore',
      task: 'Inspect CSS overlay',
      workspaceId: 'ws-1',
    });
    const onReq = (e: Event) => {
      const detail = (e as CustomEvent<UiBusRequestPayload>).detail;
      sendUiAck({ reqId: detail.reqId, ok: true, data: detail.payload });
    };
    window.addEventListener('kite:op-request', onReq);
    try {
      const res = await executeCapabilityOperation('agents', 'open_subagent', {});
      expect(res.ok).toBe(true);
      expect(res.data).toMatchObject({
        threadId: 'sub-reg-1',
        subagentId: 'sub-reg-1',
        childThreadId: 'sub-reg-1',
      });
    } finally {
      window.removeEventListener('kite:op-request', onReq);
    }
  });

  it('preserves Director authorization when bound to ARGOS_PRIMARY_AGENT_ID while blocking specialists', () => {
    expect(isArgosDirectorAuthorized({ workspaceId: 'ws-1', boundAgentId: ARGOS_PRIMARY_AGENT_ID })).toBe(true);
    expect(
      isArgosDirectorAuthorized({
        workspaceId: 'ws-1',
        boundAgentId: ARGOS_PRIMARY_AGENT_ID,
        agentVoiceContext: {
          agentId: ARGOS_PRIMARY_AGENT_ID,
          agentName: 'Argos',
          engine: 'antigravity',
          roleBrief: '',
          soulSummary: '',
          memorySummary: '',
          compiledSummary: '',
        },
      })
    ).toBe(true);
    expect(isArgosDirectorAuthorized({ workspaceId: 'ws-1', boundAgentId: 'agent-sentinel' })).toBe(false);

    const argosInspect = inspectCapabilityPack('stage', {
      workspaceId: 'ws-1',
      boundAgentId: ARGOS_PRIMARY_AGENT_ID,
    });
    expect(argosInspect.ok).toBe(true);
  });

  it('scopes capability index, inspection, and execution strictly for thread_local and specialist tiers', async () => {
    const threadLocalCtx = {
      workspaceId: 'ws-1',
      boundThreadId: 'thread-123',
      directorMode: false,
      voiceAuthorityTier: 'thread_local' as const,
    };
    const specialistCtx = {
      workspaceId: 'ws-1',
      boundAgentId: 'agent-sentinel',
    };

    expect(buildCapabilityIndexPrompt(specialistCtx)).toBe('');

    const localIndex = buildCapabilityIndexPrompt(threadLocalCtx);
    expect(localIndex).toContain('- stage:');
    expect(localIndex).toContain('- dock:');
    expect(localIndex).toContain('- browser:');
    expect(localIndex).toContain('- code_panes:');
    expect(localIndex).toContain('- ui_dom:');
    expect(localIndex).not.toContain('- threads:');
    expect(localIndex).not.toContain('- agents:');
    expect(localIndex).not.toContain('- planning:');

    for (const globalOnlyPack of ['threads', 'agents', 'planning'] as const) {
      const inspectRes = inspectCapabilityPack(globalOnlyPack, threadLocalCtx);
      expect(inspectRes.ok).toBe(false);
      expect(inspectRes.errorCode).toBe(THREAD_SCOPE_RESTRICTED_ERROR_CODE);
    }

    const stageLocal = inspectCapabilityPack('stage', threadLocalCtx);
    expect(stageLocal.ok).toBe(true);
    const stageOps = (stageLocal.data as { operations: Array<{ operation: string }> }).operations.map(
      (o) => o.operation
    );
    expect(stageOps).toEqual(['get_stage', 'capture_visual_sight']);

    const dockLocal = inspectCapabilityPack('dock', threadLocalCtx);
    expect(dockLocal.ok).toBe(true);
    const dockOps = (dockLocal.data as { operations: Array<{ operation: string }> }).operations.map(
      (o) => o.operation
    );
    expect(dockOps).toEqual([
      'open_panel',
      'close_panel',
      'focus_panel',
      'toggle_dock',
      'open_transcript',
    ]);

    const codeOps = (inspectCapabilityPack('code_panes', threadLocalCtx).data as {
      operations: Array<{ operation: string }>;
    }).operations.map((o) => o.operation);
    expect(codeOps).toEqual(['run_check', 'read_diff']);

    const uiDomOps = (inspectCapabilityPack('ui_dom', threadLocalCtx).data as {
      operations: Array<{ operation: string }>;
    }).operations.map((o) => o.operation);
    expect(uiDomOps).toEqual(['inspect_elements', 'guide', 'clear_guide']);

    // Execution guards in thread_local
    const allowedStage = await executeCapabilityOperation('stage', 'get_stage', {}, threadLocalCtx);
    expect(allowedStage.ok).toBe(true);

    const blockedThreadOp = await executeCapabilityOperation(
      'threads',
      'open',
      { threadId: 'other-thread' },
      threadLocalCtx
    );
    expect(blockedThreadOp.ok).toBe(false);
    expect(blockedThreadOp.errorCode).toBe(THREAD_SCOPE_RESTRICTED_ERROR_CODE);

    const blockedSidebar = await executeCapabilityOperation(
      'dock',
      'toggle_sidebar',
      { visible: false },
      threadLocalCtx
    );
    expect(blockedSidebar.ok).toBe(false);
    expect(blockedSidebar.errorCode).toBe(THREAD_SCOPE_RESTRICTED_ERROR_CODE);

    const blockedAgents = await executeCapabilityOperation(
      'agents',
      'list_running',
      {},
      threadLocalCtx
    );
    expect(blockedAgents.ok).toBe(false);
    expect(blockedAgents.errorCode).toBe(THREAD_SCOPE_RESTRICTED_ERROR_CODE);
  });
});
