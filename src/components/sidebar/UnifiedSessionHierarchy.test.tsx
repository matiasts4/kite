// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  UnifiedSessionHierarchy,
  type UnifiedAgentItem,
  type UnifiedHostNode,
} from './UnifiedSessionHierarchy';

const sampleHosts: UnifiedHostNode[] = [
  {
    id: 'local',
    name: 'Local',
    kind: 'local',
    online: true,
    projects: [
      {
        id: 'kite',
        name: 'kite',
        worktrees: [
          {
            id: 'wt-main',
            name: 'main',
            branch: 'main',
            isDefault: true,
            sessions: [
              {
                id: 's-chat-1',
                kind: 'chat',
                title: 'Refine sidebar hierarchy',
                status: 'running',
                model: 'gpt-5',
                relativeAge: '2m',
              },
              {
                id: 's-term-1',
                kind: 'terminal',
                title: 'cargo check',
                status: 'done',
                branch: 'main',
                relativeAge: '5m',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'vps-1',
    name: 'build-node',
    kind: 'remote',
    online: false,
    projects: [],
  },
];

const sampleAgents: UnifiedAgentItem[] = [
  { id: 'argos', name: 'Argos', role: 'Primary assistant', status: 'running' },
  { id: 'qa-bot', name: 'QA Runner', role: 'Verification', status: 'idle' },
];

describe('UnifiedSessionHierarchy', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders top quick actions and fires callbacks', () => {
    const onOpenSearch = vi.fn();
    const onOpenTasks = vi.fn();
    const onOpenRoutines = vi.fn();

    render(
      <UnifiedSessionHierarchy
        hosts={sampleHosts}
        agents={sampleAgents}
        tasksCount={4}
        routinesActive
        onOpenSearch={onOpenSearch}
        onOpenTasks={onOpenTasks}
        onOpenRoutines={onOpenRoutines}
      />
    );

    fireEvent.click(screen.getByTestId('ush-search-btn'));
    fireEvent.click(screen.getByTestId('ush-tasks-btn'));
    fireEvent.click(screen.getByTestId('ush-routines-btn'));

    expect(screen.getByTestId('ush-tasks-badge')).toHaveTextContent('4');
    expect(screen.getByTestId('ush-routines-btn')).toHaveAttribute('aria-pressed', 'true');
    expect(onOpenSearch).toHaveBeenCalledTimes(1);
    expect(onOpenTasks).toHaveBeenCalledTimes(1);
    expect(onOpenRoutines).toHaveBeenCalledTimes(1);
  });

  it('shows empty specialist CTA with zero fake defaults when no agents exist', () => {
    const onCreateAgent = vi.fn();
    render(
      <UnifiedSessionHierarchy
        hosts={sampleHosts}
        agents={[]}
        onCreateAgent={onCreateAgent}
      />
    );

    expect(screen.getByTestId('ush-agents-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('ush-agent-argos')).toBeNull();
    fireEvent.click(screen.getByTestId('ush-agents-create-btn'));
    expect(onCreateAgent).toHaveBeenCalledTimes(1);
  });

  it('expands and collapses host, project, and worktree nodes', () => {
    render(<UnifiedSessionHierarchy hosts={sampleHosts} agents={sampleAgents} />);

    expect(screen.getByTestId('ush-session-s-chat-1')).toBeInTheDocument();
    expect(screen.getByTestId('ush-session-s-term-1')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('ush-worktree-wt-main'));
    expect(screen.queryByTestId('ush-session-s-chat-1')).toBeNull();

    fireEvent.click(screen.getByTestId('ush-worktree-wt-main'));
    expect(screen.getByTestId('ush-session-s-chat-1')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('ush-project-kite'));
    expect(screen.queryByTestId('ush-worktree-wt-main')).toBeNull();

    fireEvent.click(screen.getByTestId('ush-project-kite'));
    fireEvent.click(screen.getByTestId('ush-host-local'));
    expect(screen.queryByTestId('ush-project-kite')).toBeNull();
  });

  it('selects mixed chat and terminal sessions and fires quick add triggers without collapsing', () => {
    const onSelectSession = vi.fn();
    const onCreateSession = vi.fn();
    const onSelectAgent = vi.fn();

    render(
      <UnifiedSessionHierarchy
        hosts={sampleHosts}
        agents={sampleAgents}
        activeSessionId="s-chat-1"
        activeAgentId="argos"
        onSelectAgent={onSelectAgent}
        onSelectSession={onSelectSession}
        onCreateSession={onCreateSession}
      />
    );

    fireEvent.click(screen.getByTestId('ush-agent-qa-bot'));
    expect(onSelectAgent).toHaveBeenCalledWith(sampleAgents[1]);

    const chatRow = screen.getByTestId('ush-session-s-chat-1');
    const termRow = screen.getByTestId('ush-session-s-term-1');
    expect(chatRow).toHaveAttribute('aria-selected', 'true');
    expect(chatRow).toHaveAttribute('data-session-kind', 'chat');
    expect(termRow).toHaveAttribute('data-session-kind', 'terminal');

    fireEvent.click(termRow);
    expect(onSelectSession).toHaveBeenCalledWith(
      sampleHosts[0].projects[0].worktrees[0].sessions[1],
      sampleHosts[0].projects[0].worktrees[0],
      sampleHosts[0].projects[0],
      sampleHosts[0]
    );

    fireEvent.click(screen.getByTestId('ush-worktree-add-chat-wt-main'));
    fireEvent.click(screen.getByTestId('ush-worktree-add-terminal-wt-main'));
    expect(onCreateSession).toHaveBeenNthCalledWith(
      1,
      'chat',
      sampleHosts[0].projects[0].worktrees[0],
      sampleHosts[0].projects[0],
      sampleHosts[0]
    );
    expect(onCreateSession).toHaveBeenNthCalledWith(
      2,
      'terminal',
      sampleHosts[0].projects[0].worktrees[0],
      sampleHosts[0].projects[0],
      sampleHosts[0]
    );
    // Worktree stayed expanded after quick actions
    expect(screen.getByTestId('ush-session-s-chat-1')).toBeInTheDocument();
  });

  it('resizes the agents split seam via pointer drag and keyboard and persists to localStorage', () => {
    render(
      <UnifiedSessionHierarchy
        hosts={sampleHosts}
        agents={sampleAgents}
        defaultAgentsHeight={140}
        minAgentsHeight={80}
        maxAgentsHeight={300}
        storageKey="test.agents.split"
      />
    );

    const resizer = screen.getByTestId('ush-agents-resizer');
    expect(resizer).toHaveAttribute('aria-valuenow', '140');

    fireEvent.pointerDown(resizer, { clientY: 200 });
    fireEvent.pointerMove(window, { clientY: 250 });
    fireEvent.pointerUp(window, { clientY: 250 });

    expect(resizer).toHaveAttribute('aria-valuenow', '190');
    expect(window.localStorage.getItem('test.agents.split')).toBe('190');

    fireEvent.keyDown(resizer, { key: 'ArrowUp' });
    expect(resizer).toHaveAttribute('aria-valuenow', '174');
    expect(window.localStorage.getItem('test.agents.split')).toBe('174');

    fireEvent.keyDown(resizer, { key: 'End' });
    expect(resizer).toHaveAttribute('aria-valuenow', '300');
  });

  it('supports keyboard navigation across treeitems with arrow keys', () => {
    render(<UnifiedSessionHierarchy hosts={sampleHosts} agents={sampleAgents} />);

    const hostBtn = screen.getByTestId('ush-host-local');
    const projectBtn = screen.getByTestId('ush-project-kite');
    hostBtn.focus();

    fireEvent.keyDown(hostBtn, { key: 'ArrowDown' });
    expect(projectBtn).toHaveFocus();

    fireEvent.keyDown(projectBtn, { key: 'ArrowLeft' });
    expect(projectBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('ush-worktree-wt-main')).toBeNull();

    fireEvent.keyDown(projectBtn, { key: 'ArrowRight' });
    expect(projectBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('ush-worktree-wt-main')).toBeInTheDocument();
  });

  it('displays worktree branch on worktree header and omits repeating it on child sessions unless distinct', () => {
    const hosts: UnifiedHostNode[] = [
      {
        id: 'local',
        name: 'Local',
        kind: 'local',
        online: true,
        projects: [
          {
            id: 'kite',
            name: 'kite',
            worktrees: [
              {
                id: 'wt-feat',
                name: 'feature-wt',
                branch: 'feat/sidebar-calm',
                sessions: [
                  {
                    id: 's-same',
                    kind: 'chat',
                    title: 'Same branch session',
                    status: 'idle',
                    branch: 'feat/sidebar-calm',
                    model: 'gpt-5',
                  },
                  {
                    id: 's-diff',
                    kind: 'chat',
                    title: 'Different branch session',
                    status: 'idle',
                    branch: 'hotfix/urgent',
                    model: 'gpt-5',
                  },
                ],
              },
            ],
          },
        ],
      },
    ];

    render(<UnifiedSessionHierarchy hosts={hosts} agents={sampleAgents} />);

    const wtBranch = screen.getByTestId('ush-worktree-branch-wt-feat');
    expect(wtBranch).toHaveTextContent('feat/sidebar-calm');
    expect(wtBranch).toHaveAttribute('title', 'feat/sidebar-calm');

    expect(screen.queryByTestId('ush-session-branch-s-same')).toBeNull();
    expect(screen.getByTestId('ush-session-s-same')).not.toHaveTextContent('feat/sidebar-calm');

    const distinctBadge = screen.getByTestId('ush-session-branch-s-diff');
    expect(distinctBadge).toHaveTextContent('hotfix/urgent');
    expect(distinctBadge).toHaveAttribute('title', 'hotfix/urgent');
  });
});
