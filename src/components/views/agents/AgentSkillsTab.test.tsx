import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { AgentSkillsTab } from './AgentSkillsTab';
import type { AgentMindSnapshot, StarterSummary } from './types';

describe('AgentSkillsTab - Single Starter Control & Empty State Parity', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  const mockStarters: StarterSummary[] = [
    { id: 'starter-1', title: 'Code Reviewer', summary: 'Reviews pull requests' },
    { id: 'starter-2', title: 'Test Generator', summary: 'Generates unit tests' },
  ];

  it('renders exactly ONE Add Starter button when skills are empty (no duplicate in tab strip)', () => {
    const emptyMind: AgentMindSnapshot = {
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '',
      user: '',
      skills: [],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: null,
      userRevision: null,
      readIssues: [],
    };

    const { container } = render(
      <AgentSkillsTab
        agentName="Claude"
        mind={emptyMind}
        selectedSkillId={null}
        skillDocument={null}
        skillLoading={false}
        skillSaving={false}
        onSelectSkill={vi.fn()}
        onSaveSkill={vi.fn()}
        onDeleteSkill={vi.fn()}
        onClearSelectedSkill={vi.fn()}
        starters={mockStarters}
        onInstallStarter={vi.fn()}
      />
    );

    // Assert the empty state is displayed
    expect(screen.getByText(/Claude hasn’t written a skill yet/i)).toBeInTheDocument();

    // Assert that single-tab role="tablist" is NOT rendered and .agent-skills__bar-actions is NOT rendered when empty
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(container.querySelector('.agent-skills__bar-actions')).toBeNull();

    // Assert there is exactly ONE starter button on screen (in empty state)
    const starterButtons = screen.getAllByRole('button', { name: /Add starter/i });
    expect(starterButtons).toHaveLength(1);
    expect(starterButtons[0]).toHaveTextContent('Add starter');
  });

  it('renders starter control in flat header bar when agent already has skills (no single-tab tablist)', () => {
    const mindWithSkill: AgentMindSnapshot = {
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '',
      user: '',
      skills: [
        {
          id: 'skill-1',
          name: 'git-commit-helper',
          description: 'Formats conventional commits',
          uses: 3,
          updatedAtUnixMs: Date.now() - 3600000,
          revision: 'rev-1',
          lastUsed: null,
          lastOutcome: null,
        },
      ],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: null,
      userRevision: null,
      readIssues: [],
    };

    const { container } = render(
      <AgentSkillsTab
        agentName="Claude"
        mind={mindWithSkill}
        selectedSkillId={null}
        skillDocument={null}
        skillLoading={false}
        skillSaving={false}
        onSelectSkill={vi.fn()}
        onSaveSkill={vi.fn()}
        onDeleteSkill={vi.fn()}
        onClearSelectedSkill={vi.fn()}
        starters={mockStarters}
        onInstallStarter={vi.fn()}
      />
    );

    // Empty state should NOT be rendered
    expect(screen.queryByText(/Claude hasn’t written a skill yet/i)).toBeNull();

    // Flat header actions SHOULD be rendered without single-tab role="tablist"
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    const barActions = container.querySelector('.agent-skills__bar-actions');
    expect(barActions).toBeInTheDocument();
    expect(barActions?.querySelector('button')).toBeInTheDocument();

    // Skill row is displayed
    expect(screen.getByText('git-commit-helper')).toBeInTheDocument();
  });

  it('opens starters menu when clicking the Add starter button', async () => {
    const user = userEvent.setup();
    const emptyMind: AgentMindSnapshot = {
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '',
      user: '',
      skills: [],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: null,
      userRevision: null,
      readIssues: [],
    };

    render(
      <AgentSkillsTab
        agentName="Claude"
        mind={emptyMind}
        selectedSkillId={null}
        skillDocument={null}
        skillLoading={false}
        skillSaving={false}
        onSelectSkill={vi.fn()}
        onSaveSkill={vi.fn()}
        onDeleteSkill={vi.fn()}
        onClearSelectedSkill={vi.fn()}
        starters={mockStarters}
        onInstallStarter={vi.fn()}
      />
    );

    const starterBtn = screen.getByRole('button', { name: /Add starter skill/i });
    await user.click(starterBtn);

    // Menu options should now appear
    expect(screen.getByText('Code Reviewer')).toBeInTheDocument();
    expect(screen.getByText('Test Generator')).toBeInTheDocument();
  });

  it('supports + New Skill authoring and per-skill enable/disable toggle with usage stats', async () => {
    const user = userEvent.setup();
    const ipcCoreModule = await import('../../../lib/ipc/core');
    const invokeSpy = vi.spyOn(ipcCoreModule, 'invokeCommand').mockResolvedValue({
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '',
      user: '',
      skills: [],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: null,
      userRevision: null,
      readIssues: [],
    });
    const onMindUpdated = vi.fn();

    const mindWithSkill: AgentMindSnapshot = {
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '',
      user: '',
      skills: [
        {
          id: 'release-check',
          name: 'Release Check',
          description: 'Verify changelog before tagging',
          uses: 4,
          updatedAtUnixMs: Date.now() - 120000,
          revision: 'rev-1',
          lastUsed: String(Date.now() - 60000),
          lastOutcome: 'completed',
        },
      ],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: null,
      userRevision: null,
      readIssues: [],
    };

    render(
      <AgentSkillsTab
        agentName="Claude"
        mind={mindWithSkill}
        selectedSkillId={null}
        skillDocument={null}
        skillLoading={false}
        skillSaving={false}
        onSelectSkill={vi.fn()}
        onSaveSkill={vi.fn()}
        onDeleteSkill={vi.fn()}
        onClearSelectedSkill={vi.fn()}
        starters={mockStarters}
        onInstallStarter={vi.fn()}
        onMindUpdated={onMindUpdated}
      />
    );

    expect(screen.getByText(/Fired 4×/i)).toBeInTheDocument();
    expect(screen.getByText(/Last used/i)).toBeInTheDocument();

    const toggle = screen.getByRole('switch', { name: /Enable Release Check/i });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);

    expect(invokeSpy).toHaveBeenCalledWith(
      'set_agent_skill_enabled',
      expect.objectContaining({
        agentId: 'agent-1',
        skillId: 'release-check',
        enabled: false,
        confirmedByBuilder: true,
      })
    );
    expect(onMindUpdated).toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /\+ New Skill/i }));
    await user.type(screen.getByLabelText(/Skill name/i), 'Audit Diff');
    await user.type(screen.getByLabelText(/When it fires/i), 'Before committing');
    await user.type(screen.getByLabelText(/Instructions/i), 'Run git diff --stat.');
    await user.click(screen.getByRole('button', { name: /Create skill/i }));

    expect(invokeSpy).toHaveBeenCalledWith(
      'write_agent_skill',
      expect.objectContaining({
        agentId: 'agent-1',
        skillId: 'audit-diff',
        confirmedByBuilder: true,
      })
    );
    invokeSpy.mockRestore();
  });

  it('renders Repo & Global Skills panel with scope/eligibility badges and 1-click link switch', async () => {
    const user = userEvent.setup();
    const ipcCoreModule = await import('../../../lib/ipc/core');
    const updatedMind: AgentMindSnapshot = {
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '',
      user: '',
      skills: [],
      linkedSkillRefs: ['workspace:odd-workflow'],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: null,
      userRevision: null,
      readIssues: [],
    };
    const invokeSpy = vi.spyOn(ipcCoreModule, 'invokeCommand').mockImplementation(async (cmd: string) => {
      if (cmd === 'list_discoverable_skills') {
        return {
          workspaceRoot: 'C:\\repo\\kite',
          linkedSkillRefs: [],
          skills: [
            {
              id: 'odd-workflow',
              refKey: 'workspace:odd-workflow',
              name: 'ODD Workflow',
              description: 'Execute Organic Driven Development specs',
              scope: 'workspace',
              path: 'C:\\repo\\kite\\.agents\\skills\\odd-workflow\\SKILL.md',
              manualOnly: true,
              contextMode: 'fork',
              requiresBins: [],
              requiresEnv: [],
              eligible: true,
              missingRequirements: [],
            },
            {
              id: 'docker-qa',
              refKey: 'global:docker-qa',
              name: 'Docker QA',
              description: 'Run containerized checks',
              scope: 'global',
              path: 'C:\\Users\\PC\\.gemini\\skills\\docker-qa\\SKILL.md',
              manualOnly: false,
              contextMode: null,
              requiresBins: ['docker'],
              requiresEnv: ['QA_TOKEN'],
              eligible: false,
              missingRequirements: ['binary: docker', 'env: QA_TOKEN'],
            },
          ],
        };
      }
      if (cmd === 'set_agent_linked_skills') {
        return updatedMind;
      }
      return null;
    });

    const onMindUpdated = vi.fn();
    const mindWithBadges: AgentMindSnapshot = {
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '',
      user: '',
      skills: [
        {
          id: 'manual-audit',
          name: 'Manual Audit',
          description: 'Run manual diff audit',
          uses: 0,
          updatedAtUnixMs: Date.now(),
          revision: 'rev-m',
          lastUsed: null,
          lastOutcome: null,
          manualOnly: true,
          contextMode: 'fork',
          eligible: false,
          missingRequirements: ['binary: sg'],
        },
      ],
      linkedSkillRefs: [],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: null,
      userRevision: null,
      readIssues: [],
    };

    render(
      <AgentSkillsTab
        agentId="agent-1"
        agentName="Claude"
        workspaceId="ws-1"
        workspaces={[{ id: 'ws-1', displayName: 'Kite Repo', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: true, available: true }]}
        mind={mindWithBadges}
        selectedSkillId={null}
        skillDocument={null}
        skillLoading={false}
        skillSaving={false}
        onSelectSkill={vi.fn()}
        onSaveSkill={vi.fn()}
        onDeleteSkill={vi.fn()}
        onClearSelectedSkill={vi.fn()}
        starters={mockStarters}
        onInstallStarter={vi.fn()}
        onMindUpdated={onMindUpdated}
      />
    );

    expect(await screen.findByText('ODD Workflow')).toBeInTheDocument();
    expect(screen.getByText('workspace')).toBeInTheDocument();
    expect(screen.getByText('global')).toBeInTheDocument();
    expect(screen.getAllByText('manual-only').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('context: fork').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('ineligible').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Missing: binary: docker, env: QA_TOKEN/i)).toBeInTheDocument();

    const linkSwitch = screen.getByRole('switch', { name: 'Link ODD Workflow' });
    expect(linkSwitch).toHaveAttribute('aria-checked', 'false');
    await user.click(linkSwitch);

    expect(invokeSpy).toHaveBeenCalledWith('set_agent_linked_skills', {
      agentId: 'agent-1',
      linkedSkillRefs: ['workspace:odd-workflow'],
    });
    expect(onMindUpdated).toHaveBeenCalledWith(updatedMind);
    invokeSpy.mockRestore();
  });

  it('captures a skill from chat steps via capture_agent_skill_from_chat', async () => {
    const user = userEvent.setup();
    const ipcCoreModule = await import('../../../lib/ipc/core');
    const capturedMind: AgentMindSnapshot & { capturedSkillId?: string } = {
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '',
      user: '',
      skills: [
        {
          id: 'release-check',
          name: 'Release Check',
          description: 'Run before tagging',
          uses: 0,
          updatedAtUnixMs: Date.now(),
          revision: 'rev-c',
          lastUsed: null,
          lastOutcome: null,
          manualOnly: true,
        },
      ],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: null,
      userRevision: null,
      readIssues: [],
      capturedSkillId: 'release-check',
    };
    const invokeSpy = vi.spyOn(ipcCoreModule, 'invokeCommand').mockImplementation(async (cmd: string) => {
      if (cmd === 'list_discoverable_skills') {
        return { skills: [], linkedSkillRefs: [] };
      }
      if (cmd === 'list_agent_chat_summaries') {
        return [];
      }
      if (cmd === 'capture_agent_skill_from_chat') {
        return capturedMind;
      }
      return null;
    });

    const onMindUpdated = vi.fn();
    const emptyMind: AgentMindSnapshot = {
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '',
      user: '',
      skills: [],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: null,
      userRevision: null,
      readIssues: [],
    };

    render(
      <AgentSkillsTab
        agentId="agent-1"
        agentName="Claude"
        mind={emptyMind}
        selectedSkillId={null}
        skillDocument={null}
        skillLoading={false}
        skillSaving={false}
        onSelectSkill={vi.fn()}
        onSaveSkill={vi.fn()}
        onDeleteSkill={vi.fn()}
        onClearSelectedSkill={vi.fn()}
        starters={mockStarters}
        onInstallStarter={vi.fn()}
        onMindUpdated={onMindUpdated}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Capture from Chat' }));
    await user.type(screen.getByLabelText('Skill name'), 'Release Check');
    await user.type(screen.getByLabelText('When it fires'), 'Run before tagging');
    await user.type(
      screen.getByLabelText('Conversation steps'),
      'User: Verify release\nAssistant: Run verify:gate and sanitizer'
    );
    await user.click(screen.getByLabelText(/Manual-only/i));
    await user.click(screen.getByRole('button', { name: 'Save captured skill' }));

    expect(invokeSpy).toHaveBeenCalledWith('capture_agent_skill_from_chat', {
      agentId: 'agent-1',
      name: 'Release Check',
      description: 'Run before tagging',
      messages: [
        { role: 'user', text: 'Verify release' },
        { role: 'assistant', text: 'Run verify:gate and sanitizer' },
      ],
      manualOnly: true,
    });
    expect(onMindUpdated).toHaveBeenCalledWith(capturedMind);
    invokeSpy.mockRestore();
  });

  it('switches Skills tab headings, buttons, and empty state live between en and es', () => {
    const emptyMind: AgentMindSnapshot = {
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '',
      user: '',
      skills: [],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: null,
      userRevision: null,
      readIssues: [],
    };

    const { container } = render(
      <AgentSkillsTab
        agentName="Claude"
        mind={emptyMind}
        selectedSkillId={null}
        skillDocument={null}
        skillLoading={false}
        skillSaving={false}
        onSelectSkill={vi.fn()}
        onSaveSkill={vi.fn()}
        onDeleteSkill={vi.fn()}
        onClearSelectedSkill={vi.fn()}
        starters={mockStarters}
        onInstallStarter={vi.fn()}
      />
    );

    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(container.querySelector('.agent-skills__bar-title')).toHaveTextContent('Skills');
    expect(screen.getByText(/Claude hasn’t written a skill yet/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /\+ New Skill/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(container.querySelector('.agent-skills__bar-title')).toHaveTextContent('Habilidades');
    expect(screen.getByText(/Claude aún no ha escrito ninguna habilidad/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /\+ Nueva habilidad/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Capturar desde chat/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(container.querySelector('.agent-skills__bar-title')).toHaveTextContent('Skills');
  });
});
