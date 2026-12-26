import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppMainStage, MODE_LAYER_CHANGED_EVENT } from './AppMainStage';

const { mockThrowChat } = vi.hoisted(() => ({
  mockThrowChat: { value: false },
}));

vi.mock('../../lib/ipc', () => ({
  isTauriEnvironment: () => true,
  invokeCommand: vi.fn(),
  subscribeEvent: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock('../views/AgentsView', () => ({
  AgentsView: (props: { viewMode?: string; hubTab?: string }) => (
    <div
      data-testid="stage-agents-view"
      data-view-mode={props.viewMode ?? ''}
      data-hub-tab={props.hubTab ?? ''}
    />
  ),
}));
vi.mock('../code/CodeWorkspace', () => ({
  CodeWorkspace: () => <div data-testid="stage-code-view" />,
}));
vi.mock('../views/ChatView', () => ({
  ChatView: () => {
    if (mockThrowChat.value) {
      throw new Error('Synthetic ChatView render crash');
    }
    return <div data-testid="stage-chat-view" />;
  },
}));
vi.mock('../views/RoutinesView', () => ({
  RoutinesView: ({ onBack }: { onBack?: () => void }) => (
    <div data-testid="stage-routines-view" data-has-on-back={String(Boolean(onBack))}>
      {onBack ? (
        <button type="button" onClick={onBack}>
          Mock Back
        </button>
      ) : null}
    </div>
  ),
}));
vi.mock('../views/stages/CommandCenterStage', () => ({
  CommandCenterStage: ({ onCloseStage }: { onCloseStage: () => void }) => (
    <div data-testid="stage-command-center">
      <button type="button" onClick={onCloseStage}>
        Close Stage
      </button>
    </div>
  ),
}));
vi.mock('../views/stages/PlansBoardStage', () => ({
  PlansBoardStage: ({ onCloseStage }: { onCloseStage: () => void }) => (
    <div data-testid="stage-plans-board">
      <button type="button" onClick={onCloseStage}>
        Close Board
      </button>
    </div>
  ),
}));
vi.mock('../views/stages/AgentBoardStage', () => ({
  AgentBoardStage: ({ onCloseStage }: { onCloseStage: () => void }) => (
    <div data-testid="stage-agent-board">
      <button type="button" onClick={onCloseStage}>
        Close Agent Board
      </button>
    </div>
  ),
}));
vi.mock('../views/stages/ReviewStudioStage', () => ({
  ReviewStudioStage: ({
    workspaceName,
    onCloseStage,
  }: {
    workspaceName?: string | null;
    onCloseStage: () => void;
  }) => (
    <div data-testid="stage-review-studio" data-workspace-name={workspaceName ?? ''}>
      <button type="button" onClick={onCloseStage}>
        Close Review Studio
      </button>
    </div>
  ),
}));
vi.mock('../views/marketplace/MarketplaceView', () => ({
  MarketplaceView: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="stage-marketplace-view">
      <button type="button" onClick={onClose}>
        Close Marketplace
      </button>
    </div>
  ),
}));

describe('AppMainStage lazy mode mounting', () => {
  afterEach(() => {
    cleanup();
  });

  it('mounts only the initial active mode on startup and preserves visited modes across switches', async () => {
    const baseProps = {
      setWorkMode: vi.fn(),
      loading: false,
      error: null,
      workspaces: [{ id: 'ws-1', displayName: 'kite', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }],
      agents: [{ id: 'a-1', name: 'Agent', engine: 'claude', purpose: '', avatar: null, createdAtUnixMs: 1, pinned: false, order: 0 }],
      setAgents: vi.fn(),
      selectedWorkspaceId: 'ws-1',
      setSelectedWorkspaceId: vi.fn(),
      selectedAgentId: 'a-1',
      setSelectedAgentId: vi.fn(),
      selectedThreadId: null,
      agentEditorOpen: false,
      setAgentEditorOpen: vi.fn(),
      agentViewMode: 'chats' as const,
      setAgentViewMode: vi.fn(),
      routinesOpen: false,
      setRoutinesOpen: vi.fn(),
      setSettingsOpen: vi.fn(),
      hasOpenedChat: true,
      loadBootstrap: vi.fn(),
      loadThreads: vi.fn(),
      handleAddWorkspace: vi.fn(),
      handleCodeSessions: vi.fn(),
      requestedCodeTabId: null,
      setRequestedCodeTabId: vi.fn(),
      newSessionRequest: 0,
    };

    const { rerender } = render(<AppMainStage {...baseProps} workMode="chat" />);

    expect(await screen.findByTestId('stage-chat-view')).toBeInTheDocument();
    expect(screen.queryByTestId('stage-code-view')).toBeNull();
    expect(screen.queryByTestId('stage-agents-view')).toBeNull();

    rerender(<AppMainStage {...baseProps} workMode="code" />);
    expect(await screen.findByTestId('stage-code-view')).toBeInTheDocument();
    expect(screen.getByTestId('stage-chat-view')).toBeInTheDocument();

    const chatLayer = screen.getByTestId('stage-chat-view').closest('.mode-layer');
    const codeLayer = screen.getByTestId('stage-code-view').closest('.mode-layer');
    expect(chatLayer).toHaveAttribute('aria-hidden', 'true');
    expect(chatLayer).not.toHaveClass('mode-layer--visible');
    expect(codeLayer).toHaveAttribute('aria-hidden', 'false');
    expect(codeLayer).toHaveClass('mode-layer--visible');

    const resizeSpy = vi.fn();
    const modeLayerSpy = vi.fn();
    window.addEventListener('resize', resizeSpy);
    window.addEventListener(MODE_LAYER_CHANGED_EVENT, modeLayerSpy);
    try {
      rerender(<AppMainStage {...baseProps} workMode="chat" />);
      await vi.waitFor(() => {
        expect(modeLayerSpy).toHaveBeenCalled();
      });
      expect(resizeSpy).not.toHaveBeenCalled();
      expect(chatLayer).toHaveClass('mode-layer--visible');
      expect(chatLayer).toHaveAttribute('aria-hidden', 'false');
      expect(codeLayer).not.toHaveClass('mode-layer--visible');
      expect(codeLayer).toHaveAttribute('aria-hidden', 'true');
    } finally {
      window.removeEventListener('resize', resizeSpy);
      window.removeEventListener(MODE_LAYER_CHANGED_EVENT, modeLayerSpy);
    }
  });

  it('switches between code and chat without setting data-transition-dir on main while toggling layer visibility directly', async () => {
    const baseProps = {
      setWorkMode: vi.fn(),
      loading: false,
      error: null,
      workspaces: [{ id: 'ws-1', displayName: 'kite', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }],
      agents: [{ id: 'a-1', name: 'Agent', engine: 'claude', purpose: '', avatar: null, createdAtUnixMs: 1, pinned: false, order: 0 }],
      setAgents: vi.fn(),
      selectedWorkspaceId: 'ws-1',
      setSelectedWorkspaceId: vi.fn(),
      selectedAgentId: 'a-1',
      setSelectedAgentId: vi.fn(),
      selectedThreadId: null,
      agentEditorOpen: false,
      setAgentEditorOpen: vi.fn(),
      agentViewMode: 'chats' as const,
      setAgentViewMode: vi.fn(),
      routinesOpen: false,
      setRoutinesOpen: vi.fn(),
      setSettingsOpen: vi.fn(),
      hasOpenedChat: true,
      loadBootstrap: vi.fn(),
      loadThreads: vi.fn(),
      handleAddWorkspace: vi.fn(),
      handleCodeSessions: vi.fn(),
      requestedCodeTabId: null,
      setRequestedCodeTabId: vi.fn(),
      newSessionRequest: 0,
    };

    const { rerender } = render(<AppMainStage {...baseProps} workMode="code" />);
    const main = screen.getByRole('main');
    const codeLayer = (await screen.findByTestId('stage-code-view')).closest('.mode-layer');
    expect(main).not.toHaveAttribute('data-transition-dir');
    expect(codeLayer).toHaveClass('mode-layer--visible');

    rerender(<AppMainStage {...baseProps} workMode="chat" />);
    const chatLayer = (await screen.findByTestId('stage-chat-view')).closest('.mode-layer');
    expect(main).not.toHaveAttribute('data-transition-dir');
    expect(chatLayer).toHaveClass('mode-layer--visible');
    expect(codeLayer).not.toHaveClass('mode-layer--visible');

    rerender(<AppMainStage {...baseProps} workMode="code" />);
    expect(main).not.toHaveAttribute('data-transition-dir');
    expect(codeLayer).toHaveClass('mode-layer--visible');
    expect(chatLayer).not.toHaveClass('mode-layer--visible');
  });

  it('isolates view render errors inside an ErrorBoundary instead of blanking the shell', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockThrowChat.value = true;
    try {
      const baseProps = {
        setWorkMode: vi.fn(),
        loading: false,
        error: null,
        workspaces: [{ id: 'ws-1', displayName: 'kite', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }],
        agents: [{ id: 'a-1', name: 'Agent', engine: 'claude', purpose: '', avatar: null, createdAtUnixMs: 1, pinned: false, order: 0 }],
        setAgents: vi.fn(),
        selectedWorkspaceId: 'ws-1',
        setSelectedWorkspaceId: vi.fn(),
        selectedAgentId: 'a-1',
        setSelectedAgentId: vi.fn(),
        selectedThreadId: null,
        agentEditorOpen: false,
        setAgentEditorOpen: vi.fn(),
        agentViewMode: 'chats' as const,
        setAgentViewMode: vi.fn(),
        routinesOpen: false,
        setRoutinesOpen: vi.fn(),
        setSettingsOpen: vi.fn(),
        hasOpenedChat: true,
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        handleAddWorkspace: vi.fn(),
        handleCodeSessions: vi.fn(),
        requestedCodeTabId: null,
        setRequestedCodeTabId: vi.fn(),
        newSessionRequest: 0,
      };

      render(<AppMainStage {...baseProps} workMode="chat" />);
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('ChatView failed to display')).toBeInTheDocument();
      expect(screen.getByText('Synthetic ChatView render crash')).toBeInTheDocument();
    } finally {
      mockThrowChat.value = false;
      errSpy.mockRestore();
    }
  });

  it('passes an onBack handler to RoutinesView that closes routinesOpen', async () => {
    const setRoutinesOpen = vi.fn();
    render(
      <AppMainStage
        workMode="agent"
        setWorkMode={vi.fn()}
        loading={false}
        error={null}
        workspaces={[{ id: 'ws-1', displayName: 'kite', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }]}
        agents={[{ id: 'a-1', name: 'Agent', engine: 'claude', purpose: '', avatar: null, createdAtUnixMs: 1, pinned: false, order: 0 }]}
        setAgents={vi.fn()}
        selectedWorkspaceId="ws-1"
        setSelectedWorkspaceId={vi.fn()}
        selectedAgentId="a-1"
        setSelectedAgentId={vi.fn()}
        selectedThreadId={null}
        agentEditorOpen={false}
        setAgentEditorOpen={vi.fn()}
        agentViewMode="chats"
        setAgentViewMode={vi.fn()}
        routinesOpen={true}
        setRoutinesOpen={setRoutinesOpen}
        setSettingsOpen={vi.fn()}
        hasOpenedChat={false}
        loadBootstrap={vi.fn()}
        loadThreads={vi.fn()}
        handleAddWorkspace={vi.fn()}
        handleCodeSessions={vi.fn()}
        requestedCodeTabId={null}
        setRequestedCodeTabId={vi.fn()}
        newSessionRequest={0}
      />
    );

    const view = await screen.findByTestId('stage-routines-view');
    expect(view).toHaveAttribute('data-has-on-back', 'true');
    fireEvent.click(screen.getByText('Mock Back'));
    expect(setRoutinesOpen).toHaveBeenCalledWith(false);
  });

  it('switches cleanly between ChatView and AgentsView inside unified chat workMode via threadSurface', async () => {
    const baseProps = {
      workMode: 'chat' as const,
      setWorkMode: vi.fn(),
      loading: false,
      error: null,
      workspaces: [{ id: 'ws-1', displayName: 'kite', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }],
      agents: [{ id: 'a-1', name: 'Agent', engine: 'claude', purpose: '', avatar: null, createdAtUnixMs: 1, pinned: false, order: 0 }],
      setAgents: vi.fn(),
      selectedWorkspaceId: 'ws-1',
      setSelectedWorkspaceId: vi.fn(),
      selectedAgentId: 'a-1',
      setSelectedAgentId: vi.fn(),
      selectedThreadId: null,
      agentEditorOpen: false,
      setAgentEditorOpen: vi.fn(),
      agentViewMode: 'chats' as const,
      setAgentViewMode: vi.fn(),
      routinesOpen: false,
      setRoutinesOpen: vi.fn(),
      setSettingsOpen: vi.fn(),
      hasOpenedChat: true,
      loadBootstrap: vi.fn(),
      loadThreads: vi.fn(),
      handleAddWorkspace: vi.fn(),
      handleCodeSessions: vi.fn(),
      requestedCodeTabId: null,
      setRequestedCodeTabId: vi.fn(),
      newSessionRequest: 0,
    };

    const { rerender } = render(<AppMainStage {...baseProps} threadSurface="thread" />);
    const chatLayer = (await screen.findByTestId('stage-chat-view')).closest('.mode-layer');
    expect(chatLayer).toHaveClass('mode-layer--visible');
    expect(screen.queryByTestId('stage-agents-view')).toBeNull();

    rerender(<AppMainStage {...baseProps} threadSurface="agent" agentViewMode="hub" agentHubTab="templates" />);
    const agentView = await screen.findByTestId('stage-agents-view');
    expect(agentView).toHaveAttribute('data-view-mode', 'hub');
    expect(agentView).toHaveAttribute('data-hub-tab', 'templates');
    const agentLayer = agentView.closest('.mode-layer');
    expect(agentLayer).toHaveClass('mode-layer--visible');
    expect(agentLayer).toHaveAttribute('aria-hidden', 'false');
    expect(chatLayer).not.toHaveClass('mode-layer--visible');
    expect(chatLayer).toHaveAttribute('aria-hidden', 'true');

    rerender(<AppMainStage {...baseProps} threadSurface="thread" />);
    expect(chatLayer).toHaveClass('mode-layer--visible');
    expect(agentLayer).not.toHaveClass('mode-layer--visible');
  });

  it('keeps unvisited mode layers unmounted even when idle chunk prefetch runs', async () => {
    const baseProps = {
      setWorkMode: vi.fn(),
      loading: false,
      error: null,
      workspaces: [],
      agents: [],
      setAgents: vi.fn(),
      selectedWorkspaceId: null,
      setSelectedWorkspaceId: vi.fn(),
      selectedAgentId: null,
      setSelectedAgentId: vi.fn(),
      selectedAgentThreadId: null,
      setSelectedAgentThreadId: vi.fn(),
      selectedThreadId: null,
      setSelectedThreadId: vi.fn(),
      agentEditorOpen: false,
      setAgentEditorOpen: vi.fn(),
      agentViewMode: 'chats' as const,
      setAgentViewMode: vi.fn(),
      routinesOpen: false,
      setRoutinesOpen: vi.fn(),
      setSettingsOpen: vi.fn(),
      loadBootstrap: vi.fn(),
      loadThreads: vi.fn(),
      handleAddWorkspace: vi.fn(),
      handleCodeSessions: vi.fn(),
      requestedCodeTabId: null,
      setRequestedCodeTabId: vi.fn(),
      newSessionRequest: 0,
    };

    vi.useFakeTimers();
    let rerender!: ReturnType<typeof render>['rerender'];
    try {
      ({ rerender } = render(
        <AppMainStage {...baseProps} workMode="code" hasOpenedChat={false} />
      ));
      await vi.advanceTimersByTimeAsync(250);
      expect(screen.queryByTestId('stage-agents-view')).not.toBeInTheDocument();
      expect(screen.queryByTestId('stage-chat-view')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }

    rerender(<AppMainStage {...baseProps} workMode="chat" hasOpenedChat={true} />);
    expect(await screen.findByTestId('stage-chat-view')).toBeInTheDocument();
  });

  it('mounts lazy custom workspace stages on demand and hides standard layers without unmounting them', async () => {
    const onCloseWorkspaceStage = vi.fn();
    const baseProps = {
      workMode: 'chat' as const,
      setWorkMode: vi.fn(),
      loading: false,
      error: null,
      workspaces: [{ id: 'ws-1', displayName: 'kite', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }],
      agents: [],
      setAgents: vi.fn(),
      selectedWorkspaceId: 'ws-1',
      setSelectedWorkspaceId: vi.fn(),
      selectedAgentId: null,
      setSelectedAgentId: vi.fn(),
      selectedThreadId: null,
      agentEditorOpen: false,
      setAgentEditorOpen: vi.fn(),
      agentViewMode: 'chats' as const,
      setAgentViewMode: vi.fn(),
      routinesOpen: false,
      setRoutinesOpen: vi.fn(),
      setSettingsOpen: vi.fn(),
      hasOpenedChat: true,
      loadBootstrap: vi.fn(),
      loadThreads: vi.fn(),
      handleAddWorkspace: vi.fn(),
      handleCodeSessions: vi.fn(),
      requestedCodeTabId: null,
      setRequestedCodeTabId: vi.fn(),
      newSessionRequest: 0,
      onCloseWorkspaceStage,
    };

    const { rerender } = render(
      <AppMainStage {...baseProps} activeWorkspaceStage="command-center" />
    );
    expect(await screen.findByTestId('stage-command-center')).toBeInTheDocument();
    expect(screen.getByTestId('stage-chat-view').closest('.mode-layer')).toHaveAttribute(
      'aria-hidden',
      'true'
    );

    fireEvent.click(screen.getByText('Close Stage'));
    expect(onCloseWorkspaceStage).toHaveBeenCalledTimes(1);

    rerender(<AppMainStage {...baseProps} activeWorkspaceStage="plans-board" />);
    expect(await screen.findByTestId('stage-plans-board')).toBeInTheDocument();

    rerender(<AppMainStage {...baseProps} activeWorkspaceStage="agent-board" />);
    expect(await screen.findByTestId('stage-agent-board')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Close Agent Board'));
    expect(onCloseWorkspaceStage).toHaveBeenCalledTimes(2);

    rerender(<AppMainStage {...baseProps} activeWorkspaceStage="review-studio" />);
    const reviewStage = await screen.findByTestId('stage-review-studio');
    expect(reviewStage).toHaveAttribute('data-workspace-name', 'kite');
  });

  it('mounts MarketplaceView full-stage when marketplaceOpen is true and closes cleanly via onClose', async () => {
    const setMarketplaceOpen = vi.fn();
    render(
      <AppMainStage
        workMode="chat"
        setWorkMode={vi.fn()}
        loading={false}
        error={null}
        workspaces={[{ id: 'ws-1', displayName: 'kite', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }]}
        agents={[]}
        setAgents={vi.fn()}
        selectedWorkspaceId="ws-1"
        setSelectedWorkspaceId={vi.fn()}
        selectedAgentId={null}
        setSelectedAgentId={vi.fn()}
        selectedThreadId={null}
        agentEditorOpen={false}
        setAgentEditorOpen={vi.fn()}
        agentViewMode="chats"
        setAgentViewMode={vi.fn()}
        routinesOpen={false}
        setRoutinesOpen={vi.fn()}
        marketplaceOpen={true}
        setMarketplaceOpen={setMarketplaceOpen}
        setSettingsOpen={vi.fn()}
        hasOpenedChat={true}
        loadBootstrap={vi.fn()}
        loadThreads={vi.fn()}
        handleAddWorkspace={vi.fn()}
        handleCodeSessions={vi.fn()}
        requestedCodeTabId={null}
        setRequestedCodeTabId={vi.fn()}
        newSessionRequest={0}
      />
    );

    const view = await screen.findByTestId('stage-marketplace-view');
    expect(view).toBeInTheDocument();
    expect(screen.getByTestId('stage-chat-view').closest('.mode-layer')).toHaveAttribute(
      'aria-hidden',
      'true'
    );

    fireEvent.click(screen.getByText('Close Marketplace'));
    expect(setMarketplaceOpen).toHaveBeenCalledWith(false);
  });

  it('applies focused reading measure and split-pair stage arrangement with <=960px responsive fold', async () => {
    const originalInnerWidth = window.innerWidth;
    const setViewportWidth = (width: number) => {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: width,
      });
    };

    const {
      TEMPLATE_CHANGED_EVENT,
      applyTemplateToDocument,
      resetTemplateRuntimeForTests,
    } = await import('../../lib/templates/templateRuntime');
    const { act } = await import('@testing-library/react');
    const { DEFAULT_KITE_TEMPLATE } = await import('../../lib/templates/templateSchema');

    const baseProps = {
      workMode: 'chat' as const,
      setWorkMode: vi.fn(),
      loading: false,
      error: null,
      workspaces: [{ id: 'ws-1', displayName: 'kite', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }],
      agents: [],
      setAgents: vi.fn(),
      selectedWorkspaceId: 'ws-1',
      setSelectedWorkspaceId: vi.fn(),
      selectedAgentId: null,
      setSelectedAgentId: vi.fn(),
      selectedThreadId: 't-1',
      agentEditorOpen: false,
      setAgentEditorOpen: vi.fn(),
      agentViewMode: 'chats' as const,
      setAgentViewMode: vi.fn(),
      routinesOpen: false,
      setRoutinesOpen: vi.fn(),
      setSettingsOpen: vi.fn(),
      hasOpenedChat: true,
      loadBootstrap: vi.fn(),
      loadThreads: vi.fn(),
      handleAddWorkspace: vi.fn(),
      handleCodeSessions: vi.fn(),
      requestedCodeTabId: null,
      setRequestedCodeTabId: vi.fn(),
      newSessionRequest: 0,
    };

    try {
      setViewportWidth(1366);
      applyTemplateToDocument({
        ...DEFAULT_KITE_TEMPLATE,
        schemaVersion: 2,
        id: 'focus-studio',
        name: 'Focus Studio',
        layout: {
          ...DEFAULT_KITE_TEMPLATE.layout,
          readingMeasure: 'focused',
          stageArrangement: 'single',
        },
      });

      const { rerender } = render(<AppMainStage {...baseProps} />);
      const main = screen.getByRole('main');
      expect(main).toHaveAttribute('data-reading-measure', 'focused');
      expect(main).toHaveClass('main-pane--focused-measure');
      expect(main).not.toHaveAttribute('data-stage-arrangement');

      act(() => {
        applyTemplateToDocument({
          ...DEFAULT_KITE_TEMPLATE,
          schemaVersion: 2,
          id: 'swarm-deck',
          name: 'Swarm Deck',
          layout: {
            ...DEFAULT_KITE_TEMPLATE.layout,
            readingMeasure: 'fluid',
            stageArrangement: 'split-pair',
          },
        });
        window.dispatchEvent(new CustomEvent(TEMPLATE_CHANGED_EVENT));
      });
      rerender(<AppMainStage {...baseProps} />);
      expect(main).not.toHaveAttribute('data-reading-measure');
      expect(main).toHaveAttribute('data-stage-arrangement', 'split-pair');
      expect(main).not.toHaveAttribute('data-stage-split-folded');

      setViewportWidth(960);
      fireEvent(window, new Event('resize'));
      expect(main).toHaveAttribute('data-stage-split-folded', 'true');
    } finally {
      resetTemplateRuntimeForTests();
      setViewportWidth(originalInnerWidth);
    }
  });

  it('dispatches MODE_LAYER_CHANGED_EVENT instead of global window resize on mode switch', async () => {
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });
    const resizeListener = vi.fn();
    const modeLayerListener = vi.fn();
    window.addEventListener('resize', resizeListener);
    window.addEventListener(MODE_LAYER_CHANGED_EVENT, modeLayerListener);

    const baseProps = {
      workMode: 'chat' as const,
      setWorkMode: vi.fn(),
      loading: false,
      error: null,
      workspaces: [],
      agents: [],
      setAgents: vi.fn(),
      selectedWorkspaceId: null,
      setSelectedWorkspaceId: vi.fn(),
      selectedAgentId: null,
      setSelectedAgentId: vi.fn(),
      selectedThreadId: null,
      agentEditorOpen: false,
      setAgentEditorOpen: vi.fn(),
      agentViewMode: 'chats' as const,
      setAgentViewMode: vi.fn(),
      routinesOpen: false,
      setRoutinesOpen: vi.fn(),
      setSettingsOpen: vi.fn(),
      hasOpenedChat: true,
      loadBootstrap: vi.fn(),
      loadThreads: vi.fn(),
      handleAddWorkspace: vi.fn(),
      handleCodeSessions: vi.fn(),
      requestedCodeTabId: null,
      setRequestedCodeTabId: vi.fn(),
      newSessionRequest: 0,
    };

    try {
      const { rerender } = render(<AppMainStage {...baseProps} />);
      resizeListener.mockClear();
      modeLayerListener.mockClear();

      rerender(<AppMainStage {...baseProps} workMode="code" />);

      expect(resizeListener).not.toHaveBeenCalled();
      expect(modeLayerListener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('resize', resizeListener);
      window.removeEventListener(MODE_LAYER_CHANGED_EVENT, modeLayerListener);
      rafSpy.mockRestore();
    }
  });
});
