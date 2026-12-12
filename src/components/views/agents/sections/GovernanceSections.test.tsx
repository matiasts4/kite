import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../../lib/i18n';
import { PromptFootprintMeter } from './PromptFootprintMeter';
import { AgentMemoryGraphView } from './AgentMemoryGraphView';
import { PendingWritesQueuePanel } from './PendingWritesQueuePanel';
import { SkillLedgerDrawer } from './SkillLedgerDrawer';
import { GlobalEstopControl } from './GlobalEstopControl';
import type {
  EstopStatus,
  LearnedSkillSummary,
  PendingMindWrite,
  PromptFootprint,
  SkillGuardReport,
  SkillLedgerDiff,
  SkillLedgerEntry,
} from '../types';

type EventHandler = (event: { payload: unknown }) => void;
const eventHandlers = new Map<string, Set<EventHandler>>();

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (eventName: string, handler: EventHandler) => {
    let bucket = eventHandlers.get(eventName);
    if (!bucket) {
      bucket = new Set();
      eventHandlers.set(eventName, bucket);
    }
    bucket.add(handler);
    return () => {
      bucket?.delete(handler);
    };
  }),
}));

const mockGetAgentPromptFootprint = vi.fn();
const mockListAgentPendingWrites = vi.fn();
const mockApproveAgentPendingWrite = vi.fn();
const mockRejectAgentPendingWrite = vi.fn();
const mockBatchReviewAgentPendingWrites = vi.fn();
const mockListSkillLedger = vi.fn();
const mockDiffSkillLedgerEntry = vi.fn();
const mockRollbackSkillLedgerEntry = vi.fn();
const mockScanAgentSkillGuard = vi.fn();
const mockGetEstopStatus = vi.fn();
const mockActivateEstop = vi.fn();
const mockResumeEstop = vi.fn();

vi.mock('../../../../lib/ipc/learningGovernance', () => ({
  getAgentPromptFootprint: (...args: unknown[]) => mockGetAgentPromptFootprint(...args),
  listAgentPendingWrites: (...args: unknown[]) => mockListAgentPendingWrites(...args),
  approveAgentPendingWrite: (...args: unknown[]) => mockApproveAgentPendingWrite(...args),
  rejectAgentPendingWrite: (...args: unknown[]) => mockRejectAgentPendingWrite(...args),
  batchReviewAgentPendingWrites: (...args: unknown[]) => mockBatchReviewAgentPendingWrites(...args),
  listSkillLedger: (...args: unknown[]) => mockListSkillLedger(...args),
  diffSkillLedgerEntry: (...args: unknown[]) => mockDiffSkillLedgerEntry(...args),
  rollbackSkillLedgerEntry: (...args: unknown[]) => mockRollbackSkillLedgerEntry(...args),
  scanAgentSkillGuard: (...args: unknown[]) => mockScanAgentSkillGuard(...args),
  getEstopStatus: (...args: unknown[]) => mockGetEstopStatus(...args),
  activateEstop: (...args: unknown[]) => mockActivateEstop(...args),
  resumeEstop: (...args: unknown[]) => mockResumeEstop(...args),
}));

function emitTauriEvent(eventName: string, payload: unknown): void {
  const bucket = eventHandlers.get(eventName);
  if (!bucket) return;
  for (const handler of bucket) {
    handler({ payload });
  }
}

const sampleFootprint: PromptFootprint = {
  totalChars: 4200,
  stablePrefixChars: 3600,
  volatileSuffixChars: 600,
  memoryChars: 1200,
  userChars: 500,
  skillsIndexChars: 900,
  guardrailsChars: 400,
  projectMemoryChars: 200,
  indexedProjectRecords: 48,
  skillCount: 5,
  inlinedSkillCount: 1,
  volatileFindings: 0,
  sections: [
    { id: 'soul', label: 'SOUL.md', chars: 800, layer: 'stable' },
    { id: 'memory', label: 'MEMORY.md', chars: 1200, layer: 'stable' },
    { id: 'skills-index', label: 'Skills Index', chars: 900, layer: 'stable' },
    { id: 'turn-delta', label: 'Mid-Session Skill Delta', chars: 600, layer: 'volatile' },
  ],
};

