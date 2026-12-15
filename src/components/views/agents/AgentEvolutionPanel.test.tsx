import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import { AgentEvolutionPanel } from './AgentEvolutionPanel';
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
    startAgentCampaign: vi.fn(),
    pauseAgentCampaign: vi.fn(),
    resumeAgentCampaign: vi.fn(),
    draftCampaignFromRoadmap: vi.fn(),
    upsertCampaignFocus: vi.fn(),
    acceptCampaignSlice: vi.fn(),
    acceptAllReadyCampaignSlices: vi.fn(),
    rejectCampaignSlice: vi.fn(),
  };
});

const SAMPLE_AGENT: AgentProfile = {
  id: 'evolution-architect',
  name: 'Evolution Architect',
  engine: 'antigravity',
  purpose: 'Continuous product evolution',
  avatar: null,
  createdAtUnixMs: 1000,
  pinned: false,
  order: 0,
  continuousEvolutionEnabled: true,
};

const SAMPLE_WORKSPACES: Workspace[] = [
  {
    id: 'ws-kite',
    displayName: 'kite',
    createdAtUnixMs: 1000,
    lastOpenedAtUnixMs: 1000,
    pinned: false,
    available: true,
  },
  {
    id: 'ws-canto',
    displayName: 'canto-ui',
    createdAtUnixMs: 1000,
    lastOpenedAtUnixMs: 1000,
    pinned: false,
    available: true,
  },
];

const SAMPLE_CAMPAIGN: EvolutionCampaign = {
  id: 'camp-evo-1',
  name: 'Polish Thread Composer',
  goal: 'Polish thread composer and add tests',
  agentId: 'evolution-architect',
  workspaceId: 'ws-kite',
  executionMode: 'autonomous',
  debateMode: 'adaptive',
  maxRefinementPasses: 3,
  status: 'running',
  currentStage: 'refine',
  currentSliceId: 'slice-ready-1',
  consecutiveFailures: 0,
  quotaPolicy: {
    weeklyWarnPercent: 15,
    weeklyPausePercent: 20,
    minWeeklyRemainingFloor: null,
    fallbackMaxSlicesPerCycle: 8,
    maxConsecutiveFailures: 3,
    activeWindowStartHour: null,
    activeWindowEndHour: null,
    utcOffsetMinutes: 0,
  },
  focuses: [
    {
      id: 'focus-1',
      title: 'Composer UX',
      goal: 'Tighten composer spacing',
      scopePaths: [],
      oddFilters: [],
      targetSlicesMin: 1,
      targetSlicesMax: 4,
      forbiddenZones: ['src/components/TitleBar.tsx'],
      priority: 1,
      status: 'active',
      completedSlices: 0,
    },
  ],
  tasteRejections: [],
  createdAtUnixMs: 1000,
  updatedAtUnixMs: 2000,
};

const READY_SLICE_1: CampaignSlice = {
  id: 'slice-ready-1',
  campaignId: 'camp-evo-1',
  focusId: 'focus-1',
  title: 'Refine composer footer spacing',
  summary: 'Aligned footer buttons and added keyboard hint.',
  status: 'ready_for_review',
  refinementPass: 2,
  maxRefinementPasses: 3,
  refinementHistory: [
    {
      pass: 1,
      phase: 'verify_and_evidence',
      verdict: 'REFINE',
      qualityScore: 74,
      findings: ['Footer hint wraps awkwardly at 960px'],
      summary: 'Needs responsive spacing polish',
      recordedAtUnixMs: 1500,
    },
    {
      pass: 2,
      phase: 'verify_and_evidence',
      verdict: 'APPROVE',
      qualityScore: 93,
      findings: [],
      summary: 'Clean alignment across all viewports',
      recordedAtUnixMs: 1800,
    },
  ],
  branchName: 'auto/evolve-composer-01',
  createdAtUnixMs: 1200,
  updatedAtUnixMs: 1900,
};

