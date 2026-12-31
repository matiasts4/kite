import React from 'react';
import type { BrowserSurfaceView } from '../../../types';
import type { BrowserControlAction, DiscoveredBrowserServer } from '../../../lib/ipc';
import { openExternalLink } from '../../../lib/terminalLinkNav';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CameraIcon,
  CodeIcon,
  ExternalLinkIcon,
  HandIcon,
  PlayIcon,
  QuoteIcon,
  ServerIcon,
  ShieldAlertIcon,
  SquareMousePointerIcon,
} from './browserIcons';
import type { BrowserViewport } from './browserGeometry';
import { BrowserOmnibox } from './BrowserOmnibox';
import {
  BrowserDownloadsMenu,
  BrowserOverflowMenu,
  BrowserViewportMenu,
  type BrowserDownloadItem,
} from './BrowserToolbarMenus';

export interface BrowserToolbarProps {
  view: BrowserSurfaceView | null;
  addressInput: string;
  currentSecurity: 'secure' | 'local' | 'insecure' | null;
  busy: boolean;
  actionBusy: boolean;
  capturingScreenshot: boolean;
  designMode: boolean;
  isBookmarked: boolean;
  isAgentControlled: boolean;
  workspaceId: string | null;
  discoveredServers: DiscoveredBrowserServer[];
  serversOpen: boolean;
  costStripVisible: boolean;
  hasCostData: boolean;
  costToggleTitle: string;
  viewport: BrowserViewport;
  customViewport: { width: number; height: number } | null;
  downloads: readonly BrowserDownloadItem[];
  inspectorOpen: boolean;
  zoomFactor: number;
  showZoomPill: boolean;
  error: string | null;
  addressInputRef: React.RefObject<HTMLInputElement>;
  onChangeAddress: (value: string) => void;
  onFocusAddress: () => void;
  onBlurAddress: () => void;
  onSubmitAddress: (url: string) => void;
  onCancelEdit: () => void;
  onToggleBookmark: () => void;
  onControl: (action: BrowserControlAction) => void;
  onToggleServers: () => void;
  onCaptureScreenshot: () => void;
  onToggleCostStrip: () => void;
  onTakeover: () => void;
  onResumeAgent: () => void;
  onDetachAgent?: () => void;
  onToggleDesignMode: () => void;
  onSelectViewport: (viewport: BrowserViewport) => void;
  onSelectCustomSize: (width: number, height: number, mobile: boolean) => void;
  onResetEmulatedViewport: () => void;
  onClearDownloads: () => void;
  onOpenFind: () => void;
  onToggleInspector: () => void;
  onClearSession: () => void;
}

