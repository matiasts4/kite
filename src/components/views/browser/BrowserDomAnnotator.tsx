import React, { useCallback, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Camera,
  Crosshair,
  FileInput,
  Layers,
  MapPin,
  Pin,
  Plus,
  Send,
  Trash2,
} from 'lucide-react';
import { InstrumentEmpty, InstrumentShell } from '../../mods/kit/InstrumentPrimitives';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { DesignAnnotationTray } from '../../browser-design/DesignAnnotationTray';
import type { DesignModeState } from '../../../lib/browserWorkbench/designGrabModel';
import { useBrowserDesignBridge } from '../../../lib/browserWorkbench/useBrowserDesignBridge';
import {
  BROWSER_PIN_INTENTS,
  BROWSER_PIN_PRIORITIES,
  addBrowserDomPin,
  clampPct,
  clearBrowserDomPins,
  dispatchBrowserAnnotationsToAgent,
  dispatchPickedElementToAgent,
  removeBrowserDomPin,
  sanitizeDomSnippet,
  setBrowserAnnotatorMode,
  setPickedBrowserElement,
  updateBrowserDomPin,
  useAgentInspectedBox,
  useBrowserAnnotatorMode,
  useBrowserDomPins,
  usePickedBrowserElement,
  type BrowserAnnotatorMode,
  type BrowserDomPin,
  type BrowserPinIntent,
  type BrowserPinPriority,
} from './browserDomAnnotatorStore';
import './browser-dom-annotator.css';

const INTENT_LABELS: Record<BrowserPinIntent, string> = {
  fix: 'Fix',
  redesign: 'Redesign',
  question: 'Question',
  a11y: 'A11y',
};

const PRIORITY_LABELS: Record<BrowserPinPriority, string> = {
  high: 'High',
  normal: 'Normal',
  low: 'Low',
};

const ICON_PROPS = {
  size: 14,
  strokeWidth: 1.5,
  'aria-hidden': true as const,
};

type PriorityFilter = 'all' | BrowserPinPriority;
type AnnotatorTab = 'pick' | 'notes';

export interface BrowserDomAnnotatorOverlayProps {
  /** Active native browser surface ID for live CDP element grabs. */
  surfaceId?: string | null;
  /** Active browser URL for newly dropped pins. */
  url?: string;
  /** Currently focused pin ID for visual emphasis. */
  selectedPinId?: string | null;
  /** Called when a user clicks an existing pin marker. */
  onSelectPin?: (pinId: string) => void;
  /** Called after a pin is dropped on the stage. */
  onPinAdded?: (pin: BrowserDomPin) => void;
  /** Show compact mode/pin HUD pill in top-left/top-right overlay layer. */
  showHud?: boolean;
  /** Force interactive click-to-pin/pick behavior (e.g. inside the Mod preview stage). */
  alwaysInteractive?: boolean;
  className?: string;
}

/**
 * Embeddable overlay layer for RightDock Browser and the Annotator Mod stage.
 * Renders circular numbered pins, click-to-pin / CDP element-grab capture,
 * the refined floating HUD pill, and the dashed agent-inspected bounding box.
 */
