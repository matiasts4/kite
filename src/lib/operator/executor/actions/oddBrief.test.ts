import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../../ipc';
import * as ipcCore from '../../../ipc/core';
import * as agentsIpc from '../../../ipc/agents';
import * as agentHomeIpc from '../../../ipc/agentHome';
import { ARGOS_PRIMARY_AGENT_ID } from '../../argosIdentity';
import { appOperatorController } from '../../appOperatorController';
import { dispatchOperatorCommand } from '../../operatorBrain';
import { DEFAULT_OPERATOR_CONFIG, saveArgosMemoryNotes, saveOperatorConfig } from '../../operatorConfig';
import {
  detectVoiceBriefOrReminderIntent,
  parseVoiceReminderRequest,
} from './oddBrief';

vi.mock('../../../ipc/core', async () => {
  const actual = await vi.importActual<typeof import('../../../ipc/core')>('../../../ipc/core');
  return {
    ...actual,
    invokeCommand: vi.fn(),
  };
});

vi.mock('../../../ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../ipc')>('../../../ipc');
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
  };
});

vi.mock('../../../ipc/agents', async () => {
  const actual = await vi.importActual<typeof import('../../../ipc/agents')>('../../../ipc/agents');
  return {
    ...actual,
    loadAgentMind: vi.fn(),
    writeAgentMemory: vi.fn(),
  };
});

vi.mock('../../../ipc/agentHome', async () => {
  const actual = await vi.importActual<typeof import('../../../ipc/agentHome')>('../../../ipc/agentHome');
  return {
    ...actual,
    loadAgentSoul: vi.fn(),
  };
});

