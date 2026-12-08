import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { CampaignsView } from '../CampaignsView';
import * as campaignsIpc from '../../../lib/ipc/agentCampaigns';
import type { AgentProfile, Workspace } from '../../../types';
import type { CampaignSlice, EvolutionCampaign } from '../../../lib/ipc/agentCampaigns';

vi.mock('../../../lib/ipc/agentCampaigns', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/agentCampaigns')>(
    '../../../lib/ipc/agentCampaigns',
  );
  return {
    ...actual,
    listAgentCampaigns: vi.fn(),
    listCampaignSlices: vi.fn(),
    saveAgentCampaign: vi.fn(),
    deleteAgentCampaign: vi.fn(),
    startAgentCampaign: vi.fn(),
    pauseAgentCampaign: vi.fn(),
    resumeAgentCampaign: vi.fn(),
    approveCampaignProposal: vi.fn(),
    acceptCampaignSlice: vi.fn(),
    rejectCampaignSlice: vi.fn(),
  };
});

const SAMPLE_AGENTS: AgentProfile[] = [
  {
    id: 'agent-evo',
    name: 'Evolution Architect',
    engine: 'antigravity',
    purpose: 'Autonomous evolution',
    brief: 'Lead evolution campaigns',
    avatar: null,
    pinned: false,
    order: 0,
    createdAtUnixMs: 1000,
  },
];

const SAMPLE_WORKSPACES: Workspace[] = [
  {
    id: 'c:/repo/kite',
    displayName: 'kite',
  } as Workspace,
];

const SAMPLE_CAMPAIGN: EvolutionCampaign = {
  id: 'camp-1',
  name: 'Overnight Thread Evolution',
  agentId: 'agent-evo',
  workspaceId: 'c:/repo/kite',
  executionMode: 'autonomous',
  status: 'paused',
  pauseReason: 'Campaign consumed 20.4% of Weekly Limit (limit 20%).',
  currentFocusId: 'f1',
  currentStage: 'verify_and_evidence',
  currentSliceId: 'slice-1',
  consecutiveFailures: 0,
  quotaPolicy: {
    weeklyWarnPercent: 15,
    weeklyPausePercent: 20,
    minWeeklyRemainingFloor: null,
    fallbackMaxSlicesPerCycle: 4,
    maxConsecutiveFailures: 3,
    activeWindowStartHour: null,
    activeWindowEndHour: null,
    utcOffsetMinutes: -180,
  },
  quotaSnapshot: {
    providerId: 'antigravity',
    windowName: 'Weekly Limit',
    baselineUsagePercent: 10,
    currentUsagePercent: 30.4,
    deltaPercent: 20.4,
    resetsAt: '2026-12-13T00:00:00Z',
    fallbackActive: false,
    slicesInCycle: 2,
    warned: true,
  },
  focuses: [
    {
      id: 'f1',
      title: 'Thread UX',
      goal: 'Keep thread composer and timeline snappy',
      scopePaths: ['src/components/views/chat'],
      oddFilters: ['thread'],
      targetSlicesMin: 2,
      targetSlicesMax: 4,
      forbiddenZones: ['src/components/TitleBar.tsx'],
      priority: 1,
      status: 'active',
      completedSlices: 1,
    },
  ],
  tasteRejections: [],
  createdAtUnixMs: 1000,
  updatedAtUnixMs: 2000,
};

