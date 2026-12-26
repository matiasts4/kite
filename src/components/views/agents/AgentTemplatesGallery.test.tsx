import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentTemplatesGallery } from './AgentTemplatesGallery';
import { FALLBACK_AGENT_TEMPLATES, mergeTemplateCatalog } from './agentTemplatesCatalog';
import {
  RECOMMENDED_SPECIALIST_TEMPLATES,
  SPECIALIST_AGENT_PRESETS,
  getLocalizedPresetRoleBadge,
} from './agentPresets';
import { AgentOfferCard, parseAgentOfferBlocks } from './AgentOfferCard';
import { AgentCreatePane } from './AgentCreatePane';
import * as rootIpc from '../../../lib/ipc';
import * as coreIpc from '../../../lib/ipc/core';
import * as templatesIpc from '../../../lib/ipc/agentTemplates';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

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
    resetAppLocaleForTests();
    vi.mocked(rootIpc.invokeCommand).mockResolvedValue({ models: [] });
  });

  afterEach(() => {
    resetAppLocaleForTests();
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

    // All 28 templates visible initially (including Coding local hygiene templates)
    expect(screen.getAllByRole('option')).toHaveLength(28);
    expect(screen.getByRole('option', { name: /^Argos/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Workspace Chief of Staff/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Project Guardian/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Evolution Architect/i })).toBeInTheDocument();

    // Filter by Coding category -> includes Project Guardian, Unreviewed Work Scout, and Workspace Cleanup Steward
    await user.click(screen.getByRole('button', { name: 'Coding' }));
    expect(screen.getAllByRole('option')).toHaveLength(5);
    expect(screen.getByRole('option', { name: /Project Guardian/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Unreviewed Work Scout/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Workspace Cleanup Steward/i })).toBeInTheDocument();

    // Filter by Releases category
    await user.click(screen.getByRole('button', { name: 'Releases' }));
    expect(screen.getAllByRole('option')).toHaveLength(4);
    expect(screen.getByRole('option', { name: /Git Steward/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /^Verifier/i })).toBeInTheDocument();

    // Search within Releases
    const search = screen.getByRole('searchbox', { name: /Search agent templates/i });
    await user.type(search, 'conventional');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /Git Steward/i })).toBeInTheDocument();

    // Clear search and test keyboard arrow navigation + Enter
    await user.clear(search);
    const firstOption = screen.getByRole('option', { name: /Git Steward/i });
    firstOption.focus();
    await user.keyboard('{ArrowDown}');
    const secondOption = screen.getByRole('option', { name: /^Verifier/i });
    expect(secondOption).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Enter}');
    expect(onInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        template: expect.objectContaining({ id: 'verifier' }),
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

    await user.click(screen.getByRole('option', { name: /Git Steward/i }));
    expect(
      screen.getByText(/Starter routines are created disabled \(Off\) by default/i)
    ).toBeInTheDocument();

    // Uncheck one bundled skill and opt-in to the disabled starter routine
    const sanitizerBox = screen.getByRole('checkbox', {
      name: /Include skill Clean-Room Sanitizer Gate/i,
    });
    expect(sanitizerBox).toBeChecked();
    await user.click(sanitizerBox);
    expect(sanitizerBox).not.toBeChecked();

    const routineBox = screen.getByRole('checkbox', {
      name: /Include starter routine On-Commit Repo Hygiene Audit/i,
    });
    expect(routineBox).not.toBeChecked();
    await user.click(routineBox);
    expect(routineBox).toBeChecked();

    await user.click(screen.getByRole('button', { name: /Create from Template/i }));
    expect(onInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        template: expect.objectContaining({ id: 'git-steward' }),
        enabledSkillIds: ['conventional-slice-commit', 'release-notes-synthesis'],
        enabledRoutineIds: ['git-steward-commit-audit'],
        activateRoutinesOnInstall: false,
      })
    );
  });

  it('renders Proactive category first with 5 templates and wires Activate selected routines on install checkbox', async () => {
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

    const categoryGroup = screen.getByRole('group', { name: /Template categories/i });
    const categoryButtons = Array.from(categoryGroup.querySelectorAll('button')).map((btn) =>
      btn.textContent?.trim(),
    );
    expect(categoryButtons).toEqual([
      'All',
      'Proactive',
      'Coding',
      'Releases',
      'Support',
      'Planning',
      'Ops',
      'Personal',
    ]);

    await user.click(screen.getByRole('button', { name: 'Proactive' }));
    expect(screen.getAllByRole('option')).toHaveLength(5);
    expect(screen.getByRole('option', { name: /Workspace Chief of Staff/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Product & Spec Scout/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Hygiene & Commit Steward/i })).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: /Autonomous Delivery Watchdog/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Argos/i })).toBeInTheDocument();

    // Posture badges render on Proactive & Autonomous cards and detail pane
    expect(screen.getByTestId('template-card-posture-workspace-chief-of-staff')).toHaveTextContent('Proactive');
    expect(screen.getByTestId('template-card-posture-autonomous-delivery-watchdog')).toHaveTextContent('Autonomous');
    expect(screen.getByTestId('template-detail-posture')).toHaveTextContent('Proactive');
    expect(screen.getAllByText('Look Around').length).toBeGreaterThanOrEqual(1);

    const activateCheckbox = screen.getByRole('checkbox', {
      name: /Activate selected routines on install/i,
    });
    expect(activateCheckbox).toBeChecked();

    await user.click(activateCheckbox);
    expect(activateCheckbox).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: /Create from Template/i }));
    expect(onInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        template: expect.objectContaining({ id: 'workspace-chief-of-staff' }),
        activateRoutinesOnInstall: false,
      }),
    );

    await user.click(activateCheckbox);
    expect(activateCheckbox).toBeChecked();

    await user.click(screen.getByRole('button', { name: /Create from Template/i }));
    expect(onInstall).toHaveBeenLastCalledWith(
      expect.objectContaining({
        template: expect.objectContaining({ id: 'workspace-chief-of-staff' }),
        activateRoutinesOnInstall: true,
      }),
    );

    // Selecting Autonomous Delivery Watchdog shows Autonomous badge, Watch PR + Safe Background + worktree tags
    await user.click(screen.getByRole('option', { name: /Autonomous Delivery Watchdog/i }));
    expect(screen.getByTestId('template-detail-posture')).toHaveTextContent('Autonomous');
    expect(screen.getByText('Watch PR')).toBeInTheDocument();
    expect(screen.getByText('Safe Background')).toBeInTheDocument();
    expect(screen.getByText('worktree')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Activate selected routines on install/i })).toBeChecked();

    // Switching to an on-demand template resets Activate selected routines on install to false
    await user.click(screen.getByRole('button', { name: 'All' }));
    await user.click(screen.getByRole('option', { name: /Spec Keeper/i }));
    expect(
      screen.getByText(/Starter routines are created disabled \(Off\) by default/i)
    ).toBeInTheDocument();
    const standardActivate = screen.getByRole('checkbox', {
      name: /Activate selected routines on install/i,
    });
    expect(standardActivate).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: /Create from Template/i }));
    expect(onInstall).toHaveBeenLastCalledWith(
      expect.objectContaining({
        template: expect.objectContaining({ id: 'spec-keeper' }),
        activateRoutinesOnInstall: false,
      }),
    );

    // Unchecking all starter routines disables the activate checkbox and forces activateRoutinesOnInstall: false
    await user.click(screen.getByRole('option', { name: /Workspace Chief of Staff/i }));
    expect(
      screen.getByRole('checkbox', { name: /Activate selected routines on install/i }),
    ).toBeChecked();
    await user.click(
      screen.getByRole('checkbox', { name: /Include starter routine Workspace Pulse & Blocker Scout/i }),
    );
    expect(
      screen.getByRole('checkbox', { name: /Activate selected routines on install/i }),
    ).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Create from Template/i }));
    expect(onInstall).toHaveBeenLastCalledWith(
      expect.objectContaining({
        template: expect.objectContaining({ id: 'workspace-chief-of-staff' }),
        enabledRoutineIds: [],
        activateRoutinesOnInstall: false,
      }),
    );
  });

  it('keeps fallback templates repo-agnostic, validates 5 rich Proactive templates, and forwards activateRoutinesOnInstall in AgentCreatePane', async () => {
    const user = userEvent.setup();
    const guardian = FALLBACK_AGENT_TEMPLATES.find((t) => t.id === 'project-guardian');
    expect(guardian).toBeDefined();
    expect(guardian?.category).toBe('coding');
    expect(guardian?.bundledSkills.map((s) => s.id)).toContain('project-guardian-audit');

    const proactiveTemplates = FALLBACK_AGENT_TEMPLATES.filter((t) => t.category === 'proactive');
    expect(proactiveTemplates.map((t) => t.id)).toEqual([
      'workspace-chief-of-staff',
      'odd-product-scout',
      'hygiene-commit-steward',
      'autonomous-delivery-watchdog',
      'argos',
    ]);
    const argosTpl = proactiveTemplates.find((t) => t.id === 'argos');
    expect(argosTpl?.suggestedRoutines.map((r) => r.id)).toEqual([
      'argos-heartbeat',
      'argos-morning-brief',
      'argos-evening-brief',
    ]);
    const productOwner = FALLBACK_AGENT_TEMPLATES.find((t) => t.id === 'product-owner');
    expect(productOwner?.proactivePosture).toBe('on_demand');
    expect(productOwner?.category).toBe('planning');
    expect(productOwner?.suggestedRoutines).toEqual([]);
    expect(productOwner?.bundledSkills.map((s) => s.id)).toEqual([
      'product-roadmap-steward',
      'odd-spec-writer',
      'proactive-workspace-pulse',
    ]);
    expect(productOwner?.toolPolicies).toEqual(
      expect.objectContaining({
        campaign: 'allow',
        tasks: 'allow',
        memory: 'allow',
        filesystem_write: 'allow',
        shell: 'deny',
      }),
    );
    for (const tpl of proactiveTemplates) {
      expect(['proactive', 'autonomous']).toContain(tpl.proactivePosture);
      expect(tpl.soulTemplate).toContain('## ');
      expect(tpl.bundledSkills.length).toBeGreaterThanOrEqual(2);
      expect(tpl.suggestedRoutines.length).toBeGreaterThanOrEqual(1);
    }

    const forbiddenRepoPaths = /\.kite\/sanitizer|verify:ipc|verify:design|src-tauri\/|odd\/tasks\/\*\.md|workspace:kite-/;
    for (const tpl of FALLBACK_AGENT_TEMPLATES) {
      const textFields = [
        tpl.name,
        tpl.roleBadge,
        tpl.summary,
        tpl.watches,
        tpl.does,
        tpl.reports,
        tpl.brief,
        tpl.soulTemplate,
        ...tpl.bundledSkills.flatMap((s) => [s.name, s.description]),
        ...tpl.suggestedRoutines.flatMap((r) => [r.name, r.prompt, r.precheckCommand ?? '']),
      ];
      for (const field of textFields) {
        expect(field).not.toMatch(forbiddenRepoPaths);
      }
      for (const glob of tpl.knowledgePackGlobs ?? []) {
        expect(glob).not.toContain('odd/tasks/*.md');
      }
      for (const ref of tpl.linkedSkillRefs ?? []) {
        expect(ref).not.toMatch(/^workspace:kite-/);
      }
    }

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
        templateId: 'workspace-chief-of-staff',
        agentId: 'ag-proactive-1',
        installedSkillIds: ['proactive-workspace-pulse', 'daily-brief-digest'],
        seededRoutineIds: ['chief-of-staff-look-around'],
        soulWritten: true,
        agent: {
          id: 'ag-proactive-1',
          name: 'Workspace Chief of Staff',
          engine: 'antigravity',
          avatar: null,
          createdAtUnixMs: 1,
          pinned: false,
          order: 0,
        },
      });

    render(<AgentCreatePane agents={[]} onCreated={vi.fn()} onCancel={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Proactive' }));
    await user.click(screen.getByRole('button', { name: /Create from Template/i }));

    await waitFor(() => {
      expect(installSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: 'workspace-chief-of-staff',
          activateRoutinesOnInstall: true,
          confirmedByBuilder: true,
        }),
      );
    });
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
        templateId: 'git-steward',
        agentId: 'ag-ship-1',
        installedSkillIds: ['conventional-slice-commit'],
        seededRoutineIds: ['git-steward-commit-audit'],
        soulWritten: true,
        agent: {
          id: 'ag-ship-1',
          name: 'Git Steward',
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

    await user.click(screen.getByRole('option', { name: /Git Steward/i }));
    await user.click(screen.getByRole('button', { name: /Create from Template/i }));

    await waitFor(() => {
      expect(installSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: 'git-steward',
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

  it('switches template gallery categories, contract labels, and creation pane labels live between en and es', async () => {
    render(
      <AgentCreatePane agents={[]} onCreated={vi.fn()} onCancel={vi.fn()} />
    );

    expect(screen.getByRole('tab', { name: 'Templates' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Create with AI' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Custom' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create from Template' })).toBeInTheDocument();
    expect(screen.getByText('Watches')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('tab', { name: 'Plantillas' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Crear con IA' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Personalizado' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Crear desde plantilla' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Agente en blanco' })).toBeInTheDocument();
    expect(screen.getByText('Supervisa')).toBeInTheDocument();
    expect(screen.getByText('Hace')).toBeInTheDocument();
    expect(screen.getByText('Informa')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('button', { name: 'Create from Template' })).toBeInTheDocument();
  });

  it('enforces S3 template parity, skill <=80 char limits, missedRunPolicy, and preset single source of truth', () => {
    expect(FALLBACK_AGENT_TEMPLATES).toHaveLength(28);

    const uniqueSkills = new Map(
      FALLBACK_AGENT_TEMPLATES.flatMap((tpl) => tpl.bundledSkills).map((skill) => [skill.id, skill])
    );
    expect(uniqueSkills.size).toBe(18);
    const v4SkillIds = new Set(['workspace-hygiene']);
    const v3SkillIds = new Set([
      'product-roadmap-steward',
      'clean-diff-audit',
      'project-guardian-audit',
      'codegraph-impact-map',
    ]);
    for (const skill of uniqueSkills.values()) {
      const expectedVersion = v4SkillIds.has(skill.id) ? 4 : v3SkillIds.has(skill.id) ? 3 : 2;
      expect(skill.version).toBe(expectedVersion);
      expect(skill.defaultEnabled).toBe(true);
      expect(skill.description.length).toBeLessThanOrEqual(80);
    }

    const catchUpRoutineIds = new Set([
      'chief-of-staff-morning-brief',
      'argos-morning-brief',
      'delivery-safe-cleanup',
      'nightly-regression-sweep',
      'ci-daily-health',
      'weekly-dep-audit',
      'morning-kickoff-brief',
      'handoff-rollup',
      'weekly-craft-retro',
    ]);
    const approvalIds = new Set([
      'autonomous-delivery-watchdog',
      'security-policy-auditor',
    ]);
    const neonModelIds = new Set(['evolution-architect', 'verifier']);

    const v9TemplateIds = new Set(['evolution-architect']);
    const v8TemplateIds = new Set(['product-owner', 'argos']);
    const v6TemplateIds = new Set(['spec-keeper', 'git-steward']);
    const v5TemplateIds = new Set(['workspace-chief-of-staff']);
    const v3TemplateIds = new Set([
      'pr-diff-reviewer',
      'ci-health-monitor',
      'issue-repro-triager',
      'autonomous-delivery-watchdog',
    ]);

    for (const tpl of FALLBACK_AGENT_TEMPLATES) {
      const expectedVersion = v9TemplateIds.has(tpl.id)
        ? 9
        : v8TemplateIds.has(tpl.id)
          ? 8
          : v6TemplateIds.has(tpl.id)
            ? 6
            : v5TemplateIds.has(tpl.id)
              ? 5
              : v3TemplateIds.has(tpl.id)
                ? 3
                : 2;
      expect(tpl.version).toBe(expectedVersion);
      expect(['on_demand', 'proactive', 'autonomous']).toContain(tpl.proactivePosture);
      expect(tpl.brief).not.toContain('## Autonomy');
      expect(tpl.brief).not.toContain('SharedContext');
      expect(tpl.brief).not.toContain('kite_thread launch');
      expect(tpl.summary).not.toContain('SharedContext');
      expect(tpl.does).not.toContain('SharedContext');
      expect(tpl.soulTemplate).toContain('## Identity & Demeanor');
      expect(tpl.soulTemplate).toContain('## Core Principles');
      expect(tpl.soulTemplate).toContain('## Boundaries & Safety');
      expect(tpl.soulTemplate).toContain('## Reporting Style');
      expect(tpl.toolPolicies?.memory).toBeDefined();
      expect(tpl.toolPolicies?.routine).toBeDefined();
      if (tpl.defaultMode === 'fullAccess') {
        for (const [family, verdict] of Object.entries(tpl.toolPolicies ?? {})) {
          expect(verdict, `${tpl.id}.${family} should not be 'ask'`).not.toBe('ask');
        }
        expect(tpl.soulTemplate).not.toContain('## Autonomy');
        expect(tpl.brief).not.toMatch(/mutate repository files without explicit builder approval/i);
        expect(tpl.brief).not.toMatch(/execute shell commands.*without explicit builder approval/i);
        expect(tpl.soulTemplate).not.toMatch(/filesystem_write:\s*ask|shell:\s*ask/i);
      }
      expect(tpl.defaultModel).toBe(neonModelIds.has(tpl.id) ? 'gemini-4-neon' : null);
      expect(tpl.memoryWriteApproval).toBe(approvalIds.has(tpl.id));
      for (const glob of tpl.knowledgePackGlobs ?? []) {
        expect(glob).not.toBe('odd/ROADMAP.md');
      }
      for (const routine of tpl.suggestedRoutines) {
        expect(routine.permissionMode).toBe('fullAccess');
        expect(routine.missedRunPolicy).toBe(
          catchUpRoutineIds.has(routine.id) ? 'catch_up_once' : 'skip'
        );
      }
    }

    const byId = new Map(FALLBACK_AGENT_TEMPLATES.map((tpl) => [tpl.id, tpl]));
    expect(byId.get('odd-product-scout')?.knowledgePackGlobs).toEqual(
      expect.arrayContaining(['SPEC*.md', 'TODO*'])
    );
    expect(byId.get('product-owner')?.knowledgePackGlobs).toEqual(
      expect.arrayContaining(['ROADMAP.md'])
    );
    const argosHb = byId
      .get('argos')
      ?.suggestedRoutines.find((r) => r.id === 'argos-heartbeat');
    expect(argosHb?.routineMode).toBe('standard');
    const evo = byId.get('evolution-architect');
    expect(evo?.reflectionMode).toBe('auto');
    expect(evo?.memoryWriteApproval).toBe(false);
    expect(byId.get('git-steward')?.suggestedRoutines[0]?.cadence).toEqual({
      kind: 'event',
      eventKind: 'on_git_commit',
      debounceSecs: 30,
    });
    expect(byId.get('verifier')?.defaultModel).toBe('gemini-4-neon');
    expect(byId.get('root-cause-debugger')?.suggestedRoutines[0]?.cadence).toEqual({
      kind: 'event',
      eventKind: 'on_routine_complete',
      debounceSecs: 30,
    });
    expect(byId.get('issue-repro-triager')?.suggestedRoutines[0]?.cadence).toEqual({
      kind: 'event',
      eventKind: 'on_task_state_change',
      debounceSecs: 30,
    });
    expect(byId.get('docs-onboarding-guide')?.suggestedRoutines[0]?.cadence).toEqual({
      kind: 'interval',
      seconds: 604800,
    });
    expect(byId.get('test-regression-runner')?.suggestedRoutines[0]?.cadence).toEqual({
      kind: 'cron',
      expr: '0 8 * * 1-5',
    });
    expect(byId.get('dependency-patch-steward')?.suggestedRoutines[0]?.cadence).toEqual({
      kind: 'cron',
      expr: '0 10 * * 1',
    });
    expect(byId.get('inbox-handoff-curator')?.suggestedRoutines[0]?.cadence).toEqual({
      kind: 'cron',
      expr: '0 18 * * 1-5',
    });
    expect(byId.get('learning-retro-coach')?.suggestedRoutines[0]?.cadence).toEqual({
      kind: 'cron',
      expr: '0 16 * * 5',
    });

    // mergeTemplateCatalog preserves newer backend fields and falls back when omitted
    const shipBase = byId.get('git-steward')!;
    const merged = mergeTemplateCatalog(undefined, [
      {
        ...shipBase,
        version: 4,
        memoryWriteApproval: true,
        defaultModel: 'gemini-4-neon',
        suggestedRoutines: [
          {
            ...shipBase.suggestedRoutines[0]!,
            missedRunPolicy: 'catch_up_once',
          },
        ],
      },
    ]);
    const mergedShip = merged.find((tpl) => tpl.id === 'git-steward');
    expect(mergedShip?.version).toBe(4);
    expect(mergedShip?.memoryWriteApproval).toBe(true);
    expect(mergedShip?.defaultModel).toBe('gemini-4-neon');
    expect(mergedShip?.suggestedRoutines[0]?.missedRunPolicy).toBe('catch_up_once');

    // Preset wording & single-source derivation
    const backendPreset = SPECIALIST_AGENT_PRESETS.find((p) => p.id === 'backend');
    expect(backendPreset?.summary).not.toContain('Tauri IPC commands');
    expect(backendPreset?.brief).not.toContain('Tauri IPC commands');
    expect(RECOMMENDED_SPECIALIST_TEMPLATES.map((t) => t.id)).toEqual([
      'git-steward',
      'spec-keeper',
      'verifier',
      'product-owner',
      'evolution-architect',
    ]);
    for (const preset of RECOMMENDED_SPECIALIST_TEMPLATES) {
      const tpl = byId.get(preset.id)!;
      expect(preset.name).toBe(tpl.name);
      expect(preset.summary).toBe(tpl.summary);
      expect(preset.brief).toBe(tpl.brief);
      expect(getLocalizedPresetRoleBadge(preset, 'en')).toBeTruthy();
    }
  });

  it('lets user choose target project or Home only and forwards workspacePath on install and customize', async () => {
    const user = userEvent.setup();
    const onInstall = vi.fn();
    const onCustomize = vi.fn();

    render(
      <AgentTemplatesGallery
        templates={FALLBACK_AGENT_TEMPLATES}
        workspaces={[
          {
            id: 'ws-crm',
            displayName: 'crm-conecta',
            path: 'C:\\Repos\\crm-conecta',
            createdAtUnixMs: 1,
            lastOpenedAtUnixMs: 2,
            pinned: false,
            available: true,
          } as any,
          {
            id: 'ws-kite',
            displayName: 'kite',
            path: 'C:\\Repos\\kite',
            createdAtUnixMs: 2,
            lastOpenedAtUnixMs: 1,
            pinned: false,
            available: true,
          } as any,
        ]}
        workspaceId="ws-crm"
        onInstallTemplate={onInstall}
        onCustomizeInEditor={onCustomize}
        onSelectBlankAgent={vi.fn()}
      />
    );

    const projectSelect = screen.getByRole('combobox', { name: 'Project' });
    await user.click(projectSelect);
    const projectLists = screen.getAllByRole('listbox');
    const projectList = projectLists[projectLists.length - 1]!;
    await user.click(within(projectList).getByRole('option', { name: /kite/i }));

    await user.click(screen.getByRole('button', { name: 'Customize in Editor' }));
    expect(onCustomize).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: 'C:\\Repos\\kite',
      })
    );

    await user.click(screen.getByRole('button', { name: /Create from Template/i }));
    expect(onInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: 'C:\\Repos\\kite',
      })
    );
  });
});
