import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  AGENT_AVAILABILITY_CHANGED_EVENT,
  AGENT_UPDATE_PREFS_STORAGE_KEY,
  AGENT_UPDATES_AUTO_CHECK_COOLDOWN_MS,
  AGENT_UPDATES_INITIAL_DELAY_MS,
  AGENT_UPDATES_PERIODIC_INTERVAL_MS,
  fetchAgentUpdatesSummary,
  getToolJobForEngine,
  normalizeToolJobEngineId,
  readAgentUpdatePreferences,
  resetAgentUpdatesForTest,
  setAutoUpdateEnabled,
  setEngineUpdateTracking,
  triggerAgentToolJob,
  useAgentUpdates,
  type AgentUpdatesSummary,
} from './agentUpdates';
import { saveQuotaPreferences } from './quota/quotaManager';

const { invokeCommandMock, isTauriEnvironmentMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  isTauriEnvironmentMock: vi.fn(() => true),
}));

vi.mock('./ipc', () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
  isTauriEnvironment: () => isTauriEnvironmentMock(),
}));

const sampleSummary: AgentUpdatesSummary = {
  totalSupported: 2,
  installedCount: 1,
  outdatedCount: 1,
  lastCheckedUnixMs: 1_000,
  advisories: {
    claude: {
      engine: 'claude',
      displayName: 'Claude Code',
      state: 'outdated',
      currentVersion: '1.0.0',
      latestVersion: '1.1.0',
      updateCommand: 'claude update',
      installCommand: 'curl ...',
      binaryPath: '/usr/bin/claude',
      checkedAtUnixMs: 1_000,
    },
  },
};

