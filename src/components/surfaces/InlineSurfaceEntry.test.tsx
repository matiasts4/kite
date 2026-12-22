import { useRef } from 'react';
import type { DockScopeKey } from '../dock/dockScopeStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ChatItem } from '../../types';
import type { ShowUpdatedEventPayload, ShowViewSpec } from '../../lib/show/types';
import {
  resetSurfaceStoreCache,
  resolveTranscriptSurfaceHomes,
} from '../../lib/surfaces/surfaceStore';
import {
  extractShowCanvasPayload,
  groupTranscriptRows,
  isShowCanvasToolItem,
  isStrictShowCanvasInvocation,
} from '../views/chat/chatItemHelpers';
import { InlineSurfaceEntry } from './InlineSurfaceEntry';
import { ExpandedSurfaceOverlay, PinnedSurfacePanel } from './PinnedSurfacePanel';

const { showUpdatedListeners, mockDispatchPanelCommand } = vi.hoisted(() => ({
  showUpdatedListeners: new Set<(payload: ShowUpdatedEventPayload) => void>(),
  mockDispatchPanelCommand: vi.fn(),
}));

vi.mock('../../lib/ipc/showCanvas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/ipc/showCanvas')>();
  return {
    ...actual,
    subscribeShowUpdated: vi.fn((cb: (payload: ShowUpdatedEventPayload) => void) => {
      showUpdatedListeners.add(cb);
      return () => {
        showUpdatedListeners.delete(cb);
      };
    }),
  };
});

vi.mock('../../lib/panels/panelCommands', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/panels/panelCommands')>();
  return {
    ...actual,
    dispatchPanelCommand: mockDispatchPanelCommand,
  };
});

import { useDockCommands } from '../dock/useDockCommands';

function mockToolItem(partial: Partial<ChatItem> & { id: string }): ChatItem {
  return {
    kind: 'tool',
    toolName: 'kite_show',
    title: 'kite_show',
    detail: null,
    text: '',
    status: 'completed',
    streaming: false,
    exitCode: null,
    createdAtUnixMs: Date.now(),
    attachments: [],
    ...partial,
  };
}

const SAMPLE_DIAGRAM_SPEC = {
  direction: 'LR',
  nodes: [
    { id: 'api', label: 'API Gateway', kind: 'service' },
    { id: 'db', label: 'Postgres', kind: 'database' },
  ],
  edges: [{ id: 'e1', from: 'api', to: 'db', label: 'SQL', style: 'sync' }],
};

