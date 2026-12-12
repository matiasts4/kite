import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../../lib/i18n';
import { AgentReconcileBanner } from './AgentReconcileBanner';
import type { ReconcileReport } from '../../../../lib/ipc/agentReconcile';

const mockInspectAgentReconciliation = vi.fn();
const mockRunAgentReconciliation = vi.fn();

vi.mock('../../../../lib/ipc/agentReconcile', () => ({
  inspectAgentReconciliation: (...args: unknown[]) => mockInspectAgentReconciliation(...args),
  runAgentReconciliation: (...args: unknown[]) => mockRunAgentReconciliation(...args),
}));

const sampleInspectReport: ReconcileReport = {
  contractVersion: 2,
  appVersion: '0.1.120',
  dryRun: true,
  backupPath: null,
  agentsChecked: 5,
  autoAppliedCount: 2,
  stagedCount: 1,
  oddEntriesPurged: 4,
  orphansFound: 1,
  orphansCleaned: 0,
  actions: [
    {
      agentId: 'agent-1',
      agentName: 'Ship Guard',
      lane: 'staged_for_review',
      targetKind: 'brief',
      targetId: 'brief',
      summary: 'Stage updated template brief diff for review.',
    },
    {
      agentId: 'agent-2',
      agentName: 'Orion',
      lane: 'auto_applied',
      targetKind: 'skill',
      targetId: 'odd-workflow',
      summary: 'Upgrade untouched bundled skill to v2.',
    },
  ],
  doctorFindings: [
    {
      severity: 'warning',
      code: 'knowledge_pack_root_mismatch',
      agentId: 'agent-1',
      agentName: 'Ship Guard',
      message: 'Knowledge pack root points to a missing workspace folder.',
      autoFixable: true,
    },
    {
      severity: 'error',
      code: 'brief_policy_contradiction',
      agentId: 'agent-2',
      agentName: 'Orion',
      message: 'Brief instructs unrestricted writes while tool policy denies filesystem_write.',
      autoFixable: false,
    },
  ],
};

const sampleAppliedReport: ReconcileReport = {
  contractVersion: 2,
  appVersion: '0.1.120',
  dryRun: false,
  backupPath: 'backups/pre-reconcile-c2-2026-12-09',
  agentsChecked: 5,
  autoAppliedCount: 2,
  stagedCount: 1,
  oddEntriesPurged: 4,
  orphansFound: 1,
  orphansCleaned: 0,
  actions: [
    {
      agentId: 'agent-1',
      agentName: 'Ship Guard',
      lane: 'staged_for_review',
      targetKind: 'brief',
      targetId: 'brief',
      summary: 'Staged brief update in pending-writes.json.',
    },
  ],
  doctorFindings: [
    {
      severity: 'error',
      code: 'brief_policy_contradiction',
      agentId: 'agent-2',
      agentName: 'Orion',
      message: 'Brief instructs unrestricted writes while tool policy denies filesystem_write.',
      autoFixable: false,
    },
  ],
};

