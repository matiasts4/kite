import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GripVertical, Maximize2, Minimize2, Minus, PanelBottomClose, Plus, X } from 'lucide-react';
import './terminal-ux.css';

export interface FloatingTerminalTab {
  id: string;
  title: string;
  cwd?: string | null;
  sessionId?: string | null;
}

export interface FloatRect { left: number; top: number; width: number; height: number; }

export const FLOAT_DEFAULT_WIDTH = 780;
export const FLOAT_DEFAULT_HEIGHT = 440;
export const FLOAT_MIN_WIDTH = 420;
export const FLOAT_MIN_HEIGHT = 280;
export const FLOAT_VIEWPORT_MARGIN = 12;
export const FLOAT_BOTTOM_CLEARANCE = 38;

export function clampFloatRect(rect: FloatRect, viewport: { width: number; height: number }): FloatRect {
  const maxWidth = Math.max(240, viewport.width - FLOAT_VIEWPORT_MARGIN * 2);
  const maxHeight = Math.max(180, viewport.height - FLOAT_VIEWPORT_MARGIN - FLOAT_BOTTOM_CLEARANCE);
  const minWidth = Math.min(FLOAT_MIN_WIDTH, maxWidth);
  const minHeight = Math.min(FLOAT_MIN_HEIGHT, maxHeight);
  const width = Math.min(Math.max(rect.width, minWidth), maxWidth);
  const height = Math.min(Math.max(rect.height, minHeight), maxHeight);
  const maxLeft = Math.max(FLOAT_VIEWPORT_MARGIN, viewport.width - width - FLOAT_VIEWPORT_MARGIN);
  const maxTop = Math.max(FLOAT_VIEWPORT_MARGIN, viewport.height - height - FLOAT_BOTTOM_CLEARANCE);
  return {
    left: Math.min(Math.max(rect.left, FLOAT_VIEWPORT_MARGIN), maxLeft),
    top: Math.min(Math.max(rect.top, FLOAT_VIEWPORT_MARGIN), maxTop),
    width,
    height,
  };
}

const getViewportSize = () => ({
  width: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280,
  height: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800,
});

function getInitialRect(el: HTMLElement | null): FloatRect {
  const vp = getViewportSize();
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  const width = Math.min(FLOAT_DEFAULT_WIDTH, Math.max(240, vp.width - FLOAT_VIEWPORT_MARGIN * 2));
  const height = Math.min(FLOAT_DEFAULT_HEIGHT, Math.max(180, vp.height - FLOAT_VIEWPORT_MARGIN - FLOAT_BOTTOM_CLEARANCE));
  return {
    left: Math.max(FLOAT_VIEWPORT_MARGIN, vp.width - width - 16),
    top: Math.max(FLOAT_VIEWPORT_MARGIN, vp.height - height - FLOAT_BOTTOM_CLEARANCE),
    width,
    height,
  };
}

const isInteractiveHeaderTarget = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  Boolean(target.closest('button, [role="tab"], input, select, textarea, a, .term-ux-float__tab-close, .term-ux-float__actions'));

type InteractionState =
  | { kind: 'drag'; startX: number; startY: number; startRect: FloatRect }
  | { kind: 'resize'; corner: 'nw' | 'sw'; startX: number; startY: number; startRect: FloatRect };

const setInert = (el: HTMLElement | null, inert: boolean) => {
  if (el) (el as HTMLElement & { inert?: boolean }).inert = inert;
};

export interface FloatingTerminalDrawerProps {
  tabs: readonly FloatingTerminalTab[];
  activeTabId: string | null;
  open?: boolean;
  defaultOpen?: boolean;
  minimized?: boolean;
  maximized?: boolean;
  defaultMaximized?: boolean;
  enableGlobalHotkey?: boolean;
  keepMountedWhenClosed?: boolean;
  onOpenChange?: (open: boolean) => void;
  onMinimizedChange?: (minimized: boolean) => void;
  onMaximizedChange?: (maximized: boolean) => void;
  onSelectTab: (tabId: string) => void;
  onNewTab?: () => void;
  onCloseTab?: (tabId: string) => void;
  onDockToCenter?: (tab: FloatingTerminalTab | null) => void;
  renderPane: (tab: FloatingTerminalTab) => React.ReactNode;
}

