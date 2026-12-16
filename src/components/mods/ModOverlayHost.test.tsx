import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchModIntent } from '../../lib/mods/modIntentDispatcher';
import { ModOverlayHost, closeModOverlay, openModOverlay } from './ModOverlayHost';

vi.mock('./RegionModHost', () => ({
  RegionModHost: ({ modId, region }: { modId?: string; region: string }) => (
    <div data-testid="mock-region-mod-host" data-mod-id={modId} data-region={region}>
      Mod:{modId}
    </div>
  ),
}));

vi.mock('../views/SidecarPanelView', () => ({
  SidecarPanelView: ({ sidecarId, viewPath }: { sidecarId: string; viewPath?: string }) => (
    <div data-testid="mock-sidecar-view" data-sidecar-id={sidecarId} data-view-path={viewPath}>
      Sidecar:{sidecarId}
    </div>
  ),
}));

vi.mock('../views/plugins/McpAppFrame', () => ({
  McpAppFrame: ({
    serverName,
    resourceUri,
    toolName,
  }: {
    serverName: string;
    resourceUri: string;
    toolName?: string;
  }) => (
    <div
      data-testid="mock-mcp-app"
      data-server={serverName}
      data-uri={resourceUri}
      data-tool={toolName}
    >
      MCP:{serverName}
    </div>
  ),
}));

describe('ModOverlayHost', () => {
  beforeEach(() => {
    closeModOverlay();
  });

  it('opens a mod overlay via overlay.open intent and dismisses with Escape', () => {
    render(<ModOverlayHost workspaceId="ws-1" />);
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => {
      dispatchModIntent({
        type: 'overlay.open',
        modId: 'git-timeline',
        title: 'Git Timeline',
        kind: 'popup',
        anchor: 'right',
        widthPx: 460,
        heightPx: 500,
      });
    });

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('data-overlay-kind', 'popup');
    expect(dialog).toHaveAttribute('data-overlay-anchor', 'right');
    expect(screen.getByText('Git Timeline')).toBeInTheDocument();
    expect(screen.getByTestId('mock-region-mod-host')).toHaveAttribute('data-mod-id', 'git-timeline');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('mounts lazy SidecarPanelView and McpAppFrame and respects closeOnBackdrop', async () => {
    render(<ModOverlayHost workspaceId="ws-1" />);

    act(() => {
      openModOverlay({
        pluginSidecarId: 'my-plugin:ui',
        viewPath: 'index.html',
        title: 'Plugin UI',
        closeOnBackdrop: false,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('mock-sidecar-view')).toHaveAttribute(
        'data-sidecar-id',
        'my-plugin:ui'
      );
    });

    // Backdrop click should NOT close when closeOnBackdrop is false
    fireEvent.click(screen.getByTestId('mod-overlay-backdrop'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Explicit close button closes it
    fireEvent.click(screen.getByRole('button', { name: 'Close overlay' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    // Open MCP app overlay and close via overlay.close intent
    act(() => {
      dispatchModIntent({
        type: 'overlay.open',
        mcpServerName: 'kite-ctx',
        mcpResourceUri: 'ui://kite-ctx/dashboard',
        mcpToolName: 'kite_ctx',
        title: 'Context Dashboard',
        kind: 'dialog',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('mock-mcp-app')).toHaveAttribute(
        'data-uri',
        'ui://kite-ctx/dashboard'
      );
    });

    act(() => {
      dispatchModIntent({ type: 'overlay.close' });
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