const sampleSkills: LearnedSkillSummary[] = [
  {
    id: 'release-check',
    name: 'Release Check',
    description: 'Verifies release readiness before tagging.',
    updatedAtUnixMs: Date.now() - 120_000,
    revision: 'rev-a',
    uses: 7,
    lastUsed: null,
    lastOutcome: 'ok',
    origin: 'user',
    state: 'active',
    locked: true,
    pinned: true,
    alwaysInline: true,
    views: 11,
    patches: 2,
    frictionCount: 0,
    relatedSkills: ['design-audit'],
  },
  {
    id: 'design-audit',
    name: 'Design Audit',
    description: 'Checks token compliance across CSS files.',
    updatedAtUnixMs: Date.now() - 360_000,
    revision: 'rev-b',
    uses: 3,
    lastUsed: null,
    lastOutcome: 'ok',
    origin: 'agent',
    state: 'stale',
    locked: false,
    pinned: false,
    alwaysInline: false,
    views: 4,
    patches: 1,
    frictionCount: 1,
    relatedSkills: ['release-check'],
  },
];

const samplePendingWrites: PendingMindWrite[] = [
  {
    id: 'pw-1',
    agentId: 'agent-1',
    targetKind: 'skill',
    targetId: 'release-check',
    action: 'patch',
    summary: 'Add verify:ipc check to release-check skill',
    diffPreview: '--- a/release-check.md\n+++ b/release-check.md\n+Run npm run verify:ipc',
    proposedContent: '# Release Check\nRun npm run verify:ipc',
    origin: 'agent',
    createdAtUnixMs: Date.now() - 60_000,
    status: 'pending',
    reason: 'Caught missing IPC verification step during run',
  },
  {
    id: 'pw-2',
    agentId: 'agent-1',
    targetKind: 'memory',
    targetId: 'memory',
    action: 'append',
    summary: 'Record PowerShell command separator rule',
    diffPreview: '+Use semicolon instead of && in Windows PowerShell 5.1',
    proposedContent: 'Use semicolon instead of && in Windows PowerShell 5.1',
    origin: 'learning-curator',
    createdAtUnixMs: Date.now() - 30_000,
    status: 'pending',
  },
];

const sampleLedgerEntries: SkillLedgerEntry[] = [
  {
    entryId: 'entry-2',
    skillId: 'release-check',
    op: 'patch',
    actor: 'agent',
    reason: 'Added preflight check',
    prevHash: 'aaaa1111bbbb2222cccc3333',
    newHash: 'dddd4444eeee5555ffff6666',
    timestampMs: Date.now() - 90_000,
    diffSummary: '+1 line',
  },
  {
    entryId: 'entry-1',
    skillId: 'release-check',
    op: 'create',
    actor: 'user',
    reason: 'Initial skill authoring',
    prevHash: null,
    newHash: 'aaaa1111bbbb2222cccc3333',
    timestampMs: Date.now() - 600_000,
    diffSummary: 'Initial version',
  },
];

const sampleLedgerDiff: SkillLedgerDiff = {
  entry: sampleLedgerEntries[0],
  before: 'Step 1: Run vitest',
  after: 'Step 1: Run vitest\nStep 2: Run verify:ipc',
  unifiedDiff: '--- prev\n+++ next\n Step 1: Run vitest\n+Step 2: Run verify:ipc',
};

const sampleGuardWithWarn: SkillGuardReport = {
  allowed: true,
  blocked: false,
  redacted: false,
  strippedInvisibleChars: 0,
  sanitizedSource: sampleLedgerDiff.after,
  findings: [],
  warnings: [
    {
      code: 'description_length',
      severity: 'warn',
      message: 'Skill description exceeds 80 chars recommendation.',
      excerpt: null,
    },
  ],
};

