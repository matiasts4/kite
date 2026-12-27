import { useSyncExternalStore } from 'react';

export type SnapDragSourceSurface = 'center' | 'right-dock' | 'sidebar';

export type SnapDragKind =
  | 'thread'
  | 'terminal'
  | 'diffs'
  | 'browser'
  | 'mobile'
  | 'editor'
  | 'files'
  | 'subagent'
  | 'agents'
  | 'panel';

export type SnapDropSurface = 'center' | 'right-dock';

export type SnapDropZone =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'center'
  | 'tab-bar'
  | 'dock-tab'
  | 'dock-split-bottom';

export interface SnapRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SnapDragPayload {
  kind: SnapDragKind;
  sourceSurface: SnapDragSourceSurface;
  title: string;
  tabId?: string;
  groupId?: string;
  threadId?: string;
  terminalSessionId?: string;
  terminalEngine?: string;
  workspaceId?: string | null;
  diffPath?: string;
  diffStaged?: boolean;
  /** Optional metadata to suppress no-op self-target highlights. */
  isOnlyTabInSourceGroup?: boolean;
  /** True when initiated from RightDock's bottom secondary split header so dropping onto the top header promotes it. */
  fromSplitSecondary?: boolean;
}

export interface SnapTargetResolution {
  surface: SnapDropSurface;
  zone: SnapDropZone;
  groupId?: string;
  scopeKey?: string;
  previewRect: SnapRect;
  allowed: boolean;
  label: string;
}

export interface SnapDragState {
  active: boolean;
  payload: SnapDragPayload | null;
  pointerX: number;
  pointerY: number;
  target: SnapTargetResolution | null;
}

export interface SnapDropZonePolicy {
  allowed: boolean;
  label: string;
}

export const SNAP_EDGE_THRESHOLD = 0.3;
export const DOCK_DETACH_VERTICAL_THRESHOLD_PX = 26;
export const RIGHT_DOCK_REVEAL_EDGE_PX = 56;

const INITIAL_STATE: SnapDragState = {
  active: false,
  payload: null,
  pointerX: 0,
  pointerY: 0,
  target: null,
};

let currentState: SnapDragState = INITIAL_STATE;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getSnapDragState(): SnapDragState {
  return currentState;
}

