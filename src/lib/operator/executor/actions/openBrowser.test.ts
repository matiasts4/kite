import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_VOICE_CONTROL_EVENT } from '../../../../components/views/browser/useBrowserStageSync';
import * as ipc from '../../../ipc';
import * as terminalLinkNav from '../../../terminalLinkNav';
import {
  getLiveStageSnapshot,
  publishStageSnapshot,
  resetStageSnapshotForTests,
} from '../../context/stageSnapshot';
import type { TurnContext } from '../../contract';
import * as uiBus from '../ui-bus';
import {
  executeBrowserControlModeAction,
  executeOpenBrowserAction,
} from './openBrowser';
import * as spawnSubagent from './spawnSubagent';

describe('openBrowser — Scoped RightDock Choreography & Atomic Takeover/Resume', () => {
  beforeEach(() => {
    resetStageSnapshotForTests();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    resetStageSnapshotForTests();
    vi.restoreAllMocks();
  });

  it('blocks specialist tier with director_scope_restricted', async () => {
    const receipt = await executeOpenBrowserAction(
      { url: 'http://localhost:5173' },
      0,
      {
        voiceAuthorityTier: 'specialist',
        boundAgentId: 'agent-worker-1',
      } as TurnContext
    );

    expect(receipt.ok).toBe(false);
    expect(receipt.errorCode).toBe('director_scope_restricted');
  });

  it('allows thread_local voice mode, requests right-dock placement, and binds QA subagent to (threadId, surfaceId)', async () => {
    const sendSpy = vi.spyOn(uiBus, 'sendUiRequest').mockResolvedValue({
      reqId: 'req-1',
      ok: true,
      data: { panel: 'browser', operation: 'open', surfaceId: 'surf-qa-9' },
    });
    const spawnSpy = vi.spyOn(spawnSubagent, 'executeSpawnSubagentAction').mockResolvedValue({
      actionIdx: 1,
      type: 'spawn_subagent',
      ok: true,
      summaryEs: 'Subagente lanzado.',
      spokenSummaryEs: 'Subagente lanzado.',
      data: { id: 'sub-1', role: 'browser' },
    });

    const receipt = await executeOpenBrowserAction(
      { url: 'localhost:5173', qaTask: 'Verificar el header principal' },
      0,
      {
        voiceAuthorityTier: 'thread_local',
        boundThreadId: 'thr-123',
        workspaceId: 'ws-1',
      } as TurnContext
    );

    expect(receipt.ok).toBe(true);
    expect(receipt.data).toMatchObject({
      url: 'http://localhost:5173',
      embedded: true,
      placement: 'right-dock',
      surfaceId: 'surf-qa-9',
    });
    expect(sendSpy).toHaveBeenCalledWith(
      'control-dock',
      expect.objectContaining({
        operation: 'open',
        panel: 'browser',
        region: 'right-dock',
        placement: 'right-dock',
        focusOnNavigation: false,
        threadId: 'thr-123',
        url: 'http://localhost:5173',
      }),
      expect.any(Object)
    );
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    const spawnedTask = spawnSpy.mock.calls[0][0].task;
    expect(spawnedTask).toContain('Target surfaceId: surf-qa-9');
    expect(spawnedTask).toContain('Bound threadId: thr-123');
    expect(spawnedTask).toContain('Verificar el header principal');
    expect(getLiveStageSnapshot().browserSurfaceId).toBe('surf-qa-9');
  });

  it('falls back to openBrowserInRightDock with right-dock placement when UI bus has no receiver', async () => {
    vi.spyOn(uiBus, 'sendUiRequest').mockResolvedValue({
      reqId: 'req-2',
      ok: false,
      reason: 'sin-receptor',
    });
    const dockSpy = vi.spyOn(terminalLinkNav, 'openBrowserInRightDock').mockImplementation(() => {});

    const receipt = await executeOpenBrowserAction(
      { url: 'http://localhost:3000' },
      0,
      { voiceAuthorityTier: 'argos_global', boundThreadId: 'thr-abc' } as TurnContext
    );

    expect(receipt.ok).toBe(true);
    expect(dockSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'http://localhost:3000',
        threadId: 'thr-abc',
        placement: 'right-dock',
        focusOnNavigation: false,
      })
    );
  });

  it('dispatches atomic BROWSER_VOICE_CONTROL_EVENT on takeover/resume outside Tauri and updates stage snapshot', async () => {
    vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(false);
    publishStageSnapshot({
      browserSurfaceId: 'surf-live-1',
      browserUrl: 'http://localhost:5173',
      browserAgentControlled: true,
      browserTakeoverRequested: false,
    });

    const received: Array<{ action: string; surfaceId?: string }> = [];
    const listener = (event: Event) => {
      received.push((event as CustomEvent<{ action: string; surfaceId?: string }>).detail);
    };
    window.addEventListener(BROWSER_VOICE_CONTROL_EVENT, listener);

    const takeoverReceipt = await executeBrowserControlModeAction(
      'takeover',
      undefined,
      0,
      { voiceAuthorityTier: 'thread_local', boundThreadId: 'thr-1' } as TurnContext
    );
    expect(takeoverReceipt.ok).toBe(true);
    expect(getLiveStageSnapshot().browserAgentControlled).toBe(false);
    expect(getLiveStageSnapshot().browserTakeoverRequested).toBe(true);

    const resumeReceipt = await executeBrowserControlModeAction(
      'resume',
      'surf-live-1',
      1,
      { voiceAuthorityTier: 'thread_local', boundThreadId: 'thr-1' } as TurnContext
    );
    expect(resumeReceipt.ok).toBe(true);
    expect(getLiveStageSnapshot().browserAgentControlled).toBe(true);
    expect(getLiveStageSnapshot().browserTakeoverRequested).toBe(false);

    window.removeEventListener(BROWSER_VOICE_CONTROL_EVENT, listener);
    expect(received).toEqual([
      { action: 'takeover', surfaceId: 'surf-live-1' },
      { action: 'resume', surfaceId: 'surf-live-1' },
    ]);
  });

  it('calls native IPC takeover/resume in Tauri mode and blocks specialist tier', async () => {
    const blocked = await executeBrowserControlModeAction(
      'takeover',
      'surf-1',
      0,
      { voiceAuthorityTier: 'specialist', boundAgentId: 'agent-1' } as TurnContext
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.errorCode).toBe('director_scope_restricted');

    vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    const takeoverSpy = vi
      .spyOn(ipc, 'takeoverBrowserSurface')
      .mockResolvedValue({ surfaceId: 'surf-1' } as never);
    const resumeSpy = vi
      .spyOn(ipc, 'resumeBrowserSurface')
      .mockResolvedValue({ surfaceId: 'surf-1' } as never);

    const t = await executeBrowserControlModeAction(
      'takeover',
      'surf-1',
      0,
      { voiceAuthorityTier: 'argos_global', boundThreadId: 'thr-7' } as TurnContext
    );
    const r = await executeBrowserControlModeAction(
      'resume',
      'surf-1',
      1,
      { voiceAuthorityTier: 'argos_global', boundThreadId: 'thr-7' } as TurnContext
    );

    expect(t.ok).toBe(true);
    expect(r.ok).toBe(true);
    expect(takeoverSpy).toHaveBeenCalledWith('surf-1');
    expect(resumeSpy).toHaveBeenCalledWith('surf-1', 'thr-7');
  });

  it('fails cleanly when no active browser surfaceId is available', async () => {
    const receipt = await executeBrowserControlModeAction(
      'takeover',
      undefined,
      0,
      { voiceAuthorityTier: 'thread_local' } as TurnContext
    );
    expect(receipt.ok).toBe(false);
    expect(receipt.error).toBe('missing_browser_surface');
  });
});