export const BrowserDomAnnotatorOverlay: React.FC<BrowserDomAnnotatorOverlayProps> = ({
  surfaceId,
  url = '',
  selectedPinId = null,
  onSelectPin,
  onPinAdded,
  showHud = false,
  alwaysInteractive = false,
  className,
}) => {
  const [pins] = useBrowserDomPins();
  const [mode] = useBrowserAnnotatorMode();
  const agentBox = useAgentInspectedBox();
  const [pickedElement] = usePickedBrowserElement();
  const { grabElementAtPoint } = useBrowserDesignBridge({ surfaceId, url });

  const isInteractive = alwaysInteractive || mode === 'pick' || mode === 'notes';

  const handleStageClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!isInteractive) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const xPct = rect.width > 0 ? clampPct(((e.clientX - rect.left) / rect.width) * 100) : 50;
      const yPct = rect.height > 0 ? clampPct(((e.clientY - rect.top) / rect.height) * 100) : 50;

      if (mode === 'pick') {
        void grabElementAtPoint(e.clientX, e.clientY, {
          shiftKey: e.shiftKey,
          surfaceId,
          url,
          fallbackRect: rect,
        }).then(({ grab }) => {
          setPickedBrowserElement({
            selector: grab.selector,
            tagName: grab.tag,
            domSnippet: grab.outerHtml || `<${grab.tag} />`,
            xPct,
            yPct,
            widthPx: grab.rect.width,
            heightPx: grab.rect.height,
            url: grab.url || url,
          });
        });
        return;
      }

      const created = addBrowserDomPin({
        xPct,
        yPct,
        selector: pickedElement?.selector || `body > :nth-child(${pins.length + 1})`,
        tagName: pickedElement?.tagName || 'div',
        domSnippet: pickedElement?.domSnippet || '',
        url,
      });
      onPinAdded?.(created);
      onSelectPin?.(created.id);
    },
    [
      grabElementAtPoint,
      isInteractive,
      mode,
      onPinAdded,
      onSelectPin,
      pickedElement,
      pins.length,
      surfaceId,
      url,
    ]
  );

  const hudIcon =
    mode === 'pick' ? (
      <Crosshair {...ICON_PROPS} />
    ) : mode === 'notes' ? (
      <MapPin {...ICON_PROPS} />
    ) : (
      <Layers {...ICON_PROPS} />
    );

  const pinCountLabel = `${pins.length} ${pins.length === 1 ? 'pin' : 'pins'}`;

  return (
    <div
      className={`browser-annotator-overlay${className ? ` ${className}` : ''}`}
      data-testid="browser-annotator-overlay"
      data-mode={mode}
      data-interactive={isInteractive ? 'true' : 'false'}
      onClick={handleStageClick}
    >
      {agentBox ? (
        <div
          className="browser-annotator__agent-box"
          data-testid="browser-annotator-agent-box"
          style={{
            left: `${agentBox.xPct}%`,
            top: `${agentBox.yPct}%`,
            width: `${agentBox.widthPct}%`,
            height: `${agentBox.heightPct}%`,
          }}
          title={`${agentBox.agentName}: ${agentBox.selector}`}
        >
          <span className="browser-annotator__agent-label">
            <Bot {...ICON_PROPS} />
            <span className="browser-annotator__agent-label-text">
              {agentBox.agentName} · {agentBox.label}
            </span>
          </span>
        </div>
      ) : null}

      {mode === 'pick' && pickedElement ? (
        <div
          className="browser-annotator__picked-dot"
          data-testid="browser-annotator-picked-dot"
          style={{ left: `${pickedElement.xPct}%`, top: `${pickedElement.yPct}%` }}
          title={pickedElement.selector}
        />
      ) : null}

      {pins.map((pin) => (
        <button
          key={pin.id}
          type="button"
          className="browser-annotator__pin-marker"
          data-testid={`browser-annotator-pin-${pin.number}`}
          data-intent={pin.intent}
          data-priority={pin.priority}
          data-selected={selectedPinId === pin.id ? 'true' : 'false'}
          style={{ left: `${pin.xPct}%`, top: `${pin.yPct}%` }}
          aria-label={`Pin ${pin.number}: ${pin.selector}`}
          title={`#${pin.number} [${INTENT_LABELS[pin.intent]}] ${pin.selector}`}
          onClick={(e) => {
            e.stopPropagation();
            onSelectPin?.(pin.id);
          }}
        >
          {pin.number}
        </button>
      ))}

      {showHud && (mode !== 'idle' || pins.length > 0 || agentBox) ? (
        <div
          className="browser-annotator-overlay__hud"
          data-testid="browser-annotator-hud"
          data-mode={mode}
        >
          <span className="browser-annotator-overlay__hud-mode">
            {hudIcon}
            <span>
              {mode === 'pick' ? 'Pick mode' : mode === 'notes' ? 'Notes mode' : 'Annotator'}
            </span>
          </span>
          {mode !== 'idle' ? (
            <>
              <span className="browser-annotator-overlay__hud-sep" aria-hidden="true">
                ·
              </span>
              <span className="browser-annotator-overlay__hud-hint">
                Click element to annotate
              </span>
            </>
          ) : null}
          <span className="browser-annotator-overlay__hud-sep" aria-hidden="true">
            ·
          </span>
          <span className="browser-annotator-overlay__hud-count">{pinCountLabel}</span>
        </div>
      ) : null}
    </div>
  );
};

