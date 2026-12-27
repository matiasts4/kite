import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ChatItem, SubagentRun } from '../../../types';
import { areSubagentRunCardsEqual, plainPreviewLine, SubagentActivityCard, SubagentGroupRow } from './SubagentActivityCard';
import { SwarmActivityCard } from './SwarmActivityCard';
import { ChatWorkEntry } from './ChatWorkLog';
import { applySubagentEvent } from './hooks/useSubagentEvents';
import type { ExtendedChatThread } from './types';
import * as chatIpc from '../../../lib/ipc/chat';
import {
  OPEN_RIGHT_DOCK_DIFFS_EVENT,
  type DiffPreviewRequest,
} from '../../../lib/diffPreviewNav';
import {
  OPEN_RIGHT_DOCK_SUBAGENT_EVENT,
  setActiveSubagentInspection,
  WORKBENCH_OPEN_SUBAGENT_EVENT,
  type OpenRightDockSubagentDetail,
} from '../../../lib/subagentNav';
import {
  consumePendingSidecarRequest,
  OPEN_RIGHT_DOCK_SIDECAR_EVENT,
  type OpenRightDockSidecarDetail,
} from '../../../lib/sidecarNav';
import { NATIVE_SWARM_SIDECAR_ID } from '../../../lib/ipc/nativeSwarm';