describe('Governance & Observability Sections (T5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventHandlers.clear();
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  describe('PromptFootprintMeter', () => {
    it('renders total chars, prefix-cache clean status, bar breakdown, and pull-only indexed count', async () => {
      mockGetAgentPromptFootprint.mockResolvedValueOnce(sampleFootprint);

      render(<PromptFootprintMeter agentId="agent-1" />);

      await waitFor(() => {
        expect(screen.getByText(/(?:4,200|4\.200|4200) chars/i)).toBeInTheDocument();
      });
      expect(screen.getByText(/Prefix-cache clean/i)).toBeInTheDocument();
      expect(screen.getByText(/48 indexed records/i)).toBeInTheDocument();
      expect(screen.getByText(/Stable Prefix: (?:3,600|3\.600|3600) chars \(86%\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Volatile Suffix: 600 chars \(14%\)/i)).toBeInTheDocument();
      expect(screen.getByText('Mid-Session Skill Delta')).toBeInTheDocument();
    });

    it('shows volatile warning badge when findings > 0 and handles retry after error', async () => {
      const warnSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockGetAgentPromptFootprint
        .mockRejectedValueOnce(new Error('IPC timeout'))
        .mockResolvedValueOnce({ ...sampleFootprint, volatileFindings: 2 });

      render(<PromptFootprintMeter agentId="agent-1" />);

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('IPC timeout');
      });

      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

      await waitFor(() => {
        expect(screen.getByText(/2 volatile findings/i)).toBeInTheDocument();
      });
      warnSpy.mockRestore();
    });
  });

  describe('AgentMemoryGraphView', () => {
    it('renders SOUL.md, MEMORY.md, skills with origin/state/locked, Pull-Only Project Index, and node inspector', async () => {
      mockGetAgentPromptFootprint.mockResolvedValueOnce(sampleFootprint);

      const { container } = render(
        <AgentMemoryGraphView
          agentId="agent-1"
          skills={sampleSkills}
          workspaceRoots={['c:/repo/kite']}
        />,
      );

      await waitFor(() => {
        expect(screen.getByText(/48 pull-only records/i)).toBeInTheDocument();
      });

      expect(screen.getByText('SOUL.md')).toBeInTheDocument();
      expect(screen.getByText('MEMORY.md')).toBeInTheDocument();
      expect(screen.getByText('Pull-Only Project Index')).toBeInTheDocument();
      expect(screen.getByText('Release Check')).toBeInTheDocument();
      expect(screen.getByText('Design Audit')).toBeInTheDocument();
      expect(container.querySelectorAll('.gov-graph__edge--related').length).toBeGreaterThan(0);

      fireEvent.click(screen.getByRole('button', { name: 'Inspect skill Release Check' }));
      expect(screen.getByLabelText('Node Inspector')).toHaveTextContent('origin: user');
      expect(screen.getByLabelText('Node Inspector')).toHaveTextContent('Locked');

      fireEvent.click(screen.getByRole('button', { name: 'Design Audit' }));
      expect(screen.getByLabelText('Node Inspector')).toHaveTextContent('origin: agent');

      fireEvent.click(screen.getByRole('button', { name: 'Locked' }));
      expect(screen.queryByRole('button', { name: 'Inspect skill Design Audit' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Inspect skill Release Check' })).toBeInTheDocument();
    });

    it('keeps rendering skill graph when footprint index metrics fail', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockGetAgentPromptFootprint.mockRejectedValueOnce(new Error('Index unavailable'));

      render(<AgentMemoryGraphView agentId="agent-1" skills={sampleSkills} />);

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Index unavailable');
      });
      expect(screen.getByText('Release Check')).toBeInTheDocument();
      errSpy.mockRestore();
    });
  });

  describe('PendingWritesQueuePanel', () => {
    it('loads pending writes, approves single item, batch rejects, and listens for change events', async () => {
      const onMutated = vi.fn();
      mockListAgentPendingWrites
        .mockResolvedValueOnce({
          agentId: 'agent-1',
          entries: samplePendingWrites,
          pendingCount: 2,
        })
        .mockResolvedValueOnce({
          agentId: 'agent-1',
          entries: [samplePendingWrites[1]],
          pendingCount: 1,
        })
        .mockResolvedValueOnce({
          agentId: 'agent-1',
          entries: [],
          pendingCount: 0,
        })
        .mockResolvedValueOnce({
          agentId: 'agent-1',
          entries: [samplePendingWrites[0]],
          pendingCount: 1,
        });
      mockApproveAgentPendingWrite.mockResolvedValueOnce({
        ok: true,
        entry: { ...samplePendingWrites[0], status: 'approved' },
      });
      mockBatchReviewAgentPendingWrites.mockResolvedValueOnce({
        agentId: 'agent-1',
        approved: false,
        processed: [samplePendingWrites[1]],
        errors: [],
        pendingCount: 0,
      });

      render(<PendingWritesQueuePanel agentId="agent-1" onMutated={onMutated} />);

      await waitFor(() => {
        expect(screen.getByText('Add verify:ipc check to release-check skill')).toBeInTheDocument();
      });
      expect(screen.getByLabelText('Diff preview for release-check')).toHaveTextContent('+Run npm run verify:ipc');

      fireEvent.click(screen.getByRole('button', { name: 'Approve release-check' }));

      await waitFor(() => {
        expect(mockApproveAgentPendingWrite).toHaveBeenCalledWith('agent-1', 'pw-1');
      });
      expect(onMutated).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole('button', { name: /Reject All/i }));

      await waitFor(() => {
        expect(mockBatchReviewAgentPendingWrites).toHaveBeenCalledWith('agent-1', ['pw-2'], false);
      });
      expect(onMutated).toHaveBeenCalledTimes(2);
      expect(
        screen.getByText(/No pending agent configuration, memory, or skill changes awaiting approval/i),
      ).toBeInTheDocument();

      await act(async () => {
        emitTauriEvent('kite:agent-pending-writes-changed', { agentId: 'agent-1', pendingCount: 1 });
      });

      await waitFor(() => {
        expect(screen.getByText('Add verify:ipc check to release-check skill')).toBeInTheDocument();
      });
    });

    it('renders brief, soul, routine, and config writes with template_upgrade/agent_doctor origins and approves one', async () => {
      const onMutated = vi.fn();
      const upgradeWrites: PendingMindWrite[] = [
        {
          id: 'pw-brief',
          agentId: 'agent-1',
          targetKind: 'brief',
          targetId: 'brief',
          action: 'replace',
          summary: 'Upgrade brief to remove duplicated autonomy section',
          diffPreview: '-## Autonomy\n+Use explicit routine policies.',
          proposedContent: 'Own release verification cleanly.',
          origin: 'template_upgrade',
          createdAtUnixMs: Date.now() - 25_000,
          status: 'pending',
          reason: 'Template v2 alignment',
        },
        {
          id: 'pw-soul',
          agentId: 'agent-1',
          targetKind: 'soul',
          targetId: 'soul',
          action: 'patch',
          summary: 'Align SOUL.md with progressive skill disclosure',
          diffPreview: '+Prefer pull-only kite_memory search_project.',
          proposedContent: '# SOUL\nPrefer pull-only kite_memory search_project.',
          origin: 'template_upgrade',
          createdAtUnixMs: Date.now() - 20_000,
          status: 'pending',
        },
        {
          id: 'pw-routine',
          agentId: 'agent-1',
          targetKind: 'routine',
          targetId: 'daily-ship-audit',
          action: 'patch',
          summary: 'Add missedRunPolicy catch_up_once to daily-ship-audit routine',
          diffPreview: '+missedRunPolicy: catch_up_once',
          proposedContent: '{"missedRunPolicy":"catch_up_once"}',
          origin: 'template_upgrade',
          createdAtUnixMs: Date.now() - 15_000,
          status: 'pending',
        },
        {
          id: 'pw-config',
          agentId: 'agent-1',
          targetKind: 'config',
          targetId: 'config',
          action: 'patch',
          summary: 'Fix knowledge pack root mismatch detected by Agent Doctor',
          diffPreview: '-root: ./missing\n+root: .',
          proposedContent: '{"knowledgePacks":[{"root":"."}]}',
          origin: 'agent_doctor',
          createdAtUnixMs: Date.now() - 10_000,
          status: 'pending',
        },
      ];

      mockListAgentPendingWrites
        .mockResolvedValueOnce({
          agentId: 'agent-1',
          entries: upgradeWrites,
          pendingCount: 4,
        })
        .mockResolvedValueOnce({
          agentId: 'agent-1',
          entries: upgradeWrites.slice(1),
          pendingCount: 3,
        });
      mockApproveAgentPendingWrite.mockResolvedValueOnce({
        ok: true,
        entry: { ...upgradeWrites[0], status: 'approved' },
      });

      render(<PendingWritesQueuePanel agentId="agent-1" onMutated={onMutated} />);

      await waitFor(() => {
        expect(
          screen.getByText('Upgrade brief to remove duplicated autonomy section'),
        ).toBeInTheDocument();
      });

      expect(screen.getByText('Brief')).toBeInTheDocument();
      expect(screen.getByText('SOUL.md')).toBeInTheDocument();
      expect(screen.getByText('Routine')).toBeInTheDocument();
      expect(screen.getByText('daily-ship-audit')).toBeInTheDocument();
      expect(screen.getByText('Config')).toBeInTheDocument();

      const templateUpgradeBadges = screen.getAllByText('Template update');
      expect(templateUpgradeBadges).toHaveLength(3);
      expect(templateUpgradeBadges[0]).toHaveClass('gov-badge--warn');

      const doctorBadge = screen.getByText('Diagnostics');
      expect(doctorBadge).toHaveClass('gov-badge--accent');

      fireEvent.click(screen.getByRole('button', { name: 'Approve brief' }));

      await waitFor(() => {
        expect(mockApproveAgentPendingWrite).toHaveBeenCalledWith('agent-1', 'pw-brief');
      });
      expect(onMutated).toHaveBeenCalledTimes(1);
    });

    it('localizes persisted agent_doctor proposals to Spanish, collapses diffs by default in compact mode, and keeps technical JSON verbatim', async () => {
      setAppLocale('es');
      const doctorEntries: PendingMindWrite[] = [
        {
          id: 'pw-doc-1',
          agentId: 'agent-1',
          targetKind: 'config',
          targetId: 'toolPolicies',
          action: 'patch',
          summary: 'Align shell, filesystem_write tool policies with brief restrictions (+4 / -4 lines)',
          diffPreview:
            '-  "filesystem_write": "allow",\n-  "shell": "allow",\n+  "filesystem_write": "ask",\n+  "shell": "deny",',
          proposedContent: '{"toolPolicies":{"filesystem_write":"ask","shell":"deny"}}',
          origin: 'agent_doctor',
          createdAtUnixMs: Date.now() - 2 * 24 * 60 * 60 * 1000,
          status: 'pending',
          reason: "Agent brief forbids or gates tools currently set to 'allow'",
        },
        {
          id: 'pw-doc-2',
          agentId: 'agent-1',
          targetKind: 'config',
          targetId: 'knowledgePacks',
          action: 'patch',
          summary: 'Re-point 1 knowledge pack(s) to authorized workspace (+1 / -1 lines)',
          diffPreview: '-  "rootPath": "C:\\\\Users\\\\PC\\\\crm-conecta"\n+  "rootPath": "C:\\\\Users\\\\PC\\\\kite"',
          proposedContent: '{"knowledgePacks":[{"rootPath":"C:\\\\Users\\\\PC\\\\kite"}]}',
          origin: 'agent_doctor',
          createdAtUnixMs: Date.now() - 2 * 24 * 60 * 60 * 1000,
          status: 'pending',
          reason: "Knowledge pack root_path did not match agent's authorized workspace roots",
        },
      ];

      mockListAgentPendingWrites.mockResolvedValueOnce({
        agentId: 'agent-1',
        entries: doctorEntries,
        pendingCount: 2,
      });

      render(<PendingWritesQueuePanel agentId="agent-1" compact />);

      await waitFor(() => {
        expect(screen.getByText('Cambios pendientes')).toBeInTheDocument();
      });

      expect(screen.getByText('2 pendientes')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Aprobar todo' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Rechazar todo' })).toBeInTheDocument();
      expect(screen.getAllByText('Diagnóstico')).toHaveLength(2);
      expect(screen.getByText('Políticas de herramientas')).toBeInTheDocument();
      expect(screen.getByText('Paquetes de conocimiento')).toBeInTheDocument();
      expect(
        screen.getByText(
          'Alinear políticas de herramientas (shell, filesystem_write) con las restricciones del agente',
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'Las instrucciones del agente restringen herramientas que actualmente tienen permiso «allow».',
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText('Reapuntar 1 paquete de conocimiento al espacio de trabajo autorizado'),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'La ruta del paquete de conocimiento no coincide con los espacios de trabajo autorizados del agente.',
        ),
      ).toBeInTheDocument();
      expect(screen.getAllByText('Hace 2 d')).toHaveLength(2);

      // Diff previews are collapsed by default in compact Inbox mode
      expect(screen.queryByLabelText('Vista previa de cambios para toolPolicies')).toBeNull();

      const viewDiffButtons = screen.getAllByRole('button', { name: /Ver cambios/i });
      expect(viewDiffButtons).toHaveLength(2);
      expect(viewDiffButtons[0]).toHaveTextContent('+4');
      expect(viewDiffButtons[0]).toHaveTextContent('-4');

      // Expanding reveals the verbatim technical JSON diff untouched
      fireEvent.click(viewDiffButtons[0]);
      const diffBox = screen.getByLabelText('Vista previa de cambios para toolPolicies');
      expect(diffBox).toHaveTextContent('"filesystem_write": "ask"');
      expect(diffBox).toHaveTextContent('"shell": "deny"');
    });

    it('renders nothing in compact mode when pending queue is empty', async () => {
      mockListAgentPendingWrites.mockResolvedValueOnce({
        agentId: 'agent-1',
        entries: [],
        pendingCount: 0,
      });

      const { container } = render(<PendingWritesQueuePanel agentId="agent-1" compact />);

      await waitFor(() => {
        expect(mockListAgentPendingWrites).toHaveBeenCalledWith('agent-1', 'pending');
      });
      expect(container.firstChild).toBeNull();
    });
  });

  describe('SkillLedgerDrawer', () => {
    it('renders nothing when skillId is null and loads ledger, diff, guard warnings, and rollback when open', async () => {
      const onClose = vi.fn();
      const onRolledBack = vi.fn();
      mockListSkillLedger.mockResolvedValue({
        agentId: 'agent-1',
        skillId: 'release-check',
        entries: sampleLedgerEntries,
      });
      mockDiffSkillLedgerEntry.mockResolvedValue(sampleLedgerDiff);
      mockScanAgentSkillGuard.mockResolvedValue(sampleGuardWithWarn);
      mockRollbackSkillLedgerEntry.mockResolvedValue({
        rolledBack: true,
        skillId: 'release-check',
        entry: sampleLedgerEntries[0],
        skill: sampleSkills[0],
      });

      const { rerender } = render(
        <SkillLedgerDrawer
          agentId="agent-1"
          skillId={null}
          onClose={onClose}
          onRolledBack={onRolledBack}
        />,
      );
      expect(screen.queryByRole('dialog')).toBeNull();

      rerender(
        <SkillLedgerDrawer
          agentId="agent-1"
          skillId="release-check"
          onClose={onClose}
          onRolledBack={onRolledBack}
        />,
      );

      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByText(/sha256:dddd4444eeee/i)).toBeInTheDocument();
      });

      await waitFor(() => {
        expect(screen.getByLabelText('Ledger unified diff')).toHaveTextContent('+Step 2: Run verify:ipc');
      });
      expect(screen.getByLabelText('Skill guard findings')).toHaveTextContent(
        'Skill description exceeds 80 chars recommendation.',
      );

      fireEvent.click(screen.getByRole('button', { name: /^Rollback$/i }));

      await waitFor(() => {
        expect(mockRollbackSkillLedgerEntry).toHaveBeenCalledWith(
          'agent-1',
          'entry-2',
          'revert_entry_change',
        );
      });
      expect(onRolledBack).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole('button', { name: 'Close ledger drawer' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('GlobalEstopControl', () => {
    it('activates E-STOP, listens to kite:estop-changed, and performs 1-click Resume', async () => {
      const inactive: EstopStatus = { active: false };
      const active: EstopStatus = {
        active: true,
        reason: 'Runaway routine detected',
        activatedAtUnixMs: Date.now() - 5000,
        activatedBy: 'user',
      };
      mockGetEstopStatus.mockResolvedValueOnce(inactive);
      mockActivateEstop.mockResolvedValueOnce(active);
      mockResumeEstop.mockResolvedValueOnce(inactive);

      render(<GlobalEstopControl />);

      await waitFor(() => {
        expect(mockGetEstopStatus).toHaveBeenCalledTimes(1);
      });

      fireEvent.change(screen.getByLabelText('E-STOP reason (optional)'), {
        target: { value: 'Runaway routine detected' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Activate E-STOP' }));

      await waitFor(() => {
        expect(mockActivateEstop).toHaveBeenCalledWith('Runaway routine detected', 'user');
      });
      expect(screen.getByRole('alert')).toHaveTextContent('Global Emergency Stop Active');
      expect(screen.getByRole('alert')).toHaveTextContent('Runaway routine detected');

      fireEvent.click(screen.getByRole('button', { name: /Resume/i }));

      await waitFor(() => {
        expect(mockResumeEstop).toHaveBeenCalledTimes(1);
      });
      expect(screen.queryByRole('alert')).toBeNull();

      await act(async () => {
        emitTauriEvent('kite:estop-changed', {
          active: true,
          reason: 'Triggered from mobile',
          activatedBy: 'mobile',
        });
      });

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Triggered from mobile');
      });
    });

    it('surfaces inline error alert when E-STOP IPC fails', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockGetEstopStatus.mockRejectedValueOnce(new Error('Daemon offline'));

      render(<GlobalEstopControl compact />);

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Daemon offline');
      });
      errSpy.mockRestore();
    });

    it('renders zero chrome in bannerOnly mode when inactive and shows Resume banner when active', async () => {
      mockGetEstopStatus.mockResolvedValueOnce({ active: false });
      const { container, unmount } = render(<GlobalEstopControl bannerOnly />);

      await waitFor(() => {
        expect(mockGetEstopStatus).toHaveBeenCalledTimes(1);
      });
      expect(container.firstChild).toBeNull();
      unmount();

      mockGetEstopStatus.mockResolvedValueOnce({
        active: true,
        reason: 'Stopped from mobile',
        activatedBy: 'mobile',
      });
      mockResumeEstop.mockResolvedValueOnce({ active: false });

      render(<GlobalEstopControl bannerOnly />);
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Global Emergency Stop Active');
      });
      expect(screen.queryByRole('button', { name: 'Activate E-STOP' })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /Resume/i }));
      await waitFor(() => {
        expect(mockResumeEstop).toHaveBeenCalledTimes(1);
      });
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('requires 2-step arming before activating when confirmBeforeActivate is enabled', async () => {
      mockGetEstopStatus.mockResolvedValueOnce({ active: false });
      mockActivateEstop.mockResolvedValueOnce({
        active: true,
        reason: 'Confirmed stop',
        activatedBy: 'user',
      });

      render(<GlobalEstopControl compact confirmBeforeActivate />);
      await waitFor(() => {
        expect(mockGetEstopStatus).toHaveBeenCalledTimes(1);
      });

      fireEvent.click(screen.getByRole('button', { name: 'Activate E-STOP' }));
      expect(mockActivateEstop).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Confirm E-STOP' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Cancel E-STOP' }));
      expect(screen.queryByRole('button', { name: 'Confirm E-STOP' })).toBeNull();
      expect(mockActivateEstop).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Activate E-STOP' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm E-STOP' }));

      await waitFor(() => {
        expect(mockActivateEstop).toHaveBeenCalledTimes(1);
      });
      expect(screen.getByRole('alert')).toHaveTextContent('Global Emergency Stop Active');
    });
  });
});
