import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildScopeRestrictedReceipt,
  DIRECTOR_RESTRICTED_ERROR_CODE,
  isArgosDirectorAuthorized,
  isCapabilityScopeAuthorized,
  isThreadLocalViewAuthorized,
  resolveVoiceAuthorityTier,
  THREAD_SCOPE_RESTRICTED_ERROR_CODE,
} from './authority';
import { ARGOS_PRIMARY_AGENT_ID } from '../argosIdentity';
import {
  executeControlDockAction,
  executeControlThreadLayoutAction,
} from '../executor/actions/directorControls';
import { executeSwitchWorkspaceAction } from '../executor/actions/switchWorkspace';
import { executeNavigateViewAction } from '../executor/actions/workspaceOps';
import { sendUiAck, type UiBusRequestPayload } from '../executor/ui-bus';

vi.mock('../../ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ipc')>();
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => false),
    invokeCommand: vi.fn(async () => ({})),
  };
});

describe('3-tier voice view authority (argos_global | thread_local | specialist)', () => {
  const threadLocalCtx = {
    workspaceId: 'ws-1',
    boundThreadId: 'thread-abc',
    directorMode: false,
    voiceAuthorityTier: 'thread_local' as const,
  };

  const specialistCtx = {
    workspaceId: 'ws-1',
    boundAgentId: 'agent-sentinel',
    boundAgentName: 'Sentinel',
  };

  const argosGlobalCtx = {
    workspaceId: 'ws-1',
    boundAgentId: ARGOS_PRIMARY_AGENT_ID,
    directorMode: true,
    directorAuthorized: true,
    voiceAuthorityTier: 'argos_global' as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolves all three authority tiers deterministically', () => {
    expect(resolveVoiceAuthorityTier(undefined)).toBe('argos_global');
    expect(resolveVoiceAuthorityTier(argosGlobalCtx)).toBe('argos_global');
    expect(resolveVoiceAuthorityTier(threadLocalCtx)).toBe('thread_local');
    expect(
      resolveVoiceAuthorityTier({
        workspaceId: 'ws-1',
        boundThreadId: 'thread-xyz',
        directorMode: false,
      })
    ).toBe('thread_local');
    expect(resolveVoiceAuthorityTier(specialistCtx)).toBe('specialist');
    expect(
      resolveVoiceAuthorityTier({
        workspaceId: 'ws-1',
        boundAgentId: 'agent-sentinel',
        voiceAuthorityTier: 'argos_global',
      })
    ).toBe('specialist');
  });

  it('enforces scope matrix across argos_global, thread_local, and specialist', () => {
    expect(isArgosDirectorAuthorized(argosGlobalCtx)).toBe(true);
    expect(isThreadLocalViewAuthorized(argosGlobalCtx)).toBe(true);
    expect(isCapabilityScopeAuthorized('argos_global', argosGlobalCtx)).toBe(true);
    expect(isCapabilityScopeAuthorized('thread_local', argosGlobalCtx)).toBe(true);

    expect(isArgosDirectorAuthorized(threadLocalCtx)).toBe(false);
    expect(isThreadLocalViewAuthorized(threadLocalCtx)).toBe(true);
    expect(isCapabilityScopeAuthorized('argos_global', threadLocalCtx)).toBe(false);
    expect(isCapabilityScopeAuthorized('thread_local', threadLocalCtx)).toBe(true);

    expect(isArgosDirectorAuthorized(specialistCtx)).toBe(false);
    expect(isThreadLocalViewAuthorized(specialistCtx)).toBe(false);
    expect(isCapabilityScopeAuthorized('argos_global', specialistCtx)).toBe(false);
    expect(isCapabilityScopeAuthorized('thread_local', specialistCtx)).toBe(false);

    expect(buildScopeRestrictedReceipt('navigate_view', threadLocalCtx).errorCode).toBe(
      THREAD_SCOPE_RESTRICTED_ERROR_CODE
    );
    expect(buildScopeRestrictedReceipt('navigate_view', specialistCtx).errorCode).toBe(
      DIRECTOR_RESTRICTED_ERROR_CODE
    );
  });

  it('allows thread_local dock control for right-dock thread panels and blocks left-sidebar and global panels', async () => {
    const onReq = (e: Event) => {
      const detail = (e as CustomEvent<UiBusRequestPayload>).detail;
      sendUiAck({ reqId: detail.reqId, ok: true, data: detail.payload });
    };
    window.addEventListener('kite:op-request', onReq);
    try {
      for (const panel of [
        'browser',
        'files',
        'diffs',
        'terminal',
        'voice-transcript',
        'show',
        'odd-tracker',
        'agents',
      ]) {
        const res = await executeControlDockAction(
          { operation: 'open', panel, region: 'right-dock' },
          0,
          threadLocalCtx
        );
        expect(res.ok).toBe(true);
      }

      const toggleBottom = await executeControlDockAction(
        { operation: 'toggle_dock', region: 'bottom-drawer', visible: true },
        0,
        threadLocalCtx
      );
      expect(toggleBottom.ok).toBe(true);

      const sidebarBlocked = await executeControlDockAction(
        { operation: 'toggle_dock', region: 'left-sidebar', visible: false },
        0,
        threadLocalCtx
      );
      expect(sidebarBlocked.ok).toBe(false);
      expect(sidebarBlocked.errorCode).toBe(THREAD_SCOPE_RESTRICTED_ERROR_CODE);

      for (const globalPanel of ['tasks', 'quotas', 'skills', 'project-roadmap', 'prompts']) {
        const res = await executeControlDockAction(
          { operation: 'open', panel: globalPanel, region: 'right-dock' },
          0,
          threadLocalCtx
        );
        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe(THREAD_SCOPE_RESTRICTED_ERROR_CODE);
      }

      const specialistBlocked = await executeControlDockAction(
        { operation: 'open', panel: 'browser', region: 'right-dock' },
        0,
        specialistCtx
      );
      expect(specialistBlocked.ok).toBe(false);
      expect(specialistBlocked.errorCode).toBe(DIRECTOR_RESTRICTED_ERROR_CODE);
    } finally {
      window.removeEventListener('kite:op-request', onReq);
    }
  });

  it('blocks thread_local on control_thread_layout, navigate_view, and switch_workspace', async () => {
    const uiDispatched = vi.fn();
    window.addEventListener('kite:op-request', uiDispatched);
    try {
      const layoutRes = await executeControlThreadLayoutAction(
        { operation: 'open', threadId: 'other-thread' },
        0,
        threadLocalCtx
      );
      expect(layoutRes.ok).toBe(false);
      expect(layoutRes.errorCode).toBe(THREAD_SCOPE_RESTRICTED_ERROR_CODE);

      const navRes = await executeNavigateViewAction(
        { type: 'navigate_view', view: 'tasks' },
        0,
        threadLocalCtx
      );
      expect(navRes.ok).toBe(false);
      expect(navRes.errorCode).toBe(THREAD_SCOPE_RESTRICTED_ERROR_CODE);

      const switchRes = await executeSwitchWorkspaceAction(
        { type: 'switch_workspace', workspaceQuery: 'other-repo' },
        0,
        threadLocalCtx
      );
      expect(switchRes.ok).toBe(false);
      expect(switchRes.errorCode).toBe(THREAD_SCOPE_RESTRICTED_ERROR_CODE);

      expect(uiDispatched).not.toHaveBeenCalled();

      const specialistSwitch = await executeSwitchWorkspaceAction(
        { type: 'switch_workspace', workspaceQuery: 'other-repo' },
        0,
        specialistCtx
      );
      expect(specialistSwitch.ok).toBe(false);
      expect(specialistSwitch.errorCode).toBe(DIRECTOR_RESTRICTED_ERROR_CODE);
    } finally {
      window.removeEventListener('kite:op-request', uiDispatched);
    }
  });
});