export function subscribeSnapDrag(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSnapDragState(): SnapDragState {
  return useSyncExternalStore(subscribeSnapDrag, getSnapDragState, getSnapDragState);
}

/**
 * Pure placement policy mapping a dragged tab/thread kind onto a target surface.
 * Matches the locked product matrix:
 * - `terminal` and `diffs` move bidirectionally between Center Workbench and RightDock.
 * - `thread` and `browser` stay strictly inside Center Workbench (blocked on RightDock).
 * - `files` stays in RightDock; `editor`/`subagent`/`panel` stay in Center Workbench.
 * - `agents` stays anchored in RightDock.
 */
export function evaluateSnapTarget(
  payload: Pick<SnapDragPayload, 'kind' | 'sourceSurface'>,
  surface: SnapDropSurface,
  zone: SnapDropZone,
): SnapDropZonePolicy {
  const { kind, sourceSurface } = payload;

  if (surface === 'right-dock') {
    if (kind === 'thread') {
      return { allowed: false, label: 'Threads stay in Center Workbench' };
    }
    if (kind === 'browser') {
      return { allowed: false, label: 'Browser stays in Center Workbench' };
    }
    if (kind === 'editor' || kind === 'subagent' || kind === 'panel') {
      return { allowed: false, label: 'Stays in Center Workbench' };
    }
    if (zone === 'dock-split-bottom') {
      return {
        allowed: true,
        label: sourceSurface === 'right-dock' ? 'Split Right Dock' : 'Move & Split Right Dock',
      };
    }
    return {
      allowed: true,
      label: sourceSurface === 'right-dock' ? 'Move to Right Dock' : 'Move to Right Dock',
    };
  }

  // Target surface is Center Workbench
  if (kind === 'agents') {
    return { allowed: false, label: 'Agents stays anchored in Right Dock' };
  }
  if (kind === 'files') {
    return { allowed: false, label: 'Files stays in Right Dock' };
  }

  if (zone === 'tab-bar') {
    if (kind === 'thread' && sourceSurface === 'sidebar') {
      return { allowed: true, label: 'Fuse Thread' };
    }
    return {
      allowed: true,
      label: sourceSurface === 'right-dock' ? 'Move to Center' : 'Move to Tab Bar',
    };
  }

  if (zone === 'center') {
    if (kind === 'thread' && sourceSurface === 'sidebar') {
      return { allowed: true, label: 'Fuse Thread' };
    }
    return {
      allowed: true,
      label: sourceSurface === 'right-dock' ? 'Move to Center' : 'Move to Pane',
    };
  }

  const edgeLabel =
    zone === 'left'
      ? 'Split Left'
      : zone === 'right'
        ? 'Split Right'
        : zone === 'top'
          ? 'Split Top'
          : 'Split Bottom';
  if (kind === 'thread' && sourceSurface === 'sidebar') {
    return { allowed: true, label: `Fuse & ${edgeLabel}` };
  }
  return { allowed: true, label: edgeLabel };
}

/** Computes the Windows Snap-style preview rectangle inset cleanly inside a target rect. */
export function computeSnapPreviewRect(
  rect: SnapRect,
  zone: SnapDropZone,
  inset = 4,
): SnapRect {
  const safeLeft = Number.isFinite(rect.left) ? rect.left : 0;
  const safeTop = Number.isFinite(rect.top) ? rect.top : 0;
  const safeWidth = Math.max(0, Number.isFinite(rect.width) ? rect.width : 0);
  const safeHeight = Math.max(0, Number.isFinite(rect.height) ? rect.height : 0);

  const innerW = Math.max(0, safeWidth - inset * 2);
  const innerH = Math.max(0, safeHeight - inset * 2);

  switch (zone) {
    case 'left':
      return {
        left: safeLeft + inset,
        top: safeTop + inset,
        width: Math.max(0, Math.round(safeWidth / 2) - inset),
        height: innerH,
      };
    case 'right': {
      const halfW = Math.max(0, Math.round(safeWidth / 2) - inset);
      return {
        left: safeLeft + safeWidth - inset - halfW,
        top: safeTop + inset,
        width: halfW,
        height: innerH,
      };
    }
    case 'top':
      return {
        left: safeLeft + inset,
        top: safeTop + inset,
        width: innerW,
        height: Math.max(0, Math.round(safeHeight / 2) - inset),
      };
    case 'bottom':
    case 'dock-split-bottom': {
      const halfH = Math.max(0, Math.round(safeHeight / 2) - inset);
      return {
        left: safeLeft + inset,
        top: safeTop + safeHeight - inset - halfH,
        width: innerW,
        height: halfH,
      };
    }
    case 'tab-bar':
    case 'dock-tab':
      return {
        left: safeLeft + inset,
        top: safeTop + inset,
        width: innerW,
        height: Math.max(24, innerH),
      };
    case 'center':
    default:
      return {
        left: safeLeft + inset,
        top: safeTop + inset,
        width: innerW,
        height: innerH,
      };
  }
}

export function resolveCenterSnapZone(
  clientX: number,
  clientY: number,
  rect: SnapRect,
): 'left' | 'right' | 'top' | 'bottom' | 'center' {
  if (rect.width <= 0 || rect.height <= 0 || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    return 'center';
  }
  const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));

  // Give top/bottom horizontal splits an unambiguous central band so narrow or
  // tall panes split top/bottom just as effortlessly as left/right.
  if (nx >= 0.22 && nx <= 0.78) {
    if (ny < SNAP_EDGE_THRESHOLD) return 'top';
    if (1 - ny < SNAP_EDGE_THRESHOLD) return 'bottom';
  }

  const candidates: Array<{ zone: 'left' | 'right' | 'top' | 'bottom'; dist: number }> = [
    { zone: 'left', dist: nx },
    { zone: 'right', dist: 1 - nx },
    { zone: 'top', dist: ny },
    { zone: 'bottom', dist: 1 - ny },
  ];
  candidates.sort((a, b) => a.dist - b.dist);
  return candidates[0].dist < SNAP_EDGE_THRESHOLD ? candidates[0].zone : 'center';
}

function pointInRect(x: number, y: number, rect: SnapRect): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    x >= rect.left &&
    x <= rect.left + rect.width &&
    y >= rect.top &&
    y <= rect.top + rect.height
  );
}

function normalizeRect(el: Element): SnapRect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/**
 * Hit-tests the current DOM for the active snap drop target in viewport coordinates.
 * Works identically for HTML5 drag (`dragover`) and pointer drag (`pointermove`).
 */