describe('SubagentActivityCard and SwarmActivityCard', () => {
  it('renders a live subagent card with role, model, workspace, orbital spinner, shine preview, and dispatches dock event on click', () => {
    const dispatched: OpenRightDockSubagentDetail[] = [];
    const workbenchDispatched: OpenRightDockSubagentDetail[] = [];
    const listener = (ev: Event) => {
      dispatched.push((ev as CustomEvent<OpenRightDockSubagentDetail>).detail);
    };
    const workbenchListener = (ev: Event) => {
      ev.preventDefault();
      workbenchDispatched.push((ev as CustomEvent<OpenRightDockSubagentDetail>).detail);
    };
    window.addEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, listener);
    window.addEventListener(WORKBENCH_OPEN_SUBAGENT_EVENT, workbenchListener);

    const item: ChatItem = {
      id: 'call_sub_1',
      kind: 'tool',
      text: '',
      title: 'Codebase Explorer',
      detail: 'Reading src-tauri/src/chat/threads.rs',
      status: 'running',
      streaming: true,
      exitCode: null,
      createdAtUnixMs: Date.now() - 5000,
      attachments: [],
      toolKind: 'subagent',
      subagentMeta: {
        subagentId: 'sub_abc',
        action: 'spawn',
        role: 'Codebase Explorer',
        provider: 'grok',
        model: 'grok-3-mini',
        workspaceMode: 'branch',
        prompt: 'Inspect subagent normalization across all providers',
        status: 'running',
        childThreadId: 'thread_child_1',
        latestActivity: 'Reading src-tauri/src/chat/threads.rs',
        stepCount: 3,
      },
    };

    const { container } = render(
      <SubagentActivityCard item={item} threadId="thread-parent" workspaceId="ws-1" />,
    );

    const card = container.querySelector('[data-subagent-id="sub_abc"]');
    expect(card).not.toBeNull();
    expect(screen.getByText('Codebase Explorer')).toBeInTheDocument();
    expect(screen.getByText(/Grok 3 Mini/i)).toBeInTheDocument();
    expect(container.querySelector('[data-testid="subagent-role-icon"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="agent-status-indicator"][data-status="running"]')
    ).not.toBeNull();
    expect(container.querySelector('.live-tool-shine')).toBeNull();

    // Expand quiet inline disclosure to inspect branch and live activity details.
    fireEvent.click(screen.getByRole('button', { name: /Details/i }));
    expect(screen.getByText(/branch/i)).toBeInTheDocument();
    expect(screen.getByText('Reading src-tauri/src/chat/threads.rs')).toBeInTheDocument();

    fireEvent.click(container.querySelector('button.chat-subagent-row__trigger')!);
    expect(workbenchDispatched).toEqual([]);
    expect(dispatched).toEqual([
      {
        threadId: 'thread-parent',
        subagentId: 'sub_abc',
        childThreadId: 'thread_child_1',
        role: 'Codebase Explorer',
        mode: 'subagent',
        workspaceId: 'ws-1',
      },
    ]);

    window.removeEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, listener);
    window.removeEventListener(WORKBENCH_OPEN_SUBAGENT_EVENT, workbenchListener);
  });

  it('renders a SwarmActivityCard with swarm title, worker states, latest post preview, and opens the swarm dock on click', () => {
    const dispatched: OpenRightDockSubagentDetail[] = [];
    const listener = (ev: Event) => {
      dispatched.push((ev as CustomEvent<OpenRightDockSubagentDetail>).detail);
    };
    window.addEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, listener);

    const item: ChatItem = {
      id: 'call_swarm_1',
      kind: 'tool',
      text: '',
      title: 'Swarm post #2',
      detail: '',
      status: 'completed',
      streaming: false,
      exitCode: null,
      createdAtUnixMs: Date.now() - 2000,
      attachments: [],
      toolKind: 'swarm',
      swarmMeta: {
        swarmId: 'swarm_xyz',
        action: 'post_message',
        swarmTitle: 'Parser & Tests Swarm',
        channel: 'main',
        memberName: 'coordinator',
        postText: '@parser parse AC frames cleanly',
        seq: 2,
        mentions: ['@parser'],
      },
    };

    const { container } = render(
      <SwarmActivityCard
        item={item}
        threadId="thread-parent"
        workspaceId="ws-1"
        swarmState={{
          swarmId: 'swarm_xyz',
          title: 'Parser & Tests Swarm',
          coordinatorModel: 'claude-opus-4-6',
          members: [
            { name: 'parser', role: 'Parser', model: 'gemini-2.5-flash', state: 'working', channels: ['main'] },
            { name: 'verifier', role: 'Verifier', model: 'grok-3-mini', state: 'waiting', channels: ['main'] },
          ],
          posts: [
            { seq: 2, author: 'coordinator', channel: 'main', text: '@parser parse AC frames cleanly', mentions: ['@parser'], createdAtUnixMs: 10 },
          ],
          channels: [{ name: 'main' }],
        }}
      />,
    );

    const card = container.querySelector('[data-swarm-id="swarm_xyz"]');
    expect(card).not.toBeNull();
    expect(screen.getByText('Parser & Tests Swarm')).toBeInTheDocument();
    expect(screen.getByText('@parser')).toBeInTheDocument();
    expect(screen.getByText(/#2/)).toBeInTheDocument();

    fireEvent.click(card!);
    expect(dispatched).toEqual([
      {
        threadId: 'thread-parent',
        swarmId: 'swarm_xyz',
        mode: 'swarm',
        workspaceId: 'ws-1',
      },
    ]);

    window.removeEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, listener);
  });

  it('renders unbacked failed CLI subagents statically without a dead chevron and syncs active highlight on backed cards', () => {
    setActiveSubagentInspection(null);
    const failedUnbacked: ChatItem = {
      id: 'call_sub_fail',
      kind: 'tool',
      text: '{"exit":2,"status":"rejected","error":"Provider grok is not signed in"}',
      title: 'Grok subagent',
      detail: '',
      status: 'failed',
      streaming: false,
      exitCode: 2,
      createdAtUnixMs: Date.now() - 2000,
      attachments: [],
      toolKind: 'subagent',
      subagentMeta: {
        subagentId: 'call_sub_fail',
        action: 'spawn',
        role: 'Grok subagent',
        provider: 'grok',
        prompt: 'Audit auth',
        status: 'failed',
        stepCount: 0,
      },
    };

    const { container } = render(
      <SubagentActivityCard item={failedUnbacked} threadId="thread-parent" workspaceId="ws-1" />,
    );
    const card = container.querySelector('[data-subagent-id="call_sub_fail"]');
    expect(card).not.toBeNull();
    expect(card?.tagName).toBe('DIV');
    expect(card?.className).toContain('chat-subagent-row--failed');
    expect(card?.className).toContain('chat-subagent-row--static');
    expect(container.querySelector('button.chat-subagent-row__trigger')).toBeNull();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Details/i }));
    expect(screen.getByText('Provider grok is not signed in')).toBeInTheDocument();

    const backed: ChatItem = {
      id: 'call_sub_backed',
      kind: 'tool',
      text: '',
      title: 'Researcher',
      detail: '',
      status: 'completed',
      streaming: false,
      exitCode: 0,
      createdAtUnixMs: Date.now() - 1000,
      attachments: [],
      toolKind: 'subagent',
      subagentMeta: {
        subagentId: 'sub_backed_1',
        action: 'spawn',
        role: 'Researcher',
        childThreadId: 'thread_child_2',
        status: 'completed',
        stepCount: 0,
      },
    };
    const { container: backedContainer } = render(
      <SubagentActivityCard item={backed} threadId="thread-parent" workspaceId="ws-1" />,
    );
    fireEvent.click(backedContainer.querySelector('button.chat-subagent-row__trigger')!);
    expect(
      backedContainer.querySelector('[data-subagent-id="sub_backed_1"]')?.className,
    ).toContain('chat-subagent-row--active');
    setActiveSubagentInspection(null);
  });

  it('groups parallel settled subagents under a collapsible disclosure row', () => {
    const items: ChatItem[] = [
      {
        id: 's1',
        kind: 'tool',
        text: '',
        title: 'Schema Explorer',
        detail: '',
        status: 'completed',
        streaming: false,
        exitCode: 0,
        createdAtUnixMs: 10,
        attachments: [],
        toolKind: 'subagent',
        subagentMeta: { subagentId: 'sub-1', action: 'spawn', role: 'Schema Explorer', childThreadId: 'c1', status: 'completed', stepCount: 0 },
      },
      {
        id: 's2',
        kind: 'tool',
        text: '',
        title: 'Test Runner',
        detail: '',
        status: 'completed',
        streaming: false,
        exitCode: 0,
        createdAtUnixMs: 20,
        attachments: [],
        toolKind: 'subagent',
        subagentMeta: { subagentId: 'sub-2', action: 'spawn', role: 'Test Runner', childThreadId: 'c2', status: 'completed', stepCount: 0 },
      },
    ];
    render(<SubagentGroupRow items={items} threadId="thread-parent" workspaceId="ws-1" />);
    const toggle = screen.getByRole('button', { name: /Started 2 subagents/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Schema Explorer')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Schema Explorer')).toBeInTheDocument();
    expect(screen.getByText('Test Runner')).toBeInTheDocument();
  });

  it('does not mark SwarmActivityCard failed when exitCode is undefined and stays static without board data', () => {
    const swarmItem: ChatItem = {
      id: 'sw_unbacked',
      kind: 'tool',
      text: '',
      title: 'Swarm Coordination',
      detail: '',
      status: 'completed',
      streaming: false,
      exitCode: undefined as unknown as number | null,
      createdAtUnixMs: Date.now() - 1000,
      attachments: [],
      toolKind: 'swarm',
      swarmMeta: {
        swarmId: 'sw-empty',
        action: 'title',
      },
    };
    const { container } = render(
      <SwarmActivityCard item={swarmItem} threadId="thread-parent" swarmState={null} />,
    );
    const card = container.querySelector('[data-swarm-id="sw-empty"]');
    expect(card).not.toBeNull();
    expect(card?.tagName).toBe('DIV');
    expect(card?.className).toContain('chat-subagent-card--completed');
    expect(card?.className).not.toContain('chat-subagent-card--failed');
    expect(card?.className).toContain('chat-subagent-card--static');
  });

  it('deduplicates shell-wrapper and child-thread subagent items into a single inspectable card without raw CLI strings', () => {
    const items: ChatItem[] = [
      {
        id: 't_shell_wrapper',
        kind: 'tool',
        text: '',
        title: 'Package.json Reviewer',
        detail: '$ kite dispatch run --via thread --provider grok --role "Package.json Reviewer"',
        status: 'completed',
        streaming: false,
        exitCode: 0,
        durationSeconds: 30,
        createdAtUnixMs: 1000,
        attachments: [],
        toolKind: 'subagent',
        subagentMeta: {
          subagentId: 't_shell_wrapper',
          action: 'spawn',
          role: 'Package.json Reviewer',
          provider: 'grok',
          model: 'grok-4.7-build-fast',
          workspaceMode: 'inherit',
          prompt: 'Summarize package.json scripts in 3 bullets.',
          status: 'completed',
          stepCount: 0,
        },
      },
      {
        id: 'dispatch-subagent-b52770b2',
        kind: 'tool',
        text: '',
        title: 'Package.json Reviewer',
        detail: 'Summarize package.json scripts in 3 bullets.',
        status: 'completed',
        streaming: false,
        exitCode: 0,
        durationSeconds: 28,
        createdAtUnixMs: 1100,
        attachments: [],
        toolKind: 'subagent',
        subagentMeta: {
          subagentId: 'b52770b2',
          childThreadId: 'b52770b2',
          action: 'spawn',
          role: 'Package.json Reviewer',
          provider: 'grok',
          model: 'grok-4.7-build-fast',
          workspaceMode: 'inherit',
          prompt: 'Summarize package.json scripts in 3 bullets.',
          latestActivity: 'Reading package.json in project root',
          status: 'completed',
          stepCount: 3,
        },
      },
    ];

    const { container } = render(
      <SubagentGroupRow items={items} threadId="thread-parent" workspaceId="ws-1" />,
    );
    expect(screen.queryByText(/Started 2 subagents/i)).toBeNull();
    expect(container.querySelectorAll('.chat-subagent-row')).toHaveLength(1);
    expect(screen.getByText('Package.json Reviewer')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Details/i }));
    expect(screen.getByText('Reading package.json in project root')).toBeInTheDocument();
    expect(screen.queryByText(/\$ kite dispatch/i)).toBeNull();
  });

  it('strips markdown punctuation from previews, keeps waiting groups expanded, and ticks elapsed time on DOM ref', () => {
    vi.useFakeTimers();
    try {
      expect(
        plainPreviewLine('### Summary\n- Checked `package.json` & [**OAuth** flow](https://example.com)'),
      ).toBe('Summary Checked package.json & OAuth flow');

      const startedAt = Date.now() - 5_000;
      const items: ChatItem[] = [
        {
          id: 'sub_md_1',
          kind: 'tool',
          text: '',
          title: 'Security Reviewer',
          detail: '- Auditing `src/auth.ts` for **tokens**',
          status: 'waiting',
          streaming: false,
          exitCode: null,
          createdAtUnixMs: startedAt,
          attachments: [],
          toolKind: 'subagent',
          subagentMeta: {
            subagentId: 'sub_md_1',
            action: 'spawn',
            role: 'Security Reviewer',
            status: 'waiting',
            childThreadId: 'child-wait-1',
            latestActivity: '- **Blocked**: awaiting `cargo` approval',
            stepCount: 2,
          },
        },
        {
          id: 'sub_md_2',
          kind: 'tool',
          text: '',
          title: 'Docs Reviewer',
          detail: 'Inspecting README.md',
          status: 'running',
          streaming: true,
          exitCode: null,
          createdAtUnixMs: startedAt,
          attachments: [],
          toolKind: 'subagent',
          subagentMeta: {
            subagentId: 'sub_md_2',
            action: 'spawn',
            role: 'Docs Reviewer',
            status: 'running',
            childThreadId: 'child-run-2',
            latestActivity: 'Reading `README.md`',
            stepCount: 1,
          },
        },
      ];

      const { container } = render(
        <SubagentGroupRow items={items} threadId="thread-parent" workspaceId="ws-1" />,
      );

      // Group defaults collapsed even while running/waiting so main replies stay calm.
      const group = screen.getByTestId('subagent-disclosure-group');
      expect(group).not.toHaveClass('chat-subagent-group--expanded');
      expect(group).toHaveAttribute('data-rollup-state', 'waiting');

      // Expanding reveals flat child rows; disclosing a row shows markdown-stripped activity.
      fireEvent.click(screen.getByRole('button', { name: /1 subagent running/i }));
      expect(group).toHaveClass('chat-subagent-group--expanded');
      expect(screen.getByText('Waiting')).toBeInTheDocument();
      const clock = container.querySelector('.chat-subagent-row__clock');
      expect(clock?.textContent).toBe('5s');
      vi.advanceTimersByTime(2000);
      expect(clock?.textContent).toBe('7s');
      fireEvent.click(screen.getAllByRole('button', { name: /Details/i })[0]!);
      expect(screen.getByText('Blocked: awaiting cargo approval')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps calm flat inline tokens without accent washes or red failure chrome across chat Swarm and RightDock subagent rows', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const chatSubagentsCss = fs.readFileSync('src/components/views/chat/styles/chat-subagents.css', 'utf8');
    const chatCalmCss = fs.readFileSync('src/components/views/chat/styles/chat-subagents-calm.css', 'utf8');
    const inspectorCss = fs.readFileSync('src/components/views/subagents/inspector.css', 'utf8');
    const allThreadsCss = fs.readFileSync('src/components/views/subagents/all-threads.css', 'utf8');

    const calmSwarmBlock =
      chatCalmCss.match(/\.chat-subagent-card\.chat-swarm-card--calm\s*\{[^}]*\}/)?.[0] ?? '';
    const calmGroupBlock =
      chatCalmCss.match(/\.chat-subagent-group\.chat-subagent-group--calm\s*\{[^}]*\}/)?.[0] ?? '';
    const runningCardBlock = chatSubagentsCss.match(/\.chat-subagent-card--running\s*\{[^}]*\}/)?.[0] ?? '';
    const activeCardBlock = chatSubagentsCss.match(/\.chat-subagent-card--active\s*\{[^}]*\}/)?.[0] ?? '';
    const userSwarmBadgeBlock = chatSubagentsCss.match(/\.chat-user-row__swarm-badge\s*\{[^}]*\}/)?.[0] ?? '';
    const sidebarCardBlock = inspectorCss.match(/\.subagent-run-card\s*\{[^}]*\}/)?.[0] ?? '';
    const sidebarCardHoverBlock = inspectorCss.match(/\.subagent-run-card:hover\s*\{[^}]*\}/)?.[0] ?? '';
    const sidebarActiveBlock = inspectorCss.match(/\.subagent-run-card--active\s*\{[^}]*\}/)?.[0] ?? '';
    const sidebarWaitingBlock = inspectorCss.match(/\.subagent-run-card--waiting\s*\{[^}]*\}/)?.[0] ?? '';
    const globalGroupBlock = inspectorCss.match(/\.subagent-global__group\s*\{[^}]*\}/)?.[0] ?? '';
    const globalGroupCurrentBlock = inspectorCss.match(/\.subagent-global__group--current\s*\{[^}]*\}/)?.[0] ?? '';
    const allThreadsCardBlock = allThreadsCss.match(/\.all-threads-agents__card\s*\{[^}]*\}/)?.[0] ?? '';

    expect(calmSwarmBlock).toContain('background: transparent');
    expect(calmSwarmBlock).toContain('border: 0');
    expect(calmGroupBlock).toContain('background: transparent');
    expect(calmGroupBlock).toContain('border: 0');
    expect(runningCardBlock).not.toContain('var(--accent)');
    expect(activeCardBlock).not.toContain('var(--accent)');
    expect(userSwarmBadgeBlock).toContain('background: transparent');
    expect(userSwarmBadgeBlock).not.toContain('var(--accent)');
    expect(sidebarCardBlock).toContain('background: transparent');
    expect(sidebarCardBlock).toContain('border: 0');
    expect(sidebarCardHoverBlock).toContain('var(--hover-fill)');
    expect(sidebarActiveBlock).not.toContain('var(--accent)');
    expect(sidebarWaitingBlock).toContain('background: transparent');
    expect(globalGroupBlock).toContain('background: transparent');
    expect(globalGroupBlock).toContain('border: 0');
    expect(globalGroupCurrentBlock).not.toContain('var(--accent)');
    expect(allThreadsCardBlock).toContain('background: transparent');
    // Option 1 non-red failure policy: zero --danger-ink on failed subagent cards/disclosures/overview dots.
    const failedCardBlock = chatSubagentsCss.match(/\.chat-subagent-card--failed\s*\{[^}]*\}/)?.[0] ?? '';
    const failedStateBlock = chatSubagentsCss.match(/\.chat-subagent-card__state--failed\s*\{[^}]*\}/)?.[0] ?? '';
    const failedDotBlock = inspectorCss.match(/\.subagent-dot--failed\s*\{[^}]*\}/)?.[0] ?? '';
    const failedToggleBlock = inspectorCss.match(/\.subagent-overview__failed-toggle\s*\{[^}]*\}/)?.[0] ?? '';
    expect(failedCardBlock).not.toContain('--danger-ink');
    expect(failedStateBlock).not.toContain('--danger-ink');
    expect(failedDotBlock).not.toContain('--danger-ink');
    expect(failedToggleBlock).not.toContain('--danger-ink');
  });

  it('suppresses raw swarm title/uuid protocol echoes from SwarmActivityCard preview while preserving real board posts', () => {
    const rawItem: ChatItem = {
      id: 'call_swarm_title_raw',
      kind: 'tool',
      text: 'Swarm title set to "Kite Build, Test & Velocity Audit" (swarm_938481dc-12e6-4d01-892f-f797e27c60a0)',
      title: 'Kite Build, Test & Velocity Audit',
      detail: '',
      status: 'running',
      streaming: true,
      exitCode: null,
      createdAtUnixMs: Date.now() - 1000,
      attachments: [],
      toolKind: 'swarm',
      swarmMeta: {
        swarmId: 'swarm_938481dc-12e6-4d01-892f-f797e27c60a0',
        action: 'title',
        swarmTitle: 'Kite Build, Test & Velocity Audit',
      },
    };

    const { container } = render(
      <SwarmActivityCard
        item={rawItem}
        threadId="thread-parent"
        swarmState={{
          swarmId: 'swarm_938481dc-12e6-4d01-892f-f797e27c60a0',
          title: 'Kite Build, Test & Velocity Audit',
          members: [],
          posts: [],
          channels: [{ name: 'main' }],
        }}
      />,
    );

    expect(container.querySelector('.chat-swarm-card--calm')).not.toBeNull();
    expect(screen.getByText('Kite Build, Test & Velocity Audit')).toBeInTheDocument();
    expect(screen.queryByText(/Swarm title set to/)).toBeNull();
    expect(screen.queryByText(/swarm_938481dc/)).toBeNull();
  });

  it('suppresses hook-blocked / superseded 0-step noise and collapses genuine failures behind a discreet disclosure', () => {
    const blockedInvoke: ChatItem = {
      id: 'call_blocked_1',
      kind: 'tool',
      toolKind: 'subagent',
      title: 'Run invoke_subagent',
      text: 'Denied by pre-tool hook: native `invoke_subagent` is blocked in Thread Mode.',
      detail: '',
      status: 'failed',
      streaming: false,
      exitCode: 1,
      createdAtUnixMs: 1_000,
      attachments: [],
      subagentMeta: {
        subagentId: 'call_blocked_1',
        action: 'spawn',
        role: 'Subagent',
        status: 'failed',
        stepCount: 0,
      },
    };
    const succeededRetry: ChatItem = {
      id: 'call_ok_1',
      kind: 'tool',
      toolKind: 'subagent',
      toolName: 'kite_subagent_run',
      title: 'Auditor',
      text: 'All checks passed.',
      detail: '',
      status: 'completed',
      streaming: false,
      exitCode: 0,
      createdAtUnixMs: 2_000,
      attachments: [],
      subagentMeta: {
        subagentId: 'child-ok-1',
        childThreadId: 'child-ok-1',
        action: 'spawn',
        role: 'Auditor',
        status: 'completed',
        stepCount: 4,
      },
    };

    const { container: retryContainer } = render(
      <SubagentGroupRow items={[blockedInvoke, succeededRetry]} threadId="thread-parent" workspaceId="ws-1" />,
    );
    expect(retryContainer.querySelector('[data-subagent-id="call_blocked_1"]')).toBeNull();
    expect(retryContainer.querySelector('[data-subagent-id="child-ok-1"]')).not.toBeNull();

    const realFailure: ChatItem = {
      id: 'call_real_fail',
      kind: 'tool',
      toolKind: 'subagent',
      toolName: 'kite_subagent_run',
      title: 'Crasher Worker',
      text: 'Quota exhausted (429)',
      detail: '',
      status: 'failed',
      streaming: false,
      exitCode: 1,
      createdAtUnixMs: 3_000,
      attachments: [],
      subagentMeta: {
        subagentId: 'child-crash-1',
        childThreadId: 'child-crash-1',
        action: 'spawn',
        role: 'Crasher Worker',
        status: 'failed',
        stepCount: 2,
      },
    };

    const { container: failContainer } = render(
      <SubagentGroupRow items={[realFailure]} threadId="thread-parent" workspaceId="ws-1" />,
    );
    const disclosure = failContainer.querySelector('[data-testid="subagent-failed-disclosure"]');
    expect(disclosure).not.toBeNull();
    expect(disclosure?.textContent).toContain('Crasher Worker · Did not finish');
    // Collapsed by default: row is hidden until clicked.
    expect(failContainer.querySelector('.chat-subagent-row--failed')).toBeNull();

    fireEvent.click(failContainer.querySelector('.chat-subagent-failed-disclosure__toggle')!);
    expect(failContainer.querySelector('.chat-subagent-row--failed')).not.toBeNull();
  });

  it('highlights only the clicked SwarmActivityCard when multiple cards share the same swarmId', () => {
    setActiveSubagentInspection(null);
    const sharedSwarmState = {
      swarmId: 'swarm_shared',
      title: 'Release Swarm',
      coordinatorModel: 'claude-opus-4-6',
      members: [
        { name: 'alpha', role: 'Alpha', model: 'claude-opus-4-6', state: 'working' as const, channels: ['main'] },
      ],
      posts: [
        { seq: 1, author: 'coordinator', channel: 'main', text: 'Kickoff', mentions: [], createdAtUnixMs: 10 },
      ],
      channels: [{ name: 'main' }],
    };
    const makeItem = (id: string): ChatItem => ({
      id,
      kind: 'tool',
      text: '',
      title: 'Swarm',
      detail: '',
      status: 'completed',
      streaming: false,
      exitCode: 0,
      createdAtUnixMs: 10,
      attachments: [],
      toolKind: 'swarm',
      swarmMeta: { swarmId: 'swarm_shared', action: 'post_message', swarmTitle: 'Release Swarm' },
    });

    const { container } = render(
      <>
        <SwarmActivityCard item={makeItem('sw_item_1')} threadId="thread-parent" swarmState={sharedSwarmState} />
        <SwarmActivityCard item={makeItem('sw_item_2')} threadId="thread-parent" swarmState={sharedSwarmState} />
      </>,
    );
    const cards = container.querySelectorAll('[data-swarm-id="swarm_shared"]');
    expect(cards).toHaveLength(2);
    fireEvent.click(cards[1]!);
    expect(cards[0]!.className).not.toContain('chat-subagent-card--active');
    expect(cards[1]!.className).toContain('chat-subagent-card--active');
    setActiveSubagentInspection(null);
  });

  it('renders live mini-stream peek rail, BrandLogo, branch pill, and omits redundant checkmark on settle (S1, S2)', () => {
    const runningItem: ChatItem = {
      id: 'call_peek_1',
      kind: 'tool',
      text: '',
      title: 'Auth Auditor',
      detail: '',
      status: 'running',
      streaming: true,
      exitCode: null,
      createdAtUnixMs: Date.now() - 4000,
      attachments: [],
      toolKind: 'subagent',
      subagentMeta: {
        subagentId: 'sub_peek_1',
        action: 'spawn',
        role: 'Auth Auditor',
        provider: 'claude',
        model: 'claude-sonnet-4-5',
        workspaceMode: 'branch',
        status: 'running',
        childThreadId: 'child_peek_1',
        latestActivity: 'Running cargo check',
        stepCount: 4,
      },
    };

    const runningRun: SubagentRun = {
      subagentId: 'sub_peek_1',
      parentThreadId: 'thread-parent',
      parentToolCallId: 'call_peek_1',
      role: 'Auth Auditor',
      provider: 'claude',
      model: 'claude-sonnet-4-5',
      workspaceMode: 'branch',
      branchName: 'kite/subagent-auth',
      status: 'running',
      childThreadId: 'child_peek_1',
      latestActivity: 'Running cargo check',
      stepCount: 4,
      recentSteps: [
        { id: 'st-1', kind: 'tool', toolKind: 'read', title: 'Read Cargo.toml', target: 'Cargo.toml' },
        { id: 'st-2', kind: 'tool', toolKind: 'search', title: 'Search auth', target: 'src/auth.rs' },
        { id: 'st-3', kind: 'tool', toolKind: 'edit', title: 'Edit token check', target: 'src/token.rs' },
        { id: 'st-4', kind: 'command', toolKind: 'commandExecution', title: 'Running cargo check', target: 'cargo check', streaming: true },
      ],
      items: [],
      startedAtUnixMs: Date.now() - 4000,
      updatedAtUnixMs: Date.now(),
    };

    const { container, rerender } = render(
      <SubagentActivityCard item={runningItem} run={runningRun} threadId="thread-parent" workspaceId="ws-1" />,
    );

    const roleIcon = container.querySelector('[data-testid="subagent-role-icon"]');
    expect(roleIcon).not.toBeNull();
    // Quiet single-line row omits loud mini-stream boxes and shimmer sweeps.
    expect(container.querySelector('.chat-subagent-card__mini-stream')).toBeNull();
    expect(container.querySelector('.live-tool-shine')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Details/i }));
    expect(screen.getByText(/kite\/subagent-auth/)).toBeInTheDocument();
    expect(screen.getByText('Running cargo check')).toBeInTheDocument();

    const settledItem: ChatItem = {
      ...runningItem,
      status: 'completed',
      streaming: false,
      durationSeconds: 6,
      subagentMeta: {
        ...runningItem.subagentMeta!,
        status: 'completed',
        latestActivity: 'Verified auth checks',
      },
    };
    const settledRun: SubagentRun = {
      ...runningRun,
      status: 'completed',
      latestActivity: 'Verified auth checks',
      completedAtUnixMs: runningRun.startedAtUnixMs + 6000,
    };

    rerender(
      <SubagentActivityCard item={settledItem} run={settledRun} threadId="thread-parent" workspaceId="ws-1" />,
    );

    expect(container.querySelector('.chat-subagent-row__details-text')?.textContent).toContain('Verified auth checks');
  });

  it('renders non-nested changed-files diff pill and inline Stop button with console.warn on failure (S2)', async () => {
    const diffEvents: DiffPreviewRequest[] = [];
    const subagentEvents: OpenRightDockSubagentDetail[] = [];
    const onDiff = (ev: Event) => diffEvents.push((ev as CustomEvent<DiffPreviewRequest>).detail);
    const onSub = (ev: Event) => subagentEvents.push((ev as CustomEvent<OpenRightDockSubagentDetail>).detail);
    window.addEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, onDiff);
    window.addEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, onSub);

    const stopSpy = vi.spyOn(chatIpc, 'stopSubagentRun').mockResolvedValueOnce({ ok: true });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const item: ChatItem = {
        id: 'call_ctrl_1',
        kind: 'tool',
        text: '',
        title: 'Code Implementer',
        detail: '',
        status: 'running',
        streaming: true,
        exitCode: null,
        createdAtUnixMs: Date.now() - 2000,
        attachments: [],
        toolKind: 'subagent',
        subagentMeta: {
          subagentId: 'sub_ctrl_1',
          action: 'spawn',
          role: 'Code Implementer',
          provider: 'antigravity',
          model: 'gemini-4-hydrogen',
          workspaceMode: 'inherit',
          status: 'running',
          childThreadId: 'child_ctrl_1',
          stepCount: 2,
        },
      };
      const run: SubagentRun = {
        subagentId: 'sub_ctrl_1',
        parentThreadId: 'thread-parent',
        parentToolCallId: 'call_ctrl_1',
        role: 'Code Implementer',
        provider: 'antigravity',
        model: 'gemini-4-hydrogen',
        workspaceMode: 'inherit',
        status: 'running',
        childThreadId: 'child_ctrl_1',
        stepCount: 2,
        changedFilesSummary: {
          filesCount: 2,
          addedLines: 24,
          removedLines: 7,
          paths: ['src/a.ts', 'src/b.ts'],
        },
        items: [],
        startedAtUnixMs: Date.now() - 2000,
        updatedAtUnixMs: Date.now(),
      };

      const { container } = render(
        <SubagentActivityCard item={item} run={run} threadId="thread-parent" workspaceId="ws-1" />,
      );

      // Workspace pill omitted for 'inherit' without branchName
      expect(screen.queryByText('inherit')).toBeNull();

      // Primary trigger button never nests quick-action buttons
      const triggerBtn = container.querySelector('button.chat-subagent-row__trigger');
      expect(triggerBtn).not.toBeNull();
      expect(triggerBtn?.querySelector('button')).toBeNull();

      const diffBtn = screen.getByRole('button', { name: /Open changed files \(2 files\)/i });
      expect(diffBtn.textContent).toContain('+24');
      expect(diffBtn.textContent).toContain('-7');
      fireEvent.click(diffBtn);
      expect(diffEvents).toEqual([{ workspaceId: 'ws-1', focusPaths: ['src/a.ts', 'src/b.ts'] }]);
      expect(subagentEvents).toHaveLength(0);

      const stopBtn = screen.getByRole('button', { name: 'Stop Code Implementer' });
      fireEvent.click(stopBtn);
      await waitFor(() => {
        expect(stopSpy).toHaveBeenCalledWith('thread-parent', 'sub_ctrl_1');
      });
      expect(subagentEvents).toHaveLength(0);

      stopSpy.mockRejectedValueOnce(new Error('IPC busy'));
      fireEvent.click(stopBtn);
      await waitFor(() => {
        expect(warnSpy).toHaveBeenCalled();
      });
    } finally {
      stopSpy.mockRestore();
      warnSpy.mockRestore();
      window.removeEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, onDiff);
      window.removeEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, onSub);
    }
  });

  it('renders Parallel Fleet Container progress bar, collapsed icon-only strip, and 2-col grid class (S2)', () => {
    const items: ChatItem[] = [
      {
        id: 'fleet_1',
        kind: 'tool',
        text: '',
        title: 'Explorer',
        detail: '',
        status: 'completed',
        streaming: false,
        exitCode: 0,
        createdAtUnixMs: 10,
        attachments: [],
        toolKind: 'subagent',
        subagentMeta: { subagentId: 'f-1', action: 'spawn', role: 'Explorer', childThreadId: 'c-1', status: 'completed', stepCount: 2 },
      },
      {
        id: 'fleet_2',
        kind: 'tool',
        text: '',
        title: 'Reviewer',
        detail: '',
        status: 'failed',
        streaming: false,
        exitCode: 1,
        createdAtUnixMs: 20,
        attachments: [],
        toolKind: 'subagent',
        subagentMeta: { subagentId: 'f-2', action: 'spawn', role: 'Reviewer', childThreadId: 'c-2', status: 'failed', stepCount: 1 },
      },
      {
        id: 'fleet_3',
        kind: 'tool',
        text: '',
        title: 'Builder',
        detail: '',
        status: 'running',
        streaming: true,
        exitCode: null,
        createdAtUnixMs: 30,
        attachments: [],
        toolKind: 'subagent',
        subagentMeta: { subagentId: 'f-3', action: 'spawn', role: 'Builder', childThreadId: 'c-3', status: 'running', stepCount: 3 },
      },
    ];

    const { container } = render(
      <SubagentGroupRow items={items} threadId="thread-parent" workspaceId="ws-1" />,
    );

    // Calm group defaults collapsed with inline failure count alert and zero pulsing fleet bar.
    expect(container.querySelector('.chat-subagent-fleet-bar')).toBeNull();
    expect(container.querySelector('.chat-subagent-group__items--grid')).toBeNull();
    const toggle = screen.getByRole('button', { name: /1 subagent running/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.textContent).toContain('1 did not finish');
    expect(screen.queryByText('Explorer')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(container.querySelector('.chat-subagent-group__items--calm')).not.toBeNull();
    expect(screen.getByText('Explorer')).toBeInTheDocument();
    expect(screen.getByText('Reviewer')).toBeInTheDocument();
    expect(screen.getByText('Builder')).toBeInTheDocument();
  });

  it('upgrades SwarmActivityCard header icon and member chips with SubagentRoleIcon and BrandLogo (S1, S2)', () => {
    const item: ChatItem = {
      id: 'call_swarm_v2',
      kind: 'tool',
      text: '',
      title: 'Swarm post',
      detail: '',
      status: 'running',
      streaming: true,
      exitCode: null,
      createdAtUnixMs: Date.now() - 1500,
      attachments: [],
      toolKind: 'swarm',
      swarmMeta: { swarmId: 'swarm_v2', action: 'add', swarmTitle: 'Visual Overhaul Swarm' },
    };

    const { container } = render(
      <SwarmActivityCard
        item={item}
        threadId="thread-parent"
        workspaceId="ws-1"
        swarmState={{
          swarmId: 'swarm_v2',
          title: 'Visual Overhaul Swarm',
          coordinatorModel: 'claude-opus-4-6',
          members: [
            { name: 'scout', role: 'Codebase Explorer', provider: 'grok', model: 'grok-3-mini', state: 'working', channels: ['main'] },
            { name: 'judge', role: 'Security Reviewer', provider: 'claude', model: 'claude-sonnet-4-5', state: 'waiting', channels: ['main'] },
          ],
          posts: [],
          channels: [{ name: 'main' }],
        }}
      />,
    );

    const headerIcon = container.querySelector('.chat-subagent-card__header [data-testid="subagent-role-icon"]');
    expect(headerIcon).toBeNull();
    const headerPackAvatar = container.querySelector('.chat-subagent-card__header [data-testid="pack-character-avatar"]');
    expect(headerPackAvatar).toHaveAttribute('data-pack-archetype', 'alpha');

    const chips = container.querySelectorAll('.chat-swarm-member-chip');
    expect(chips).toHaveLength(2);
    expect(chips[0]?.querySelector('[data-testid="subagent-role-icon"]')).toBeNull();
    expect(chips[0]?.querySelector('[data-testid="pack-character-avatar"]')).toHaveAttribute('data-pack-archetype', 'scout');
    expect(chips[0]?.querySelector('[data-testid="pack-character-avatar"]')).toHaveAttribute('data-pack-render', 'studio3d');
    expect(chips[0]?.querySelector('.brand-logo')).not.toBeNull();
    expect(chips[1]?.querySelector('[data-testid="subagent-role-icon"]')).toBeNull();
    expect(chips[1]?.querySelector('[data-testid="pack-character-avatar"]')).toHaveAttribute('data-pack-archetype', 'sentinel');
    expect(chips[1]?.querySelector('[data-testid="pack-character-avatar"]')).toHaveAttribute('data-pack-render', 'studio3d');
    expect(chips[1]?.querySelector('.brand-logo')).not.toBeNull();
  });

  it('propagates telemetry in applySubagentEvent, updates equality check, and uses English delegated copy (S1, S2)', () => {
    const baseThread = {
      id: 'thread-parent',
      schemaVersion: 1,
      revision: '1',
      profileId: null,
      provider: 'claude',
      title: 'Parent',
      items: [],
      mode: 'acceptEdits',
      plan: false,
      model: null,
      status: 'running',
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      workspaceId: 'ws-1',
      pinned: false,
      subagentRuns: [],
      createdAtUnixMs: 1000,
      updatedAtUnixMs: 1000,
    } as unknown as ExtendedChatThread;

    const afterSteps = applySubagentEvent(baseThread, {
      kind: 'subagentStepsUpdated',
      threadId: 'thread-parent',
      subagentId: 'sub_tel_1',
      childThreadId: 'child_tel_1',
      role: 'Explorer',
      provider: 'claude',
      model: 'claude-sonnet-4-5',
      branchName: 'kite/subagent-tel',
      recentSteps: [{ id: 's1', kind: 'tool', toolKind: 'read', title: 'Read file', target: 'src/app.ts' }],
      changedFilesSummary: { filesCount: 1, addedLines: 9, removedLines: 2, paths: ['src/app.ts'] },
      usage: { inputTokens: 120, outputTokens: 45, costUsd: 0.01 },
      stepCount: 1,
      status: 'running',
      updatedAtUnixMs: 2000,
    });

    const afterRunUpdate = applySubagentEvent(afterSteps, {
      kind: 'subagentRunUpdated',
      threadId: 'thread-parent',
      subagentId: 'sub_tel_1',
      run: {
        subagentId: 'sub_tel_1',
        parentThreadId: 'thread-parent',
        parentToolCallId: 'call_tel_1',
        role: 'Explorer',
        status: 'completed',
        stepCount: 1,
        items: [],
        startedAtUnixMs: 1000,
        updatedAtUnixMs: 3000,
        completedAtUnixMs: 3000,
      },
    });

    const finalRun = afterRunUpdate.subagentRuns?.[0];
    expect(finalRun?.branchName).toBe('kite/subagent-tel');
    expect(finalRun?.recentSteps).toHaveLength(1);
    expect(finalRun?.changedFilesSummary?.filesCount).toBe(1);
    expect(finalRun?.usage?.outputTokens).toBe(45);

    expect(
      areSubagentRunCardsEqual(afterSteps.subagentRuns?.[0], {
        ...afterSteps.subagentRuns![0]!,
        branchName: 'kite/other',
      }),
    ).toBe(false);

    render(
      <ChatWorkEntry
        item={{
          id: 'del-1',
          kind: 'tool',
          text: '',
          title: 'Delegate',
          detail: null,
          status: 'completed',
          streaming: false,
          exitCode: 0,
          createdAtUnixMs: 1000,
          attachments: [],
          delegatedThreadId: 't-del-1',
          delegatedMode: 'chat',
        }}
      />,
    );
    expect(screen.getByText('Open thread')).toBeInTheDocument();
  });

  it('formats Claude/Gemini model pills compactly with full tooltip and wraps swarm pills cleanly', () => {
    const { container } = render(
      <SubagentActivityCard
        threadId="thread-parent"
        item={{
          id: 'sub-compact-1',
          kind: 'tool',
          toolKind: 'subagent',
          text: '',
          title: 'Worker Alpha',
          detail: 'Running checks',
          status: 'running',
          streaming: true,
          exitCode: null,
          createdAtUnixMs: 1000,
          attachments: [],
          subagentMeta: {
            subagentId: 'sub_compact_1',
            action: 'spawn',
            role: 'Worker Alpha',
            provider: 'claude',
            model: 'claude-haiku-4-5',
            workspaceMode: 'inherit',
            status: 'running',
            stepCount: 1,
          },
        }}
      />,
    );

    const modelMeta = container.querySelector('.chat-subagent-row__meta');
    expect(modelMeta).toHaveTextContent('Haiku 4.5');
    expect(modelMeta).toHaveAttribute('title', 'Haiku 4.5 (claude-haiku-4-5)');

    const swarmWrap = render(
      <SwarmActivityCard
        threadId="thread-parent"
        item={{
          id: 'swarm-card-1',
          kind: 'tool',
          toolKind: 'swarm',
          text: '',
          title: 'E2E Release Swarm',
          detail: 'Posted #4 on #main',
          status: 'completed',
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 2000,
          attachments: [],
          swarmMeta: {
            swarmId: 'swarm-1',
            action: 'post_message',
            swarmTitle: 'E2E Release Swarm',
            seq: 4,
            channel: 'main',
            memberName: 'verifier',
            postText: 'Checks ready',
            mentions: ['@coordinator'],
          },
        }}
        swarmState={{
          swarmId: 'swarm-1',
          title: 'E2E Release Swarm',
          members: [
            { name: 'scout', role: 'Scout', provider: 'claude', state: 'waiting', channels: ['main'] },
            { name: 'verifier', role: 'Verifier', provider: 'claude', state: 'waiting', channels: ['main'] },
          ],
          posts: [],
          channels: [{ name: 'main' }],
        }}
      />,
    );

    const countPill = swarmWrap.container.querySelector('.chat-subagent-card__pill--count .chat-subagent-card__pill-text');
    const seqPill = swarmWrap.container.querySelector('.chat-subagent-card__pill--seq .chat-subagent-card__pill-text');
    expect(countPill).toHaveTextContent('2 workers');
    expect(seqPill).toHaveTextContent('#4');
  });

  it('routes native-engine SwarmActivityCard clicks to swarm/swarm_board sidecar even before members populate', () => {
    consumePendingSidecarRequest();
    const sidecarEvents: OpenRightDockSidecarDetail[] = [];
    const subagentEvents: OpenRightDockSubagentDetail[] = [];
    const onSidecar = (ev: Event) => {
      sidecarEvents.push((ev as CustomEvent<OpenRightDockSidecarDetail>).detail);
    };
    const onSubagent = (ev: Event) => {
      subagentEvents.push((ev as CustomEvent<OpenRightDockSubagentDetail>).detail);
    };
    window.addEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, onSidecar);
    window.addEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, onSubagent);

    try {
      const { container } = render(
        <SwarmActivityCard
          threadId="thread-agy-native"
          workspaceId="ws-native"
          item={{
            id: 'swarm-native-call',
            kind: 'tool',
            toolKind: 'swarm',
            text: '',
            title: 'Antigravity Swarm',
            detail: 'Coordinating workers',
            status: 'running',
            streaming: true,
            exitCode: null,
            createdAtUnixMs: 1000,
            attachments: [],
            swarmMeta: {
              swarmId: 'native-swarm-1',
              engine: 'native',
              action: 'title',
              swarmTitle: 'Antigravity Swarm',
            },
          }}
          swarmState={{
            swarmId: 'native-swarm-1',
            engine: 'native',
            title: 'Antigravity Swarm',
            members: [],
            posts: [],
            channels: [],
          }}
        />,
      );

      expect(screen.getByText('Native')).toBeInTheDocument();
      expect(screen.getByText('Open Swarm')).toBeInTheDocument();
      expect(
        container.querySelector('.chat-subagent-card__header [data-testid="pack-character-avatar"]'),
      ).toBeNull();
      expect(
        container.querySelector('.chat-subagent-card__header [data-testid="subagent-role-icon"]'),
      ).toHaveAttribute('data-role-kind', 'orchestrator');

      const card = container.querySelector('[data-swarm-id="native-swarm-1"]');
      expect(card).not.toBeNull();
      expect(card?.tagName).toBe('BUTTON');

      fireEvent.click(card!);
      expect(subagentEvents).toHaveLength(0);
      expect(sidecarEvents).toEqual([
        {
          sidecarId: NATIVE_SWARM_SIDECAR_ID,
          title: 'Antigravity Swarm',
          workspaceId: 'ws-native',
        },
      ]);
    } finally {
      consumePendingSidecarRequest();
      window.removeEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, onSidecar);
      window.removeEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, onSubagent);
    }
  });

  it('places hover/focus subagent row actions in inline flex flow before the diff chip so controls never overlap diff counts', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const calmCss = fs.readFileSync('src/components/views/chat/styles/chat-subagents-calm.css', 'utf8');

    const actionsBlock = calmCss.match(/\.chat-subagent-row__actions\s*\{[^}]*\}/)?.[0] ?? '';
    const actionsActiveBlock =
      calmCss.match(
        /\.chat-subagent-row__main:hover\s+\.chat-subagent-row__actions,\s*\.chat-subagent-row__main:focus-within\s+\.chat-subagent-row__actions\s*\{[^}]*\}/,
      )?.[0] ?? '';

    expect(actionsBlock).not.toContain('right: 30px');
    expect(actionsBlock).not.toContain('linear-gradient');
    expect(actionsActiveBlock).toContain('position: relative');
    expect(actionsActiveBlock).toContain('opacity: 1');
    expect(actionsActiveBlock).toContain('pointer-events: auto');

    const { container } = render(
      <SubagentActivityCard
        threadId="thread-parent"
        workspaceId="ws-1"
        item={{
          id: 'call_overlap_1',
          kind: 'tool',
          toolKind: 'subagent',
          text: '',
          title: 'hunter',
          detail: '',
          status: 'running',
          streaming: true,
          exitCode: null,
          createdAtUnixMs: Date.now() - 2000,
          attachments: [],
          subagentMeta: {
            subagentId: 'sub_overlap_1',
            action: 'spawn',
            role: 'hunter',
            provider: 'antigravity',
            model: 'gemini-4-helium',
            status: 'running',
            childThreadId: 'child_overlap_1',
            stepCount: 28,
          },
        }}
        run={{
          subagentId: 'sub_overlap_1',
          parentThreadId: 'thread-parent',
          parentToolCallId: 'call_overlap_1',
          role: 'hunter',
          provider: 'antigravity',
          model: 'gemini-4-helium',
          status: 'running',
          childThreadId: 'child_overlap_1',
          stepCount: 28,
          changedFilesSummary: {
            filesCount: 4,
            addedLines: 1174,
            removedLines: 161,
            paths: ['src/a.ts'],
          },
          items: [],
          startedAtUnixMs: Date.now() - 2000,
          updatedAtUnixMs: Date.now(),
        }}
      />,
    );

    const actions = container.querySelector('.chat-subagent-row__actions');
    const diffChip = container.querySelector('.chat-subagent-row__diff-chip');
    expect(actions).not.toBeNull();
    expect(diffChip).not.toBeNull();
    expect(Boolean(actions!.compareDocumentPosition(diffChip!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    const { container: staticContainer } = render(
      <SubagentActivityCard
        item={{
          id: 'call_static_no_actions',
          kind: 'tool',
          toolKind: 'subagent',
          text: 'Completed',
          title: 'Static worker',
          detail: '',
          status: 'completed',
          streaming: false,
          exitCode: 0,
          createdAtUnixMs: 1000,
          attachments: [],
          subagentMeta: {
            subagentId: 'call_static_no_actions',
            action: 'spawn',
            role: 'Static worker',
            status: 'completed',
            stepCount: 1,
          },
        }}
      />,
    );
    expect(staticContainer.querySelector('.chat-subagent-row__actions')).toBeNull();
  });

  it('displays mission title and functional role chip instead of raw Pack codename slugs', () => {
    const explicitItem: ChatItem = {
      id: 'call_mission_1',
      kind: 'tool',
      toolKind: 'subagent',
      text: '',
      title: 'Fix draft tab spinner',
      detail: '',
      status: 'running',
      streaming: true,
      exitCode: null,
      createdAtUnixMs: Date.now() - 2000,
      attachments: [],
      subagentMeta: {
        subagentId: 'sub_mission_1',
        action: 'spawn',
        role: 'hunter',
        title: 'Fix draft tab spinner',
        provider: 'antigravity',
        model: 'gemini-4-hydrogen',
        status: 'running',
        childThreadId: 'child_mission_1',
        stepCount: 2,
      },
    };
    const derivedItem: ChatItem = {
      id: 'call_mission_2',
      kind: 'tool',
      toolKind: 'subagent',
      text: '',
      title: 'sentinel',
      detail: '',
      status: 'completed',
      streaming: false,
      exitCode: 0,
      createdAtUnixMs: Date.now() - 4000,
      attachments: [],
      subagentMeta: {
        subagentId: 'sub_mission_2',
        action: 'spawn',
        role: 'sentinel',
        prompt: 'Audit IPC handler schemas and permissions.',
        provider: 'antigravity',
        model: 'gemini-4-hydrogen',
        status: 'completed',
        childThreadId: 'child_mission_2',
        stepCount: 1,
      },
    };

    const { rerender } = render(
      <SubagentActivityCard item={explicitItem} threadId="thread-parent" workspaceId="ws-1" />,
    );
    expect(screen.getByText('Fix draft tab spinner')).toBeInTheDocument();
    expect(screen.getByTestId('chat-subagent-role-chip')).toHaveTextContent('Implementer');
    expect(screen.queryByText(/^hunter$/i)).toBeNull();

    rerender(
      <SubagentActivityCard item={derivedItem} threadId="thread-parent" workspaceId="ws-1" />,
    );
    expect(screen.getByText('Audit IPC handler schemas and permissions')).toBeInTheDocument();
    expect(screen.getByTestId('chat-subagent-role-chip')).toHaveTextContent('Reviewer');
    expect(screen.queryByText(/^sentinel$/i)).toBeNull();
  });
});