const SAMPLE_SLICE: CampaignSlice = {
  id: 'slice-1',
  campaignId: 'camp-1',
  focusId: 'f1',
  title: 'Composer Ctrl+Enter hint',
  summary: 'Surfaces concise submit hint without clipping at 960x680.',
  status: 'ready_for_review',
  branchName: 'auto/evolve-thread-ux-slice01',
  oddPath: 'odd/tasks/composer-hint.md',
  debateId: 'deb-1',
  debate: {
    id: 'deb-1',
    campaignId: 'camp-1',
    sliceId: 'slice-1',
    proposalTitle: 'Composer Ctrl+Enter hint',
    round: 1,
    finalDecision: 'APPROVE',
    createdAtUnixMs: 1500,
    judges: [
      {
        judgeRole: 'product_value',
        verdict: 'APPROVE',
        confidence: 0.92,
        rationale: 'Clear discoverability improvement.',
        blockingObjections: [],
        requiredGuards: [],
      },
      {
        judgeRole: 'skeptic_blast_radius',
        verdict: 'APPROVE',
        confidence: 0.88,
        rationale: 'Scoped cleanly to Composer footer.',
        blockingObjections: [],
        requiredGuards: ['Check 960x680 screenshot'],
      },
    ],
  },
  evidence: {
    oddPath: 'odd/tasks/composer-hint.md',
    branchName: 'auto/evolve-thread-ux-slice01',
    commitSha: '1234abcd',
    diffStat: '2 files changed, 28 insertions(+)',
    gateVerdict: 'PASS',
    tier: 'tier2',
    verifierVerdict: 'APPROVE',
    testSummary: '14/14 Vitest passed',
    artifacts: [
      {
        kind: 'png',
        label: 'Before 1366x840',
        path: 'https://example.com/before.png',
        viewport: '1366x840',
        phase: 'before',
      },
      {
        kind: 'png',
        label: 'Desktop 1366x840',
        path: 'https://example.com/desktop.png',
        viewport: '1366x840',
        phase: 'after',
      },
    ],
  },
  activeThreadId: 'thread-live-1',
  worktreePath: '.kite/worktrees/campaign-kite/slice-1',
  createdAtUnixMs: 1400,
  updatedAtUnixMs: 1900,
};