export function resolveSnapTargetAtPoint(
  payload: SnapDragPayload,
  clientX: number,
  clientY: number,
  root: ParentNode = document,
): SnapTargetResolution | null {
  // 1. Check RightDock first because it sits flush beside Center Workbench.
  const dockEl = root.querySelector<HTMLElement>('[data-testid="app-browser-sidebar"]');
  if (dockEl && dockEl.getAttribute('aria-hidden') !== 'true') {
    const dockRect = normalizeRect(dockEl);
    if (pointInRect(clientX, clientY, dockRect)) {
      const scopeKey = dockEl.dataset.scopeKey || undefined;
      const headerEl = dockEl.querySelector<HTMLElement>('.side-panel-header');
      const headerRect = headerEl ? normalizeRect(headerEl) : null;
      const isOverHeader = headerRect ? pointInRect(clientX, clientY, headerRect) : false;

      if (payload.sourceSurface === 'right-dock' && !payload.fromSplitSecondary && isOverHeader) {
        return null;
      }

      const dockTabsCount = Number(dockEl.dataset.dockTabCount ?? '1');
      const canSplitDockBody =
        !isOverHeader &&
        dockEl.getBoundingClientRect().width > 0 &&
        (typeof window === 'undefined' || window.innerWidth > 960) &&
        dockTabsCount >= 1 &&
        payload.sourceSurface !== 'right-dock';

      const pageEl = dockEl.querySelector<HTMLElement>('.app-browser-sidebar__page');
      const pageRect = pageEl ? normalizeRect(pageEl) : dockRect;
      const isLowerHalf =
        canSplitDockBody &&
        pageRect.height > 0 &&
        clientY >= pageRect.top + pageRect.height * 0.45;

      const zone: SnapDropZone = isLowerHalf ? 'dock-split-bottom' : 'dock-tab';
      const policy = evaluateSnapTarget(payload, 'right-dock', zone);
      const previewSourceRect = !policy.allowed
        ? dockRect
        : isLowerHalf
          ? pageRect
          : headerRect && isOverHeader
            ? headerRect
            : pageRect;
      const previewRect = !policy.allowed
        ? computeSnapPreviewRect(dockRect, 'center', 4)
        : computeSnapPreviewRect(previewSourceRect, zone, 4);

      return {
        surface: 'right-dock',
        zone,
        scopeKey,
        previewRect,
        allowed: policy.allowed,
        label: policy.label,
      };
    }
  }

  // 1b. If RightDock is collapsed/hidden, allow snapping transferable Center tabs
  // (`terminal` / `diffs`) against the right viewport edge to open & move into RightDock.
  if (
    (!dockEl || dockEl.getAttribute('aria-hidden') === 'true') &&
    payload.sourceSurface === 'center' &&
    typeof window !== 'undefined' &&
    window.innerWidth > 200 &&
    clientX >= window.innerWidth - RIGHT_DOCK_REVEAL_EDGE_PX
  ) {
    const policy = evaluateSnapTarget(payload, 'right-dock', 'dock-tab');
    if (policy.allowed) {
      const revealWidth = Math.min(352, Math.max(240, Math.round(window.innerWidth * 0.28)));
      return {
        surface: 'right-dock',
        zone: 'dock-tab',
        previewRect: {
          left: Math.max(8, window.innerWidth - revealWidth - 4),
          top: 40,
          width: revealWidth,
          height: Math.max(120, window.innerHeight - 70),
        },
        allowed: true,
        label: 'Open & Move to Right Dock',
      };
    }
  }

  // 2. Check Center Workbench groups and tab strips.
  const groups = root.querySelectorAll<HTMLElement>('.workbench-group[data-group-id]');
  for (const groupEl of groups) {
    if (groupEl.closest('[aria-hidden="true"]')) continue;
    const groupRect = normalizeRect(groupEl);
    if (!pointInRect(clientX, clientY, groupRect)) continue;

    const groupId = groupEl.dataset.groupId || undefined;
    const stripEl = groupEl.querySelector<HTMLElement>('.workbench-tab-strip');
    const stripRect = stripEl ? normalizeRect(stripEl) : null;
    if (stripRect && pointInRect(clientX, clientY, stripRect)) {
      const policy = evaluateSnapTarget(payload, 'center', 'tab-bar');
      return {
        surface: 'center',
        zone: 'tab-bar',
        groupId,
        previewRect: computeSnapPreviewRect(stripRect, 'tab-bar', 3),
        allowed: policy.allowed,
        label: policy.label,
      };
    }

    const contentEl =
      groupEl.querySelector<HTMLElement>(`[data-testid="workbench-group-content-${groupId}"]`) ??
      groupEl;
    const rawContentRect = normalizeRect(contentEl);
    const contentRect =
      rawContentRect.width > 0 && rawContentRect.height > 0 ? rawContentRect : groupRect;
    const isEmptyGroup = groupEl.dataset.tabCount === '0';
    const zone = isEmptyGroup ? 'center' : resolveCenterSnapZone(clientX, clientY, contentRect);

    // Avoid offering a redundant self-split when dragging the sole tab over its own group.
    if (
      payload.sourceSurface === 'center' &&
      payload.groupId &&
      payload.groupId === groupId &&
      payload.isOnlyTabInSourceGroup &&
      zone !== 'center'
    ) {
      return null;
    }

    const policy = evaluateSnapTarget(payload, 'center', zone);
    return {
      surface: 'center',
      zone,
      groupId,
      previewRect: computeSnapPreviewRect(contentRect, zone, 4),
      allowed: policy.allowed,
      label: policy.label,
    };
  }

  return null;
}