describe('InlineSurfaceEntry & PinnedSurfacePanel', () => {
  beforeEach(() => {
    resetSurfaceStoreCache();
    window.localStorage.clear();
    showUpdatedListeners.clear();
    mockDispatchPanelCommand.mockReset();
  });

  afterEach(() => {
    cleanup();
    resetSurfaceStoreCache();
  });

  it('renders a unified diagram surface live inline with its latest event card', () => {
    const item = mockToolItem({
      id: 'item-diag-1',
      detail: JSON.stringify({
        action: 'show',
        id: 'arch-1',
        kind: 'diagram',
        title: 'System Architecture',
        spec: SAMPLE_DIAGRAM_SPEC,
      }),
    });
    const liveView = {
      pane: 'arch-1',
      title: 'System Architecture',
      threadId: 'th-1',
      placement: 'right',
      at: 1000,
      updatedAt: 2000,
      version: 2,
      blocks: [],
      surfaceKind: 'diagram',
      surfaceSpec: SAMPLE_DIAGRAM_SPEC,
      events: [
        {
          id: 'ev-1',
          version: 2,
          op: 'edit',
          summary: ['Renamed API Gateway'],
          note: 'Check latency budget',
          at: 2000,
        },
      ],
    } as unknown as ShowViewSpec;

    render(
      <InlineSurfaceEntry
        item={item}
        threadId="th-1"
        liveViews={[liveView]}
        homeMeta={{ isHome: true, latestItemIndex: 0, pane: 'arch-1', versionHint: 2 }}
      />
    );

    expect(screen.getByTestId('surface-card-diagram')).toBeInTheDocument();
    expect(screen.getByText('System Architecture')).toBeInTheDocument();
    expect(screen.getByTestId('surface-event-card')).toBeInTheDocument();
    expect(screen.getByText('Renamed API Gateway')).toBeInTheDocument();
  });

  it('collapses superseded older versions into SupersededSurfaceRow', () => {
    const item = mockToolItem({
      id: 'item-old',
      detail: JSON.stringify({
        action: 'show',
        id: 'arch-1',
        kind: 'diagram',
        title: 'System Architecture',
        spec: SAMPLE_DIAGRAM_SPEC,
      }),
    });

    render(
      <InlineSurfaceEntry
        item={item}
        threadId="th-1"
        homeMeta={{ isHome: false, latestItemIndex: 3, pane: 'arch-1', versionHint: 1 }}
      />
    );

    expect(screen.getByTestId('surface-superseded-row')).toBeInTheDocument();
    expect(screen.queryByTestId('surface-card-diagram')).not.toBeInTheDocument();
  });

  it('renders Closed row when action is close or closed is true', () => {
    const item = mockToolItem({
      id: 'item-closed',
      detail: JSON.stringify({
        action: 'close',
        id: 'arch-1',
        kind: 'diagram',
        title: 'System Architecture',
      }),
    });

    render(<InlineSurfaceEntry item={item} threadId="th-1" />);

    expect(screen.getByTestId('surface-closed-row')).toBeInTheDocument();
    expect(screen.queryByTestId('surface-card-diagram')).not.toBeInTheDocument();
  });

  it('renders Drawing row while streaming before surface payload arrives', () => {
    const item = mockToolItem({
      id: 'item-stream',
      streaming: true,
      status: 'running',
      detail: null,
    });

    render(<InlineSurfaceEntry item={item} threadId="th-1" />);

    expect(screen.getByTestId('surface-drawing-row')).toBeInTheDocument();
  });

  it('renders Failed row strictly for kite_show failures and never for unrelated commands', () => {
    const failedShow = mockToolItem({
      id: 'item-fail',
      status: 'failed',
      detail: JSON.stringify({ id: 'arch-1', kind: 'diagram', title: 'Broken Diagram' }),
      text: 'Invalid spec schema',
    });
    const { rerender } = render(<InlineSurfaceEntry item={failedShow} threadId="th-1" />);
    expect(screen.getByTestId('surface-failed-row')).toBeInTheDocument();
    expect(screen.getByText('Invalid spec schema')).toBeInTheDocument();

    const unrelatedCmd = mockToolItem({
      id: 'cmd-rg',
      kind: 'command',
      toolName: null,
      title: 'rg kite_show src/',
      status: 'failed',
      exitCode: 1,
      text: 'rg exited with 1',
    });
    rerender(<InlineSurfaceEntry item={unrelatedCmd} threadId="th-1" />);
    expect(screen.queryByTestId('surface-failed-row')).not.toBeInTheDocument();
  });

  it('switches between live inline, PinnedSurfaceRow + PinnedSurfacePanel, and ExpandedSurfaceRow + ExpandedSurfaceOverlay', () => {
    const item = mockToolItem({
      id: 'item-pin',
      detail: JSON.stringify({
        action: 'show',
        id: 'arch-pin',
        kind: 'diagram',
        title: 'Pinnable Diagram',
        spec: SAMPLE_DIAGRAM_SPEC,
      }),
    });
    const liveView = {
      pane: 'arch-pin',
      title: 'Pinnable Diagram',
      threadId: 'th-pin',
      placement: 'right',
      at: 1000,
      updatedAt: 2000,
      version: 1,
      blocks: [],
      surfaceKind: 'diagram',
      surfaceSpec: SAMPLE_DIAGRAM_SPEC,
    } as unknown as ShowViewSpec;

    render(<InlineSurfaceEntry item={item} threadId="th-pin" liveViews={[liveView]} />);

    // Pin from inline card -> switches to PinnedSurfaceRow
    fireEvent.click(screen.getByTestId('surface-pin-btn'));
    expect(screen.getByTestId('surface-pinned-row')).toBeInTheDocument();
    expect(screen.queryByTestId('surface-card-diagram')).not.toBeInTheDocument();

    // Unpin back to inline
    fireEvent.click(screen.getByTestId('surface-unpin-here-btn'));
    expect(screen.getByTestId('surface-card-diagram')).toBeInTheDocument();

    // Expand from inline card -> switches to ExpandedSurfaceRow
    fireEvent.click(screen.getByTestId('surface-expand-btn'));
    expect(screen.getByTestId('surface-expanded-row')).toBeInTheDocument();

    // Render ExpandedSurfaceOverlay and verify Escape collapses it
    const onCollapse = vi.fn();
    render(
      <ExpandedSurfaceOverlay
        threadId="th-pin"
        expandedId="arch-pin"
        liveViews={[liveView]}
        isPinned={() => false}
        onTogglePin={vi.fn()}
        onCollapse={onCollapse}
      />
    );
    expect(screen.getByTestId('expanded-surface-overlay')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCollapse).toHaveBeenCalledTimes(1);

    // Render PinnedSurfacePanel and verify tab + unpin button
    const onUnpin = vi.fn();
    render(
      <PinnedSurfacePanel
        threadId="th-pin"
        pinnedIds={['arch-pin']}
        activePinnedId="arch-pin"
        liveViews={[liveView]}
        onSelectPinned={vi.fn()}
        onUnpin={onUnpin}
        onExpand={vi.fn()}
      />
    );
    expect(screen.getByTestId('pinned-surface-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('pinned-tab-unpin-arch-pin'));
    expect(onUnpin).toHaveBeenCalledWith('arch-pin');
  });

  it('renders legacy blocks[] payloads natively inline inside show-inline-card', () => {
    const item = mockToolItem({
      id: 'item-legacy',
      detail: JSON.stringify({
        pane: 'kpi-summary',
        title: 'Release KPIs',
        blocks: [
          { type: 'stats', items: [{ label: 'Latency', value: '42ms' }] },
        ],
      }),
    });

    render(<InlineSurfaceEntry item={item} threadId="th-1" />);

    expect(screen.getByTestId('show-inline-card')).toBeInTheDocument();
    expect(screen.getByTestId('show-inline-open-btn')).toBeInTheDocument();
    expect(screen.getByText('Release KPIs')).toBeInTheDocument();
    expect(screen.getByText('42ms')).toBeInTheDocument();
  });

  it('does NOT auto-open RightDock in useDockCommands for inline or undefined placement, but opens for right placement', () => {
    function DockHarness() {
      const visibleRef = useRef(false);
      const onCloseRef = useRef(() => {});
      const effectiveScopeKeyRef = useRef<DockScopeKey>('thread:th-dock');
      const tabsRef = useRef([]);
      const activeTabIdRef = useRef('files');
      const uiSidecarsRef = useRef([]);
      const trackedSubagentThreadIdRef = useRef<string | null>(null);
      const lastReportedSubagentThreadRef = useRef<string | null>(null);
      useDockCommands({
        visibleRef,
        onCloseRef,
        effectiveScopeKeyRef,
        effectiveWorkspaceId: 'ws-1',
        tabsRef,
        activeTabIdRef,
        setTabs: vi.fn(),
        setActiveTabId: vi.fn(),
        setIsNewTabMenuOpen: vi.fn(),
        uiSidecarsRef,
        refreshUiSidecars: vi.fn().mockResolvedValue(undefined),
        setRequestedSubagentTarget: vi.fn(),
        setLiveSubagentsCount: vi.fn(),
        trackedSubagentThreadIdRef,
        lastReportedSubagentThreadRef,
        setRequestedVoiceCallId: vi.fn(),
        setRequestedVoiceThreadId: vi.fn(),
        resolvedModAction: vi.fn(),
      });
      return null;
    }

    render(<DockHarness />);
    expect(showUpdatedListeners.size).toBeGreaterThan(0);

    act(() => {
      for (const listener of showUpdatedListeners) {
        listener({
          threadId: 'th-dock',
          pane: 'inline-arch',
          action: 'created',
          placement: 'inline' as unknown as ShowUpdatedEventPayload['placement'],
        });
        listener({
          threadId: 'th-dock',
          pane: 'default-arch',
          action: 'updated',
        });
      }
    });
    expect(mockDispatchPanelCommand).not.toHaveBeenCalled();

    act(() => {
      for (const listener of showUpdatedListeners) {
        listener({
          threadId: 'th-dock',
          pane: 'right-view',
          action: 'created',
          placement: 'right',
        });
      }
    });
    expect(mockDispatchPanelCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'dock.toggle',
        visible: true,
        region: 'right-dock',
        source: 'show-canvas',
      })
    );
  });

  it('detects, ungroups, tracks supersede homes, and renders ACP call_mcp_tool kite_show items whose detail is null and view payload arrives in item.text', () => {
    const makeAcpResult = (version: number, nodeLabel: string) =>
      JSON.stringify({
        closed: false,
        message: `Diagram (kite-message-surface-flow, v${version}, LR)`,
        surfaceKind: 'diagram',
        updated: version > 1,
        view: {
          pane: 'kite-message-surface-flow',
          title: 'Flujo de mensaje: Chat -> Rust -> Superficie',
          placement: 'inline',
          version,
          surfaceKind: 'diagram',
          surfaceSpec: {
            direction: 'LR',
            groups: [{ id: 'fe', label: 'Frontend', color: 'blue' }],
            nodes: [
              { id: 'n1', label: nodeLabel, kind: 'client', color: 'blue', group: 'fe' },
              { id: 'n2', label: 'start_chat_turn', kind: 'service', color: 'purple' },
            ],
            edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'invoke' }],
          },
          blocks: [],
          closed: false,
        },
      });

    const acpV1 = mockToolItem({
      id: 'call_acp_show_v1',
      toolName: 'call_mcp_tool',
      title: 'MCP Tool kite_show',
      detail: null,
      text: makeAcpResult(1, 'ChatComposer v1'),
      status: 'completed',
      streaming: false,
    });
    const acpV2 = mockToolItem({
      id: 'call_acp_show_v2',
      toolName: 'call_mcp_tool',
      title: 'MCP Tool kite_show',
      detail: null,
      text: makeAcpResult(2, 'ChatComposer v2'),
      status: 'completed',
      streaming: false,
    });
    const acpStreaming = mockToolItem({
      id: 'call_acp_show_streaming',
      toolName: 'call_mcp_tool',
      title: 'MCP Tool kite_show',
      detail: null,
      text: '',
      status: 'inProgress',
      streaming: true,
    });

    expect(isStrictShowCanvasInvocation(acpV1)).toBe(true);
    expect(isStrictShowCanvasInvocation(acpStreaming)).toBe(true);
    expect(isShowCanvasToolItem(acpV1)).toBe(true);
    expect(extractShowCanvasPayload(acpV1)?.pane).toBe('kite-message-surface-flow');

    const rows = groupTranscriptRows([
      mockToolItem({ id: 'read-1', toolName: 'read_file', title: 'Read foo.ts', detail: null, text: 'ok' }),
      acpV1,
      acpStreaming,
      acpV2,
    ]);
    // Both completed ACP kite_show calls AND streaming kite_show call must promote out of collapsed work groups
    expect(rows.filter((r) => r.kind === 'item').map((r) => r.item.id)).toEqual([
      'call_acp_show_v1',
      'call_acp_show_streaming',
      'call_acp_show_v2',
    ]);

    const homes = resolveTranscriptSurfaceHomes([acpV1, acpV2]);
    expect(homes.get(0)).toEqual(expect.objectContaining({ pane: 'kite-message-surface-flow', isHome: false, versionHint: 1 }));
    expect(homes.get(1)).toEqual(expect.objectContaining({ pane: 'kite-message-surface-flow', isHome: true, versionHint: 2 }));

    render(
      <InlineSurfaceEntry
        item={acpV2}
        threadId="701e9a67-49cf-41a4-b634-5867444b6dbf"
        homeMeta={homes.get(1)}
      />
    );
    expect(screen.getByTestId('surface-card-diagram')).toBeInTheDocument();
    expect(screen.getByText('ChatComposer v2')).toBeInTheDocument();
    expect(screen.getByTestId('surface-version-chip')).toHaveTextContent('v2');
  });

  it('hydrates large spilled ACP kite_show calls (text=file:///.../output.txt, detail=null) from persisted liveShowViews', () => {
    const spilledItem = mockToolItem({
      id: 'call_acp_spilled',
      toolName: 'call_mcp_tool',
      title: 'MCP Tool kite_show',
      detail: null,
      text: 'file:///C:/Users/dev/.gemini/antigravity-cli/brain/session/.system_generated/steps/131/output.txt',
      status: 'completed',
      streaming: false,
      createdAtUnixMs: 1797615576867,
    });
    const persistedLiveView = {
      pane: 'kite-chat-surface-flow',
      title: 'Kite Chat -> Surface Flow',
      threadId: '6299e4c5-bb20-46b7-be2b-9ff7216ad263',
      placement: 'inline',
      at: 1797615578000,
      updatedAt: 1797615578000,
      version: 1,
      blocks: [],
      surfaceKind: 'diagram',
      surfaceSpec: {
        direction: 'LR',
        nodes: [
          { id: 'u', label: 'User Composer', kind: 'client', color: 'blue' },
          { id: 'r', label: 'Rust Runtime', kind: 'service', color: 'purple' },
        ],
        edges: [{ id: 'e1', from: 'u', to: 'r', label: 'start_chat_turn' }],
      },
      closed: false,
    } as unknown as ShowViewSpec;

    expect(isShowCanvasToolItem(spilledItem)).toBe(true);
    const homes = resolveTranscriptSurfaceHomes([spilledItem], [persistedLiveView]);
    expect(homes.get(0)).toEqual(
      expect.objectContaining({ pane: 'kite-chat-surface-flow', isHome: true, versionHint: 1 })
    );

    render(
      <InlineSurfaceEntry
        item={spilledItem}
        threadId="6299e4c5-bb20-46b7-be2b-9ff7216ad263"
        homeMeta={homes.get(0)}
        liveViews={[persistedLiveView]}
      />
    );
    expect(screen.getByTestId('surface-card-diagram')).toBeInTheDocument();
    expect(screen.getByText('User Composer')).toBeInTheDocument();
    expect(screen.getByText('Rust Runtime')).toBeInTheDocument();
  });
});
