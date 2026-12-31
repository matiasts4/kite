import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { BrowserSurfaceView } from '../../../types';
import { BrowserToolbar, type BrowserToolbarProps } from './BrowserToolbar';

const externalLinkMocks = vi.hoisted(() => ({
  openExternalLink: vi.fn(),
}));

vi.mock('../../../lib/terminalLinkNav', () => ({
  openExternalLink: externalLinkMocks.openExternalLink,
}));

function makeView(overrides: Partial<BrowserSurfaceView> = {}): BrowserSurfaceView {
  return {
    schemaVersion: 1,
    surfaceId: 'agent-tab-1',
    descriptorId: 'desc-1',
    workspaceId: 'ws-1',
    revision: 1,
    displayUrl: 'http://localhost:3000/dashboard',
    transportSecurity: 'local',
    title: 'Dashboard',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    visible: true,
    designMode: false,
    ownerKind: 'agent',
    ownerThreadId: 'thread-1',
    agentActive: true,
    statusPill: 'Clicking "Sign in"',
    pausedForAuth: false,
    pauseReason: null,
    takeoverRequested: false,
    ...overrides,
  };
}

function makeProps(overrides: Partial<BrowserToolbarProps> = {}): BrowserToolbarProps {
  return {
    view: makeView(),
    addressInput: 'http://localhost:3000/dashboard',
    currentSecurity: 'local',
    busy: false,
    actionBusy: false,
    capturingScreenshot: false,
    designMode: false,
    isBookmarked: false,
    isAgentControlled: true,
    workspaceId: 'ws-1',
    discoveredServers: [],
    serversOpen: false,
    costStripVisible: false,
    hasCostData: false,
    costToggleTitle: 'Cost',
    viewport: { mode: 'desktop', landscape: false },
    customViewport: null,
    downloads: [],
    inspectorOpen: false,
    zoomFactor: 1,
    showZoomPill: false,
    error: null,
    addressInputRef: React.createRef<HTMLInputElement>(),
    onChangeAddress: vi.fn(),
    onFocusAddress: vi.fn(),
    onBlurAddress: vi.fn(),
    onSubmitAddress: vi.fn(),
    onCancelEdit: vi.fn(),
    onToggleBookmark: vi.fn(),
    onControl: vi.fn(),
    onToggleServers: vi.fn(),
    onCaptureScreenshot: vi.fn(),
    onToggleCostStrip: vi.fn(),
    onTakeover: vi.fn(),
    onResumeAgent: vi.fn(),
    onDetachAgent: vi.fn(),
    onToggleDesignMode: vi.fn(),
    onSelectViewport: vi.fn(),
    onSelectCustomSize: vi.fn(),
    onResetEmulatedViewport: vi.fn(),
    onClearDownloads: vi.fn(),
    onOpenFind: vi.fn(),
    onToggleInspector: vi.fn(),
    onClearSession: vi.fn(),
    ...overrides,
  };
}

describe('BrowserToolbar live agent status pill and instant takeover transitions', () => {
  it('renders live action intent with Pause and Detach while agent controls the surface', () => {
    const onTakeover = vi.fn();
    const onDetachAgent = vi.fn();
    render(
      <BrowserToolbar
        {...makeProps({
          isAgentControlled: true,
          onTakeover,
          onDetachAgent,
        })}
      />
    );

    const pill = screen.getByTestId('browser-live-agent-pill');
    expect(pill).toHaveTextContent('Clicking "Sign in"');
    expect(pill).toHaveTextContent('Pause');

    fireEvent.click(screen.getByTestId('browser-takeover-btn'));
    expect(onTakeover).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('browser-detach-btn'));
    expect(onDetachAgent).toHaveBeenCalledTimes(1);
  });

  it('transitions to You are in control pill with Done (resume) and Detach actions after takeover or auth pause', () => {
    const onResumeAgent = vi.fn();
    const onDetachAgent = vi.fn();
    const { rerender } = render(
      <BrowserToolbar
        {...makeProps({
          isAgentControlled: false,
          view: makeView({
            ownerKind: 'user',
            agentActive: false,
            takeoverRequested: true,
            pauseReason: null,
          }),
          onResumeAgent,
          onDetachAgent,
        })}
      />
    );

    const takeoverPill = screen.getByTestId('browser-takeover-control-pill');
    expect(takeoverPill).toHaveTextContent("You're in control · Manual pause");
    expect(screen.getByTestId('browser-resume-btn')).toHaveTextContent('Done');

    fireEvent.click(screen.getByTestId('browser-resume-btn'));
    expect(onResumeAgent).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('browser-detach-btn'));
    expect(onDetachAgent).toHaveBeenCalledTimes(1);

    // Auth-pause variant surfaces the specific pause reason
    rerender(
      <BrowserToolbar
        {...makeProps({
          isAgentControlled: false,
          view: makeView({
            ownerKind: 'user',
            agentActive: false,
            pausedForAuth: true,
            pauseReason: 'Sign-in required on github.com',
          }),
          onResumeAgent,
          onDetachAgent,
        })}
      />
    );
    expect(screen.getByTestId('browser-takeover-control-pill')).toHaveTextContent(
      "You're in control · Sign-in required on github.com"
    );
  });

  it('opens the current URL in the system browser via the direct toolbar button', () => {
    externalLinkMocks.openExternalLink.mockClear();
    render(<BrowserToolbar {...makeProps()} />);

    const openExtBtn = screen.getByTestId('browser-open-external-btn');
    expect(openExtBtn).not.toBeDisabled();
    fireEvent.click(openExtBtn);
    expect(externalLinkMocks.openExternalLink).toHaveBeenCalledWith('http://localhost:3000/dashboard');
  });
});