const READY_SLICE_2: CampaignSlice = {
  id: 'slice-ready-2',
  campaignId: 'camp-evo-1',
  focusId: 'focus-1',
  title: 'Add composer shortcut test',
  summary: 'Covers Ctrl+Enter submission.',
  status: 'ready_for_review',
  refinementPass: 1,
  maxRefinementPasses: 3,
  refinementHistory: [],
  branchName: 'auto/evolve-composer-02',
  createdAtUnixMs: 1300,
  updatedAtUnixMs: 1950,
};

describe('AgentEvolutionPanel', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    vi.clearAllMocks();
    vi.mocked(campaignsIpc.listAgentCampaigns).mockResolvedValue({
      campaigns: [SAMPLE_CAMPAIGN],
    });
    vi.mocked(campaignsIpc.listCampaignSlices).mockResolvedValue({
      slices: [READY_SLICE_1, READY_SLICE_2],
    });
    vi.mocked(campaignsIpc.saveAgentCampaign).mockResolvedValue({
      campaign: SAMPLE_CAMPAIGN,
    });
    vi.mocked(campaignsIpc.startAgentCampaign).mockResolvedValue({
      campaign: SAMPLE_CAMPAIGN,
    });
    vi.mocked(campaignsIpc.draftCampaignFromRoadmap).mockResolvedValue({
      campaign: SAMPLE_CAMPAIGN,
      started: false,
    });
    vi.mocked(campaignsIpc.upsertCampaignFocus).mockResolvedValue({
      campaign: SAMPLE_CAMPAIGN,
    });
    vi.mocked(campaignsIpc.acceptCampaignSlice).mockResolvedValue({
      slice: { ...READY_SLICE_1, status: 'accepted' },
    });
    vi.mocked(campaignsIpc.acceptAllReadyCampaignSlices).mockResolvedValue({
      accepted: [READY_SLICE_1, READY_SLICE_2],
      failed: [],
      acceptedCount: 2,
      failedCount: 0,
    });
  });

  it('renders active cycle, pass history, scope form, and batch accept controls', async () => {
    const onSummaryChange = vi.fn();
    render(
      <AgentEvolutionPanel
        agent={SAMPLE_AGENT}
        workspaces={SAMPLE_WORKSPACES}
        onSummaryChange={onSummaryChange}
      />,
    );

    expect(await screen.findByText('Polish Thread Composer')).toBeInTheDocument();
    expect(screen.getByTestId('agent-evolution-active-pass')).toHaveTextContent('Pass 2/3');
    expect(onSummaryChange).toHaveBeenCalledWith({
      readyCount: 2,
      isRunning: true,
      campaignsCount: 1,
    });

    // Expand refinement pass history on ready slice
    fireEvent.click(screen.getByTestId('agent-evolution-history-toggle-slice-ready-1'));
    expect(screen.getByText(/Pass 1 · REFINE \(74\)/)).toBeInTheDocument();
    expect(screen.getByText('Footer hint wraps awkwardly at 960px')).toBeInTheDocument();
    expect(screen.getByText(/Pass 2 · APPROVE \(93\)/)).toBeInTheDocument();

    // Add focus scope inline
    fireEvent.click(screen.getByTestId('agent-evolution-add-scope-toggle'));
    fireEvent.change(screen.getByTestId('agent-evolution-scope-title'), {
      target: { value: 'Settings Tab' },
    });
    fireEvent.click(screen.getByTestId('agent-evolution-scope-save'));
    await waitFor(() => {
      expect(campaignsIpc.upsertCampaignFocus).toHaveBeenCalledWith('camp-evo-1', {
        title: 'Settings Tab',
        goal: 'Settings Tab',
        priority: 2,
      });
    });

    // Accept single slice & accept all ready
    fireEvent.click(screen.getByTestId('agent-evolution-accept-slice-ready-1'));
    await waitFor(() => {
      expect(campaignsIpc.acceptCampaignSlice).toHaveBeenCalledWith('slice-ready-1');
    });

    fireEvent.click(screen.getByTestId('agent-evolution-accept-all'));
    await waitFor(() => {
      expect(campaignsIpc.acceptAllReadyCampaignSlices).toHaveBeenCalledWith('camp-evo-1');
    });
  });

  it('launches a cycle with selected refinement passes, seeds from roadmap, and opens global review', async () => {
    vi.mocked(campaignsIpc.listAgentCampaigns).mockResolvedValue({ campaigns: [] });
    vi.mocked(campaignsIpc.listCampaignSlices).mockResolvedValue({ slices: [] });

    const openCampaignsSpy = vi.fn();
    window.addEventListener('kite:open-campaigns', openCampaignsSpy);

    render(<AgentEvolutionPanel agent={SAMPLE_AGENT} workspaces={SAMPLE_WORKSPACES} />);

    expect(await screen.findByTestId('agent-evolution-empty')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('agent-evolution-passes-2'));
    fireEvent.change(screen.getByTestId('agent-evolution-goal-input'), {
      target: { value: 'Upgrade diff viewer keyboard navigation' },
    });
    fireEvent.click(screen.getByTestId('agent-evolution-launch-cycle'));

    await waitFor(() => {
      expect(campaignsIpc.saveAgentCampaign).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Upgrade diff viewer keyboard navigation',
          goal: 'Upgrade diff viewer keyboard navigation',
          agentId: 'evolution-architect',
          workspaceId: 'ws-kite',
          maxRefinementPasses: 2,
        }),
      );
      expect(campaignsIpc.startAgentCampaign).toHaveBeenCalledWith('camp-evo-1');
    });

    fireEvent.click(screen.getByTestId('agent-evolution-seed-roadmap'));
    await waitFor(() => {
      expect(campaignsIpc.draftCampaignFromRoadmap).toHaveBeenCalledWith({
        agentId: 'evolution-architect',
        workspaceId: 'ws-kite',
        maxRefinementPasses: 2,
      });
    });

    fireEvent.click(screen.getByTestId('agent-evolution-all-review'));
    expect(openCampaignsSpy).toHaveBeenCalledTimes(1);
    window.removeEventListener('kite:open-campaigns', openCampaignsSpy);
  });

  it('defaults workspace from activeWorkspaceId and allows switching target project via selector', async () => {
    vi.mocked(campaignsIpc.listAgentCampaigns).mockResolvedValue({ campaigns: [] });
    vi.mocked(campaignsIpc.listCampaignSlices).mockResolvedValue({ slices: [] });

    render(
      <AgentEvolutionPanel
        agent={SAMPLE_AGENT}
        workspaces={SAMPLE_WORKSPACES}
        activeWorkspaceId="ws-canto"
      />,
    );

    expect(await screen.findByTestId('agent-evolution-workspace-row')).toBeInTheDocument();
    const workspaceTrigger = screen.getByRole('combobox', { name: 'Select target project' });
    expect(workspaceTrigger).toHaveTextContent('canto-ui');

    // Switch back to ws-kite via SelectMenu
    fireEvent.click(workspaceTrigger);
    fireEvent.click(await screen.findByRole('option', { name: /kite/i }));
    expect(workspaceTrigger).toHaveTextContent('kite');

    fireEvent.change(screen.getByTestId('agent-evolution-goal-input'), {
      target: { value: 'Improve keyboard navigation' },
    });
    fireEvent.click(screen.getByTestId('agent-evolution-launch-cycle'));

    await waitFor(() => {
      expect(campaignsIpc.saveAgentCampaign).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'ws-kite',
        }),
      );
    });

    fireEvent.click(screen.getByTestId('agent-evolution-seed-roadmap'));
    await waitFor(() => {
      expect(campaignsIpc.draftCampaignFromRoadmap).toHaveBeenCalledWith({
        agentId: 'evolution-architect',
        workspaceId: 'ws-kite',
        maxRefinementPasses: 3,
      });
    });
  });
});
