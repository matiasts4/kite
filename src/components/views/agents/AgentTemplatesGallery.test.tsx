import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentTemplatesGallery } from './AgentTemplatesGallery';
import { FALLBACK_AGENT_TEMPLATES } from './agentTemplatesCatalog';
import { AgentOfferCard, parseAgentOfferBlocks } from './AgentOfferCard';
import { AgentCreatePane } from './AgentCreatePane';
import * as rootIpc from '../../../lib/ipc';
import * as coreIpc from '../../../lib/ipc/core';
import * as templatesIpc from '../../../lib/ipc/agentTemplates';

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: vi.fn(),
  isTauriEnvironment: vi.fn(() => true),
}));

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: vi.fn(),
}));

describe('AgentTemplatesGallery & AgentOfferCard (S2, S3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(rootIpc.invokeCommand).mockResolvedValue({ models: [] });
  });

  it('filters templates by category chip and keyword search, and navigates via keyboard', async () => {
    const user = userEvent.setup();
    const onInstall = vi.fn();

    render(
      <AgentTemplatesGallery
        templates={FALLBACK_AGENT_TEMPLATES}
        onInstallTemplate={onInstall}
        onCustomizeInEditor={vi.fn()}
        onSelectBlankAgent={vi.fn()}
      />
    );

    // All 20 templates visible initially (including Project Guardian and Evolution Architect)
    expect(screen.getAllByRole('option')).toHaveLength(20);
    expect(screen.getByRole('option', { name: /Project Guardian/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Evolution Architect/i })).toBeInTheDocument();

    // Filter by Coding category -> includes Project Guardian alongside existing coding specialists
    await user.click(screen.getByRole('button', { name: 'Coding' }));
    expect(screen.getAllByRole('option')).toHaveLength(4);
    expect(screen.getByRole('option', { name: /Project Guardian/i })).toBeInTheDocument();

    // Filter by Releases category
    await user.click(screen.getByRole('button', { name: 'Releases' }));
    expect(screen.getAllByRole('option')).toHaveLength(3);
    expect(screen.getByRole('option', { name: /Ship Guard/i })).toBeInTheDocument();

    // Search within Releases
    const search = screen.getByRole('searchbox', { name: /Search agent templates/i });
    await user.type(search, 'conventional');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /Ship Guard/i })).toBeInTheDocument();

    // Clear search and test keyboard arrow navigation + Enter
    await user.clear(search);
    const firstOption = screen.getByRole('option', { name: /Ship Guard/i });
    firstOption.focus();
    await user.keyboard('{ArrowDown}');
    const secondOption = screen.getByRole('option', { name: /PR Diff Reviewer/i });
    expect(secondOption).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Enter}');
    expect(onInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        template: expect.objectContaining({ id: 'pr-diff-reviewer' }),
      })
    );
  });

  it('toggles bundled skills and disabled starter routines in Comes with picker before install', async () => {
    const user = userEvent.setup();
    const onInstall = vi.fn();

    render(
      <AgentTemplatesGallery
        templates={FALLBACK_AGENT_TEMPLATES}
        onInstallTemplate={onInstall}
        onCustomizeInEditor={vi.fn()}
        onSelectBlankAgent={vi.fn()}
      />
    );

    await user.click(screen.getByRole('option', { name: /Ship Guard/i }));
    expect(screen.getByText(/Starter routines are created disabled \(Off\) by default/i)).toBeInTheDocument();

    // Uncheck one bundled skill and keep starter routine checked
    const sanitizerBox = screen.getByRole('checkbox', {
      name: /Include skill Clean-Room Sanitizer Gate/i,
    });
    expect(sanitizerBox).toBeChecked();
    await user.click(sanitizerBox);
    expect(sanitizerBox).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: /Create from Template/i }));
    expect(onInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        template: expect.objectContaining({ id: 'ship-guard' }),
        enabledSkillIds: ['conventional-slice-commit', 'release-notes-synthesis'],
        enabledRoutineIds: ['ship-guard-prepush-check'],
      })
    );
  });

  it('keeps fallback templates repo-agnostic and includes Project Guardian bundled skills', () => {
    const guardian = FALLBACK_AGENT_TEMPLATES.find((t) => t.id === 'project-guardian');
    expect(guardian).toBeDefined();
    expect(guardian?.category).toBe('coding');
    expect(guardian?.bundledSkills.map((s) => s.id)).toContain('project-guardian-audit');

    for (const tpl of FALLBACK_AGENT_TEMPLATES) {
      expect(tpl.brief).not.toMatch(/\.kite\/sanitizer|verify:ipc|verify:design/);
      for (const ref of tpl.linkedSkillRefs ?? []) {
        expect(ref).not.toMatch(/^workspace:kite-/);
      }
    }
  });

  it('switches cleanly between Templates Gallery and Custom / AI Draft in AgentCreatePane', async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();

    vi.spyOn(templatesIpc, 'listAgentTemplateCatalog').mockResolvedValue({
      schemaVersion: 1,
      categories: [],
      skills: [],
      templates: FALLBACK_AGENT_TEMPLATES,
    });
    const installSpy = vi
      .spyOn(templatesIpc, 'installAgentTemplateWithParts')
      .mockResolvedValue({
        installed: true,
        created: true,
        templateId: 'ship-guard',
        agentId: 'ag-ship-1',
        installedSkillIds: ['conventional-slice-commit'],
        seededRoutineIds: ['ship-guard-prepush-check'],
        soulWritten: true,
        agent: {
          id: 'ag-ship-1',
          name: 'Ship Guard',
          engine: 'antigravity',
          avatar: null,
          createdAtUnixMs: 1,
          pinned: false,
          order: 0,
        },
      });

    render(<AgentCreatePane agents={[]} onCreated={onCreated} onCancel={vi.fn()} />);

    expect(screen.getByTestId('agent-templates-gallery')).toBeInTheDocument();
    expect(
      screen.queryByText(/Install Recommended Specialist/i)
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('option', { name: /Ship Guard/i }));
    await user.click(screen.getByRole('button', { name: /Create from Template/i }));

    await waitFor(() => {
      expect(installSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: 'ship-guard',
          confirmedByBuilder: true,
        })
      );
      expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'ag-ship-1' }));
    });

    // Switch to Blank Agent -> opens focused Custom / AI Draft form without duplicate preset grid
    await user.click(screen.getByRole('button', { name: /Blank Agent/i }));
    expect(screen.getByLabelText(/^Name$/i)).toBeInTheDocument();
    expect(screen.queryByText(/Specialist Templates \(1-Click Preset\)/i)).not.toBeInTheDocument();
  });

  it('parses :::agent-offer and fenced kite-agent-offer blocks and handles create & dismiss', async () => {
    const user = userEvent.setup();
    const markdown = [
      'Here is a specialist for your release checks:',
      ':::agent-offer {"templateId":"ship-guard","name":"Release Captain","engine":"antigravity","summary":"Guards clean commits."}\n:::',
      'Or a custom specialist:',
      '```kite-agent-offer\n{"name":"Schema Watcher","engine":"claude-code","summary":"Reviews migrations.","watches":"SQL changes"}\n```',
      '```kite-agent-offer\n{not-valid-json\n```',
    ].join('\n\n');

    const parsed = parseAgentOfferBlocks(markdown);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.offer.templateId).toBe('ship-guard');
    expect(parsed[1]?.offer.name).toBe('Schema Watcher');

    const installSpy = vi
      .spyOn(templatesIpc, 'installAgentTemplateWithParts')
      .mockResolvedValue({
        installed: true,
        created: true,
        templateId: 'ship-guard',
        agentId: 'ag-offer-1',
        installedSkillIds: [],
        seededRoutineIds: [],
        soulWritten: true,
        agent: {
          id: 'ag-offer-1',
          name: 'Release Captain',
          engine: 'antigravity',
          avatar: null,
          createdAtUnixMs: 1,
          pinned: false,
          order: 0,
        },
      });
    const coreInvokeSpy = vi
      .spyOn(coreIpc, 'invokeCommand')
      .mockResolvedValue({
        id: 'ag-offer-2',
        name: 'Schema Watcher',
        engine: 'claude-code',
        avatar: null,
        createdAtUnixMs: 1,
        pinned: false,
        order: 1,
      });

    const onCreated = vi.fn();
    const onDismiss = vi.fn();

    const { rerender } = render(
      <AgentOfferCard offer={parsed[0]!.offer} onCreated={onCreated} onDismiss={onDismiss} />
    );

    await user.click(screen.getByRole('button', { name: /Create Agent/i }));
    await waitFor(() => {
      expect(installSpy).toHaveBeenCalledWith(
        expect.objectContaining({ templateId: 'ship-guard', customName: 'Release Captain' })
      );
      expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'ag-offer-1' }));
    });

    rerender(
      <AgentOfferCard
        key="offer-2"
        offer={parsed[1]!.offer}
        onCreated={onCreated}
        onDismiss={onDismiss}
      />
    );
    await user.click(screen.getByRole('button', { name: /Customize/i }));
    const nameInput = screen.getByLabelText(/Offer agent name/i);
    await user.clear(nameInput);
    await user.type(nameInput, 'SQL Guard');
    await user.click(screen.getByRole('button', { name: /Create Agent/i }));

    await waitFor(() => {
      expect(coreInvokeSpy).toHaveBeenCalledWith(
        'create_agent',
        expect.objectContaining({ name: 'SQL Guard', confirmedByBuilder: true })
      );
    });

    rerender(
      <AgentOfferCard
        key="offer-3"
        offer={parsed[1]!.offer}
        onCreated={onCreated}
        onDismiss={onDismiss}
      />
    );
    await user.click(screen.getByRole('button', { name: /Dismiss/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('agent-offer-card')).not.toBeInTheDocument();
  });
});
