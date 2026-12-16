import React, { Suspense, lazy, useCallback, useEffect, useId, useState } from 'react';
import { X } from 'lucide-react';
import {
  MOD_OVERLAY_CLOSE_EVENT,
  MOD_OVERLAY_OPEN_EVENT,
} from '../../lib/mods/modIntentDispatcher';
import {
  MOD_OVERLAY_MAX_HEIGHT_PX,
  MOD_OVERLAY_MAX_WIDTH_PX,
  MOD_OVERLAY_MIN_HEIGHT_PX,
  MOD_OVERLAY_MIN_WIDTH_PX,
  type ModOverlayAnchor,
  type ModOverlayKind,
} from '../../lib/mods/modTypes';
import type { ModRuntimeDataContext } from './DeclarativeModRenderer';
import { RegionModHost } from './RegionModHost';
import type { ModWidgetAction } from '../../lib/mods/modTypes';
import './mod-overlay-host.css';

const LazySidecarPanelView = lazy(() =>
  import('../views/SidecarPanelView').then((m) => ({
    default: m.SidecarPanelView,
  }))
);

const LazyMcpAppFrame = lazy(() =>
  import('../views/plugins/McpAppFrame').then((m) => ({
    default: m.McpAppFrame,
  }))
);

export interface ModOverlayOpenSpec {
  overlayId?: string;
  modId?: string;
  pluginSidecarId?: string;
  viewPath?: string;
  mcpServerName?: string;
  mcpResourceUri?: string;
  mcpToolName?: string;
  title?: string;
  kind?: ModOverlayKind;
  widthPx?: number;
  heightPx?: number;
  anchor?: ModOverlayAnchor;
  closeOnBackdrop?: boolean;
  sourceModId?: string;
}

export interface ModOverlayHostProps {
  workspaceId?: string | null;
  threadId?: string | null;
  modRuntimeData?: ModRuntimeDataContext;
  onModAction?: (action: ModWidgetAction) => void;
  onOpenFile?: (relativePath: string, line?: number) => void;
}

function clampDim(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function resolveDefaultTitle(spec: ModOverlayOpenSpec): string {
  if (spec.title?.trim()) return spec.title.trim();
  if (spec.modId) return spec.modId;
  if (spec.pluginSidecarId) return spec.pluginSidecarId;
  if (spec.mcpServerName) return spec.mcpServerName;
  return 'Extension Overlay';
}

/**
 * Programmatically opens the Studio Mod/Plugin Overlay Host with the given spec.
 */
export function openModOverlay(spec: ModOverlayOpenSpec): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ModOverlayOpenSpec>(MOD_OVERLAY_OPEN_EVENT, { detail: spec }));
}

/**
 * Programmatically closes the active Studio Mod/Plugin Overlay.
 */
export function closeModOverlay(overlayId?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(MOD_OVERLAY_CLOSE_EVENT, { detail: { overlayId } }));
}

export const ModOverlayHost: React.FC<ModOverlayHostProps> = ({
  workspaceId = null,
  threadId = null,
  modRuntimeData,
  onModAction,
  onOpenFile,
}) => {
  const [activeSpec, setActiveSpec] = useState<ModOverlayOpenSpec | null>(null);
  const titleId = useId();

  const handleClose = useCallback(() => {
    setActiveSpec(null);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<ModOverlayOpenSpec | undefined>).detail;
      if (!detail) return;
      if (!detail.modId && !detail.pluginSidecarId && !detail.mcpServerName) return;
      setActiveSpec(detail);
    };

    const onClose = (event: Event) => {
      const detail = (event as CustomEvent<{ overlayId?: string } | undefined>).detail;
      setActiveSpec((prev) => {
        if (!prev) return null;
        if (detail?.overlayId && prev.overlayId && detail.overlayId !== prev.overlayId) {
          return prev;
        }
        return null;
      });
    };

    window.addEventListener(MOD_OVERLAY_OPEN_EVENT, onOpen);
    window.addEventListener(MOD_OVERLAY_CLOSE_EVENT, onClose);
    return () => {
      window.removeEventListener(MOD_OVERLAY_OPEN_EVENT, onOpen);
      window.removeEventListener(MOD_OVERLAY_CLOSE_EVENT, onClose);
    };
  }, []);

  useEffect(() => {
    if (!activeSpec || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSpec, handleClose]);

  if (!activeSpec) return null;

  const kind: ModOverlayKind = activeSpec.kind === 'popup' ? 'popup' : 'dialog';
  const anchor: ModOverlayAnchor =
    activeSpec.anchor ?? (kind === 'popup' ? 'right' : 'center');
  const widthPx = clampDim(
    activeSpec.widthPx,
    MOD_OVERLAY_MIN_WIDTH_PX,
    MOD_OVERLAY_MAX_WIDTH_PX,
    kind === 'popup' ? 420 : 640
  );
  const heightPx = clampDim(
    activeSpec.heightPx,
    MOD_OVERLAY_MIN_HEIGHT_PX,
    MOD_OVERLAY_MAX_HEIGHT_PX,
    kind === 'popup' ? 480 : 520
  );
  const closeOnBackdrop = activeSpec.closeOnBackdrop !== false;
  const title = resolveDefaultTitle(activeSpec);

  const panelStyle = {
    '--overlay-width': `${widthPx}px`,
    '--overlay-height': `${heightPx}px`,
  } as React.CSSProperties;

  return (
    <div
      className={`kite-mod-overlay-backdrop kite-mod-overlay-backdrop--${anchor}`}
      data-testid="mod-overlay-backdrop"
      onClick={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) {
          handleClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-overlay-kind={kind}
        data-overlay-anchor={anchor}
        className={`kite-mod-overlay-panel kite-mod-overlay-panel--${kind}`}
        style={panelStyle}
      >
        <div className="kite-mod-overlay-header">
          <h2 id={titleId} className="kite-mod-overlay-title">
            {title}
          </h2>
          <button
            type="button"
            className="kite-mod-overlay-close"
            onClick={handleClose}
            aria-label="Close overlay"
          >
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="kite-mod-overlay-body">
          {activeSpec.pluginSidecarId ? (
            <Suspense fallback={<div className="kite-mod-overlay-fallback">Loading sidecar…</div>}>
              <LazySidecarPanelView
                sidecarId={activeSpec.pluginSidecarId}
                viewPath={activeSpec.viewPath}
                title={title}
                workspaceId={workspaceId}
                selectedThreadId={threadId}
                onOpenFileInEditor={onOpenFile}
              />
            </Suspense>
          ) : activeSpec.mcpServerName ? (
            <Suspense fallback={<div className="kite-mod-overlay-fallback">Loading MCP app…</div>}>
              <LazyMcpAppFrame
                serverName={activeSpec.mcpServerName}
                resourceUri={
                  activeSpec.mcpResourceUri ||
                  (activeSpec.mcpToolName
                    ? `ui://${activeSpec.mcpServerName}/${activeSpec.mcpToolName}`
                    : `ui://${activeSpec.mcpServerName}`)
                }
                toolName={activeSpec.mcpToolName}
                title={title}
                mode="dock"
                workspaceId={workspaceId}
              />
            </Suspense>
          ) : activeSpec.modId ? (
            <RegionModHost
              region="right-dock"
              modId={activeSpec.modId}
              data={modRuntimeData}
              onAction={onModAction}
              workspaceId={workspaceId}
              threadId={threadId}
              onOpenFile={onOpenFile}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
};