describe('CampaignsView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests();
    vi.mocked(campaignsIpc.listAgentCampaigns).mockResolvedValue({
      campaigns: [SAMPLE_CAMPAIGN],
    });
    vi.mocked(campaignsIpc.listCampaignSlices).mockResolvedValue({
      slices: [SAMPLE_SLICE],
    });
    vi.mocked(campaignsIpc.resumeAgentCampaign).mockResolvedValue({
      campaign: { ...SAMPLE_CAMPAIGN, status: 'running', pauseReason: null },
    });
    vi.mocked(campaignsIpc.acceptCampaignSlice).mockResolvedValue({
      slice: { ...SAMPLE_SLICE, status: 'accepted' },
    });
    vi.mocked(campaignsIpc.rejectCampaignSlice).mockResolvedValue({
      slice: { ...SAMPLE_SLICE, status: 'rejected' },
    });
    vi.mocked(campaignsIpc.saveAgentCampaign).mockResolvedValue({
      campaign: { ...SAMPLE_CAMPAIGN, id: 'camp-new', name: 'New Nightly Focus' },
    });
    vi.mocked(campaignsIpc.approveCampaignProposal).mockResolvedValue({
      slice: { ...SAMPLE_SLICE, status: 'approved_for_build' },
      started: true,
    });
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('renders pipeline strip, quota pause notice, blind debate verdicts, and visual evidence', async () => {
    const onDigestCountChange = vi.fn();
    render(
      <CampaignsView
        agents={SAMPLE_AGENTS}
        workspaces={SAMPLE_WORKSPACES}
        onDigestCountChange={onDigestCountChange}
      />,
    );

    expect(
      await screen.findByRole('heading', { name: 'Overnight Thread Evolution' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Campaign consumed 20.4% of Weekly Limit/i)).toBeInTheDocument();
    expect(screen.getByTestId('campaign-pipeline-strip')).toBeInTheDocument();
    expect(screen.getByText('Composer Ctrl+Enter hint')).toBeInTheDocument();
    expect(screen.getByTestId('before-after-slice-1')).toBeInTheDocument();
    expect(screen.getByAltText('Before 1366x840')).toBeInTheDocument();
    expect(screen.getByAltText('Desktop 1366x840')).toBeInTheDocument();
    expect(onDigestCountChange).toHaveBeenCalledWith(1);

    // Expand Blind Debate judges
    const debateBtn = screen.getByRole('button', { name: /Blind Pre-Build Debate/i });
    fireEvent.click(debateBtn);
    expect(screen.getByText('Clear discoverability improvement.')).toBeInTheDocument();
    expect(screen.getByText('Scoped cleanly to Composer footer.')).toBeInTheDocument();

    // Resume +10%
    fireEvent.click(screen.getByRole('button', { name: 'Resume +10%' }));
    await waitFor(() => {
      expect(campaignsIpc.resumeAgentCampaign).toHaveBeenCalledWith('camp-1', 10);
    });
  });

  it('supports Accept & Merge, Reject with taste-memory reason, and creating a campaign', async () => {
    render(<CampaignsView agents={SAMPLE_AGENTS} workspaces={SAMPLE_WORKSPACES} />);
    await screen.findByText('Composer Ctrl+Enter hint');

    fireEvent.click(screen.getByRole('button', { name: 'Accept & Merge' }));
    await waitFor(() => {
      expect(campaignsIpc.acceptCampaignSlice).toHaveBeenCalledWith('slice-1');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const reasonInput = screen.getByLabelText('Rejection reason');
    fireEvent.change(reasonInput, { target: { value: 'Too noisy in compact mode' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Reject' }));
    await waitFor(() => {
      expect(campaignsIpc.rejectCampaignSlice).toHaveBeenCalledWith(
        'slice-1',
        'Too noisy in compact mode',
      );
    });

    // Create new campaign
    fireEvent.click(screen.getByRole('button', { name: 'New campaign' }));
    const nameInput = screen.getByPlaceholderText(/Overnight Thread/i);
    fireEvent.change(nameInput, { target: { value: 'New Nightly Focus' } });
    const focusTitle = screen.getByPlaceholderText(/Thread Composer/i);
    fireEvent.change(focusTitle, { target: { value: 'Routines UX' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Campaign' }));
    await waitFor(() => {
      expect(campaignsIpc.saveAgentCampaign).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'New Nightly Focus',
          agentId: 'agent-evo',
          quotaPolicy: expect.objectContaining({ weeklyPausePercent: 20 }),
        }),
      );
    });
  });

  it('closes on Escape or Back and surfaces IPC errors explicitly', async () => {
    const onBack = vi.fn();
    vi.mocked(campaignsIpc.listAgentCampaigns).mockRejectedValueOnce(new Error('DB locked'));

    render(
      <CampaignsView
        agents={SAMPLE_AGENTS}
        workspaces={SAMPLE_WORKSPACES}
        onBack={onBack}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('DB locked');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onBack).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Back to Agents' }));
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it('supports 1-click execution mode toggle, propose-first approval, and internal references', async () => {
    const awaitingSlice: CampaignSlice = {
      ...SAMPLE_SLICE,
      id: 'slice-await-1',
      title: 'Add Timeline Filter Pill',
      status: 'awaiting_approval',
      branchName: null,
      evidence: null,
      proposal: {
        title: 'Add Timeline Filter Pill',
        focusId: 'f1',
        problemEvidence: ['Timeline.tsx:40'],
        proposedChange: 'Add compact status filter pill above thread list',
        expectedUserValue: 'Faster filtering in long threads',
        verificationPlan: 'Vitest + 1366x840 screenshot',
        tier: 'tier2',
        nonGoals: [],
      },
    };
    vi.mocked(campaignsIpc.listCampaignSlices).mockResolvedValue({
      slices: [SAMPLE_SLICE, awaitingSlice],
    });

    render(<CampaignsView agents={SAMPLE_AGENTS} workspaces={SAMPLE_WORKSPACES} />);
    await screen.findByRole('heading', { name: 'Overnight Thread Evolution' });

    // 1-click toggle from autonomous -> propose_first
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Propose First' }));
    await waitFor(() => {
      expect(campaignsIpc.saveAgentCampaign).toHaveBeenCalledWith(
        expect.objectContaining({ executionMode: 'propose_first' }),
      );
    });

    // Switch to Awaiting Approval filter tab & approve proposal
    fireEvent.click(screen.getByRole('tab', { name: /Awaiting Approval/i }));
    expect(await screen.findByText('Add Timeline Filter Pill')).toBeInTheDocument();
    expect(
      screen.getByText('Add compact status filter pill above thread list'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve & Build' }));
    await waitFor(() => {
      expect(campaignsIpc.approveCampaignProposal).toHaveBeenCalledWith('slice-await-1', true);
    });

    // Editor supports internal clean-room references
    fireEvent.click(screen.getByRole('button', { name: 'New campaign' }));
    fireEvent.change(screen.getByPlaceholderText(/Overnight Thread/i), {
      target: { value: 'Referenced Polish' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Thread Composer/i), {
      target: { value: 'Dock Toolbar' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add Reference' }));
    fireEvent.change(screen.getByLabelText('Reference 1 label'), {
      target: { value: 'OSS Dock Layout' },
    });
    fireEvent.change(screen.getByLabelText('Reference 1 URL or path'), {
      target: { value: 'https://example.org/dock' },
    });
    fireEvent.change(screen.getByLabelText('Reference 1 notes'), {
      target: { value: 'Match 28px toolbar density' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Campaign' }));
    await waitFor(() => {
      expect(campaignsIpc.saveAgentCampaign).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Referenced Polish',
          focuses: [
            expect.objectContaining({
              references: [
                {
                  label: 'OSS Dock Layout',
                  urlOrPath: 'https://example.org/dock',
                  notes: 'Match 28px toolbar density',
                },
              ],
            }),
          ],
        }),
      );
    });
  });

  it('applies Canary preset, saves Dry-Run toggle, validates warn < pause, and closes editor on Escape', async () => {
    const onBack = vi.fn();
    render(
      <CampaignsView
        agents={SAMPLE_AGENTS}
        workspaces={SAMPLE_WORKSPACES}
        onBack={onBack}
      />,
    );
    await screen.findByRole('heading', { name: 'Overnight Thread Evolution' });

    fireEvent.click(screen.getByRole('button', { name: 'New campaign' }));
    expect(screen.getByRole('dialog', { name: 'New Evolution Campaign' })).toBeInTheDocument();

    // Escape closes editor without calling onBack
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'New Evolution Campaign' })).not.toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();

    // Re-open, apply Canary preset, enable Dry-Run, and save
    fireEvent.click(screen.getByRole('button', { name: 'New campaign' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply Canary Preset' }));

    // Every SelectMenu trigger must render a visible selected label (never blank)
    expect(screen.getByRole('combobox', { name: 'Owner agent' })).toHaveTextContent(
      'Evolution Architect',
    );
    expect(screen.getByRole('combobox', { name: 'Target workspace' })).toHaveTextContent(
      'kite',
    );
    expect(screen.getByRole('combobox', { name: 'Campaign execution mode' })).toHaveTextContent(
      'Propose First (approval gate)',
    );
    expect(screen.getByRole('combobox', { name: 'Focus execution mode' })).toHaveTextContent(
      'Inherit campaign mode',
    );
    fireEvent.change(screen.getByPlaceholderText(/Overnight Thread/i), {
      target: { value: 'Canary Smoke' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Thread Composer/i), {
      target: { value: 'Canary Focus' },
    });

    // Validation: weeklyWarnPercent >= weeklyPausePercent
    fireEvent.change(screen.getByLabelText('Weekly warn (%)'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Campaign' }));
    expect(
      await screen.findByText(/Weekly warn \(%\) must be lower than weekly hard pause/i),
    ).toBeInTheDocument();
    expect(campaignsIpc.saveAgentCampaign).not.toHaveBeenCalled();

    // Re-apply Canary preset (3% warn / 5% pause) and toggle Dry-Run
    fireEvent.click(screen.getByRole('button', { name: 'Apply Canary Preset' }));
    fireEvent.click(
      screen.getByLabelText(/Dry-Run: Scout \+ Blind Debate only/i),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save Campaign' }));

    await waitFor(() => {
      expect(campaignsIpc.saveAgentCampaign).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Canary Smoke',
          executionMode: 'propose_first',
          dryRun: true,
          quotaPolicy: expect.objectContaining({
            weeklyWarnPercent: 3,
            weeklyPausePercent: 5,
            fallbackMaxSlicesPerCycle: 1,
          }),
          focuses: [
            expect.objectContaining({
              title: 'Canary Focus',
              targetSlicesMin: 1,
              targetSlicesMax: 1,
            }),
          ],
        }),
      );
    });
  });

  it('uses kite-campaign-media URLs, handles image onError, renders log/diff cards, closes lightbox on Escape, requires 2-step delete, and opens live thread', async () => {
    const onOpenThread = vi.fn();
    const onBack = vi.fn();
    const mediaSlice: CampaignSlice = {
      ...SAMPLE_SLICE,
      evidence: {
        ...SAMPLE_SLICE.evidence!,
        artifacts: [
          {
            kind: 'log',
            label: 'Gate Log',
            path: '.kite/campaigns/camp-1/slices/slice-1/evidence/gate.log',
          },
          {
            kind: 'png',
            label: 'Local Capture',
            path: '.kite/campaigns/camp-1/slices/slice-1/evidence/after.png',
            viewport: '1366x840',
            phase: 'after',
          },
        ],
      },
    };
    vi.mocked(campaignsIpc.listCampaignSlices).mockResolvedValue({
      slices: [mediaSlice],
    });
    vi.mocked(campaignsIpc.deleteAgentCampaign).mockResolvedValue({
      deleted: true,
      campaignId: 'camp-1',
    });

    render(
      <CampaignsView
        agents={SAMPLE_AGENTS}
        workspaces={SAMPLE_WORKSPACES}
        onBack={onBack}
        onOpenThread={onOpenThread}
      />,
    );

    const img = (await screen.findByAltText('Local Capture')) as HTMLImageElement;
    expect(img.getAttribute('src')).toContain('kite-campaign-media');
    expect(img.getAttribute('src')).toContain('slice-1/1');

    // Image onError fallback
    fireEvent.error(img);
    expect(await screen.findByText('Preview unavailable')).toBeInTheDocument();
    expect(screen.getByText('after.png')).toBeInTheDocument();

    // Log card opens safe lightbox and closes on Escape
    fireEvent.click(screen.getByRole('button', { name: 'Inspect Gate Log' }));
    expect(screen.getByRole('dialog', { name: 'Gate Log' })).toBeInTheDocument();
    expect(screen.getByText('LOG Artifact')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Gate Log' })).not.toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();

    // Live thread observability
    fireEvent.click(screen.getByRole('button', { name: 'Inspect Live Thread' }));
    expect(onOpenThread).toHaveBeenCalledWith('thread-live-1');

    // 2-step delete confirmation
    fireEvent.click(screen.getByRole('button', { name: 'Delete campaign' }));
    expect(campaignsIpc.deleteAgentCampaign).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => {
      expect(campaignsIpc.deleteAgentCampaign).toHaveBeenCalledWith('camp-1');
    });
  });

  it('switches CampaignsView, pipeline strip, editor drawer, and morning digest live between en and es', async () => {
    render(
      <CampaignsView
        agents={SAMPLE_AGENTS}
        workspaces={SAMPLE_WORKSPACES}
      />,
    );

    expect(await screen.findByText('Evolution Campaigns')).toBeInTheDocument();
    expect(screen.getByTestId('morning-review-digest')).toHaveTextContent('Morning Review Digest');
    expect(screen.getByTestId('campaign-pipeline-strip')).toHaveTextContent('Verify & Evidence');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Campañas de evolución')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nueva campaña' })).toBeInTheDocument();
    expect(screen.getByTestId('morning-review-digest')).toHaveTextContent(
      'Resumen matutino de revisión',
    );
    expect(screen.getByTestId('campaign-pipeline-strip')).toHaveTextContent(
      'Verificación y evidencia',
    );
    expect(screen.getByRole('button', { name: 'Aceptar y fusionar' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Nueva campaña' }));
    expect(
      screen.getByRole('dialog', { name: 'Nueva campaña de evolución' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aplicar perfil Canary' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(
      screen.getByRole('dialog', { name: 'New Evolution Campaign' }),
    ).toBeInTheDocument();
  });
});