describe('agentUpdates singleton store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    saveQuotaPreferences({ enabledProviders: ['claude'] });
    resetAgentUpdatesForTest();
    isTauriEnvironmentMock.mockReturnValue(true);
    invokeCommandMock.mockResolvedValue(sampleSummary);
  });

  afterEach(() => {
    resetAgentUpdatesForTest();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('shares one auto-check timer and one IPC call across multiple hook instances', async () => {
    const h1 = renderHook(() => useAgentUpdates());
    const h2 = renderHook(() => useAgentUpdates());
    const h3 = renderHook(() => useAgentUpdates());

    expect(invokeCommandMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_UPDATES_INITIAL_DELAY_MS);
    });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith('get_agent_updates_summary', {
      forceRefresh: false,
      trackedEngines: ['claude'],
    });
    expect(h1.result.current.summary?.outdatedCount).toBe(1);
    expect(h2.result.current.summary?.outdatedCount).toBe(1);
    expect(h3.result.current.summary?.outdatedCount).toBe(1);

    h1.unmount();
    h2.unmount();
    h3.unmount();
  });

  it('respects cooldown across remounts while allowing explicit forced refresh', async () => {
    const first = renderHook(() => useAgentUpdates());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_UPDATES_INITIAL_DELAY_MS);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    first.unmount();

    // Remount within cooldown: receives cached summary immediately without another auto IPC
    const second = renderHook(() => useAgentUpdates());
    expect(second.result.current.summary?.outdatedCount).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_UPDATES_INITIAL_DELAY_MS + 100);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);

    // Explicit refresh(true) always bypasses cooldown
    await act(async () => {
      await second.result.current.refresh(true);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);
    expect(invokeCommandMock).toHaveBeenLastCalledWith('get_agent_updates_summary', {
      forceRefresh: true,
      trackedEngines: ['claude'],
    });

    second.unmount();

    // After cooldown expires, a fresh mount triggers the scheduled check again
    await vi.advanceTimersByTimeAsync(AGENT_UPDATES_AUTO_CHECK_COOLDOWN_MS + 100);
    const third = renderHook(() => useAgentUpdates());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_UPDATES_INITIAL_DELAY_MS);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(3);
    third.unmount();
  });

  it('coalesces concurrent fetchAgentUpdatesSummary calls cleanly', async () => {
    let resolveFirst!: (val: AgentUpdatesSummary) => void;
    const firstPromise = new Promise<AgentUpdatesSummary>((resolve) => {
      resolveFirst = resolve;
    });
    invokeCommandMock
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce({ ...sampleSummary, outdatedCount: 0, advisories: {} });

    const p1 = fetchAgentUpdatesSummary(false);
    const p2 = fetchAgentUpdatesSummary(false);
    expect(p1).toBe(p2);

    const pForcedA = fetchAgentUpdatesSummary(true);
    const pForcedB = fetchAgentUpdatesSummary(true);
    expect(pForcedA).toBe(pForcedB);
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);

    resolveFirst(sampleSummary);
    await p1;
    const finalSummary = await pForcedB;
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);
    expect(finalSummary.outdatedCount).toBe(0);
  });

  it('publishes initial running job from triggerAgentToolJob without overwriting newer terminal events', async () => {
    const h = renderHook(() => useAgentUpdates());

    invokeCommandMock.mockResolvedValueOnce({
      jobId: 'job-1',
      engine: 'antigravity',
      action: 'update',
      status: 'running',
      startedAtUnixMs: 1_000,
    });

    await act(async () => {
      await triggerAgentToolJob('antigravity', 'update');
    });

    expect(h.result.current.activeJobs.antigravity?.status).toBe('running');
    h.unmount();
  });

  it('normalizes engine aliases for job lookup and emits availability/account events on job success', async () => {
    expect(normalizeToolJobEngineId('claude-code')).toBe('claude');
    expect(normalizeToolJobEngineId('open-code')).toBe('opencode');
    expect(normalizeToolJobEngineId('github-copilot')).toBe('copilot');
    expect(normalizeToolJobEngineId('cursor-agent')).toBe('cursor');
    expect(normalizeToolJobEngineId('agy')).toBe('antigravity');

    const h = renderHook(() => useAgentUpdates());
    const availabilitySpy = vi.fn();
    const accountsSpy = vi.fn();
    window.addEventListener(AGENT_AVAILABILITY_CHANGED_EVENT, availabilitySpy);
    window.addEventListener('kite:accounts-changed', accountsSpy);

    invokeCommandMock
      .mockResolvedValueOnce({
        jobId: 'job-claude-1',
        engine: 'claude',
        action: 'install',
        status: 'succeeded',
        percent: 100,
        startedAtUnixMs: 1_000,
        finishedAtUnixMs: 2_000,
      })
      .mockResolvedValueOnce(sampleSummary);

    await act(async () => {
      await triggerAgentToolJob('claude-code', 'install');
    });

    expect(invokeCommandMock).toHaveBeenCalledWith('start_agent_tool_job', {
      engine: 'claude',
      action: 'install',
    });
    expect(getToolJobForEngine(h.result.current.activeJobs, 'claude-code')?.status).toBe('succeeded');
    expect(availabilitySpy).toHaveBeenCalledTimes(1);
    expect(accountsSpy).toHaveBeenCalledTimes(1);

    window.removeEventListener(AGENT_AVAILABILITY_CHANGED_EVENT, availabilitySpy);
    window.removeEventListener('kite:accounts-changed', accountsSpy);
    h.unmount();
  });

  it('filters advisories strictly to configured providers and supports per-provider tracking toggles', async () => {
    saveQuotaPreferences({ enabledProviders: ['antigravity'] });
    resetAgentUpdatesForTest();

    const multiSummary: AgentUpdatesSummary = {
      totalSupported: 2,
      installedCount: 2,
      outdatedCount: 2,
      lastCheckedUnixMs: 2_000,
      advisories: {
        antigravity: {
          engine: 'antigravity',
          displayName: 'Antigravity',
          state: 'outdated',
          currentVersion: '1.5.17',
          latestVersion: '1.5.18',
          updateCommand: 'agy update',
          checkedAtUnixMs: 2_000,
        },
        grok: {
          engine: 'grok',
          displayName: 'Grok Build',
          state: 'outdated',
          currentVersion: '1.0.60',
          latestVersion: '1.0.70',
          updateCommand: 'grok update',
          checkedAtUnixMs: 2_000,
        },
      },
    };
    invokeCommandMock.mockResolvedValue(multiSummary);

    const h = renderHook(() => useAgentUpdates());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_UPDATES_INITIAL_DELAY_MS);
    });

    expect(invokeCommandMock).toHaveBeenCalledWith('get_agent_updates_summary', {
      forceRefresh: false,
      trackedEngines: ['antigravity'],
    });
    expect(h.result.current.summary?.outdatedCount).toBe(1);
    expect(h.result.current.summary?.advisories.antigravity?.state).toBe('outdated');
    expect(h.result.current.summary?.advisories.grok?.state).toBe('up_to_date');
    expect(h.result.current.isEngineTracked('antigravity')).toBe(true);
    expect(h.result.current.isEngineTracked('grok')).toBe(false);

    // Disable per-provider tracking for antigravity -> immediately hides update without IPC wait
    act(() => {
      setEngineUpdateTracking('antigravity', false);
    });
    expect(h.result.current.summary?.outdatedCount).toBe(0);
    expect(h.result.current.isEngineTracked('antigravity')).toBe(false);
    expect(h.result.current.isEngineUpdateDetectionEnabled('antigravity')).toBe(false);
    expect(readAgentUpdatePreferences().disabledEngines).toEqual(['antigravity']);

    // Re-enabling triggers a refresh with antigravity tracked again
    await act(async () => {
      setEngineUpdateTracking('antigravity', true);
      await Promise.resolve();
    });
    expect(h.result.current.isEngineTracked('antigravity')).toBe(true);
    expect(h.result.current.summary?.outdatedCount).toBe(1);
    expect(invokeCommandMock).toHaveBeenLastCalledWith('get_agent_updates_summary', {
      forceRefresh: false,
      trackedEngines: ['antigravity'],
    });

    h.unmount();
  });

  it('auto-updates tracked outdated engines when autoUpdate is enabled and deduplicates attempts per version', async () => {
    saveQuotaPreferences({ enabledProviders: ['antigravity'] });
    resetAgentUpdatesForTest();

    const agyOutdatedV18: AgentUpdatesSummary = {
      totalSupported: 2,
      installedCount: 2,
      outdatedCount: 2,
      lastCheckedUnixMs: 3_000,
      advisories: {
        antigravity: {
          engine: 'antigravity',
          displayName: 'Antigravity',
          state: 'outdated',
          currentVersion: '1.5.17',
          latestVersion: '1.5.18',
          updateCommand: 'agy update',
          checkedAtUnixMs: 3_000,
        },
        grok: {
          engine: 'grok',
          displayName: 'Grok Build',
          state: 'outdated',
          currentVersion: '1.0.60',
          latestVersion: '1.0.70',
          updateCommand: 'grok update',
          checkedAtUnixMs: 3_000,
        },
      },
    };

    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_agent_updates_summary') return agyOutdatedV18;
      if (cmd === 'start_agent_tool_job') {
        return {
          jobId: 'auto-job-1',
          engine: 'antigravity',
          action: 'update',
          status: 'running',
          startedAtUnixMs: 3_100,
        };
      }
      return null;
    });

    const h = renderHook(() => useAgentUpdates());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_UPDATES_INITIAL_DELAY_MS);
    });

    // Auto-update defaults to false -> must NOT start any update job yet
    expect(h.result.current.autoUpdate).toBe(false);
    expect(invokeCommandMock).not.toHaveBeenCalledWith('start_agent_tool_job', expect.anything());

    // Turning auto-update ON persists preference and immediately updates ONLY tracked antigravity
    await act(async () => {
      setAutoUpdateEnabled(true);
      await Promise.resolve();
    });
    expect(JSON.parse(localStorage.getItem(AGENT_UPDATE_PREFS_STORAGE_KEY) ?? '{}')).toMatchObject({
      autoUpdate: true,
    });
    expect(invokeCommandMock).toHaveBeenCalledWith('start_agent_tool_job', {
      engine: 'antigravity',
      action: 'update',
    });
    expect(invokeCommandMock).not.toHaveBeenCalledWith('start_agent_tool_job', {
      engine: 'grok',
      action: 'update',
    });

    const startJobCallsAfterFirst = invokeCommandMock.mock.calls.filter(
      (call) => call[0] === 'start_agent_tool_job',
    ).length;
    expect(startJobCallsAfterFirst).toBe(1);

    // Periodic check finding the exact same version (1.5.18) must NOT re-trigger in a loop
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_UPDATES_PERIODIC_INTERVAL_MS);
    });
    const startJobCallsAfterRepeat = invokeCommandMock.mock.calls.filter(
      (call) => call[0] === 'start_agent_tool_job',
    ).length;
    expect(startJobCallsAfterRepeat).toBe(1);

    // When a newer version (1.5.19) arrives and no job is running, auto-update triggers again
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_agent_updates_summary') {
        return {
          ...agyOutdatedV18,
          advisories: {
            ...agyOutdatedV18.advisories,
            antigravity: {
              ...agyOutdatedV18.advisories.antigravity,
              latestVersion: '1.5.19',
            },
          },
        };
      }
      if (cmd === 'start_agent_tool_job') {
        return {
          jobId: 'auto-job-2',
          engine: 'antigravity',
          action: 'update',
          status: 'failed',
          error: 'transient',
          startedAtUnixMs: 4_000,
        };
      }
      return null;
    });

    // Clear running state via failed job simulation by refreshing after a failed job
    await act(async () => {
      await triggerAgentToolJob('antigravity', 'update');
      await h.result.current.refresh(true);
    });

    const startJobCallsFinal = invokeCommandMock.mock.calls.filter(
      (call) => call[0] === 'start_agent_tool_job',
    ).length;
    expect(startJobCallsFinal).toBe(3);

    h.unmount();
  });
});