describe('oddBrief voice integration (Findings #4 & #7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ipcCore.invokeCommand).mockReset();
    localStorage.clear();
    saveOperatorConfig({ ...DEFAULT_OPERATOR_CONFIG, activeProvider: 'local' });
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(agentsIpc.loadAgentMind).mockResolvedValue({
      schemaVersion: 1,
      agentId: ARGOS_PRIMARY_AGENT_ID,
      memory: '# Argos Memory\n- Keeps clean ODD slices.\n',
      user: 'Name: Builder\nPreferredLanguage: es\n',
      skills: [],
      memoryUpdatedAtUnixMs: 100,
      userUpdatedAtUnixMs: 100,
      memoryRevision: 'mem-rev-1',
      userRevision: 'user-rev-1',
      readIssues: [],
    });
    vi.mocked(agentHomeIpc.loadAgentSoul).mockResolvedValue({
      schemaVersion: 1,
      agentId: ARGOS_PRIMARY_AGENT_ID,
      soul: 'I am Argos, the single voice of Kite Code.',
      revision: 'soul-rev-1',
      updatedAtUnixMs: 100,
      readIssue: null,
    });
    vi.mocked(agentsIpc.writeAgentMemory).mockResolvedValue({
      schemaVersion: 1,
      agentId: ARGOS_PRIMARY_AGENT_ID,
      memory: '# Argos Memory\n- Keeps clean ODD slices.\n- Always run targeted Vitest\n',
      user: 'Name: Builder\nPreferredLanguage: es\n',
      skills: [],
      memoryUpdatedAtUnixMs: 200,
      userUpdatedAtUnixMs: 100,
      memoryRevision: 'mem-rev-2',
      userRevision: 'user-rev-1',
      readIssues: [],
    });
  });

  it('detects brief and reminder intents without hijacking terminal summaries', () => {
    expect(detectVoiceBriefOrReminderIntent('dame el resumen de hoy')).toBe('brief');
    expect(detectVoiceBriefOrReminderIntent('qué hizo cada agente')).toBe('brief');
    expect(detectVoiceBriefOrReminderIntent('recordame mañana a las 10 revisar el PR')).toBe('reminder');
    expect(detectVoiceBriefOrReminderIntent('Léeme el resumen de la terminal 2')).toBeNull();
    expect(parseVoiceReminderRequest('recordame mañana a las 10 revisar el PR')).toEqual({
      title: 'revisar el PR',
      when: 'mañana a las 10',
    });
  });

  it('loads Argos mind (soulText/memoryText/userText) during voice turns and syncs saved memory notes to writeAgentMemory', async () => {
    const mind = await appOperatorController.loadArgosVoiceMindContext();
    expect(mind.soulText).toContain('I am Argos, the single voice of Kite Code.');
    expect(mind.memoryText).toContain('Keeps clean ODD slices');
    expect(mind.userText).toContain('PreferredLanguage: es');

    const instructions = await appOperatorController.buildVoiceSystemInstructions();
    expect(instructions).toContain('I am Argos, the single voice of Kite Code.');
    expect(instructions).toContain('Keeps clean ODD slices');
    expect(instructions).toContain('PreferredLanguage: es');

    saveArgosMemoryNotes([
      {
        id: 'note-voice-1',
        content: 'Always run targeted Vitest',
        createdAt: new Date().toISOString(),
      },
    ]);

    await vi.waitFor(() => {
      expect(agentsIpc.writeAgentMemory).toHaveBeenCalledWith(
        ARGOS_PRIMARY_AGENT_ID,
        'memory',
        expect.stringContaining('Always run targeted Vitest'),
        'structured',
        'mem-rev-1',
        true,
      );
    });
  });

  it('routes voice brief intent through fetchArgosBriefForVoice and narrates the result', async () => {
    vi.mocked(ipcCore.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'get_argos_brief') {
        return {
          period: 'on_demand',
          generatedAtUnixMs: Date.now(),
          argosAgentId: ARGOS_PRIMARY_AGENT_ID,
          donePerAgent: [
            {
              agentId: 'orion',
              agentName: 'Orion',
              completedItems: [],
              autonomousActions: [],
              totalDoneCount: 3,
            },
          ],
          readyToReview: [{ id: 'm1', title: 'Voice brief', scope: 'S2', host: 'local', spentUsd: 0.2, spentTokens: 5000, updatedAtUnixMs: Date.now() }],
          needsYouBatch: [],
          pendingItems: {
            openOddTasks: [],
            openNeedsYouCount: 0,
            unmergedMandateBranches: [],
            dirtyGitWorkspaces: [],
            totalCount: 1,
          },
          routedItems: [],
          reminders: [],
          costSpent: {
            freeLaneTodayUsd: 0.1,
            freeLaneTodayTokens: 1000,
            freeLaneTodayMinutes: 1,
            freeLaneDailyLimitUsd: 2,
            freeLaneExhausted: false,
            mandatesSpentUsd: 0.2,
            mandatesSpentTokens: 5000,
            mandatesSpentMinutes: 4,
            totalUsd: 0.3,
            totalTokens: 6000,
          },
        };
      }
      return null;
    });

    const res = await dispatchOperatorCommand('dame el resumen de hoy');
    expect(ipcCore.invokeCommand).toHaveBeenCalledWith('get_argos_brief', { period: 'on_demand' });
    expect(res.reply).toContain('Orion: 3');
    expect(res.reply).toContain('1 listo para revisar');
    expect(res.executionResults?.[0]?.status).toBe('success');

    const resAgents = await dispatchOperatorCommand('qué hizo cada agente');
    expect(ipcCore.invokeCommand).toHaveBeenCalledWith('get_argos_brief', { period: 'on_demand' });
    expect(resAgents.reply).toContain('Orion: 3');
  });

  it('routes voice reminder intent through createArgosReminderFromVoice and narrates confirmation', async () => {
    vi.mocked(ipcCore.invokeCommand).mockImplementation(async (cmd: string, payload?: any) => {
      if (cmd === 'create_argos_reminder') {
        return {
          reminder: {
            id: 'rem-voice-1',
            ownerThreadId: 'argos-voice',
            kind: payload?.kind ?? 'time',
            title: payload?.title ?? 'revisar el PR',
            message: payload?.message ?? 'revisar el PR',
            tier: payload?.tier ?? 'now',
            status: 'pending',
            createdAtUnixMs: Date.now(),
            updatedAtUnixMs: Date.now(),
          },
        };
      }
      return null;
    });

    const res = await dispatchOperatorCommand('recordame mañana a las 10 revisar el PR');
    expect(ipcCore.invokeCommand).toHaveBeenCalledWith(
      'create_argos_reminder',
      expect.objectContaining({
        kind: 'time',
        title: 'revisar el PR',
        when: 'mañana a las 10',
      }),
    );
    expect(res.reply).toContain('agendé el recordatorio');
    expect(res.reply).toContain('revisar el PR');
  });

  it('lists and authorizes/declines proposed mandates by voice (Finding #4)', async () => {
    const proposedMandate = {
      id: 'man-voice-1',
      title: 'Notification tiers',
      scope: 'Implement notification tiers',
      lane: 'proposal',
      linkedOdd: 'odd/tasks/argos.md',
      budgetTokens: 50000,
      budgetMinutes: 15,
      budgetUsd: 1.5,
      spentTokens: 0,
      spentMinutes: 0,
      spentUsd: 0,
      host: 'local',
      status: 'proposed',
      estimatedCostUsd: 0.4,
      estimatedTokens: 12000,
      estimatedMinutes: 6,
      createdAtUnixMs: 1000,
      updatedAtUnixMs: 1000,
    };

    vi.mocked(ipcCore.invokeCommand).mockImplementation(async (cmd: string, payload?: any) => {
      if (cmd === 'list_mandates') {
        return { mandates: [proposedMandate] };
      }
      if (cmd === 'approve_mandate') {
        return { mandate: { ...proposedMandate, id: payload?.id, status: 'active' } };
      }
      if (cmd === 'reject_mandate') {
        return { mandate: { ...proposedMandate, id: payload?.id, status: 'canceled' } };
      }
      return null;
    });

    const listRes = await dispatchOperatorCommand('qué mandatos hay pendientes');
    expect(ipcCore.invokeCommand).toHaveBeenCalledWith('list_mandates', {});
    expect(listRes.reply).toContain('Notification tiers');

    const approveRes = await dispatchOperatorCommand('autoriza el mandato Notification tiers');
    expect(ipcCore.invokeCommand).toHaveBeenCalledWith('approve_mandate', { id: 'man-voice-1' });
    expect(approveRes.reply).toContain('autoricé el mandato');
    expect(approveRes.reply).toContain('Notification tiers');

    const rejectRes = await dispatchOperatorCommand('rechaza el mandato Notification tiers');
    expect(ipcCore.invokeCommand).toHaveBeenCalledWith('reject_mandate', { id: 'man-voice-1' });
    expect(rejectRes.reply).toContain('rechacé el mandato');
  });
});