export interface BrowserDomAnnotatorProps extends Partial<ModRendererProps> {
  /** Active native browser surface ID for live CDP element grabs. */
  surfaceId?: string | null;
  /** Current browser page URL (defaults to active workspace/localhost preview). */
  url?: string;
  /** Controlled or initial screenshot-attached flag. */
  screenshotAttached?: boolean;
  /** Optional callback to trigger a real RightDock browser screenshot capture. */
  onCaptureScreenshot?: () => void;
}

function formatHostSubtitle(rawUrl: string): string {
  if (!rawUrl) return 'RightDock Browser';
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

/**
 * Browser DOM Annotator — rounded matte graphite companion mod (`browser-annotator`).
 * Supports element pick mode, numbered DOM pin cards with priority dots and selector
 * breadcrumbs, live agent-inspected bounding boxes, and one-click thread dispatch.
 */
export const BrowserDomAnnotator: React.FC<BrowserDomAnnotatorProps> = ({
  surfaceId,
  url: urlProp,
  screenshotAttached: initialScreenshotAttached = false,
  onCaptureScreenshot,
}) => {
  const [pins] = useBrowserDomPins();
  const [mode, setMode] = useBrowserAnnotatorMode();
  const agentBox = useAgentInspectedBox();
  const [pickedElement] = usePickedBrowserElement();

  const [activeTab, setActiveTab] = useState<AnnotatorTab>(() =>
    mode === 'pick' ? 'pick' : 'notes'
  );
  const [priorityFilter, setPriorityFilter] = useState<PriorityFilter>('all');
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [screenshotAttached, setScreenshotAttached] = useState<boolean>(initialScreenshotAttached);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const handleHotkeyModeChange = useCallback(
    (nextMode: DesignModeState) => {
      if (nextMode === 'grab') {
        setMode('pick');
        setActiveTab('pick');
      } else if (nextMode === 'annotate') {
        setMode('notes');
        setActiveTab('notes');
      } else {
        setMode('idle');
      }
      setStatusMessage(null);
    },
    [setMode]
  );

  const {
    entries: designEntries,
    selectedIds: designSelectedIds,
    mode: designMode,
    effectiveUrl: bridgeUrl,
    grabError,
    selectAnnotation,
    removeAnnotation,
    clearAnnotations,
    setDesignMode,
    sendAnnotationsToChat,
  } = useBrowserDesignBridge({
    surfaceId,
    url: urlProp,
    enableHotkeys: true,
    onModeChange: handleHotkeyModeChange,
  });

  const url = urlProp || bridgeUrl || 'http://localhost:5173';
  const pinCountLabel = `${pins.length} ${pins.length === 1 ? 'pin' : 'pins'}`;

  const priorityCounts = useMemo(() => {
    const counts: Record<BrowserPinPriority, number> = { high: 0, normal: 0, low: 0 };
    for (const pin of pins) {
      counts[pin.priority] += 1;
    }
    return counts;
  }, [pins]);

  const visiblePins = useMemo(() => {
    if (priorityFilter === 'all') return pins;
    return pins.filter((pin) => pin.priority === priorityFilter);
  }, [pins, priorityFilter]);

  const handleTogglePickMode = useCallback(() => {
    const next: BrowserAnnotatorMode = mode === 'pick' ? 'idle' : 'pick';
    setMode(next);
    setDesignMode(next === 'pick' ? 'grab' : 'idle');
    if (next === 'pick') {
      setActiveTab('pick');
    }
    setStatusMessage(null);
  }, [mode, setDesignMode, setMode]);

  const handleToggleNotesMode = useCallback(() => {
    const next: BrowserAnnotatorMode = mode === 'notes' ? 'idle' : 'notes';
    setMode(next);
    setDesignMode(next === 'notes' ? 'annotate' : 'idle');
    if (next === 'notes') {
      setActiveTab('notes');
    }
    setStatusMessage(null);
  }, [mode, setDesignMode, setMode]);

  const handleTabChange = useCallback(
    (next: AnnotatorTab) => {
      setActiveTab(next);
      if (mode !== 'idle') {
        setBrowserAnnotatorMode(next);
      }
    },
    [mode]
  );

  const handlePinFromPickedElement = useCallback(() => {
    if (!pickedElement) return;
    const created = addBrowserDomPin({
      xPct: pickedElement.xPct,
      yPct: pickedElement.yPct,
      selector: pickedElement.selector,
      tagName: pickedElement.tagName,
      domSnippet: pickedElement.domSnippet,
      url: pickedElement.url || url,
    });
    setSelectedPinId(created.id);
    setPriorityFilter('all');
    setActiveTab('notes');
    setStatusMessage(`Pinned #${created.number} from ${created.selector}`);
  }, [pickedElement, url]);

  const handleSendPickedSelector = useCallback(() => {
    if (!pickedElement) return;
    dispatchPickedElementToAgent({ element: pickedElement, url, submit: true });
    setStatusMessage(`Sent ${pickedElement.selector} to active thread`);
  }, [pickedElement, url]);

  const handleDropQuickPin = useCallback(() => {
    const offset = (pins.length * 13) % 60;
    const created = addBrowserDomPin({
      xPct: 20 + offset,
      yPct: 24 + ((pins.length * 17) % 52),
      selector: pickedElement?.selector || `main > section:nth-of-type(${pins.length + 1})`,
      tagName: pickedElement?.tagName || 'section',
      domSnippet:
        pickedElement?.domSnippet ||
        `<section data-pin="${pins.length + 1}">Annotated element</section>`,
      url,
    });
    setSelectedPinId(created.id);
    setPriorityFilter('all');
    setActiveTab('notes');
    setStatusMessage(null);
  }, [pickedElement, pins.length, url]);

  const handleClearAllPins = useCallback(() => {
    clearBrowserDomPins();
    setSelectedPinId(null);
    setPriorityFilter('all');
    setStatusMessage(null);
  }, []);

  const handleToggleScreenshot = useCallback(() => {
    onCaptureScreenshot?.();
    setScreenshotAttached((prev) => !prev);
  }, [onCaptureScreenshot]);

  const handleDispatch = useCallback(
    (submit: boolean) => {
      const result = dispatchBrowserAnnotationsToAgent({
        url,
        pins,
        screenshotAttached,
        submit,
      });
      if (result.ok) {
        setStatusMessage(
          submit
            ? `Sent ${result.pinCount} ${result.pinCount === 1 ? 'note' : 'notes'} to thread`
            : `Inserted ${result.pinCount} ${result.pinCount === 1 ? 'note' : 'notes'} as draft`
        );
      }
    },
    [pins, screenshotAttached, url]
  );

  const sendCtaLabel =
    pins.length === 1 ? 'Send 1 note to thread' : `Send ${pins.length} notes to thread`;

  return (
    <InstrumentShell
      className="browser-annotator"
      surface="canvas"
      density="compact"
      data-testid="browser-dom-annotator"
    >
      <header className="browser-annotator__header">
        <div className="browser-annotator__header-identity">
          <h2 className="browser-annotator__title">DOM Annotator</h2>
          <span
            className="browser-annotator__count-pill"
            data-testid="browser-annotator-pin-count"
          >
            {pinCountLabel}
          </span>
        </div>

        <div className="browser-annotator__header-actions">
          <button
            type="button"
            className="browser-annotator__toggle-btn"
            data-testid="browser-annotator-pick-toggle"
            aria-pressed={mode === 'pick'}
            onClick={handleTogglePickMode}
            title="Toggle element pick outline mode"
          >
            <Crosshair {...ICON_PROPS} />
            <span>Pick element</span>
          </button>
          <button
            type="button"
            className="browser-annotator__toggle-btn"
            data-testid="browser-annotator-notes-toggle"
            aria-pressed={mode === 'notes'}
            onClick={handleToggleNotesMode}
            title="Toggle numbered notes placement mode"
          >
            <MapPin {...ICON_PROPS} />
            <span>Notes</span>
          </button>
        </div>
      </header>

      <div className="browser-annotator__stage-wrap">
        <div
          className="browser-annotator__stage"
          data-testid="browser-annotator-stage"
          data-mode={mode}
        >
          <div className="browser-annotator__stage-chrome">
            <span className="browser-annotator__stage-url">{formatHostSubtitle(url)}</span>
            <span className="browser-annotator__stage-meta">
              {agentBox ? `Agent: ${agentBox.label}` : pinCountLabel}
            </span>
          </div>

          <BrowserDomAnnotatorOverlay
            surfaceId={surfaceId}
            url={url}
            selectedPinId={selectedPinId}
            onSelectPin={setSelectedPinId}
            alwaysInteractive
          />

          <span className="browser-annotator__stage-hint">
            {mode === 'pick'
              ? 'Click element to inspect selector'
              : 'Click stage to drop a numbered pin'}
          </span>
        </div>
      </div>

      <div className="browser-annotator__subbar">
        <div
          className="browser-annotator__segmented"
          role="tablist"
          aria-label="DOM annotator views"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pick'}
            className="browser-annotator__seg-btn"
            onClick={() => handleTabChange('pick')}
          >
            <Crosshair {...ICON_PROPS} />
            <span>Pick</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'notes'}
            className="browser-annotator__seg-btn"
            onClick={() => handleTabChange('notes')}
          >
            <Pin {...ICON_PROPS} />
            <span>Notes</span>
            <span className="browser-annotator__seg-count">{pins.length}</span>
          </button>
        </div>

        {activeTab === 'notes' ? (
          <button
            type="button"
            className="browser-annotator__toggle-btn"
            data-testid="browser-annotator-add-pin-btn"
            onClick={handleDropQuickPin}
          >
            <Plus {...ICON_PROPS} />
            <span>Add pin</span>
          </button>
        ) : pickedElement ? (
          <button
            type="button"
            className="browser-annotator__micro-btn"
            aria-label="Clear picked element"
            title="Clear picked element"
            onClick={() => setPickedBrowserElement(null)}
          >
            <Trash2 {...ICON_PROPS} />
          </button>
        ) : null}
      </div>

      <div className="browser-annotator__body">
        {activeTab === 'pick' ? (
          <div className="browser-annotator__panel">
            {pickedElement ? (
              <div
                className="browser-annotator__picked-card"
                data-testid="browser-annotator-picked-card"
              >
                <div className="browser-annotator__picked-meta">
                  <code className="browser-annotator__selector-pill">{pickedElement.selector}</code>
                  {pickedElement.widthPx !== undefined && pickedElement.heightPx !== undefined ? (
                    <span className="browser-annotator__dims-pill">
                      {pickedElement.widthPx}×{pickedElement.heightPx}
                    </span>
                  ) : null}
                </div>
                <pre className="browser-annotator__dom-preview">
                  {sanitizeDomSnippet(pickedElement.domSnippet) || `<${pickedElement.tagName} />`}
                </pre>
                <div className="browser-annotator__picked-actions">
                  <button
                    type="button"
                    className="browser-annotator__secondary-btn"
                    data-testid="browser-annotator-pin-picked-btn"
                    onClick={handlePinFromPickedElement}
                  >
                    <Pin {...ICON_PROPS} />
                    <span>Pin note</span>
                  </button>
                  <button
                    type="button"
                    className="browser-annotator__primary-btn"
                    data-testid="browser-annotator-send-selector-btn"
                    onClick={handleSendPickedSelector}
                  >
                    <Send {...ICON_PROPS} />
                    <span>Send selector to agent</span>
                  </button>
                </div>
              </div>
            ) : (
              <InstrumentEmpty
                icon={<Crosshair {...ICON_PROPS} />}
                title="No element picked yet"
                hint="Enable Pick element and click any target in the browser or preview stage to inspect its selector and sanitized DOM."
                action={
                  <button
                    type="button"
                    className="browser-annotator__secondary-btn"
                    onClick={handleTogglePickMode}
                  >
                    <Crosshair {...ICON_PROPS} />
                    <span>{mode === 'pick' ? 'Stop picking' : 'Start picking'}</span>
                  </button>
                }
              />
            )}
          </div>
        ) : (
          <div className="browser-annotator__panel">
            {pins.length > 0 ? (
              <div
                className="browser-annotator__filter-row"
                role="group"
                aria-label="Filter annotations by priority"
              >
                <button
                  type="button"
                  className="browser-annotator__filter-pill"
                  data-testid="browser-annotator-filter-all"
                  aria-label={`Filter all pins (${pins.length})`}
                  aria-pressed={priorityFilter === 'all'}
                  onClick={() => setPriorityFilter('all')}
                >
                  <span>All</span>
                  <span className="browser-annotator__filter-count">{pins.length}</span>
                </button>
                {BROWSER_PIN_PRIORITIES.map((priority) => {
                  const count = priorityCounts[priority];
                  if (count === 0 && priorityFilter !== priority) return null;
                  return (
                    <button
                      key={priority}
                      type="button"
                      className="browser-annotator__filter-pill"
                      data-testid={`browser-annotator-filter-${priority}`}
                      aria-label={`Filter ${priority} priority (${count})`}
                      aria-pressed={priorityFilter === priority}
                      onClick={() => setPriorityFilter(priority)}
                    >
                      <span
                        className="browser-annotator__priority-dot"
                        data-priority={priority}
                        aria-hidden="true"
                      />
                      <span>{PRIORITY_LABELS[priority]}</span>
                      <span className="browser-annotator__filter-count">{count}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {pins.length === 0 ? (
              <InstrumentEmpty
                icon={<MapPin {...ICON_PROPS} />}
                title="No DOM notes yet"
                hint="Click the stage above or add a pin to attach numbered feedback with selector breadcrumbs."
                action={
                  <button
                    type="button"
                    className="browser-annotator__secondary-btn"
                    onClick={handleDropQuickPin}
                  >
                    <Plus {...ICON_PROPS} />
                    <span>Drop first pin</span>
                  </button>
                }
              />
            ) : visiblePins.length === 0 ? (
              <div className="browser-annotator__filter-empty">
                <span>No {priorityFilter} priority notes.</span>
                <button
                  type="button"
                  className="browser-annotator__quiet-btn"
                  onClick={() => setPriorityFilter('all')}
                >
                  Show all
                </button>
              </div>
            ) : (
              <div className="browser-annotator__pin-list" data-testid="browser-annotator-pin-list">
                {visiblePins.map((pin) => {
                  const isSelected = selectedPinId === pin.id;
                  return (
                    <article
                      key={pin.id}
                      className="browser-annotator__pin-card"
                      data-testid={`browser-annotator-pin-card-${pin.number}`}
                      data-selected={isSelected ? 'true' : 'false'}
                      data-intent={pin.intent}
                      onClick={() => setSelectedPinId(pin.id)}
                    >
                      <div className="browser-annotator__pin-head">
                        <div className="browser-annotator__pin-head-left">
                          <span
                            className="browser-annotator__pin-badge"
                            data-intent={pin.intent}
                            data-priority={pin.priority}
                          >
                            {pin.number}
                          </span>
                          <span
                            className="browser-annotator__priority-chip"
                            data-priority={pin.priority}
                            aria-hidden="true"
                          >
                            <span
                              className="browser-annotator__priority-dot"
                              data-priority={pin.priority}
                            />
                            <span>{PRIORITY_LABELS[pin.priority]}</span>
                          </span>
                        </div>

                        <div className="browser-annotator__pin-actions">
                          <button
                            type="button"
                            className="browser-annotator__micro-btn"
                            aria-label={`Focus pin ${pin.number}`}
                            title="Jump to pin"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedPinId(pin.id);
                            }}
                          >
                            <ArrowUpRight {...ICON_PROPS} />
                          </button>
                          <button
                            type="button"
                            className="browser-annotator__micro-btn browser-annotator__micro-btn--danger"
                            data-testid={`browser-annotator-delete-pin-${pin.number}`}
                            aria-label={`Delete pin ${pin.number}`}
                            title="Delete pin"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeBrowserDomPin(pin.id);
                              if (selectedPinId === pin.id) setSelectedPinId(null);
                            }}
                          >
                            <Trash2 {...ICON_PROPS} />
                          </button>
                        </div>
                      </div>

                      <div className="browser-annotator__selector-row">
                        <code className="browser-annotator__selector-pill" title={pin.selector}>
                          {pin.selector}
                        </code>
                        <span className="browser-annotator__coords">
                          &lt;{pin.tagName}&gt; · {Math.round(pin.xPct)}%, {Math.round(pin.yPct)}%
                        </span>
                      </div>

                      <textarea
                        className="browser-annotator__note-input"
                        data-testid={`browser-annotator-note-input-${pin.number}`}
                        aria-label={`Note for pin ${pin.number}`}
                        placeholder="Describe the change, visual issue, or question..."
                        value={pin.note}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBrowserDomPin(pin.id, { note: e.target.value })}
                        rows={2}
                      />

                      <div
                        className="browser-annotator__pin-controls"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div
                          className="browser-annotator__pill-group"
                          role="group"
                          aria-label={`Pin ${pin.number} intent`}
                        >
                          {BROWSER_PIN_INTENTS.map((intent) => (
                            <button
                              key={intent}
                              type="button"
                              className="browser-annotator__intent-btn"
                              aria-pressed={pin.intent === intent}
                              onClick={() => updateBrowserDomPin(pin.id, { intent })}
                            >
                              {INTENT_LABELS[intent]}
                            </button>
                          ))}
                        </div>

                        <div
                          className="browser-annotator__pill-group"
                          role="group"
                          aria-label={`Pin ${pin.number} priority`}
                        >
                          {BROWSER_PIN_PRIORITIES.map((priority) => (
                            <button
                              key={priority}
                              type="button"
                              className="browser-annotator__priority-btn"
                              data-priority={priority}
                              aria-pressed={pin.priority === priority}
                              onClick={() => updateBrowserDomPin(pin.id, { priority })}
                            >
                              <span
                                className="browser-annotator__priority-dot"
                                data-priority={priority}
                                aria-hidden="true"
                              />
                              <span>{PRIORITY_LABELS[priority]}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {designEntries.length > 0 ? (
          <DesignAnnotationTray
            entries={designEntries}
            selectedIds={designSelectedIds}
            mode={designMode}
            onSelect={selectAnnotation}
            onRemove={removeAnnotation}
            onClear={clearAnnotations}
            onSendToChat={(selectedOnly) => {
              const res = sendAnnotationsToChat(selectedOnly);
              if (res.ok) {
                const count = selectedOnly ? designSelectedIds.length : designEntries.length;
                setStatusMessage(
                  `Sent ${count} design annotation${count === 1 ? '' : 's'} to thread`
                );
              }
            }}
          />
        ) : null}

        {grabError ? (
          <p
            className="browser-annotator__status-msg browser-annotator__status-msg--error"
            role="status"
            data-testid="browser-annotator-grab-error"
          >
            {grabError}
          </p>
        ) : null}
      </div>

      <footer className="browser-annotator__footer">
        <div className="browser-annotator__footer-meta">
          <div className="browser-annotator__footer-tools">
            <button
              type="button"
              className={`browser-annotator__toggle-btn${screenshotAttached ? ' browser-annotator__toggle-btn--active' : ''}`}
              data-testid="browser-annotator-screenshot-toggle"
              aria-pressed={screenshotAttached}
              onClick={handleToggleScreenshot}
            >
              <Camera {...ICON_PROPS} />
              <span>{screenshotAttached ? 'Screenshot attached' : 'Attach screenshot'}</span>
            </button>
            <button
              type="button"
              className="browser-annotator__toggle-btn"
              data-testid="browser-annotator-insert-draft-btn"
              disabled={pins.length === 0}
              onClick={() => handleDispatch(false)}
            >
              <FileInput {...ICON_PROPS} />
              <span>Insert draft</span>
            </button>
          </div>
          {statusMessage ? (
            <p
              className="browser-annotator__status-msg"
              role="status"
              data-testid="browser-annotator-status"
            >
              {statusMessage}
            </p>
          ) : null}
        </div>

        <div className="browser-annotator__footer-row">
          <button
            type="button"
            className="browser-annotator__quiet-btn"
            data-testid="browser-annotator-clear-pins-btn"
            disabled={pins.length === 0}
            onClick={handleClearAllPins}
          >
            Clear
          </button>
          <button
            type="button"
            className="browser-annotator__primary-btn"
            data-testid="browser-annotator-send-all-btn"
            disabled={pins.length === 0}
            onClick={() => handleDispatch(true)}
          >
            <Send {...ICON_PROPS} />
            <span>{sendCtaLabel}</span>
          </button>
        </div>
      </footer>
    </InstrumentShell>
  );
};

export default BrowserDomAnnotator;
