import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Ban,
  Columns2,
  GitCompareArrows,
  Globe,
  MessageSquare,
  PanelRight,
  Smartphone,
  Terminal,
} from 'lucide-react';
import {
  cancelSnapDrag,
  useSnapDragState,
  type SnapDragKind,
} from '../../lib/workbench/tabSnapDragStore';
import { useBrowserOverlayOcclusion } from '../../lib/browserOcclusion';
import { setBrowserDragPassthrough } from '../../lib/ipc';
import { BROWSER_DRAG_BOUNDS_EVENT } from '../views/browser/browserGeometry';
import { Icon } from '../ui/Icon';
import './snap-drag-overlay.css';

function kindIcon(kind: SnapDragKind) {
  switch (kind) {
    case 'thread':
      return MessageSquare;
    case 'terminal':
      return Terminal;
    case 'diffs':
      return GitCompareArrows;
    case 'browser':
      return Globe;
    case 'mobile':
      return Smartphone;
    case 'files':
    case 'agents':
      return PanelRight;
    default:
      return Columns2;
  }
}

/**
 * Single portal-mounted Windows Snap-style morphing ghost overlay shared across
 * Center Workbench, RightDock, and Left Sidebar thread drags. Never reflows
 * underlying ConPTY terminals or WebViews during drag.
 */
export const SnapDragOverlay: React.FC = () => {
  const snap = useSnapDragState();

  // Park native child WebView2 surfaces behind their freeze-frame DOM backdrop
  // while dragging so the morphing drop preview and floating tab always render on top.
  useBrowserOverlayOcclusion(snap.active, 'snap-drag-overlay');

  useEffect(() => {
    if (!snap.active) return undefined;
    void setBrowserDragPassthrough(true).catch(() => {});
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        cancelSnapDrag();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      void setBrowserDragPassthrough(false).catch(() => {});
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          window.dispatchEvent(new Event(BROWSER_DRAG_BOUNDS_EVENT));
        });
      }
    };
  }, [snap.active]);

  if (!snap.active || !snap.payload) return null;

  const target = snap.target;
  const isBlocked = Boolean(target && !target.allowed);
  const SourceIcon = kindIcon(snap.payload.kind);

  const overlay = (
    <div
      className="snap-drag-overlay"
      data-testid="snap-drag-overlay"
      data-source-surface={snap.payload.sourceSurface}
      data-drag-kind={snap.payload.kind}
      aria-live="polite"
    >
      {target ? (
        <div
          className={`snap-drag-overlay__preview${
            isBlocked ? ' snap-drag-overlay__preview--blocked' : ''
          }`}
          data-testid="snap-drag-preview"
          data-drop-surface={target.surface}
          data-drop-zone={target.zone}
          data-allowed={target.allowed ? 'true' : 'false'}
          style={{
            left: target.previewRect.left,
            top: target.previewRect.top,
            width: target.previewRect.width,
            height: target.previewRect.height,
          }}
        >
          <span
            className={`snap-drag-overlay__badge${
              isBlocked ? ' snap-drag-overlay__badge--blocked' : ''
            }`}
            data-testid="snap-drag-badge"
          >
            {isBlocked ? <Icon icon={Ban} size="xs" /> : null}
            <span>{target.label}</span>
          </span>
        </div>
      ) : null}

      {snap.pointerX > 0 || snap.pointerY > 0 ? (
        <div
          className={`snap-drag-overlay__cursor-pill${
            isBlocked
              ? ' snap-drag-overlay__cursor-pill--blocked'
              : target?.allowed
                ? ' snap-drag-overlay__cursor-pill--snapped'
                : ''
          }`}
          data-testid="snap-drag-cursor-pill"
          style={{
            transform: `translate3d(${Math.round(snap.pointerX - 18)}px, ${Math.round(snap.pointerY - 16)}px, 0)`,
          }}
        >
          <span className="snap-drag-overlay__cursor-icon" aria-hidden="true">
            <Icon icon={isBlocked ? Ban : SourceIcon} size="xs" />
          </span>
          <span className="snap-drag-overlay__cursor-title">{snap.payload.title}</span>
          {target ? (
            <span
              className={`snap-drag-overlay__cursor-hint${
                isBlocked ? ' snap-drag-overlay__cursor-hint--blocked' : ''
              }`}
            >
              {target.label}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(overlay, document.body);
  }
  return overlay;
};