describe('AgentReconcileBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('displays findings and doctor count from inspectAgentReconciliation and expands details', async () => {
    mockInspectAgentReconciliation.mockResolvedValueOnce(sampleInspectReport);

    render(<AgentReconcileBanner />);

    await waitFor(() => {
      expect(mockInspectAgentReconciliation).toHaveBeenCalledWith({ dryRun: true });
    });

    expect(screen.getByText('Contract v2')).toBeInTheDocument();
    expect(screen.getByText('5 items need attention')).toBeInTheDocument();
    expect(screen.getByText('2 findings')).toBeInTheDocument();
    expect(screen.getByText('5 checked')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Details/i }));

    const detailsRegion = screen.getByLabelText('Reconciliation details');
    expect(within(detailsRegion).getByText('Knowledge pack path mismatch')).toBeInTheDocument();
    expect(within(detailsRegion).getByText('Brief vs. tool policy conflict')).toBeInTheDocument();
    expect(within(detailsRegion).getByText('Staged for review')).toBeInTheDocument();
    expect(
      within(detailsRegion).getByText('Knowledge pack root points to a missing workspace folder.'),
    ).toBeInTheDocument();
  });

  it('shows Aligned when dry-run finds zero attention items and doctor checks', async () => {
    mockInspectAgentReconciliation.mockResolvedValueOnce({
      ...sampleInspectReport,
      autoAppliedCount: 0,
      stagedCount: 0,
      oddEntriesPurged: 0,
      orphansFound: 0,
      actions: [],
      doctorFindings: [],
    });

    render(<AgentReconcileBanner />);

    await waitFor(() => {
      expect(screen.getByText('Aligned')).toBeInTheDocument();
    });
    expect(screen.getByText('0 findings')).toBeInTheDocument();
  });

  it('runs reconciliation with expected flags, respects cleanupOrphans checkbox, and surfaces backup path and staged count', async () => {
    const onReconciled = vi.fn();
    mockInspectAgentReconciliation.mockResolvedValueOnce(sampleInspectReport);
    mockRunAgentReconciliation
      .mockResolvedValueOnce(sampleAppliedReport)
      .mockResolvedValueOnce({
        ...sampleAppliedReport,
        orphansCleaned: 1,
      });

    render(<AgentReconcileBanner onReconciled={onReconciled} />);

    await waitFor(() => {
      expect(screen.getByText('5 items need attention')).toBeInTheDocument();
    });

    const cleanupCheckbox = screen.getByRole('checkbox', { name: /Clean orphaned data/i });
    expect(cleanupCheckbox).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /Reconcile agents/i }));

    await waitFor(() => {
      expect(mockRunAgentReconciliation).toHaveBeenCalledWith({
        dryRun: false,
        cleanupOrphans: false,
        fixDoctorIssues: true,
        createBackup: true,
      });
    });

    expect(onReconciled).toHaveBeenCalledTimes(1);
    expect(screen.getByText('1 staged for review')).toBeInTheDocument();
    expect(screen.getByText(/Backup: backups\/pre-reconcile-c2-2026-12-09/i)).toBeInTheDocument();

    fireEvent.click(cleanupCheckbox);
    expect(cleanupCheckbox).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /Reconcile agents/i }));

    await waitFor(() => {
      expect(mockRunAgentReconciliation).toHaveBeenLastCalledWith({
        dryRun: false,
        cleanupOrphans: true,
        fixDoctorIssues: true,
        createBackup: true,
      });
    });
    expect(onReconciled).toHaveBeenCalledTimes(2);
    expect(screen.getByText('1 orphan cleaned')).toBeInTheDocument();
  });

  it('renders Spanish localized banner labels, doctor codes, and reconciliation actions when locale is es', async () => {
    setAppLocale('es');
    mockInspectAgentReconciliation.mockResolvedValueOnce({
      ...sampleInspectReport,
      actions: [
        {
          agentId: 'agent-1',
          agentName: 'Product Owner',
          lane: 'staged',
          targetKind: 'config',
          targetId: 'toolPolicies',
          summary: 'Staged toolPolicies Doctor alignment for `Product Owner`',
        },
      ],
      doctorFindings: [
        {
          severity: 'error',
          code: 'brief_policy_contradiction',
          agentId: 'agent-1',
          agentName: 'Product Owner',
          message: 'Agent brief restricts shell, filesystem_write while toolPolicies allows them.',
          autoFixable: true,
        },
      ],
    });

    render(<AgentReconcileBanner />);

    await waitFor(() => {
      expect(screen.getByText('Reconciliación de agentes')).toBeInTheDocument();
    });

    expect(screen.getByText('Contrato v2')).toBeInTheDocument();
    expect(screen.getByText('1 hallazgo')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Limpiar datos huérfanos/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Buscar actualizaciones/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reconciliar agentes/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Detalles/i }));

    const detailsRegion = screen.getByLabelText('Detalles de reconciliación');
    expect(within(detailsRegion).getByText('Conflicto entre brief y políticas')).toBeInTheDocument();
    expect(
      within(detailsRegion).getByText(
        'Las instrucciones del agente restringen shell, filesystem_write, pero las políticas de herramientas todavía los permiten.',
      ),
    ).toBeInTheDocument();
    expect(within(detailsRegion).getByText('En revisión')).toBeInTheDocument();
    expect(within(detailsRegion).getByText('Políticas de herramientas')).toBeInTheDocument();
    expect(
      within(detailsRegion).getByText(
        'Se envió a revisión la alineación de políticas de herramientas para «Product Owner»',
      ),
    ).toBeInTheDocument();
  });

  it('surfaces explicit role="alert" error when Check Updates or Reconcile Agents rejects, and ignores undefined passive payload', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockInspectAgentReconciliation
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Reconcile inspector offline'));
    mockRunAgentReconciliation.mockRejectedValueOnce(new Error('Backup directory read-only'));

    render(<AgentReconcileBanner />);

    await waitFor(() => {
      expect(mockInspectAgentReconciliation).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Check Updates/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Reconcile inspector offline');
    });

    fireEvent.click(screen.getByRole('button', { name: /Reconcile Agents/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Backup directory read-only');
    });

    errSpy.mockRestore();
  });
});