export const BrowserToolbar: React.FC<BrowserToolbarProps> = ({
  view,
  addressInput,
  currentSecurity,
  busy,
  actionBusy,
  capturingScreenshot,
  designMode,
  isBookmarked,
  isAgentControlled,
  workspaceId,
  discoveredServers,
  serversOpen,
  costStripVisible,
  hasCostData,
  costToggleTitle,
  viewport,
  customViewport,
  downloads,
  inspectorOpen,
  zoomFactor,
  showZoomPill,
  error,
  addressInputRef,
  onChangeAddress,
  onFocusAddress,
  onBlurAddress,
  onSubmitAddress,
  onCancelEdit,
  onToggleBookmark,
  onControl,
  onToggleServers,
  onCaptureScreenshot,
  onToggleCostStrip,
  onTakeover,
  onResumeAgent,
  onDetachAgent,
  onToggleDesignMode,
  onSelectViewport,
  onSelectCustomSize,
  onResetEmulatedViewport,
  onClearDownloads,
  onOpenFind,
  onToggleInspector,
  onClearSession,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);

  return (
    <div
      aria-label={t('browserControlsAria')}
      className="app-browser-toolbar"
      data-tooltip-placement="above"
      role="toolbar"
    >
      {/* Navigation buttons: Back & Forward */}
      <span className="browser-pane-nav">
        <button
          aria-label={t('browserNavBack')}
          disabled={!view?.canGoBack || busy}
          onClick={() => onControl('back')}
          title={t('browserNavBack')}
          type="button"
        >
          <ArrowLeftIcon size={12} />
        </button>
        <button
          aria-label={t('browserNavForward')}
          disabled={!view?.canGoForward || busy}
          onClick={() => onControl('forward')}
          title={t('browserNavForward')}
          type="button"
        >
          <ArrowRightIcon size={12} />
        </button>
      </span>

      {/* Pro Omnibox with Security Badge, Autocomplete, Bookmark Star, Reload/Stop & Progress */}
      <BrowserOmnibox
        addressInput={addressInput}
        displayUrl={view?.displayUrl ?? ''}
        transportSecurity={currentSecurity ?? 'local'}
        loading={Boolean(view?.loading)}
        busy={busy}
        workspaceId={workspaceId}
        servers={discoveredServers}
        isBookmarked={isBookmarked}
        inputRef={addressInputRef}
        onChangeAddress={onChangeAddress}
        onFocusAddress={onFocusAddress}
        onBlurAddress={onBlurAddress}
        onSubmitAddress={onSubmitAddress}
        onCancelEdit={onCancelEdit}
        onToggleBookmark={onToggleBookmark}
        onReload={() => onControl('reload')}
        onStop={() => onControl('stop')}
      />
      <span aria-live="polite" className="sr-only">
        {error ?? (view?.loading ? t('browserPageLoadingSr') : '')}
      </span>

      {/* Local Dev Servers quick-picker */}
      <button
        aria-label={t('browserLocalServers')}
        aria-expanded={serversOpen}
        className="browser-toolbar-action"
        data-testid="browser-local-servers-btn"
        onClick={onToggleServers}
        title={t('browserLocalServers')}
        type="button"
      >
        <ServerIcon size={12} />
      </button>

      {/* Capture Screenshot to Active Thread */}
      <button
        aria-label={t('browserCaptureScreenshotAria')}
        className="browser-toolbar-action"
        data-testid="browser-capture-screenshot-btn"
        disabled={!view || busy || capturingScreenshot}
        onClick={onCaptureScreenshot}
        title={t('browserCaptureScreenshotTitle')}
        type="button"
      >
        <CameraIcon size={12} />
      </button>

      {/* Toggle Browser Cost Telemetry Strip */}
      <button
        aria-label={t('browserToggleCostAria')}
        aria-expanded={costStripVisible}
        aria-pressed={costStripVisible}
        className={`browser-toolbar-action${costStripVisible ? ' browser-toolbar-action--active' : ''}${hasCostData ? ' browser-toolbar-action--has-data' : ''}`}
        data-testid="browser-cost-toggle-btn"
        onClick={onToggleCostStrip}
        title={costToggleTitle}
        type="button"
      >
        <span aria-hidden="true">$</span>
      </button>

      {/* Live Agent Status & Instant Human Takeover Pill */}
      {isAgentControlled && (
        <div
          className="browser-live-takeover-pill browser-live-takeover-pill--active"
          data-testid="browser-live-agent-pill"
          role="status"
        >
          <span className="browser-live-takeover-pill__dot" aria-hidden="true" />
          <span className="browser-live-takeover-pill__label" title={view?.statusPill || 'Agent active'}>
            {view?.statusPill || 'Agent active'}
          </span>
          <button
            type="button"
            aria-label={t('browserStopAgentAria')}
            className="browser-live-takeover-pill__btn browser-live-takeover-pill__btn--pause"
            data-testid="browser-takeover-btn"
            disabled={actionBusy}
            onClick={onTakeover}
            title={t('browserStopAgentTitle')}
          >
            <HandIcon size={11} />
            <span>Pause</span>
          </button>
          <button
            type="button"
            aria-label="Detach agent"
            className="browser-live-takeover-pill__btn browser-live-takeover-pill__btn--detach"
            data-testid="browser-detach-btn"
            disabled={actionBusy}
            onClick={onDetachAgent ?? onTakeover}
            title="Detach agent"
          >
            ×
          </button>
        </div>
      )}
      {view && (view.pausedForAuth || view.takeoverRequested) && (
        <div
          className="browser-live-takeover-pill browser-live-takeover-pill--takeover"
          data-testid="browser-takeover-control-pill"
          role="status"
        >
          {view.pausedForAuth ? <ShieldAlertIcon size={12} /> : <PlayIcon size={12} />}
          <span className="browser-live-takeover-pill__label">
            You&apos;re in control · {view.pauseReason || (view.pausedForAuth ? 'Auth pause' : 'Manual pause')}
          </span>
          <button
            type="button"
            className="browser-live-takeover-pill__btn browser-live-takeover-pill__btn--done"
            data-testid="browser-resume-btn"
            disabled={actionBusy}
            onClick={onResumeAgent}
            title={view.pauseReason || t('browserResumeAgentTitle')}
          >
            Done
          </button>
          {onDetachAgent && (
            <button
              type="button"
              aria-label="Detach agent"
              className="browser-live-takeover-pill__btn browser-live-takeover-pill__btn--detach"
              data-testid="browser-detach-btn"
              disabled={actionBusy}
              onClick={onDetachAgent}
              title="Detach permanently"
            >
              ×
            </button>
          )}
        </div>
      )}
      {view?.emulatedViewport && (
        <button
          type="button"
          className="browser-toolbar-pill"
          data-testid="browser-emulated-viewport-btn"
          disabled={busy}
          onClick={() => onControl('resetViewport')}
          title={t('browserEmulatedViewportTitle', {
            width: view.emulatedViewport.width,
            height: view.emulatedViewport.height,
          })}
        >
          <span>
            {view.emulatedViewport.width}×{view.emulatedViewport.height}
          </span>
        </button>
      )}

      {/* Toggle Element Picker (Select Element -> Chat) */}
      <button
        aria-label={t('browserSelectElementAria')}
        aria-pressed={designMode}
        className="browser-design-mode"
        data-testid="browser-element-picker-btn"
        data-variant="toolbar"
        disabled={!view || busy}
        onClick={onToggleDesignMode}
        title={designMode ? t('browserSelectElementActiveTitle') : t('browserSelectElementIdleTitle')}
        type="button"
      >
        <SquareMousePointerIcon size={12} />
      </button>

      {/* Quote Selected Text to Active Thread */}
      <button
        aria-label={t('browserQuoteAria')}
        className="browser-toolbar-action browser-toolbar-action--secondary"
        data-testid="browser-quote-selection-btn"
        disabled={!view || busy}
        onClick={() => onControl('quoteSelection')}
        title={t('browserQuoteTitle')}
        type="button"
      >
        <QuoteIcon size={12} />
      </button>

      {/* Zoom Indicator / Reset Pill (visible only when zoomed) */}
      {showZoomPill && (
        <button
          type="button"
          className="browser-toolbar-pill"
          data-testid="browser-zoom-reset-btn"
          disabled={busy}
          onClick={() => onControl('zoomReset')}
          title={t('browserZoomResetTitle')}
        >
          <span>{Math.round(zoomFactor * 100)}%</span>
        </button>
      )}

      {/* Open Page DevTools */}
      <button
        aria-label={t('browserDevtoolsAria')}
        className="browser-toolbar-action browser-toolbar-action--secondary"
        data-testid="browser-devtools-btn"
        disabled={!view || busy}
        onClick={() => onControl('openDevTools')}
        title={t('browserDevtoolsTitle')}
        type="button"
      >
        <CodeIcon size={12} />
      </button>

      {/* Open Current URL in System Browser */}
      <button
        aria-label={t('browserOverflowOpenExternal')}
        className="browser-toolbar-action browser-toolbar-action--secondary"
        data-testid="browser-open-external-btn"
        disabled={busy || !Boolean(view?.displayUrl || addressInput)}
        onClick={() => {
          const currentUrl = view?.displayUrl || addressInput;
          if (currentUrl) {
            openExternalLink(currentUrl);
          }
        }}
        title={t('browserOverflowOpenExternal')}
        type="button"
      >
        <ExternalLinkIcon size={12} />
      </button>

      {/* Compact Responsive Viewport Popover */}
      <BrowserViewportMenu
        viewport={viewport}
        customDimensions={customViewport}
        onSelectViewport={onSelectViewport}
        onSelectCustomSize={onSelectCustomSize}
        onResetEmulatedViewport={onResetEmulatedViewport}
      />

      {/* Active Downloads Popover */}
      <BrowserDownloadsMenu
        downloads={downloads}
        onClearDownloads={onClearDownloads}
      />

      {/* Overflow Menu: Find in Page, Inspector Drawer, Zoom, Open External, Clear Session */}
      <BrowserOverflowMenu
        zoomPct={Math.round(zoomFactor * 100)}
        inspectorOpen={inspectorOpen}
        canOpenExternal={Boolean(view?.displayUrl || addressInput)}
        onOpenFind={onOpenFind}
        onToggleInspector={onToggleInspector}
        onZoomIn={() => onControl('zoomIn')}
        onZoomOut={() => onControl('zoomOut')}
        onZoomReset={() => onControl('zoomReset')}
        onOpenExternal={() => {
          const currentUrl = view?.displayUrl || addressInput;
          if (currentUrl) {
            openExternalLink(currentUrl);
          }
        }}
        onClearSession={onClearSession}
      />
    </div>
  );
};
