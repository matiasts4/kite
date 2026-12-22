import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { RoutinesView } from '../RoutinesView';
import { RoutineEditorDrawer, ROUTINE_EVENT_OPTIONS } from './RoutineEditorDrawer';
import { RoutineCard } from './RoutineCard';
import { SAFE_BACKGROUND_PRESETS } from './safeBackgroundPresets';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const mockInvokeCommand = vi.fn();

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
}));

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
  invokeFlatCommand: (...args: unknown[]) => mockInvokeCommand(...args),
  isTauriEnvironment: () => false,
}));

vi.mock('../../../lib/ipc/remote', () => ({
  listRemoteNodes: () => mockInvokeCommand('remote_node_list'),
  onRemoteNodesChanged: async () => () => {},
}));

describe('RoutinesView (T4 Cron, Event Triggers & Run History)', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    mockInvokeCommand.mockReset();
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_routines') {
        return {
          schemaVersion: 1,
          routines: [
            {
              id: 'routine-1',
              agentId: 'agent-1',
              name: 'Commit Sanity Check',
              prompt: 'Inspect git commit diff',
              cadence: { kind: 'event', eventKind: 'on_git_commit', debounceSecs: 30 },
              enabled: true,
              author: 'builder',
              workspaceId: null,
              createdAtUnixMs: 1000,
              nextRunAtUnixMs: Date.now() + 60000,
              lastRunAtUnixMs: null,
              lastRunThreadId: null,
              lastError: null,
              triggerType: 'event',
              outputActions: ['notify_desktop', 'announce_via_argos'],
            },
          ],
          agentRevisions: [{ agentId: 'agent-1', revision: 'a'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'list_agent_profiles') {
        return [
          {
            id: 'agent-1',
            name: 'Reviewer',
            engine: 'claude',
            purpose: 'Review diffs',
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
          },
        ];
      }
      if (cmd === 'list_routine_runs') {
        return { runs: [] };
      }
      if (cmd === 'remote_node_list') {
        return [];
      }
      return null;
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders event cadence summary and opens SQLite Run History drawer', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_routines') {
        return {
          schemaVersion: 1,
          routines: [
            {
              id: 'routine-1',
              agentId: 'agent-1',
              name: 'Commit Sanity Check',
              prompt: 'Inspect git commit diff',
              cadence: { kind: 'event', eventKind: 'on_git_commit', debounceSecs: 30 },
              enabled: true,
              author: 'builder',
              workspaceId: null,
              createdAtUnixMs: 1000,
              nextRunAtUnixMs: Date.now() + 60000,
              lastRunAtUnixMs: null,
              lastRunThreadId: null,
              lastError: null,
              triggerType: 'event',
              outputActions: ['notify_desktop', 'announce_via_argos'],
            },
          ],
          agentRevisions: [{ agentId: 'agent-1', revision: 'a'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'list_agent_profiles') {
        return [
          {
            id: 'agent-1',
            name: 'Reviewer',
            engine: 'claude',
            purpose: 'Review diffs',
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
          },
        ];
      }
      if (cmd === 'list_routine_runs') {
        if (args?.routineId === 'routine-1') {
          return {
            runs: [
              {
                runId: 'run-100',
                routineId: 'routine-1',
                agentId: 'agent-1',
                triggerKind: 'on_git_commit',
                status: 'succeeded',
                startedAtUnixMs: Date.now() - 5000,
                finishedAtUnixMs: Date.now() - 1000,
                threadId: 'thread-abc',
                summary: 'Verified clean commit.',
                changedFilesCount: 2,
                retryAttempt: 0,
                error: null,
              },
            ],
          };
        }
        return { runs: [] };
      }
      return null;
    });

    render(<RoutinesView />);

    await waitFor(() => {
      expect(screen.getByText('Commit Sanity Check')).toBeInTheDocument();
      expect(screen.getByText('on_git_commit')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /History for Commit Sanity Check/i }));

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('list_routine_runs', {
        routineId: 'routine-1',
        limit: 30,
      });
      expect(screen.getByText('Verified clean commit.')).toBeInTheDocument();
      expect(screen.getByText(/Trigger: on_git_commit/i)).toBeInTheDocument();
    });
  });

  it('allows configuring Cron 5-field expressions and output actions in the editor drawer', async () => {
    render(<RoutinesView />);
    await waitFor(() => {
      expect(screen.getByText('Commit Sanity Check')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /New routine/i }));
    fireEvent.click(screen.getByRole('button', { name: '5-Field Cron' }));
    expect(screen.getByLabelText(/UTC Cron Expression/i)).toBeInTheDocument();
    expect(screen.getByText('Announce via Argos')).toBeInTheDocument();
    expect(screen.getByText('Create Kite Task on findings')).toBeInTheDocument();
  });

  it('tracks quiet HEARTBEAT_OK runs and toggles Actionable only in RoutinesView and RoutineRunHistoryDrawer', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_routines') {
        return {
          schemaVersion: 1,
          routines: [
            {
              id: 'routine-1',
              agentId: 'agent-1',
              name: 'Commit Sanity Check',
              prompt: 'Inspect git commit diff',
              cadence: { kind: 'event', eventKind: 'on_git_commit', debounceSecs: 30 },
              enabled: true,
              author: 'builder',
              workspaceId: null,
              createdAtUnixMs: 1000,
              nextRunAtUnixMs: Date.now() + 60000,
              lastRunAtUnixMs: null,
              lastRunThreadId: null,
              lastError: null,
              triggerType: 'event',
              outputActions: ['notify_desktop'],
            },
            {
              id: 'routine-2',
              agentId: 'agent-1',
              name: 'Quiet Watcher',
              prompt: 'Poll repo status quietly',
              cadence: { kind: 'cron', expr: '*/15 * * * *' },
              enabled: true,
              author: 'builder',
              workspaceId: null,
              createdAtUnixMs: 2000,
              nextRunAtUnixMs: Date.now() + 120000,
              lastRunAtUnixMs: null,
              lastRunThreadId: null,
              lastError: null,
              triggerType: 'schedule',
              outputActions: [],
            },
          ],
          agentRevisions: [{ agentId: 'agent-1', revision: 'a'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'list_agent_profiles') {
        return [
          {
            id: 'agent-1',
            name: 'Reviewer',
            engine: 'claude',
            purpose: 'Review diffs',
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
          },
        ];
      }
      if (cmd === 'list_routine_runs') {
        if (args?.routineId === 'routine-2') {
          return {
            runs: [
              {
                runId: 'run-q-1',
                routineId: 'routine-2',
                agentId: 'agent-1',
                triggerKind: 'cron',
                status: 'quiet',
                startedAtUnixMs: Date.now() - 4000,
                finishedAtUnixMs: Date.now() - 3000,
                threadId: null,
                summary: 'HEARTBEAT_OK',
                changedFilesCount: 0,
                retryAttempt: 0,
                error: null,
              },
              {
                runId: 'run-s-1',
                routineId: 'routine-2',
                agentId: 'agent-1',
                triggerKind: 'cron',
                status: 'succeeded',
                startedAtUnixMs: Date.now() - 9000,
                finishedAtUnixMs: Date.now() - 8000,
                threadId: 'thread-r2',
                summary: 'Detected doc mismatch',
                changedFilesCount: 1,
                retryAttempt: 0,
                error: null,
              },
            ],
          };
        }
        return {
          runs: [
            {
              runId: 'run-q-global',
              routineId: 'routine-2',
              agentId: 'agent-1',
              triggerKind: 'cron',
              status: 'quiet',
              startedAtUnixMs: Date.now() - 4000,
              finishedAtUnixMs: Date.now() - 3000,
              threadId: null,
              summary: 'HEARTBEAT_OK',
              changedFilesCount: 0,
              retryAttempt: 0,
              error: null,
            },
          ],
        };
      }
      return null;
    });

    render(<RoutinesView />);

    await waitFor(() => {
      expect(screen.getByText('Commit Sanity Check')).toBeInTheDocument();
      expect(screen.getByText('Quiet Watcher')).toBeInTheDocument();
      expect(screen.getByText('1 quiet ticks auto-archived')).toBeInTheDocument();
    });

    // Enable Actionable only triage in main list -> hides Quiet Watcher
    const listToggle = screen.getByRole('button', { name: 'Actionable only' });
    expect(listToggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(listToggle);
    expect(listToggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Quiet Watcher')).toBeNull();
    expect(screen.getByText('Commit Sanity Check')).toBeInTheDocument();

    // Toggle back to inspect Quiet Watcher history drawer
    fireEvent.click(listToggle);
    expect(screen.getByText('Quiet Watcher')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'History for Quiet Watcher' }));
    expect(await screen.findByText('Detected doc mismatch')).toBeInTheDocument();
    // Drawer defaults Actionable only = true -> quiet HEARTBEAT_OK hidden until toggled
    expect(screen.queryByText('quiet · HEARTBEAT_OK')).toBeNull();

    const drawerToggles = screen.getAllByRole('button', { name: 'Actionable only' });
    const drawerToggle = drawerToggles[drawerToggles.length - 1];
    expect(drawerToggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(drawerToggle);

    expect(await screen.findByText('quiet · HEARTBEAT_OK')).toBeInTheDocument();
  });

  it('supports Back button and Escape navigation, clean button labels, triage styling, error unwrapping, and conflict retry', async () => {
    const onBack = vi.fn();
    let toggleAttempts = 0;

    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_routines') {
        return {
          schemaVersion: 1,
          routines: [
            {
              id: 'c1111111-1111-4111-8111-111111111111',
              agentId: 'agent-1',
              name: 'Daily Project Health Check',
              prompt: 'Inspect codebase health',
              cadence: { kind: 'interval', seconds: 86400 },
              enabled: true,
              author: 'builder',
              workspaceId: null,
              createdAtUnixMs: 1000,
              nextRunAtUnixMs: Date.now() + 60000,
              lastRunAtUnixMs: null,
              lastRunThreadId: null,
              lastError: null,
              triggerType: 'schedule',
              outputActions: [],
            },
          ],
          agentRevisions: [{ agentId: 'agent-1', revision: toggleAttempts === 0 ? 'a'.repeat(64) : 'b'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'list_agent_profiles') {
        return [
          {
            id: 'agent-1',
            name: 'Reviewer',
            engine: 'antigravity',
            purpose: 'Review code',
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
          },
        ];
      }
      if (cmd === 'list_routine_runs') {
        return { runs: [] };
      }
      if (cmd === 'set_routine_enabled') {
        toggleAttempts += 1;
        if (toggleAttempts === 1) {
          throw { code: 'routine_conflict', message: 'These routines changed.' };
        }
        if (toggleAttempts === 2) {
          return {
            schemaVersion: 1,
            routines: [
              {
                id: 'c1111111-1111-4111-8111-111111111111',
                agentId: 'agent-1',
                name: 'Daily Project Health Check',
                prompt: 'Inspect codebase health',
                cadence: { kind: 'interval', seconds: 86400 },
                enabled: false,
                author: 'builder',
                workspaceId: null,
                createdAtUnixMs: 1000,
                nextRunAtUnixMs: Date.now() + 60000,
                lastRunAtUnixMs: null,
                lastRunThreadId: null,
                lastError: null,
                triggerType: 'schedule',
                outputActions: [],
              },
            ],
            agentRevisions: [{ agentId: 'agent-1', revision: 'b'.repeat(64) }],
            runNowAvailability: { available: true, reason: '' },
          };
        }
        throw { code: 'invalid_request', message: 'Routine request is invalid.' };
      }
      return args ?? null;
    });

    render(<RoutinesView onBack={onBack} />);

    await waitFor(() => {
      expect(screen.getByText('Daily Project Health Check')).toBeInTheDocument();
    });

    // Duplicate '+' removed from New routine label
    const newRoutineBtn = screen.getByRole('button', { name: /New routine/i });
    expect(newRoutineBtn.textContent?.trim()).toBe('New routine');

    // Text filter button must not use square .chrome-button
    const actionableBtn = screen.getByRole('button', { name: 'Actionable only' });
    expect(actionableBtn).not.toHaveClass('chrome-button');
    expect(actionableBtn).toHaveClass('routine-triage-btn');

    // Toggle retries once on routine_conflict and then extracts real Tauri error messages without [object Object]
    const switchBtn = screen.getByRole('switch', { name: /Pause Daily Project Health Check/i });
    fireEvent.click(switchBtn);
    await waitFor(() => {
      expect(screen.getByText(/Routine "Daily Project Health Check" paused/i)).toBeInTheDocument();
    });
    expect(toggleAttempts).toBe(2);

    const resumeSwitch = screen.getByRole('switch', { name: /Resume Daily Project Health Check/i });
    fireEvent.click(resumeSwitch);
    await waitFor(() => {
      const alertText = screen.getByRole('alert').textContent || '';
      expect(alertText).toContain('Routine request is invalid.');
      expect(alertText).not.toContain('[object Object]');
    });

    // Clicking Back closes Routines
    const backBtn = screen.getByRole('button', { name: /Back to Threads/i });
    fireEvent.click(backBtn);
    expect(onBack).toHaveBeenCalledTimes(1);

    // Escape closes editor drawer first before calling onBack
    fireEvent.click(newRoutineBtn);
    fireEvent.click(screen.getByRole('button', { name: '5-Field Cron' }));
    const cronPresetBtn = screen.getByRole('button', { name: 'Every 15m (UTC)' });
    expect(cronPresetBtn).not.toHaveClass('chrome-button');
    expect(cronPresetBtn).toHaveClass('routine-triage-btn');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onBack).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onBack).toHaveBeenCalledTimes(2);

    // Verify History drawer buttons and CSS contracts in notifications.css + visual-language.css
    fireEvent.click(screen.getByRole('button', { name: /History for Daily Project Health Check/i }));
    await waitFor(() => {
      const refreshBtn = screen.getByRole('button', { name: 'Refresh run history' });
      expect(refreshBtn).not.toHaveClass('chrome-button');
      expect(refreshBtn).toHaveClass('routine-drawer__refresh-btn');
    });
    const drawerActionableButtons = screen.getAllByRole('button', { name: 'Actionable only' });
    const drawerActionable = drawerActionableButtons[drawerActionableButtons.length - 1];
    expect(drawerActionable).not.toHaveClass('chrome-button');
    expect(drawerActionable).toHaveClass('routine-triage-btn');

    const fsSpecifier = ['node', 'fs'].join(':');
    const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const notifCss = fsMod.readFileSync('src/components/views/notifications.css', 'utf8');
    expect(notifCss).toMatch(/\.routine-triage-btn\s*\{[^}]*width:\s*auto/s);
    expect(notifCss).toMatch(/\.routine-triage-btn\s*\{[^}]*white-space:\s*nowrap/s);
    expect(notifCss).toMatch(/\.routine-row__actions\s*\{[^}]*opacity:\s*1/s);
  });

  it('renders precheck, one-shot, deadline, and mode badges and submits Watch PR & Look-Around drafts', async () => {
    const createPayloads: any[] = [];
    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_routines') {
        return {
          schemaVersion: 1,
          routines: [
            {
              id: 'r-look-around',
              agentId: 'agent-1',
              name: 'Nightly Sweep',
              prompt: 'Look for subtle tech debt',
              cadence: { kind: 'interval', seconds: 3600 },
              enabled: true,
              author: 'builder',
              workspaceId: null,
              createdAtUnixMs: 1000,
              nextRunAtUnixMs: Date.now() + 60000,
              lastRunAtUnixMs: null,
              lastRunThreadId: null,
              lastError: null,
              triggerType: 'schedule',
              routineMode: 'look_around',
              precheckCommand: 'git status --porcelain',
              oneShot: true,
              deadlineUnixMs: Date.now() + 3600000,
            },
          ],
          agentRevisions: [{ agentId: 'agent-1', revision: 'a'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'list_agent_profiles') {
        return [
          {
            id: 'agent-1',
            name: 'Reviewer',
            engine: 'claude',
            purpose: 'Review diffs',
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
          },
        ];
      }
      if (cmd === 'list_routine_runs') {
        return { runs: [] };
      }
      if (cmd === 'create_routine') {
        createPayloads.push(args);
        return {
          schemaVersion: 1,
          routines: [],
          agentRevisions: [{ agentId: 'agent-1', revision: 'b'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      return null;
    });

    render(<RoutinesView />);

    await waitFor(() => {
      expect(screen.getByText('Nightly Sweep')).toBeInTheDocument();
      expect(screen.getByText('Look-Around')).toBeInTheDocument();
      expect(screen.getByText('Precheck')).toBeInTheDocument();
      expect(screen.getByText('One-shot')).toBeInTheDocument();
      expect(screen.getByText('Deadline')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /New routine/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Watch PR' }));

    const nameInput = screen.getByLabelText(/Routine Name/i) as HTMLInputElement;
    const precheckInput = screen.getByLabelText(/Precheck command/i) as HTMLInputElement;
    expect(nameInput.value).toBe('Watch PR Status');
    expect(precheckInput.value).toContain('gh pr view');

    const oneShotCheckbox = screen.getByRole('checkbox', { name: /Run once \(one-shot\)/i });
    fireEvent.click(oneShotCheckbox);

    const deadlineInput = screen.getByLabelText(/Deadline \(optional\)/i);
    fireEvent.change(deadlineInput, { target: { value: '2026-12-15T10:30' } });

    fireEvent.click(screen.getByRole('button', { name: 'Create Routine' }));

    await waitFor(() => {
      expect(createPayloads.length).toBe(1);
    });
    expect(createPayloads[0].draft.routineMode).toBe('watch_pr');
    expect(createPayloads[0].draft.oneShot).toBe(true);
    expect(createPayloads[0].draft.precheckCommand).toContain('gh pr view');
    expect(typeof createPayloads[0].draft.deadlineUnixMs).toBe('number');
  });

  it('creates all 3 Safe Background Presets and toggles linked skill chips in Safe Background mode', async () => {
    for (const preset of SAFE_BACKGROUND_PRESETS) {
      const serialized = JSON.stringify(preset);
      expect(serialized).not.toContain('.kite/');
      expect(serialized).not.toContain('.codegraph/');
      expect(serialized).not.toContain('verify:ipc');
      expect(serialized).not.toContain('verify:design');
      expect(serialized).not.toContain('[AUDIT CLEAN]');
      expect(serialized).not.toContain('workspace:');
      expect(preset.precheckExpect).toBe('nonzero');
      expect(preset.suggestedSkills).toEqual(['clean-diff-audit']);
      expect(preset.outputActions).toEqual(['notify_desktop']);
    }

    const createPayloads: any[] = [];
    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_routines') {
        return {
          schemaVersion: 1,
          routines: [],
          agentRevisions: [{ agentId: 'agent-1', revision: 'a'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'list_agent_profiles') {
        return [
          {
            id: 'agent-1',
            name: 'Reviewer',
            engine: 'claude',
            purpose: 'Review diffs',
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
          },
        ];
      }
      if (cmd === 'list_routine_runs') {
        return { runs: [] };
      }
      if (cmd === 'list_discoverable_skills') {
        return {
          skills: [
            {
              id: 'odd-workflow',
              refKey: 'workspace:odd-workflow',
              name: 'odd-workflow',
              description: 'ODD workflow guidance',
              scope: 'workspace',
              eligible: true,
            },
          ],
        };
      }
      if (cmd === 'create_routine') {
        createPayloads.push(args);
        return {
          schemaVersion: 1,
          routines: [],
          agentRevisions: [{ agentId: 'agent-1', revision: 'b'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      return null;
    });

    render(<RoutinesView workspaceId="ws-1" />);

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /New routine/i }).length).toBeGreaterThan(0);
    });

    // 1. Commit Security Audit preset
    fireEvent.click(screen.getAllByRole('button', { name: /New routine/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /Commit Security Audit/i }));
    expect(screen.getByRole('note', { name: /Sensitive Modules Gate/i })).toHaveTextContent(
      /Swarm · Chat · Protected Shell · Core Runtime -> Mandatory Approval Dot/i,
    );
    expect(screen.getByRole('button', { name: 'Isolated Worktree' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Guarded local commits/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Create Routine' }));

    await waitFor(() => {
      expect(createPayloads.length).toBe(1);
    });
    expect(createPayloads[0].draft).toMatchObject({
      name: 'Commit Security Audit',
      routineMode: 'safe_background',
      backgroundPreset: 'commit_safety',
      permissionMode: 'fullAccess',
      isolationMode: 'none',
      commitPolicy: 'none',
      sensitiveApprovalPolicy: 'inherit_strict',
      triggerType: 'event',
      cadence: { kind: 'event', eventKind: 'on_git_commit', debounceSecs: 30 },
      precheckCommand: 'git status --porcelain',
      precheckExpect: 'nonzero',
      outputActions: ['notify_desktop'],
      linkedSkillRefs: [],
    });

    // 2. Reference Cleanup (Skills) preset + toggle discovered skill chip
    fireEvent.click(screen.getByRole('button', { name: /Safe presets/i }));
    fireEvent.click(screen.getByRole('button', { name: /Reference Cleanup \(Skills\)/i }));
    const oddSkillChip = await screen.findByRole('button', { name: /odd-workflow/i });
    expect(oddSkillChip).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(oddSkillChip);
    expect(oddSkillChip).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Create Routine' }));

    await waitFor(() => {
      expect(createPayloads.length).toBe(2);
    });
    expect(createPayloads[1].draft).toMatchObject({
      name: 'Reference Cleanup (Skills)',
      routineMode: 'safe_background',
      backgroundPreset: 'reference_cleanup',
      permissionMode: 'fullAccess',
      isolationMode: 'worktree',
      commitPolicy: 'local_only_guarded',
      sensitiveApprovalPolicy: 'inherit_strict',
      triggerType: 'schedule',
      cadence: { kind: 'clock', hour: 18, minute: 0, weekdays: [2, 3, 4, 5, 6] },
      precheckCommand: null,
      precheckExpect: 'nonzero',
      outputActions: ['notify_desktop'],
      linkedSkillRefs: ['workspace:odd-workflow'],
    });

    // 3. Daily Safe Commits preset + toggle curated clean-diff-audit skill chip
    fireEvent.click(screen.getAllByRole('button', { name: /New routine/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /Daily Safe Commits/i }));
    const cleanDiffChip = screen.getByRole('button', { name: /clean-diff-audit/i });
    expect(cleanDiffChip).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(cleanDiffChip);
    expect(cleanDiffChip).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Create Routine' }));

    await waitFor(() => {
      expect(createPayloads.length).toBe(3);
    });
    expect(createPayloads[2].draft).toMatchObject({
      name: 'Daily Safe Commits',
      routineMode: 'safe_background',
      backgroundPreset: 'daily_commits',
      permissionMode: 'fullAccess',
      isolationMode: 'none',
      commitPolicy: 'local_only_guarded',
      sensitiveApprovalPolicy: 'inherit_strict',
      triggerType: 'schedule',
      cadence: { kind: 'clock', hour: 18, minute: 30, weekdays: [2, 3, 4, 5, 6] },
      precheckCommand: 'git status --porcelain',
      precheckExpect: 'nonzero',
      outputActions: ['notify_desktop'],
      linkedSkillRefs: ['global:clean-diff-audit'],
    });
  });

  it('renders Safe BG, Worktree, skill count, Waiting Approval badges and Open Approval Dot CTA in RoutineCard and RoutineRunHistoryDrawer', async () => {
    const dispatchedEvents: CustomEvent[] = [];
    const listener = (ev: Event) => {
      dispatchedEvents.push(ev as CustomEvent);
    };
    window.addEventListener('kite:open-agent-inspector', listener);

    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_routines') {
        return {
          schemaVersion: 1,
          routines: [
            {
              id: 'r-safe-bg',
              agentId: 'agent-1',
              name: 'Daily Safe Commits',
              prompt: 'Group safe commits',
              cadence: { kind: 'clock', hour: 18, minute: 30, weekdays: [2, 3, 4, 5, 6] },
              enabled: true,
              author: 'builder',
              workspaceId: 'ws-1',
              createdAtUnixMs: 1000,
              nextRunAtUnixMs: Date.now() + 60000,
              lastRunAtUnixMs: Date.now() - 2000,
              lastRunThreadId: null,
              lastError: null,
              triggerType: 'schedule',
              routineMode: 'safe_background',
              backgroundPreset: 'daily_commits',
              isolationMode: 'worktree',
              linkedSkillRefs: ['global:clean-diff-audit'],
              commitPolicy: 'local_only_guarded',
              sensitiveApprovalPolicy: 'inherit_strict',
              lastRunStatus: 'waiting_approval',
              pendingApprovalItemId: 'item-approval-42',
            },
          ],
          agentRevisions: [{ agentId: 'agent-1', revision: 'a'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'list_agent_profiles') {
        return [
          {
            id: 'agent-1',
            name: 'Reviewer',
            engine: 'claude',
            purpose: 'Review diffs',
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
          },
        ];
      }
      if (cmd === 'list_routine_runs') {
        if (args?.routineId === 'r-safe-bg') {
          return {
            runs: [
              {
                runId: 'run-wait-1',
                routineId: 'r-safe-bg',
                agentId: 'agent-1',
                triggerKind: 'clock',
                status: 'waiting_approval',
                startedAtUnixMs: Date.now() - 5000,
                finishedAtUnixMs: null,
                threadId: null,
                summary: 'Quarantined Swarm edit awaiting approval dot.',
                changedFilesCount: 2,
                retryAttempt: 0,
                error: null,
                worktreeBranch: 'auto/routine-daily-commits-123',
                commitSha: 'abcdef1234567890',
                approvalItemId: 'item-approval-42',
              },
            ],
          };
        }
        return { runs: [] };
      }
      return null;
    });

    try {
      render(<RoutinesView />);

      await waitFor(() => {
        expect(screen.getByText('Daily Safe Commits')).toBeInTheDocument();
        expect(screen.getByText('Safe BG')).toBeInTheDocument();
        expect(screen.getByText('Worktree')).toBeInTheDocument();
        expect(screen.getByText('1 skill')).toBeInTheDocument();
        expect(screen.getByText('Waiting Approval')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /Open Approval Dot for Daily Safe Commits/i }));
      expect(dispatchedEvents.length).toBe(1);
      expect(dispatchedEvents[0].detail).toEqual({
        agentId: 'agent-1',
        tab: 'items',
        itemId: 'item-approval-42',
      });

      fireEvent.click(screen.getByRole('button', { name: /History for Daily Safe Commits/i }));
      await waitFor(() => {
        expect(screen.getAllByText('Waiting approval').length).toBeGreaterThanOrEqual(2);
        expect(screen.getByText('Branch: auto/routine-daily-commits-123')).toBeInTheDocument();
        expect(screen.getByText('Commit: abcdef12')).toBeInTheDocument();
      });

      const drawerCtas = screen.getAllByRole('button', { name: /Open Approval Dot/i });
      fireEvent.click(drawerCtas[drawerCtas.length - 1]);
      expect(dispatchedEvents.length).toBe(2);
      expect(dispatchedEvents[1].detail).toEqual({
        agentId: 'agent-1',
        tab: 'items',
        itemId: 'item-approval-42',
      });
    } finally {
      window.removeEventListener('kite:open-agent-inspector', listener);
    }
  });

  it('normalizes cron and on_session_open triggers in filters and edit drawer, unlocks preset isolation, and clears safe background fields when switching to standard', async () => {
    const updatePayloads: any[] = [];
    const createPayloads: any[] = [];

    const mockRoutines = [
      {
        id: 'r-cron-1',
        agentId: 'agent-1',
        name: 'Cron Audit',
        prompt: 'Check repo on cron',
        cadence: { kind: 'cron', expr: '0 9 * * 1-5' },
        enabled: true,
        author: 'builder',
        workspaceId: 'ws-1',
        createdAtUnixMs: 1000,
        nextRunAtUnixMs: Date.now() + 60000,
        lastRunAtUnixMs: null,
        lastRunThreadId: null,
        lastError: null,
        triggerType: 'cron',
        routineMode: 'safe_background',
        backgroundPreset: 'daily_commits',
        isolationMode: 'none',
        commitPolicy: 'local_only_guarded',
        linkedSkillRefs: ['global:clean-diff-audit'],
      },
      {
        id: 'r-session-1',
        agentId: 'agent-1',
        name: 'Startup Brief',
        prompt: 'Summarize workspace on startup',
        cadence: { kind: 'on_session_open' },
        enabled: true,
        author: 'builder',
        workspaceId: 'ws-1',
        createdAtUnixMs: 2000,
        nextRunAtUnixMs: Date.now() + 120000,
        lastRunAtUnixMs: null,
        lastRunThreadId: null,
        lastError: null,
        triggerType: 'on_session_open',
        routineMode: 'look_around',
      },
    ];

    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_routines') {
        return {
          schemaVersion: 1,
          routines: mockRoutines,
          agentRevisions: [{ agentId: 'agent-1', revision: 'a'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'list_agent_profiles') {
        return [
          {
            id: 'agent-1',
            name: 'Reviewer',
            engine: 'claude',
            purpose: 'Review diffs',
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
          },
        ];
      }
      if (cmd === 'list_routine_runs') {
        return { runs: [] };
      }
      if (cmd === 'update_routine') {
        updatePayloads.push(args);
        return {
          schemaVersion: 1,
          routines: mockRoutines,
          agentRevisions: [{ agentId: 'agent-1', revision: 'b'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'create_routine') {
        createPayloads.push(args);
        return {
          schemaVersion: 1,
          routines: mockRoutines,
          agentRevisions: [{ agentId: 'agent-1', revision: 'c'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      return null;
    });

    render(<RoutinesView workspaceId="ws-1" />);

    await waitFor(() => {
      expect(screen.getByText('Cron Audit')).toBeInTheDocument();
      expect(screen.getByText('Startup Brief')).toBeInTheDocument();
    });

    // Schedule filter includes triggerType === 'cron'
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(screen.getByText('Cron Audit')).toBeInTheDocument();
    expect(screen.queryByText('Startup Brief')).toBeNull();

    // Event filter includes triggerType === 'on_session_open'
    fireEvent.click(screen.getByRole('button', { name: 'Event' }));
    expect(screen.getByText('Startup Brief')).toBeInTheDocument();
    expect(screen.queryByText('Cron Audit')).toBeNull();

    // Edit Cron routine -> Schedule / Cron controls + UTC Cron Expression stay visible; can unlock preset or switch to Standard
    fireEvent.click(screen.getByRole('button', { name: 'All Triggers' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit Cron Audit' }));

    const cronInput = screen.getByLabelText(/UTC Cron Expression/i) as HTMLInputElement;
    expect(cronInput.value).toBe('0 9 * * 1-5');

    // Preset starts locked to none, then Switch to Custom unlocks Isolated Worktree
    expect(screen.getByRole('button', { name: 'Isolated Worktree' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Custom' }));
    expect(screen.getByRole('button', { name: 'Isolated Worktree' })).not.toBeDisabled();

    // Switch routine mode from safe_background to standard -> explicit null/none/[] payload clears sticky DB fields
    fireEvent.click(screen.getByRole('button', { name: 'Standard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Routine' }));

    await waitFor(() => {
      expect(updatePayloads.length).toBe(1);
    });
    expect(updatePayloads[0].update).toMatchObject({
      routineMode: 'standard',
      backgroundPreset: null,
      isolationMode: 'none',
      commitPolicy: 'none',
      linkedSkillRefs: [],
      cadence: { kind: 'cron', expr: '0 9 * * 1-5' },
    });

    // Edit on_session_open routine -> shows read-only 4-hour cooldown note instead of editable debounce input
    fireEvent.click(screen.getByRole('button', { name: 'Edit Startup Brief' }));
    expect(screen.getByRole('note', { name: /Session open cooldown/i })).toHaveTextContent(/4-hour cooldown/i);
    expect(screen.queryByLabelText('Event Debounce Seconds')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Create a new on_session_open routine via Event tab + SelectMenu
    fireEvent.click(screen.getAllByRole('button', { name: /New routine/i })[0]);
    fireEvent.change(screen.getByLabelText(/Routine Name/i), { target: { value: 'Session Startup Check' } });
    fireEvent.change(screen.getByLabelText(/Instructions Prompt/i), {
      target: { value: 'Check pending items on startup' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Repo Event' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Routine Event Kind' }));
    fireEvent.click(await screen.findByRole('option', { name: /Session open/i }));

    expect(screen.getByRole('note', { name: /Session open cooldown/i })).toHaveTextContent(/4-hour cooldown/i);
    expect(screen.queryByLabelText('Event Debounce Seconds')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create Routine' }));

    await waitFor(() => {
      expect(createPayloads.length).toBe(1);
    });
    expect(createPayloads[0].draft).toMatchObject({
      name: 'Session Startup Check',
      triggerType: 'event',
      cadence: { kind: 'on_session_open' },
      routineMode: 'standard',
      backgroundPreset: null,
      isolationMode: 'none',
      commitPolicy: 'none',
      linkedSkillRefs: [],
    });
  });

  it('renders Precheck (!0), preserves precheckExpect and daily_commits/commit_safety locks on edit, and clears notifyTeammateId when unchecked', async () => {
    const updatePayloads: any[] = [];
    const mockRoutines = [
      {
        id: 'r-ref-cleanup',
        agentId: 'agent-1',
        name: 'Reference Cleanup (Skills)',
        prompt: 'Sweep stale references in worktree',
        cadence: { kind: 'clock', hour: 18, minute: 0, weekdays: [2, 3, 4, 5, 6] },
        enabled: true,
        author: 'builder',
        workspaceId: 'ws-1',
        createdAtUnixMs: 1000,
        nextRunAtUnixMs: Date.now() + 60000,
        lastRunAtUnixMs: null,
        lastRunThreadId: null,
        lastError: null,
        triggerType: 'schedule',
        routineMode: 'safe_background',
        backgroundPreset: 'reference_cleanup',
        isolationMode: 'worktree',
        commitPolicy: 'local_only_guarded',
        sensitiveApprovalPolicy: 'inherit_strict',
        precheckCommand: 'git diff --name-only',
        precheckExpect: 'nonzero',
        outputActions: ['notify_desktop', 'notify_teammate'],
        notifyTeammateId: 'agent-2',
      },
      {
        id: 'r-daily-commits',
        agentId: 'agent-1',
        name: 'Daily Safe Commits',
        prompt: 'Group safe local commits',
        cadence: { kind: 'clock', hour: 18, minute: 30, weekdays: [2, 3, 4, 5, 6] },
        enabled: true,
        author: 'builder',
        workspaceId: 'ws-1',
        createdAtUnixMs: 2000,
        nextRunAtUnixMs: Date.now() + 120000,
        lastRunAtUnixMs: null,
        lastRunThreadId: null,
        lastError: null,
        triggerType: 'schedule',
        routineMode: 'safe_background',
        backgroundPreset: 'daily_commits',
        isolationMode: 'none',
        commitPolicy: 'local_only_guarded',
        sensitiveApprovalPolicy: 'inherit_strict',
        precheckCommand: 'git status --porcelain',
        precheckExpect: 'nonzero',
        outputActions: ['notify_desktop'],
      },
      {
        id: 'r-commit-safety',
        agentId: 'agent-1',
        name: 'Commit Security Audit',
        prompt: 'Audit latest commit delta',
        cadence: { kind: 'event', eventKind: 'on_git_commit', debounceSecs: 30 },
        enabled: true,
        author: 'builder',
        workspaceId: 'ws-1',
        createdAtUnixMs: 3000,
        nextRunAtUnixMs: Date.now() + 180000,
        lastRunAtUnixMs: null,
        lastRunThreadId: null,
        lastError: null,
        triggerType: 'event',
        routineMode: 'safe_background',
        backgroundPreset: 'commit_safety',
        isolationMode: 'none',
        commitPolicy: 'none',
        sensitiveApprovalPolicy: 'inherit_strict',
        precheckCommand: 'git status --porcelain',
        precheckExpect: 'nonzero',
        outputActions: ['notify_desktop'],
      },
    ];

    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_routines') {
        return {
          schemaVersion: 1,
          routines: mockRoutines,
          agentRevisions: [{ agentId: 'agent-1', revision: 'a'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'list_agent_profiles') {
        return [
          {
            id: 'agent-1',
            name: 'Reviewer',
            engine: 'claude',
            purpose: 'Review diffs',
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
          },
          {
            id: 'agent-2',
            name: 'Coordinator',
            engine: 'antigravity',
            purpose: 'Coordinate follow-ups',
            createdAtUnixMs: 2000,
            pinned: false,
            order: 1,
          },
        ];
      }
      if (cmd === 'list_routine_runs') {
        return { runs: [] };
      }
      if (cmd === 'update_routine') {
        updatePayloads.push(args);
        return {
          schemaVersion: 1,
          routines: mockRoutines,
          agentRevisions: [{ agentId: 'agent-1', revision: 'b'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      return null;
    });

    render(<RoutinesView workspaceId="ws-1" />);

    await waitFor(() => {
      expect(screen.getByText('Reference Cleanup (Skills)')).toBeInTheDocument();
      expect(screen.getByText('Daily Safe Commits')).toBeInTheDocument();
      expect(screen.getByText('Commit Security Audit')).toBeInTheDocument();
    });
    expect(screen.getAllByText('Precheck (!0)')).toHaveLength(3);

    // 1. Edit reference_cleanup: preserves precheckExpect='nonzero' and clears notifyTeammateId when unchecked
    fireEvent.click(screen.getByRole('button', { name: 'Edit Reference Cleanup (Skills)' }));
    const nonzeroBtn = screen.getByRole('button', { name: 'Non-zero = Run' });
    const zeroBtn = screen.getByRole('button', { name: 'Exit 0 = Run' });
    expect(nonzeroBtn).toHaveAttribute('aria-pressed', 'true');
    expect(zeroBtn).toHaveAttribute('aria-pressed', 'false');

    const notifyTeammateCheckbox = screen.getByRole('checkbox', { name: /Notify teammate/i });
    expect(notifyTeammateCheckbox).toBeChecked();
    fireEvent.click(notifyTeammateCheckbox);
    expect(notifyTeammateCheckbox).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Save Routine' }));
    await waitFor(() => {
      expect(updatePayloads.length).toBe(1);
    });
    expect(updatePayloads[0].update).toMatchObject({
      backgroundPreset: 'reference_cleanup',
      isolationMode: 'worktree',
      commitPolicy: 'local_only_guarded',
      precheckExpect: 'nonzero',
      notifyTeammateId: null,
      outputActions: ['notify_desktop'],
    });

    // Toggle precheckExpect to 'zero' on edit and submit
    fireEvent.click(screen.getByRole('button', { name: 'Edit Reference Cleanup (Skills)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exit 0 = Run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Routine' }));
    await waitFor(() => {
      expect(updatePayloads.length).toBe(2);
    });
    expect(updatePayloads[1].update.precheckExpect).toBe('zero');

    // 2. Edit daily_commits: Working Tree (Guarded) active, Isolated Worktree disabled, preserves precheckExpect='nonzero'
    fireEvent.click(screen.getByRole('button', { name: 'Edit Daily Safe Commits' }));
    expect(screen.getByRole('button', { name: 'Working Tree (Guarded)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Isolated Worktree' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Guarded local commits/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Non-zero = Run' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save Routine' }));
    await waitFor(() => {
      expect(updatePayloads.length).toBe(3);
    });
    expect(updatePayloads[2].update).toMatchObject({
      backgroundPreset: 'daily_commits',
      isolationMode: 'none',
      commitPolicy: 'local_only_guarded',
      precheckExpect: 'nonzero',
    });

    // 3. Edit commit_safety: Read-Only Audit active, worktree & guarded commits locked, preserves precheckExpect='nonzero'
    fireEvent.click(screen.getByRole('button', { name: 'Edit Commit Security Audit' }));
    expect(screen.getByRole('button', { name: 'Read-Only Audit' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Isolated Worktree' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Audit only \(no commits\)/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: /Guarded local commits/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Non-zero = Run' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save Routine' }));
    await waitFor(() => {
      expect(updatePayloads.length).toBe(4);
    });
    expect(updatePayloads[3].update).toMatchObject({
      backgroundPreset: 'commit_safety',
      isolationMode: 'none',
      commitPolicy: 'none',
      precheckExpect: 'nonzero',
    });
  });

  it('switches RoutinesView header, filters, and card badges live between en and es without reload', async () => {
    render(<RoutinesView />);

    await waitFor(() => {
      expect(screen.getByText('Commit Sanity Check')).toBeInTheDocument();
    });

    expect(screen.getByText('Automated Routines')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All Triggers' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actionable only' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New routine/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Rutinas automatizadas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Todos los disparadores' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Solo accionables' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Nueva rutina/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Automated Routines')).toBeInTheDocument();
  });

  it('shows bound project on cards, edits routine workspaceId, and reloads on kite:routines-changed', async () => {
    const listCalls = { count: 0 };
    const savedUpdates: any[] = [];
    const savedCreates: any[] = [];
    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_routines') {
        listCalls.count += 1;
        return {
          schemaVersion: 1,
          routines: [
            {
              id: 'routine-evo',
              agentId: 'agent-evo',
              name: 'Charter & Slice Scout',
              prompt: 'Scout slices',
              cadence: { kind: 'interval', seconds: 1800 },
              enabled: true,
              author: 'template',
              workspaceId: 'ws-crm',
              createdAtUnixMs: 1000,
              nextRunAtUnixMs: Date.now() + 60000,
              triggerType: 'schedule',
              outputActions: ['notify_desktop'],
            },
          ],
          agentRevisions: [{ agentId: 'agent-evo', revision: 'b'.repeat(64) }],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'list_agent_profiles') {
        return [
          {
            id: 'agent-evo',
            name: 'Evolution Architect',
            engine: 'claude-code',
            purpose: 'Drive slices',
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
            placeDisplayNames: ['C:\\Repos\\kite'],
          },
        ];
      }
      if (cmd === 'update_routine') {
        savedUpdates.push(args);
        return {
          schemaVersion: 1,
          routines: [],
          agentRevisions: [],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      if (cmd === 'create_routine') {
        savedCreates.push(args);
        return {
          schemaVersion: 1,
          routines: [],
          agentRevisions: [],
          runNowAvailability: { available: true, reason: '' },
        };
      }
      return [];
    });

    const workspaces = [
      {
        id: 'ws-crm',
        displayName: 'crm-conecta',
        path: 'C:\\Repos\\crm-conecta',
        createdAtUnixMs: 1,
        lastOpenedAtUnixMs: 2,
        pinned: false,
        available: true,
      },
      {
        id: 'ws-kite',
        displayName: 'kite',
        path: 'C:\\Repos\\kite',
        createdAtUnixMs: 2,
        lastOpenedAtUnixMs: 1,
        pinned: false,
        available: true,
      },
    ];

    render(<RoutinesView workspaceId="ws-crm" workspaces={workspaces} />);

    expect(await screen.findByText('crm-conecta')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Charter & Slice Scout' }));
    const projectPicker = await screen.findByRole('combobox', { name: 'Project / Workspace' });
    fireEvent.click(projectPicker);
    fireEvent.click(await screen.findByRole('option', { name: /kite/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Routine' }));

    await waitFor(() => {
      expect(savedUpdates).toHaveLength(1);
    });
    expect(savedUpdates[0].update.workspaceId).toBe('ws-kite');

    // Creating a new routine defaults to agent primary Place ('ws-kite') rather than fallback 'ws-crm'
    fireEvent.click(screen.getAllByRole('button', { name: /New routine/i })[0]!);
    fireEvent.change(screen.getByLabelText(/Routine Name/i), { target: { value: 'Kite Check' } });
    fireEvent.change(screen.getByLabelText(/Instructions Prompt/i), { target: { value: 'Check kite' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Routine/i }));

    await waitFor(() => {
      expect(savedCreates).toHaveLength(1);
    });
    expect(savedCreates[0].draft.workspaceId).toBe('ws-kite');

    const beforeEventCount = listCalls.count;
    act(() => {
      window.dispatchEvent(new CustomEvent('kite:routines-changed'));
    });
    await waitFor(() => {
      expect(listCalls.count).toBeGreaterThan(beforeEventCount);
    });
  });

  it('supports Execution Host targeting and Unattended Guardrails in RoutineEditorDrawer', async () => {
    const sampleNodes = [
      {
        id: 'node-vps-1',
        name: 'Ubuntu VPS',
        baseUrl: 'https://vps.example.test',
        deviceId: 'dev-1',
        hostName: 'ubuntu-vps',
        protocol: '1',
        appVersion: '0.1.132',
        status: 'connected',
        latencyMs: 24,
        lastConnectedAtUnixMs: 1000,
        lastError: null,
        hasToken: true,
        allowAutomations: true,
        hostProfile: {
          os: 'linux',
          arch: 'x86_64',
          defaultShell: 'bash',
          guiCapable: false,
          toolchains: ['cargo'],
          providers: ['anthropic'],
          mcpServers: [],
          hostName: 'ubuntu-vps',
          appVersion: '0.1.132',
          detectedAtUnixMs: 1000,
        },
      },
    ];
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'remote_node_list') {
        return sampleNodes;
      }
      return null;
    });

    const onSave = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    const agents = [
      {
        id: 'agent-1',
        name: 'Reviewer',
        engine: 'claude',
        purpose: 'Review diffs',
        avatar: null,
        createdAtUnixMs: 1000,
        pinned: false,
        order: 0,
      },
    ];

    const { rerender } = render(
      <RoutineEditorDrawer
        isOpen={true}
        onClose={onClose}
        onSave={onSave}
        editingRoutine={null}
        agents={agents}
        busy={false}
      />,
    );

    const vpsBtn = await screen.findByRole('button', { name: /Ubuntu VPS/i });
    expect(vpsBtn).toHaveTextContent('linux');
    const localBtn = screen.getByRole('button', { name: /Local \(this machine\)/i });
    expect(localBtn).toHaveAttribute('aria-pressed', 'true');

    // 1. Save with Local selected -> nodeId: null
    fireEvent.change(screen.getByLabelText(/Routine Name/i), { target: { value: 'Local Sweep' } });
    fireEvent.change(screen.getByLabelText(/Instructions Prompt/i), {
      target: { value: 'Run local check' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Routine' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave.mock.calls[0][0]).toMatchObject({
      name: 'Local Sweep',
      nodeId: null,
      budgetPolicy: null,
    });

    // 2. Select remote node -> expands Unattended Guardrails with conservative defaults, edit and save
    fireEvent.click(vpsBtn);
    expect(vpsBtn).toHaveAttribute('aria-pressed', 'true');

    const maxTokensInput = screen.getByLabelText(/Max tokens \/ day/i) as HTMLInputElement;
    const maxRunsInput = screen.getByLabelText(/Max runs \/ day/i) as HTMLInputElement;
    const maxWallInput = screen.getByLabelText(/Max wall time \(secs\)/i) as HTMLInputElement;
    const breakerInput = screen.getByLabelText(/Circuit breaker \(failures\)/i) as HTMLInputElement;

    expect(maxTokensInput.value).toBe('500000');
    expect(maxRunsInput.value).toBe('24');
    expect(maxWallInput.value).toBe('1800');
    expect(breakerInput.value).toBe('3');

    fireEvent.change(maxTokensInput, { target: { value: '250000' } });
    fireEvent.change(maxRunsInput, { target: { value: '12' } });
    fireEvent.change(maxWallInput, { target: { value: '900' } });
    fireEvent.change(breakerInput, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Routine' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(2);
    });
    expect(onSave.mock.calls[1][0]).toMatchObject({
      name: 'Local Sweep',
      nodeId: 'node-vps-1',
      budgetPolicy: {
        maxTokensPerDay: 250000,
        maxRunsPerDay: 12,
        maxWallTimeSecs: 900,
        circuitBreakerThreshold: 5,
      },
    });

    // 3. Edit an existing remote routine, then switch back to Local -> sends nodeId: null
    rerender(
      <RoutineEditorDrawer
        isOpen={true}
        onClose={onClose}
        onSave={onSave}
        editingRoutine={{
          id: 'routine-remote-1',
          agentId: 'agent-1',
          name: 'Nightly VPS Audit',
          prompt: 'Run nightly checks on VPS',
          cadence: { kind: 'interval', seconds: 3600 },
          enabled: true,
          author: 'builder',
          workspaceId: null,
          createdAtUnixMs: 1000,
          nextRunAtUnixMs: Date.now() + 60000,
          lastRunAtUnixMs: null,
          lastRunThreadId: null,
          lastError: null,
          nodeId: 'node-vps-1',
          budgetPolicy: {
            maxTokensPerDay: 300000,
            maxRunsPerDay: 10,
            maxWallTimeSecs: 1200,
            circuitBreakerThreshold: 4,
          },
        }}
        agents={agents}
        busy={false}
      />,
    );

    expect(screen.getByRole('button', { name: /Ubuntu VPS/i })).toHaveAttribute('aria-pressed', 'true');
    expect((screen.getByLabelText(/Max tokens \/ day/i) as HTMLInputElement).value).toBe('300000');

    fireEvent.click(screen.getByRole('button', { name: /Local \(this machine\)/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Routine' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(3);
    });
    expect(onSave.mock.calls[2][0].nodeId).toBeNull();
  });

  it('renders remote node badge pill on RoutineCard when nodeId is set', async () => {
    const sampleNodes = [
      {
        id: 'node-vps-1',
        name: 'Ubuntu VPS',
        baseUrl: 'https://vps.example.test',
        deviceId: 'dev-1',
        hostName: 'ubuntu-vps',
        protocol: '1',
        appVersion: '0.1.132',
        status: 'connected' as const,
        latencyMs: 24,
        lastConnectedAtUnixMs: 1000,
        lastError: null,
        hasToken: true,
      },
    ];
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'remote_node_list') {
        return sampleNodes;
      }
      return null;
    });

    const baseRoutine = {
      id: 'r-node-1',
      agentId: 'agent-1',
      name: 'Remote Nightly Check',
      prompt: 'Audit repo on VPS',
      cadence: { kind: 'interval' as const, seconds: 3600 },
      enabled: true,
      author: 'builder',
      workspaceId: null,
      createdAtUnixMs: 1000,
      nextRunAtUnixMs: Date.now() + 60000,
      lastRunAtUnixMs: null,
      lastRunThreadId: null,
      lastError: null,
    };

    render(
      <ul>
        <RoutineCard
          routine={{ ...baseRoutine, nodeId: 'node-vps-1' }}
          remoteNodes={sampleNodes}
          busy={false}
          readOnly={false}
          isRunning={false}
          isRunNowAvailable={true}
          onRunNow={vi.fn()}
          onToggle={vi.fn()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />
        <RoutineCard
          routine={{ ...baseRoutine, id: 'r-node-2', name: 'Fallback Node Check', nodeId: 'node-orphan-99' }}
          remoteNodes={sampleNodes}
          busy={false}
          readOnly={false}
          isRunning={false}
          isRunNowAvailable={true}
          onRunNow={vi.fn()}
          onToggle={vi.fn()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />
        <RoutineCard
          routine={{ ...baseRoutine, id: 'r-local', name: 'Local Only Check', nodeId: null }}
          remoteNodes={sampleNodes}
          busy={false}
          readOnly={false}
          isRunning={false}
          isRunNowAvailable={true}
          onRunNow={vi.fn()}
          onToggle={vi.fn()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />
      </ul>,
    );

    const badges = screen.getAllByTestId('routine-card-node-badge');
    expect(badges).toHaveLength(2);
    expect(badges[0]).toHaveTextContent('Ubuntu VPS');
    expect(badges[1]).toHaveTextContent('node-orphan-99');
  });

  it('includes GitHub event kinds and submits once toggle in RoutineEditorDrawer', async () => {
    const eventValues = ROUTINE_EVENT_OPTIONS.map((opt) => opt.value);
    expect(eventValues).toContain('on_github_pr_review_requested');
    expect(eventValues).toContain('on_github_ci_failed');
    expect(eventValues).toContain('on_github_pr_merged');
    expect(eventValues).toContain('on_github_issue_opened');

    const onSave = vi.fn().mockResolvedValue(true);
    render(
      <RoutineEditorDrawer
        isOpen={true}
        onClose={vi.fn()}
        onSave={onSave}
        editingRoutine={{
          id: 'r-once-1',
          agentId: 'agent-1',
          name: 'Wait for PR merge',
          prompt: 'Report merge summary',
          cadence: { kind: 'event', eventKind: 'on_github_pr_merged', debounceSecs: 10 },
          enabled: true,
          author: 'builder',
          workspaceId: null,
          createdAtUnixMs: 1000,
          nextRunAtUnixMs: Date.now() + 60000,
          lastRunAtUnixMs: null,
          lastRunThreadId: null,
          lastError: null,
          triggerType: 'event',
          once: false,
        }}
        agents={[
          {
            id: 'agent-1',
            name: 'Reviewer',
            engine: 'claude',
            avatar: null,
            createdAtUnixMs: 1000,
            pinned: false,
            order: 0,
          },
        ]}
        busy={false}
      />,
    );

    const onceToggle = screen.getByTestId('routine-editor-once-toggle') as HTMLInputElement;
    expect(onceToggle.checked).toBe(false);
    fireEvent.click(onceToggle);
    expect(onceToggle.checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /save routine/i }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Wait for PR merge',
          once: true,
        }),
      );
    });
  });
});