export const FloatingTerminalDrawer: React.FC<FloatingTerminalDrawerProps> = ({
  tabs,
  activeTabId,
  open: controlledOpen,
  defaultOpen = false,
  minimized: controlledMinimized,
  maximized: controlledMaximized,
  defaultMaximized = false,
  enableGlobalHotkey = true,
  keepMountedWhenClosed = false,
  onOpenChange,
  onMinimizedChange,
  onMaximizedChange,
  onSelectTab,
  onNewTab,
  onCloseTab,
  onDockToCenter,
  renderPane,
}) => {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const [internalMinimized, setInternalMinimized] = useState(false);
  const [internalMaximized, setInternalMaximized] = useState(defaultMaximized);
  const [hasOpened, setHasOpened] = useState(controlledOpen ?? defaultOpen);
  const [rect, setRect] = useState<FloatRect | null>(null);
  const [interactionKind, setInteractionKind] = useState<'drag' | 'resize' | null>(null);

  const asideRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const paneRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const interactionRef = useRef<InteractionState | null>(null);

  const isOpen = controlledOpen ?? internalOpen;
  const isMinimized = controlledMinimized ?? internalMinimized;
  const isMaximized = controlledMaximized ?? internalMaximized;

  useEffect(() => {
    if (isOpen && !hasOpened) setHasOpened(true);
  }, [isOpen, hasOpened]);

  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );

  const setMinimized = useCallback(
    (next: boolean) => {
      if (controlledMinimized === undefined) setInternalMinimized(next);
      onMinimizedChange?.(next);
    },
    [controlledMinimized, onMinimizedChange],
  );

  const setMaximized = useCallback(
    (next: boolean) => {
      if (controlledMaximized === undefined) setInternalMaximized(next);
      onMaximizedChange?.(next);
    },
    [controlledMaximized, onMaximizedChange],
  );

  useEffect(() => {
    if (!enableGlobalHotkey) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        if (isOpen && isMinimized) setMinimized(false);
        else setOpen(!isOpen);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enableGlobalHotkey, isOpen, isMinimized, setOpen, setMinimized]);

  useEffect(() => {
    if (!keepMountedWhenClosed) return;
    setInert(asideRef.current, !isOpen);
    setInert(bodyRef.current, !isOpen || isMinimized);
    const currentActiveId = tabs.find((t) => t.id === activeTabId)?.id ?? tabs[0]?.id ?? null;
    for (const tab of tabs) {
      setInert(paneRefs.current.get(tab.id) ?? null, !isOpen || isMinimized || tab.id !== currentActiveId);
    }
  }, [keepMountedWhenClosed, tabs, activeTabId, isOpen, isMinimized, hasOpened]);

  useEffect(() => {
    const handleResize = () => setRect((prev) => (prev ? clampFloatRect(prev, getViewportSize()) : null));
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const active = interactionRef.current;
      if (!active) return;
      const vp = getViewportSize();
      const dx = event.clientX - active.startX;
      const dy = event.clientY - active.startY;
      if (active.kind === 'drag') {
        setRect(clampFloatRect({ ...active.startRect, left: active.startRect.left + dx, top: active.startRect.top + dy }, vp));
        return;
      }
      const startRight = active.startRect.left + active.startRect.width;
      const maxWidth = Math.max(240, startRight - FLOAT_VIEWPORT_MARGIN);
      const width = Math.min(Math.max(active.startRect.width - dx, Math.min(FLOAT_MIN_WIDTH, maxWidth)), maxWidth);
      const left = startRight - width;
      if (active.corner === 'nw') {
        const startBottom = active.startRect.top + active.startRect.height;
        const maxHeight = Math.max(180, startBottom - FLOAT_VIEWPORT_MARGIN);
        const height = Math.min(Math.max(active.startRect.height - dy, Math.min(FLOAT_MIN_HEIGHT, maxHeight)), maxHeight);
        setRect(clampFloatRect({ left, top: startBottom - height, width, height }, vp));
      } else {
        const maxHeight = Math.max(180, vp.height - FLOAT_BOTTOM_CLEARANCE - active.startRect.top);
        const height = Math.min(Math.max(active.startRect.height + dy, Math.min(FLOAT_MIN_HEIGHT, maxHeight)), maxHeight);
        setRect(clampFloatRect({ left, top: active.startRect.top, width, height }, vp));
      }
    };
    const stopInteraction = () => {
      if (!interactionRef.current) return;
      interactionRef.current = null;
      setInteractionKind(null);
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopInteraction);
    window.addEventListener('pointercancel', stopInteraction);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopInteraction);
      window.removeEventListener('pointercancel', stopInteraction);
    };
  }, []);

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || isMaximized || isInteractiveHeaderTarget(event.target)) return;
    event.preventDefault();
    const startRect = rect ?? getInitialRect(asideRef.current);
    interactionRef.current = { kind: 'drag', startX: event.clientX, startY: event.clientY, startRect };
    setInteractionKind('drag');
  };

  const startResize = (corner: 'nw' | 'sw') => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || isMaximized || isMinimized) return;
    event.preventDefault();
    event.stopPropagation();
    const startRect = rect ?? getInitialRect(asideRef.current);
    interactionRef.current = { kind: 'resize', corner, startX: event.clientX, startY: event.clientY, startRect };
    setInteractionKind('resize');
  };

  const handleHeaderDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (isInteractiveHeaderTarget(event.target)) return;
    if (isMinimized) setMinimized(false);
    setMaximized(!isMaximized);
  };

  if (!keepMountedWhenClosed && !isOpen) return null;
  if (keepMountedWhenClosed && !hasOpened && !isOpen) return null;

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null;
  const className = [
    'term-ux-float',
    !isOpen ? 'term-ux-float--hidden' : '',
    isMinimized ? 'term-ux-float--minimized' : '',
    isMaximized && !isMinimized ? 'term-ux-float--maximized' : '',
    interactionKind === 'drag' ? 'term-ux-float--dragging' : '',
    interactionKind === 'resize' ? 'term-ux-float--resizing' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const inlineStyle: React.CSSProperties | undefined =
    rect && !isMaximized
      ? isMinimized
        ? { left: rect.left, top: rect.top, right: 'auto', bottom: 'auto' }
        : { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: 'auto', bottom: 'auto' }
      : undefined;

  return (
    <aside
      ref={asideRef}
      role="region"
      aria-label="Floating terminal drawer"
      aria-hidden={!isOpen || undefined}
      className={className}
      style={inlineStyle}
      data-open={isOpen ? 'true' : 'false'}
      data-minimized={isMinimized ? 'true' : 'false'}
      data-maximized={isMaximized && !isMinimized ? 'true' : 'false'}
    >
      {!isMaximized && !isMinimized ? (
        <>
          <button
            type="button"
            className="term-ux-float__resize-handle term-ux-float__resize-handle--nw"
            aria-label="Resize floating terminal from top left"
            tabIndex={-1}
            onPointerDown={startResize('nw')}
          />
          <button
            type="button"
            className="term-ux-float__resize-handle term-ux-float__resize-handle--sw"
            aria-label="Resize floating terminal from bottom left"
            tabIndex={-1}
            onPointerDown={startResize('sw')}
          />
        </>
      ) : null}

      <div
        className="term-ux-float__header"
        data-drag-handle="true"
        onPointerDown={startDrag}
        onDoubleClick={handleHeaderDoubleClick}
      >
        <span className="term-ux-float__grip" aria-hidden="true">
          <GripVertical size={12} />
        </span>

        <div role="tablist" aria-label="Floating terminal tabs" className="term-ux-float__tabs">
          {tabs.map((tab) => {
            const isActive = activeTab?.id === tab.id;
            return (
              <div key={tab.id} className="term-ux-float__tab" data-active={isActive ? 'true' : 'false'}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className="term-ux-float__tab-trigger"
                  onClick={() => {
                    onSelectTab(tab.id);
                    if (isMinimized) setMinimized(false);
                  }}
                >
                  {tab.title}
                </button>
                {onCloseTab ? (
                  <button
                    type="button"
                    className="term-ux-float__tab-close"
                    aria-label={`Close ${tab.title}`}
                    onClick={() => onCloseTab(tab.id)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            );
          })}
          {onNewTab ? (
            <button
              type="button"
              className="term-ux-icon-btn"
              aria-label="New floating terminal tab"
              title="New terminal tab"
              onClick={onNewTab}
            >
              <Plus size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {activeTab?.cwd ? (
          <span className="term-ux-float__cwd" title={activeTab.cwd} aria-label="Current working directory">
            {activeTab.cwd}
          </span>
        ) : null}

        <div className="term-ux-float__actions">
          {onDockToCenter ? (
            <button
              type="button"
              className="term-ux-icon-btn"
              aria-label="Dock to Center"
              title="Dock to Center"
              onClick={() => onDockToCenter(activeTab)}
            >
              <PanelBottomClose size={14} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="term-ux-icon-btn"
            aria-label={isMinimized ? 'Restore floating terminal' : 'Minimize floating terminal'}
            title={isMinimized ? 'Restore' : 'Minimize'}
            onClick={() => setMinimized(!isMinimized)}
          >
            {isMinimized ? <Maximize2 size={14} aria-hidden="true" /> : <Minus size={14} aria-hidden="true" />}
          </button>
          {!isMinimized ? (
            <button
              type="button"
              className="term-ux-icon-btn"
              aria-label={isMaximized ? 'Restore floating terminal size' : 'Maximize floating terminal'}
              title={isMaximized ? 'Restore size' : 'Maximize'}
              onClick={() => setMaximized(!isMaximized)}
            >
              {isMaximized ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
            </button>
          ) : null}
          <button
            type="button"
            className="term-ux-icon-btn"
            aria-label="Close floating terminal"
            title="Close (Ctrl+Alt+A)"
            onClick={() => setOpen(false)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {keepMountedWhenClosed ? (
        <div
          ref={bodyRef}
          className={`term-ux-float__body${isMinimized ? ' term-ux-float__body--hidden' : ''}`}
          aria-hidden={!isOpen || isMinimized || undefined}
        >
          {tabs.map((tab) => {
            const isActive = activeTab?.id === tab.id;
            return (
              <div
                key={tab.id}
                ref={(el) => {
                  if (el) paneRefs.current.set(tab.id, el);
                  else paneRefs.current.delete(tab.id);
                }}
                className="term-ux-float__pane"
                data-active={isActive ? 'true' : 'false'}
                aria-hidden={!isActive || undefined}
              >
                {renderPane(tab)}
              </div>
            );
          })}
        </div>
      ) : !isMinimized ? (
        <div ref={bodyRef} className="term-ux-float__body">
          {activeTab ? renderPane(activeTab) : null}
        </div>
      ) : null}
    </aside>
  );
};
