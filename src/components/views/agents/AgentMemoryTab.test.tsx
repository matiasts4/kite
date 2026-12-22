import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AgentMemoryTab, normalizeMemoryKey } from './AgentMemoryTab';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import type { AgentMindSnapshot } from './types';

const mockInvoke = vi.fn();
const mockLoadAgentMind = vi.fn();
const mockWriteAgentMemory = vi.fn();
const mockLoadAgentSoul = vi.fn();
const mockWriteAgentSoul = vi.fn();
const mockListAgentMemoryTopics = vi.fn();
const mockReadAgentMemoryTopic = vi.fn();
const mockWriteAgentMemoryTopic = vi.fn();
const mockDeleteAgentMemoryTopic = vi.fn();
const mockForgetAgentMemoryFact = vi.fn();
const mockComputeAgentMindTurnDelta = vi.fn();
const mockListAgentJournalEntries = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock('../../../lib/ipc', () => ({
  loadAgentMind: (...args: unknown[]) => mockLoadAgentMind(...args),
  writeAgentMemory: (...args: unknown[]) => mockWriteAgentMemory(...args),
}));

vi.mock('../../../lib/ipc/agentItems', () => ({
  listAgentJournalEntries: (...args: unknown[]) => mockListAgentJournalEntries(...args),
  listAgentWorkItems: vi.fn().mockResolvedValue({ agentId: '', items: [], summary: {} }),
  listPrWatches: vi.fn().mockResolvedValue({ watches: [] }),
  listAgentWorkLinks: vi.fn().mockResolvedValue({ agentId: '', links: [] }),
  getAgentCockpitSummary: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../../lib/ipc/agentHome', () => ({
  loadAgentSoul: (...args: unknown[]) => mockLoadAgentSoul(...args),
  writeAgentSoul: (...args: unknown[]) => mockWriteAgentSoul(...args),
  listAgentMemoryTopics: (...args: unknown[]) => mockListAgentMemoryTopics(...args),
  readAgentMemoryTopic: (...args: unknown[]) => mockReadAgentMemoryTopic(...args),
  writeAgentMemoryTopic: (...args: unknown[]) => mockWriteAgentMemoryTopic(...args),
  deleteAgentMemoryTopic: (...args: unknown[]) => mockDeleteAgentMemoryTopic(...args),
  forgetAgentMemoryFact: (...args: unknown[]) => mockForgetAgentMemoryFact(...args),
  computeAgentMindTurnDelta: (...args: unknown[]) => mockComputeAgentMindTurnDelta(...args),
}));

