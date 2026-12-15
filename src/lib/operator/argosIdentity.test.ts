import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../ipc';
import * as agentsIpc from '../ipc/agents';
import * as agentHomeIpc from '../ipc/agentHome';
import {
  ARGOS_PRIMARY_AGENT_ID,
  getArgosPrimaryIdentity,
  isArgosPrimaryAgentId,
  isSpecialistBoundAgent,
  loadArgosMindContext,
  syncArgosMemoryToAgentMind,
} from './argosIdentity';
import {
  buildArgosSystemInstructions,
  buildArgosSystemInstructionsWithMind,
  DEFAULT_ARGOS_PERSONA,
  saveArgosMemoryNotes,
} from './config/persona';
import { DEFAULT_OPERATOR_CONFIG } from './operatorConfig';

vi.mock('../ipc', async () => {
  const actual = await vi.importActual<typeof import('../ipc')>('../ipc');
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => false),
    invokeCommand: vi.fn(),
  };
});

vi.mock('../ipc/agents', async () => {
  const actual = await vi.importActual<typeof import('../ipc/agents')>('../ipc/agents');
  return {
    ...actual,
    loadAgentMind: vi.fn(),
    writeAgentMemory: vi.fn(),
  };
});

vi.mock('../ipc/agentHome', async () => {
  const actual = await vi.importActual<typeof import('../ipc/agentHome')>('../ipc/agentHome');
  return {
    ...actual,
    loadAgentSoul: vi.fn(),
  };
});

describe('argosIdentity (S1 — one identity, two bodies)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(false);
  });

  it('exports the canonical ARGOS_PRIMARY_AGENT_ID matching Rust seed and primary identity metadata', () => {
    expect(ARGOS_PRIMARY_AGENT_ID).toBe('a1111111-1111-4111-8111-111111111111');
    const identity = getArgosPrimaryIdentity();
    expect(identity.agentId).toBe(ARGOS_PRIMARY_AGENT_ID);
    expect(identity.name).toBe('Argos');
    expect(identity.isPrimary).toBe(true);
    expect(identity.nonDeletable).toBe(true);
  });

  it('degrades gracefully outside Tauri when loading and syncing Argos mind memory', async () => {
    saveArgosMemoryNotes([
      {
        id: 'note-1',
        content: 'Builder prefers Spanish brief replies',
        createdAt: '2026-12-12T10:00:00.000Z',
      },
    ]);

    const ctx = await loadArgosMindContext();
    expect(ctx.agentId).toBe(ARGOS_PRIMARY_AGENT_ID);
    expect(ctx.source).toBe('local');
    expect(ctx.memoryText).toContain('Builder prefers Spanish brief replies');
    expect(agentsIpc.loadAgentMind).not.toHaveBeenCalled();

    const synced = await syncArgosMemoryToAgentMind('Prefer concise diffs');
    expect(synced.syncedToBackend).toBe(false);
    expect(synced.agentId).toBe(ARGOS_PRIMARY_AGENT_ID);
  });

  it('bridges loadArgosMindContext and syncArgosMemoryToAgentMind to agent_mind in Tauri', async () => {
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(agentHomeIpc.loadAgentSoul).mockResolvedValue({
      schemaVersion: 1,
      agentId: ARGOS_PRIMARY_AGENT_ID,
      soul: 'I am Argos, Chief Orchestrator.',
      revision: 'rev-s1',
      updatedAtUnixMs: 123,
      readIssue: null,
    });
    vi.mocked(agentsIpc.loadAgentMind).mockResolvedValue({
      schemaVersion: 1,
      agentId: ARGOS_PRIMARY_AGENT_ID,
      memory: '# Argos Memory\n- Keeps release lane clean.\n',
      user: 'Name: Builder\nLanguage: es\n',
      skills: [],
      memoryUpdatedAtUnixMs: 123,
      userUpdatedAtUnixMs: 123,
      memoryRevision: 'rev-1',
      userRevision: 'rev-u1',
      readIssues: [],
    });
    vi.mocked(agentsIpc.writeAgentMemory).mockResolvedValue({
      schemaVersion: 1,
      agentId: ARGOS_PRIMARY_AGENT_ID,
      memory: '# Argos Memory\n- Keeps release lane clean.\n- New voice preference\n',
      user: 'Name: Builder\nLanguage: es\n',
      skills: [],
      memoryUpdatedAtUnixMs: 124,
      userUpdatedAtUnixMs: 123,
      memoryRevision: 'rev-2',
      userRevision: 'rev-u1',
      readIssues: [],
    });

    const loaded = await loadArgosMindContext();
    expect(agentsIpc.loadAgentMind).toHaveBeenCalledWith(ARGOS_PRIMARY_AGENT_ID);
    expect(agentHomeIpc.loadAgentSoul).toHaveBeenCalledWith(ARGOS_PRIMARY_AGENT_ID);
    expect(loaded.source).toBe('agent_mind');
    expect(loaded.soulText).toContain('Chief Orchestrator');
    expect(loaded.memoryText).toContain('Keeps release lane clean');
    expect(loaded.userText).toContain('Language: es');

    const prompt = await buildArgosSystemInstructionsWithMind({
      ...DEFAULT_OPERATOR_CONFIG,
      persona: DEFAULT_ARGOS_PERSONA,
    });
    expect(prompt).toContain('Chief Orchestrator');
    expect(prompt).toContain('Keeps release lane clean');
    expect(prompt).toContain('Language: es');

    const synced = await syncArgosMemoryToAgentMind('New voice preference');
    expect(agentsIpc.writeAgentMemory).toHaveBeenCalledWith(
      ARGOS_PRIMARY_AGENT_ID,
      'memory',
      expect.stringContaining('New voice preference'),
      'structured',
      'rev-1',
      true
    );
    expect(synced.syncedToBackend).toBe(true);
    expect(synced.revision).toBe('rev-2');
  });

  it('includes primary Argos agent identity in buildArgosSystemInstructions', () => {
    const prompt = buildArgosSystemInstructions({
      ...DEFAULT_OPERATOR_CONFIG,
      persona: DEFAULT_ARGOS_PERSONA,
    });
    expect(prompt).toContain('Argos');
    expect(prompt).toContain(ARGOS_PRIMARY_AGENT_ID);
  });

  it('distinguishes Argos primary identity from specialist bound agents', () => {
    expect(isArgosPrimaryAgentId(ARGOS_PRIMARY_AGENT_ID)).toBe(true);
    expect(isArgosPrimaryAgentId(`  ${ARGOS_PRIMARY_AGENT_ID}  `)).toBe(true);
    expect(isArgosPrimaryAgentId('agent-sentinel')).toBe(false);
    expect(isArgosPrimaryAgentId(null)).toBe(false);

    expect(isSpecialistBoundAgent(ARGOS_PRIMARY_AGENT_ID)).toBe(false);
    expect(isSpecialistBoundAgent(` ${ARGOS_PRIMARY_AGENT_ID} `)).toBe(false);
    expect(isSpecialistBoundAgent('')).toBe(false);
    expect(isSpecialistBoundAgent('   ')).toBe(false);
    expect(isSpecialistBoundAgent(null)).toBe(false);
    expect(isSpecialistBoundAgent(undefined)).toBe(false);
    expect(isSpecialistBoundAgent('agent-sentinel')).toBe(true);
  });
});