export function beginSnapDrag(payload: SnapDragPayload, clientX = 0, clientY = 0): void {
  const target =
    typeof document !== 'undefined' && (clientX !== 0 || clientY !== 0)
      ? resolveSnapTargetAtPoint(payload, clientX, clientY)
      : null;
  currentState = {
    active: true,
    payload,
    pointerX: clientX,
    pointerY: clientY,
    target,
  };
  notify();
}

export function updateSnapDragPointer(
  clientX: number,
  clientY: number,
  overrideTarget?: SnapTargetResolution | null,
): SnapTargetResolution | null {
  if (!currentState.active || !currentState.payload) return null;
  const target =
    overrideTarget !== undefined
      ? overrideTarget
      : typeof document !== 'undefined'
        ? resolveSnapTargetAtPoint(currentState.payload, clientX, clientY)
        : null;
  const prevTarget = currentState.target;
  const sameTarget =
    prevTarget === target ||
    (prevTarget !== null &&
      target !== null &&
      prevTarget.surface === target.surface &&
      prevTarget.zone === target.zone &&
      prevTarget.groupId === target.groupId &&
      prevTarget.scopeKey === target.scopeKey &&
      prevTarget.allowed === target.allowed &&
      prevTarget.label === target.label &&
      prevTarget.previewRect.left === target.previewRect.left &&
      prevTarget.previewRect.top === target.previewRect.top &&
      prevTarget.previewRect.width === target.previewRect.width &&
      prevTarget.previewRect.height === target.previewRect.height);

  if (
    sameTarget &&
    currentState.pointerX === clientX &&
    currentState.pointerY === clientY
  ) {
    return target;
  }

  currentState = {
    ...currentState,
    pointerX: clientX,
    pointerY: clientY,
    target,
  };
  notify();
  return target;
}

export function endSnapDrag(): {
  payload: SnapDragPayload | null;
  target: SnapTargetResolution | null;
} {
  const result = {
    payload: currentState.payload,
    target: currentState.target,
  };
  if (!currentState.active) return result;
  currentState = INITIAL_STATE;
  notify();
  return result;
}

export function cancelSnapDrag(): void {
  if (!currentState.active) return;
  currentState = INITIAL_STATE;
  notify();
}

export function resetSnapDragStoreForTests(): void {
  currentState = INITIAL_STATE;
  notify();
}

export function mapWorkbenchKindToSnapKind(kind: string): SnapDragKind {
  switch (kind) {
    case 'thread':
    case 'terminal':
    case 'browser':
    case 'mobile':
    case 'editor':
    case 'subagent':
      return kind;
    case 'diff':
    case 'diffs':
      return 'diffs';
    default:
      return 'panel';
  }
}

export function mapDockKindToSnapKind(kind: string): SnapDragKind {
  switch (kind) {
    case 'terminal':
    case 'diffs':
    case 'files':
    case 'agents':
    case 'browser':
    case 'mobile':
      return kind;
    default:
      return 'panel';
  }
}