describe('AgentMemoryTab (T3 Knowledge Packs & Smart Memory)', () => {
  const sampleMind: AgentMindSnapshot = {
    schemaVersion: 1,
    agentId: 'a1111111-1111-4111-8111-111111111111',
    memory: [
      'Keep Tauri commands snake_case across the backend.',
      'Use Vitest for frontend unit verification.',
    ].join('\n§\n'),
    user: 'Short replies preferred.',
    skills: [],
    memoryUpdatedAtUnixMs: Date.now() - 20 * 24 * 60 * 60 * 1000,
    userUpdatedAtUnixMs: Date.now(),
    memoryRevision: 'rev-1',
    userRevision: 'rev-u',
    memoryMeta: {
      [normalizeMemoryKey('Keep Tauri commands snake_case across the backend.')]: {
        pinned: true,
        archived: false,
        lastVerifiedAtUnixMs: Date.now(),
      },
    },
    readIssues: [],
  };

  beforeEach(() => {
    resetAppLocaleForTests();
    mockInvoke.mockReset();
    mockLoadAgentMind.mockReset();
    mockWriteAgentMemory.mockReset();
    mockLoadAgentSoul.mockReset();
    mockWriteAgentSoul.mockReset();
    mockListAgentMemoryTopics.mockReset();
    mockReadAgentMemoryTopic.mockReset();
    mockWriteAgentMemoryTopic.mockReset();
    mockDeleteAgentMemoryTopic.mockReset();
    mockForgetAgentMemoryFact.mockReset();
    mockComputeAgentMindTurnDelta.mockReset();
    mockListAgentJournalEntries.mockReset();
    mockListAgentJournalEntries.mockResolvedValue({ agentId: sampleMind.agentId, entries: [] });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('filters memory notes, flags stale/pinned badges, and warns on near-duplicates', async () => {
    render(<AgentMemoryTab agentName="Architect" mind={sampleMind} />);

    expect(screen.getByText('Keep Tauri commands snake_case across the backend.')).toBeInTheDocument();
    expect(screen.getByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('Stale')).toBeInTheDocument();

    const filterInput = screen.getByLabelText('Filter memory notes');
    fireEvent.change(filterInput, { target: { value: 'Vitest' } });
    expect(screen.queryByText('Keep Tauri commands snake_case across the backend.')).toBeNull();
    expect(screen.getByText('Use Vitest for frontend unit verification.')).toBeInTheDocument();

    const composer = screen.getByLabelText('Add a memory note');
    fireEvent.change(composer, {
      target: { value: 'Use Vitest for frontend unit verification!' },
    });
    expect(screen.getByText(/Possible duplicate/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add anyway' })).toBeInTheDocument();
  });

  it('attaches and searches Knowledge Packs via Tauri commands', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_knowledge_packs') {
        return {
          agentId: sampleMind.agentId,
          packs: [],
          entries: [],
          totalChunks: 0,
          manifestPreview: '',
        };
      }
      if (cmd === 'save_agent_knowledge_pack') {
        return {
          agentId: sampleMind.agentId,
          packs: [
            {
              id: 'kp-1',
              name: 'ODD Specs',
              root: 'C:\\repo\\odd',
              globs: ['tasks/*.md'],
              enabled: true,
              createdAtUnixMs: Date.now(),
            },
          ],
          entries: [
            {
              packId: 'kp-1',
              name: 'ODD Specs',
              root: 'C:\\repo\\odd',
              globs: ['tasks/*.md'],
              indexedAtUnixMs: Date.now(),
              fileCount: 3,
              chunkCount: 12,
            },
          ],
          totalChunks: 12,
          manifestPreview: '## Knowledge Packs\n- ODD Specs',
        };
      }
      if (cmd === 'search_agent_knowledge_packs') {
        return {
          query: 'Playbooks',
          matches: [
            {
              packId: 'kp-1',
              packName: 'ODD Specs',
              path: 'C:/repo/odd/tasks/spec.md',
              heading: 'S5 Playbooks',
              lineStart: 88,
              lineEnd: 94,
              preview: 'Execute Playbooks on top of Kite Swarm with SharedContextStore.',
              score: 5,
            },
          ],
          totalChars: 63,
        };
      }
      return null;
    });

    render(<AgentMemoryTab agentName="Architect" mind={sampleMind} />);
    fireEvent.click(screen.getByRole('tab', { name: /Knowledge Packs/i }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('list_agent_knowledge_packs', {
        request: { agentId: sampleMind.agentId },
      });
    });

    fireEvent.change(screen.getByPlaceholderText('Architecture & ODDs'), {
      target: { value: 'ODD Specs' },
    });
    fireEvent.change(screen.getByPlaceholderText('C:\\repo\\docs'), {
      target: { value: 'C:\\repo\\odd' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Attach Knowledge Pack' }));

    await waitFor(() => {
      expect(screen.getByText('ODD Specs')).toBeInTheDocument();
      expect(screen.getByText(/3 files \/ 12 chunks/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Test Knowledge Pack search'), {
      target: { value: 'Playbooks' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search Packs' }));

    await waitFor(() => {
      expect(screen.getByText('S5 Playbooks')).toBeInTheDocument();
      expect(screen.getByText(/SharedContextStore/i)).toBeInTheDocument();
    });
  });

  it('uses workspace SelectMenu with autoAuthorizePlace and supports Knowledge Pack Edit & Enable toggle', async () => {
    const savedPack = {
      id: 'kp-2',
      name: 'Core ODDs',
      root: 'C:\\repo\\kite',
      globs: ['odd/tasks/*.md'],
      enabled: true,
      createdAtUnixMs: Date.now(),
    };
    mockInvoke.mockImplementation(async (cmd: string, payload?: any) => {
      if (cmd === 'list_agent_knowledge_packs') {
        return {
          agentId: sampleMind.agentId,
          packs: [],
          entries: [],
          totalChunks: 0,
          manifestPreview: '',
        };
      }
      if (cmd === 'save_agent_knowledge_pack') {
        const nextEnabled =
          typeof payload?.request?.enabled === 'boolean' ? payload.request.enabled : true;
        const nextName = payload?.request?.name || savedPack.name;
        return {
          agentId: sampleMind.agentId,
          packs: [{ ...savedPack, name: nextName, enabled: nextEnabled }],
          entries: [
            {
              packId: 'kp-2',
              name: nextName,
              root: savedPack.root,
              globs: savedPack.globs,
              indexedAtUnixMs: Date.now(),
              fileCount: 2,
              chunkCount: 8,
            },
          ],
          totalChunks: 8,
          manifestPreview: `## Knowledge Packs\n- ${nextName}`,
        };
      }
      return null;
    });

    render(
      <AgentMemoryTab
        agentName="Architect"
        mind={sampleMind}
        workspaceId="ws-1"
        workspaces={[
          {
            id: 'ws-1',
            displayName: 'Project Kite',
            createdAtUnixMs: 1,
            lastOpenedAtUnixMs: 1,
            pinned: true,
            available: true,
          },
        ]}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Knowledge Packs/i }));

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /Authorized root folder/i })).toBeInTheDocument();
    });

    // Custom path input is hidden while workspace option is selected
    expect(screen.queryByLabelText('Custom folder path')).toBeNull();

    // Switching to Custom path... reveals custom path input, switching back selects ws-1
    fireEvent.click(screen.getByRole('combobox', { name: /Authorized root folder/i }));
    fireEvent.click(await screen.findByRole('option', { name: /Custom path\.\.\./i }));
    expect(screen.getByLabelText('Custom folder path')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('combobox', { name: /Authorized root folder/i }));
    fireEvent.click(await screen.findByRole('option', { name: /Project Kite/i }));
    expect(screen.queryByLabelText('Custom folder path')).toBeNull();

    fireEvent.change(screen.getByPlaceholderText('Architecture & ODDs'), {
      target: { value: 'Core ODDs' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Attach Knowledge Pack' }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('save_agent_knowledge_pack', {
        request: expect.objectContaining({
          agentId: sampleMind.agentId,
          name: 'Core ODDs',
          root: '',
          workspaceId: 'ws-1',
          autoAuthorizePlace: true,
          enabled: true,
        }),
      });
    });

    // Toggle pack enabled off
    const toggle = await screen.findByRole('switch', { name: 'Enable Core ODDs' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('save_agent_knowledge_pack', {
        request: expect.objectContaining({
          id: 'kp-2',
          enabled: false,
        }),
      });
    });

    // Edit existing pack
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('button', { name: 'Save Knowledge Pack' })).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Architecture & ODDs'), {
      target: { value: 'Core ODDs v2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Knowledge Pack' }));

    await waitFor(() => {
      expect(screen.getByText('Core ODDs v2')).toBeInTheDocument();
    });
  });

  it('supports editing SOUL.md and checking turn delta', async () => {
    mockLoadAgentSoul.mockResolvedValue({
      schemaVersion: 1,
      agentId: sampleMind.agentId,
      soul: '# Persona\nEvidence-first architect.',
      revision: 'soul-rev-1',
      updatedAtUnixMs: Date.now(),
      readIssue: null,
    });
    mockWriteAgentSoul.mockResolvedValue({
      schemaVersion: 1,
      agentId: sampleMind.agentId,
      soul: '# Persona\nEvidence-first architect.\nConcise answers.',
      revision: 'soul-rev-2',
      updatedAtUnixMs: Date.now(),
      readIssue: null,
    });
    mockComputeAgentMindTurnDelta.mockResolvedValue({
      changed: true,
      changedFiles: ['SOUL.md'],
      diffSummary: '~ SOUL.md (+1/-0)',
      notices: ['SOUL.md changed (+1/-0 lines): + "Concise answers."'],
    });

    render(<AgentMemoryTab agentName="Architect" mind={sampleMind} />);
    fireEvent.click(screen.getByRole('tab', { name: /Soul/i }));

    await waitFor(() => {
      expect(mockLoadAgentSoul).toHaveBeenCalledWith(sampleMind.agentId);
    });

    const soulInput = screen.getByLabelText('Agent soul markdown') as HTMLTextAreaElement;
    expect(soulInput.value).toBe('# Persona\nEvidence-first architect.');

    fireEvent.change(soulInput, {
      target: { value: '# Persona\nEvidence-first architect.\nConcise answers.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Soul' }));

    await waitFor(() => {
      expect(mockWriteAgentSoul).toHaveBeenCalledWith(
        sampleMind.agentId,
        '# Persona\nEvidence-first architect.\nConcise answers.',
        'soul-rev-1',
        true
      );
      expect(screen.getByText(/Saved SOUL\.md/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Check Turn Delta' }));
    await waitFor(() => {
      expect(mockComputeAgentMindTurnDelta).toHaveBeenCalledWith(sampleMind.agentId, false);
      expect(screen.getByText(/Detected edits in 1 file/i)).toBeInTheDocument();
    });
  });

  it('supports creating, reading, updating, and deleting memory topics', async () => {
    const topicSummary = {
      slug: 'release-rules',
      title: 'Release Rules',
      preview: 'Run verify:gate before commit.',
      byteSize: 48,
      revision: 'topic-rev-1',
      updatedAtUnixMs: Date.now(),
    };
    mockListAgentMemoryTopics
      .mockResolvedValueOnce({
        schemaVersion: 1,
        agentId: sampleMind.agentId,
        topics: [],
        maxTopics: 100,
        maxTopicBytes: 20480,
      })
      .mockResolvedValueOnce({
        schemaVersion: 1,
        agentId: sampleMind.agentId,
        topics: [topicSummary],
        maxTopics: 100,
        maxTopicBytes: 20480,
      });
    mockWriteAgentMemoryTopic.mockResolvedValue({
      schemaVersion: 1,
      agentId: sampleMind.agentId,
      ...topicSummary,
      content: '# Release Rules\nRun verify:gate before commit.',
    });
    mockReadAgentMemoryTopic.mockResolvedValue({
      schemaVersion: 1,
      agentId: sampleMind.agentId,
      ...topicSummary,
      content: '# Release Rules\nRun verify:gate before commit.',
    });
    mockDeleteAgentMemoryTopic.mockResolvedValue({
      deleted: true,
      agentId: sampleMind.agentId,
      slug: 'release-rules',
      topics: [],
    });

    render(<AgentMemoryTab agentName="Architect" mind={sampleMind} />);
    fireEvent.click(screen.getByRole('tab', { name: /Topics/i }));

    await waitFor(() => {
      expect(mockListAgentMemoryTopics).toHaveBeenCalledWith(sampleMind.agentId);
    });

    fireEvent.change(screen.getByLabelText('Topic slug'), {
      target: { value: 'release-rules' },
    });
    fireEvent.change(screen.getByLabelText('Topic markdown content'), {
      target: { value: '# Release Rules\nRun verify:gate before commit.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Topic' }));

    await waitFor(() => {
      expect(mockWriteAgentMemoryTopic).toHaveBeenCalledWith(
        sampleMind.agentId,
        'release-rules',
        '# Release Rules\nRun verify:gate before commit.',
        null,
        true
      );
      expect(screen.getByText('Release Rules')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Release Rules'));
    await waitFor(() => {
      expect(mockReadAgentMemoryTopic).toHaveBeenCalledWith(sampleMind.agentId, 'release-rules');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete Topic' }));
    await waitFor(() => {
      expect(mockDeleteAgentMemoryTopic).toHaveBeenCalledWith(
        sampleMind.agentId,
        'release-rules',
        'topic-rev-1',
        true
      );
      expect(screen.getByText('Deleted memory/release-rules.md')).toBeInTheDocument();
    });
  });

  it('forgets a fact across MEMORY.md and topics and reloads mind', async () => {
    mockForgetAgentMemoryFact.mockResolvedValue({
      agentId: sampleMind.agentId,
      query: 'Vitest',
      removedCount: 1,
      affectedFiles: ['MEMORY.md'],
      removedLines: ['Use Vitest for frontend unit verification.'],
    });
    mockLoadAgentMind.mockResolvedValue({
      ...sampleMind,
      memory: 'Keep Tauri commands snake_case across the backend.',
      memoryRevision: 'rev-2',
    });

    render(<AgentMemoryTab agentName="Architect" mind={sampleMind} />);

    fireEvent.change(screen.getByLabelText('Forget fact query'), {
      target: { value: 'Vitest' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Forget Fact' }));

    await waitFor(() => {
      expect(mockForgetAgentMemoryFact).toHaveBeenCalledWith(sampleMind.agentId, 'Vitest', true);
      expect(mockLoadAgentMind).toHaveBeenCalledWith(sampleMind.agentId);
      expect(screen.getByText(/Removed 1 matching line\(s\) from MEMORY\.md/i)).toBeInTheDocument();
    });
  });

  it('switches live between en and es locales across tabs, badges, and controls', () => {
    render(<AgentMemoryTab agentName="Architect" mind={sampleMind} />);

    expect(screen.getByRole('tab', { name: /Core Memory/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /About you/i })).toBeInTheDocument();
    expect(screen.getByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('Stale')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show archived' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('tab', { name: /Memoria central/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Sobre ti/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Temas/i })).toBeInTheDocument();
    expect(screen.getByText('Fijada')).toBeInTheDocument();
    expect(screen.getByText('Desactualizada')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mostrar archivadas' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('tab', { name: /Core Memory/i })).toBeInTheDocument();
    expect(screen.getByText('Pinned')).toBeInTheDocument();
  });

  it('renders Monthly Work Journal entries and empty state', async () => {
    mockListAgentJournalEntries.mockResolvedValueOnce({
      agentId: sampleMind.agentId,
      entries: [
        {
          month: '2026-12',
          line: '[done] Shipped PR watch routine https://github.com/org/repo/pull/42',
          itemId: 'item-42',
        },
      ],
    });

    const { unmount } = render(<AgentMemoryTab agentName="Architect" mind={sampleMind} />);
    await waitFor(() => {
      expect(screen.getByTestId('agent-journal-section')).toBeInTheDocument();
      expect(screen.getByText('2026-12')).toBeInTheDocument();
      expect(screen.getByText('done')).toBeInTheDocument();
      expect(screen.getByText('Shipped PR watch routine')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Link' })).toHaveAttribute(
        'href',
        'https://github.com/org/repo/pull/42',
      );
    });
    unmount();

    mockListAgentJournalEntries.mockResolvedValueOnce({
      agentId: sampleMind.agentId,
      entries: [],
    });
    render(<AgentMemoryTab agentName="Architect" mind={sampleMind} />);
    await waitFor(() => {
      expect(screen.getByTestId('agent-journal-empty')).toHaveTextContent(
        'No monthly journal entries yet.',
      );
    });
  });
});
